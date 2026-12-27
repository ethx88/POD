import crypto from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import sharp from 'sharp';
import {storeCredentialIdentity, normalizeShopDomain} from './shopify.mjs';
import {shopifyMappingKey, shopifyMappingOwnsPair} from './shopify-mapping.mjs';
import {publicationNeedsRecovery, storefrontImportIdentity} from './publication-recovery.mjs';

const require = createRequire(import.meta.url);

const INTERNAL_COLLECTIONS = new Set([
  'productTypes', 'designs', 'products', 'templates', 'stores', 'connections', 'orders',
  'jobs', 'mockups', 'remoteMaps', 'customizations', 'webhookEvents', 'catalogBackups', 'storefrontOrigins', 'orderRefreshes'
]);

function assertCollection(collection) {
  if (!INTERNAL_COLLECTIONS.has(collection)) throw new Error('Unknown collection');
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function normalizeEncrypted(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return JSON.stringify({ type: 'buffer', data: Buffer.from(value).toString('base64') });
  }
  return JSON.stringify({ type: 'string', data: String(value) });
}

function restoreEncrypted(value) {
  const parsed = JSON.parse(value);
  return parsed.type === 'buffer' ? Buffer.from(parsed.data, 'base64') : parsed.data;
}

export async function createStorage({ dataDir, encrypt, decrypt, nativeStorage = false }) {
  if (!dataDir) throw new Error('dataDir is required');
  const secretTable = nativeStorage ? 'nsh_secrets' : 'secrets';
  const root = path.resolve(dataDir);
  const assetDir = path.join(root, 'assets');
  const dbPath = path.join(root, 'pod-studio.sqlite');
  await fs.mkdir(assetDir, { recursive: true });

  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  const SQL = await initSqlJs({ locateFile: () => wasmPath });
  let initial;
  try { initial = await fs.readFile(dbPath); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let db = initial ? new SQL.Database(initial) : new SQL.Database();
  db.run(`
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (collection, id)
    );
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS snapshot_write_cancellations (
      write_id TEXT PRIMARY KEY,
      canceled_at TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      asset_ids TEXT NOT NULL,
      last_checked_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS store_recovery_verifiers (
      intent_id TEXT PRIMARY KEY,
      attempt_id TEXT,
      store_id TEXT NOT NULL,
      credential_identity TEXT NOT NULL,
      salt TEXT NOT NULL,
      digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${secretTable} (
      scope TEXT NOT NULL,
      id TEXT NOT NULL,
      encrypted TEXT NOT NULL,
      PRIMARY KEY (scope, id)
    );
  `);
  db.run('CREATE INDEX IF NOT EXISTS snapshot_write_cancellations_scope_check ON snapshot_write_cancellations(scope_key,last_checked_at,write_id)');
  const columns = db.exec(`PRAGMA table_info(${secretTable})`)[0].values.map(row => row[1]);
  if (!columns.includes('expires_at')) db.run(`ALTER TABLE ${secretTable} ADD COLUMN expires_at INTEGER`);
  db.run(`UPDATE ${secretTable} SET expires_at = ? WHERE scope = 'storefront-asset-access' AND expires_at IS NULL`, [Date.now() + 30 * 60 * 1000]);
  db.run(`CREATE INDEX IF NOT EXISTS ${secretTable}_scope_expiry ON ${secretTable}(scope,expires_at,id)`);
  // Additive startup migration: index existing valid records without rewriting history.
  db.run(`CREATE INDEX IF NOT EXISTS customization_journal_scope_order
  ON records(CASE WHEN json_valid(data) THEN json_extract(data,'$.scopeKey') END,updated_at,id)
  WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END IN ('snapshot-write','template-import-write');
CREATE INDEX IF NOT EXISTS customization_snapshot_template
  ON records(CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END)
  WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot';
CREATE INDEX IF NOT EXISTS customization_snapshot_legacy_reference
  ON records(CASE WHEN json_valid(data) THEN json_extract(data,'$.productId') END,CASE WHEN json_valid(data) THEN json_extract(data,'$.template.version') END)
  WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot' AND CASE WHEN json_valid(data) THEN COALESCE(json_extract(data,'$.templateId'),'') END IN ('',0);
`);
  const sessionSecrets = new Map();
  const storeIdentityEpochs = new Map();
  const sessionGrantExpirations = new Map();
  const sessionGrantHeap = [];
  function pushExpiration(entry) {
    let i = sessionGrantHeap.length;
    sessionGrantHeap.push(entry);
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (sessionGrantHeap[parent].expiresAt <= entry.expiresAt) break;
      sessionGrantHeap[i] = sessionGrantHeap[parent]; i = parent;
    }
    sessionGrantHeap[i] = entry;
  }
  function popExpiration() {
    const first = sessionGrantHeap[0], last = sessionGrantHeap.pop();
    if (sessionGrantHeap.length) {
      let i = 0;
      while (i * 2 + 1 < sessionGrantHeap.length) {
        let child = i * 2 + 1;
        if (child + 1 < sessionGrantHeap.length && sessionGrantHeap[child + 1].expiresAt < sessionGrantHeap[child].expiresAt) child++;
        if (sessionGrantHeap[child].expiresAt >= last.expiresAt) break;
        sessionGrantHeap[i] = sessionGrantHeap[child]; i = child;
      }
      sessionGrantHeap[i] = last;
    }
    return first;
  }
  function pruneSessionGrants() {
    for (let count = 0; count < 64 && sessionGrantHeap[0]?.expiresAt <= Date.now(); count++) {
      const {key, expiresAt} = popExpiration();
      if (sessionGrantExpirations.get(key) === expiresAt) {
        sessionGrantExpirations.delete(key); sessionSecrets.delete(key);
      }
    }
  }
  let proofMutationVersion = 0;
  const proofCollections = new Set(['products', 'mockups', 'remoteMaps']);
  const mutationVersion = () => proofMutationVersion;
  function markMutation(collection) {if (proofCollections.has(collection)) proofMutationVersion++;}
  let closed = false;
  let acceptingWrites = true;
  let activeMutation = false;
  const mutationQueue = [];
  const mutationContext = new AsyncLocalStorage();
  const identityContext = new AsyncLocalStorage();
  const idleWaiters = [];
  const pendingCancellations = new Map();
  const assetLifecycles = new Map();
  const assetContext = new AsyncLocalStorage();
  let storageFailure;
  function assetLifecycle(id, operation) {
    if (!acceptingWrites) return Promise.reject(new Error('Storage is closing'));
    const previous = assetLifecycles.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const context = {active: true};
      try {return await assetContext.run(context, operation);}
      finally {context.active = false;}
    });
    assetLifecycles.set(id, next);
    const release = () => {if (assetLifecycles.get(id) === next) assetLifecycles.delete(id);};
    next.then(release, release);
    return next;
  }


  async function persist() {
    const bytes = Buffer.from(db.export());
    const tempPath = `${dbPath}.${process.pid}.tmp`;
    await fs.writeFile(tempPath, bytes, { mode: 0o600 });
    await fs.rename(tempPath, dbPath);
  }

  function currentMutation() {
    const context = mutationContext.getStore();
    return context?.active ? context : null;
  }

  function waitForIdle() {
    if (!activeMutation) return Promise.resolve();
    return new Promise(resolve => idleWaiters.push(resolve));
  }

  function durableMutation(operation, guard = identityContext.getStore()) {
    const parent = currentMutation();
    if (parent) {
      guard?.();
      return operation();
    }
    if (storageFailure) return Promise.reject(storageFailure);
    if (!acceptingWrites && !assetContext.getStore()?.active) return Promise.reject(new Error('Storage is closing'));
    return new Promise((resolve, reject) => {
      const task = {operation, guard, resolve, reject};
      if (activeMutation) mutationQueue.push(task);
      else runMutation(task);
    });
  }

  async function runMutation(task) {
    activeMutation = true;
    let snapshot;
    let secrets;
    let expirations;
    let heap;
    const context = {active: true, persistRequested: false};
    try {
      snapshot = db.export();
      secrets = new Map(sessionSecrets);
      expirations = new Map(sessionGrantExpirations);
      heap = sessionGrantHeap.map(entry => ({...entry}));
      const result = await mutationContext.run(context, () => {
        task.guard?.();
        return task.operation();
      });
      context.active = false;
      task.guard?.();
      if (context.persistRequested) await persist();
      context.active = false;
      task.resolve(result);
    } catch (cause) {
      context.active = false;
      try {
        if (!snapshot || !secrets || !expirations || !heap) throw new Error('Storage snapshot unavailable');
        db.close();
        db = new SQL.Database(snapshot);
        sessionSecrets.clear();
        for (const [key, value] of secrets) sessionSecrets.set(key, value);
        sessionGrantExpirations.clear();
        for (const [key, value] of expirations) sessionGrantExpirations.set(key, value);
        sessionGrantHeap.length = 0;
        for (const entry of heap) sessionGrantHeap.push(entry);
      } catch (restoreFailure) {
        storageFailure = new AggregateError([cause, restoreFailure], 'Storage rollback failed; reopen storage before continuing');
        acceptingWrites = false;
        cause = storageFailure;
      }
      // Rollback content, never the invalidation clock: owners cannot observe epoch ABA.
      if (context.persistRequested) proofMutationVersion++;
      task.reject(cause);
    } finally {
      context.active = false;
      if (storageFailure) for (const pending of mutationQueue.splice(0)) pending.reject(storageFailure);
      const next = mutationQueue.shift();
      if (next) runMutation(next);
      else {
        activeMutation = false;
        for (const resolve of idleWaiters.splice(0)) resolve();
      }
    }
  }

  function enqueuePersist() {
    const context = currentMutation();
    if (!context) throw new Error('Persistence requires mutation admission');
    context.persistRequested = true;
    return Promise.resolve();
  }

  function committedRead(operation) {
    if (storageFailure) return Promise.reject(storageFailure);
    if (currentMutation() || !activeMutation) return operation();
    return waitForIdle().then(() => committedRead(operation));
  }

  async function list(collection) {
    assertCollection(collection);
    const statement = db.prepare('SELECT data FROM records WHERE collection = ? ORDER BY updated_at DESC');
    statement.bind([collection]);
    const result = [];
    while (statement.step()) result.push(JSON.parse(statement.getAsObject().data));
    statement.free();
    return clone(result);
  }

  async function listSnapshotWriteJournals(scopeKey) {
    if (typeof scopeKey !== 'string') throw new TypeError('Invalid recovery scope');
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END IN ('snapshot-write','template-import-write') AND CASE WHEN json_valid(data) THEN json_extract(data,'$.scopeKey') END = ? ORDER BY updated_at,id LIMIT 17");
    statement.bind([scopeKey]);
    const rows = [];
    try {while (statement.step()) rows.push(JSON.parse(statement.getAsObject().data));}
    finally {statement.free();}
    return clone(rows);
  }

  async function hasSnapshotReferences({templateId, templateVersion, productId}) {
    if (![templateId, templateVersion, productId].every(value => typeof value === 'string')) throw new TypeError('Invalid snapshot reference');
    for (const [query, args] of [["SELECT 1 FROM records WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END = ? LIMIT 1", [templateId]], ["SELECT 1 FROM records WHERE collection = 'customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END = 'snapshot' AND CASE WHEN json_valid(data) THEN COALESCE(json_extract(data,'$.templateId'),'') END IN ('',0) AND CASE WHEN json_valid(data) THEN json_extract(data,'$.productId') END = ? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.template.version') END = ? LIMIT 1", [productId, templateVersion]]]) {
      const statement = db.prepare(query);
      statement.bind(args);
      try {if (statement.step()) return true;}
      finally {statement.free();}
    }
    return false;
  }

  async function get(collection, id) {
    assertCollection(collection);
    const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
    statement.bind([collection, id]);
    const value = statement.step() ? JSON.parse(statement.getAsObject().data) : null;
    statement.free();
    return clone(value);
  }

  async function readOrderRefreshBatch(after = '', limit = 14) {
    if (typeof after !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 14) throw new Error('Invalid order retry scan');
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'orders' AND id > ? ORDER BY id LIMIT ?");
    statement.bind([after, limit]);
    const records = [];
    while (statement.step()) records.push(JSON.parse(statement.getAsObject().data));
    statement.free();
    return clone(records);
  }

  function assertWriteActive(writeId) {
    if (writeId === undefined) return;
    if (typeof writeId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(writeId)) throw new Error('Invalid snapshot write id');
    const statement = db.prepare('SELECT 1 FROM snapshot_write_cancellations WHERE write_id = ?');
    statement.bind([writeId]);
    const canceled = statement.step();
    statement.free();
    if (canceled || pendingCancellations.has(writeId)) throw new Error('Snapshot write was canceled');
  }

  async function cancelWrite(writeId, {scopeKey = '', assetIds = []} = {}) {
    if (typeof writeId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(writeId)) throw new Error('Invalid snapshot write id');
    if (typeof scopeKey !== 'string' || !Array.isArray(assetIds) || assetIds.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) throw new Error('Invalid snapshot cancellation metadata');
    pendingCancellations.set(writeId, {scopeKey, assetIds: [...assetIds]});
    await durableMutation(async () => {
      db.run('INSERT OR IGNORE INTO snapshot_write_cancellations(write_id,canceled_at,scope_key,asset_ids) VALUES(?,?,?,?)', [writeId, new Date().toISOString(), scopeKey, JSON.stringify(assetIds)]);
      await enqueuePersist();
    });
    pendingCancellations.delete(writeId);
    return true;
  }

  async function recoverCanceledAssets(scopeKey) {
    // Failed cancellation acknowledgements remain process-local fences until explicitly retried.
    for (const [writeId, metadata] of [...pendingCancellations]) {
      if (metadata.scopeKey === scopeKey) await cancelWrite(writeId, metadata);
    }
    const rows = await committedRead(() => {
      const statement = db.prepare('SELECT write_id,asset_ids FROM snapshot_write_cancellations WHERE scope_key = ? ORDER BY last_checked_at,write_id LIMIT 16');
      statement.bind([scopeKey]);
      const rows = [];
      while (statement.step()) rows.push(statement.getAsObject());
      statement.free();
      return rows;
    });
    const failures = [];
    for (const row of rows) {
      try {
        for (const id of JSON.parse(row.asset_ids)) {
          try { await deleteAsset(id); } catch (cause) { failures.push(cause); }
        }
      } catch (cause) { failures.push(cause); }
      await durableMutation(async () => {
        db.run('UPDATE snapshot_write_cancellations SET last_checked_at = (SELECT COALESCE(MAX(last_checked_at),0)+1 FROM snapshot_write_cancellations WHERE scope_key = ?) WHERE write_id = ?', [scopeKey, row.write_id]);
        await enqueuePersist();
      });
    }
    if (failures.length) throw new AggregateError(failures, 'Canceled asset recovery incomplete');
    return true;
  }

  async function upsert(collection, record, {writeId, parentWriteId} = {}) {
    assertWriteActive(writeId);
    if (parentWriteId !== undefined) {
      if (collection !== 'customizations' || !['snapshot-write', 'snapshot'].includes(record?.kind) || record.templateId !== parentWriteId || record.parentWriteId !== parentWriteId) throw new Error('Invalid parent import fence');
      assertWriteActive(parentWriteId);
    }
    assertCollection(collection);
    if (!record || typeof record !== 'object' || Array.isArray(record) || !record.id) {
      throw new Error('Record id is required');
    }
    const saved = clone(record);
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO records(collection,id,data,updated_at) VALUES(?,?,?,?)
       ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
      [collection, saved.id, JSON.stringify(saved), now]
    );
    markMutation(collection);
    await enqueuePersist();
    return clone(saved);
  }

  function assertRequiredStores(requiredStoreIds) {
    if (requiredStoreIds === undefined) return;
    if (!Array.isArray(requiredStoreIds) || requiredStoreIds.some(id => typeof id !== 'string')) throw new Error('Invalid required store ids');
    const statement = db.prepare("SELECT 1 FROM records WHERE collection = 'stores' AND id = ?");
    try {
      for (const id of requiredStoreIds) {
        statement.bind([id]);
        const exists = statement.step();
        statement.reset();
        if (!exists) throw Object.assign(new Error('Store override owner changed. Reload before saving.'), {code: 'REVISION_CONFLICT'});
      }
    } finally {statement.free();}
  }

  function assertRequiredProductType(requiredProductTypeId) {
    if (requiredProductTypeId === undefined) return;
    if (typeof requiredProductTypeId !== 'string' || !requiredProductTypeId) throw new Error('Invalid required product type id');
    const statement = db.prepare("SELECT 1 FROM records WHERE collection = 'productTypes' AND id = ?");
    let exists;
    try {statement.bind([requiredProductTypeId]); exists = statement.step();} finally {statement.free();}
    if (!exists) throw Object.assign(new Error('Product type was deleted. Reload before saving.'), {code: 'REVISION_CONFLICT', reason: 'PRODUCT_TYPE_MISSING'});
  }

  function assertProductTypeReference(id) {assertRequiredProductType(id);}

  async function upsertRevision(collection, record, expectedRevision, {expectedMutationVersion, requiredStoreIds, requiredProductTypeId} = {}) {
    assertRequiredStores(requiredStoreIds);
    assertRequiredProductType(requiredProductTypeId);
    if (expectedMutationVersion !== undefined && expectedMutationVersion !== mutationVersion()) {
      throw Object.assign(new Error('Approval state changed. Reload before saving.'), {code: 'REVISION_CONFLICT'});
    }
    assertCollection(collection);
    if (!record || typeof record !== 'object' || Array.isArray(record) || !record.id) throw new Error('Record id is required');
    const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
    statement.bind([collection, record.id]);
    const current = statement.step() ? JSON.parse(statement.getAsObject().data) : null;
    statement.free();
    const matches = expectedRevision == null ? current === null : current?.revision === expectedRevision;
    if (!matches) {
      const error = new Error('Revision conflict');
      error.code = 'REVISION_CONFLICT';
      throw error;
    }
    const saved = clone(record);
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO records(collection,id,data,updated_at) VALUES(?,?,?,?)
       ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
      [collection, saved.id, JSON.stringify(saved), now]
    );
    markMutation(collection);
    await enqueuePersist();
    return clone(saved);
  }

  async function commitMockupMutation(id, record, expectedRecord, products, expectedMutationVersion) {
    if (expectedMutationVersion !== mutationVersion()) throw Object.assign(new Error('Approval state changed. Reload before saving.'), {code: 'REVISION_CONFLICT'});
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'mockups' AND id = ?");
    statement.bind([id]);
    const current = statement.step() ? statement.getAsObject().data : null;
    statement.free();
    if (current !== (expectedRecord == null ? null : JSON.stringify(expectedRecord))) throw Object.assign(new Error('Mockup changed. Reload before saving.'), {code: 'REVISION_CONFLICT'});
    const saved = clone(record);
    const now = new Date().toISOString();
    // Proof evaluation has finished. CAS and all related writes run without yielding.
    db.run('BEGIN TRANSACTION');
    try {
      if (saved) db.run(`INSERT INTO records(collection,id,data,updated_at) VALUES('mockups',?,?,?)
        ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`, [id, JSON.stringify(saved), now]);
      else db.run("DELETE FROM records WHERE collection = 'mockups' AND id = ?", [id]);
      for (const product of products) db.run("UPDATE records SET data = ?, updated_at = ? WHERE collection = 'products' AND id = ?", [JSON.stringify(product), now, product.id]);
      db.run('COMMIT');
    } catch (error) {db.run('ROLLBACK'); throw error;}
    markMutation('mockups');
    await enqueuePersist();
    return clone(saved);
  }

  async function commitOrderRecord(record, expectedRecord) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || !record.id) throw new Error('Order id is required');
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'orders' AND id = ?");
    statement.bind([record.id]);
    const current = statement.step() ? statement.getAsObject().data : null;
    statement.free();
    if (current !== (expectedRecord == null ? null : JSON.stringify(expectedRecord))) {
      throw Object.assign(new Error('Order changed during the operation. Retry with the current record.'), {code: 'REVISION_CONFLICT'});
    }
    const saved = clone(record);
    // Compare and write synchronously; neither an import nor store deletion can slip between them.
    db.run(`INSERT INTO records(collection,id,data,updated_at) VALUES('orders',?,?,?)
      ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
      [saved.id, JSON.stringify(saved), new Date().toISOString()]);
    await enqueuePersist();
    return clone(saved);
  }

  async function commitOrderRefresh(checkpoint, expectedCheckpoint, order, expectedOrder) {
    function matches(collection, id, expected) {
      const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
      statement.bind([collection, id]);
      const current = statement.step() ? statement.getAsObject().data : null;
      statement.free();
      return current === (expected == null ? null : JSON.stringify(expected));
    }
    if (!matches('orderRefreshes', checkpoint.id, expectedCheckpoint) ||
      (order && !matches('orders', order.id, expectedOrder))) {
      throw Object.assign(new Error('Order refresh state changed. Retry with the current store.'), {code: 'REVISION_CONFLICT'});
    }
    const saved = clone(checkpoint), now = new Date().toISOString();
    db.run('BEGIN TRANSACTION');
    try {
      for (const [collection, record] of [['orderRefreshes', saved], ...(order ? [['orders', order]] : [])]) {
        db.run(`INSERT INTO records(collection,id,data,updated_at) VALUES(?,?,?,?)
          ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
          [collection, record.id, JSON.stringify(record), now]);
      }
      db.run('COMMIT');
    } catch (error) {db.run('ROLLBACK'); throw error;}
    await enqueuePersist();
    return clone(saved);
  }

  async function commitProductMapping(record, expectedMapping, expectedProduct, {expectedMutationVersion} = {}) {
    if (!record?.id || !record.storeId || record.productId !== expectedProduct?.id) throw new Error('Product mapping checkpoint is required');
    if (!Number.isInteger(expectedMutationVersion) || expectedMutationVersion !== mutationVersion()) throw Object.assign(new Error('Sync ownership changed. Reload before syncing.'), {code: 'REVISION_CONFLICT'});
    const readJson = (collection, id) => {
      const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
      try {statement.bind([collection, id]);return statement.step() ? statement.getAsObject().data : null;} finally {statement.free();}
    };
    if (readJson('products', expectedProduct.id) !== JSON.stringify(expectedProduct)
      || readJson('remoteMaps', record.id) !== (expectedMapping == null ? null : JSON.stringify(expectedMapping))) {
      throw Object.assign(new Error('Product or mapping changed during sync. Reload before syncing.'), {code: 'REVISION_CONFLICT'});
    }
    const saved = clone(record);
    // Product, mapping and epoch checks precede the SQL write without yielding.
    db.run(`INSERT INTO records(collection,id,data,updated_at) VALUES('remoteMaps',?,?,?)
      ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`, [saved.id, JSON.stringify(saved), new Date().toISOString()]);
    markMutation('remoteMaps');
    const committedMutationVersion = mutationVersion();
    await enqueuePersist();
    return {record: clone(saved), mutationVersion: committedMutationVersion};
  }

  async function commitProductSync(record, expectedRecord, {storeId, expectedMapping, fingerprint}) {
    if (!record?.id || !expectedRecord || !storeId) throw new Error('Sync checkpoint is required');
    const productStatement = db.prepare("SELECT data FROM records WHERE collection = 'products' AND id = ?");
    productStatement.bind([record.id]);
    const currentJson = productStatement.step() ? productStatement.getAsObject().data : null;
    productStatement.free();
    const current = currentJson === null ? null : JSON.parse(currentJson);
    const matches = expectedRecord.catalog
      ? current?.catalog && current.revision === expectedRecord.revision
      : currentJson === JSON.stringify(expectedRecord);
    if (!matches) throw Object.assign(new Error('Revision conflict'), {code: 'REVISION_CONFLICT'});
    const canonicalMapId = shopifyMappingKey(storeId, record.id);
    const mapId = expectedMapping?.id || canonicalMapId;
    if (mapId !== canonicalMapId) {
      const canonical = db.prepare("SELECT 1 FROM records WHERE collection = 'remoteMaps' AND id = ?");
      canonical.bind([canonicalMapId]);
      const replaced = canonical.step();
      canonical.free();
      if (replaced) throw Object.assign(new Error('Shopify mapping changed before sync completion. Reconcile before retrying.'), {status: 409});
    }
    const mapStatement = db.prepare("SELECT data FROM records WHERE collection = 'remoteMaps' AND id = ?");
    mapStatement.bind([mapId]);
    const mappingJson = mapStatement.step() ? mapStatement.getAsObject().data : null;
    mapStatement.free();
    if (!shopifyMappingOwnsPair(expectedMapping, storeId, record.id) ||
      ![canonicalMapId, `${storeId}:${record.id}`].includes(mapId) || mappingJson !== JSON.stringify(expectedMapping)) {
      throw Object.assign(new Error('Shopify mapping changed before sync completion. Reconcile before retrying.'), {status: 409});
    }
    const saved = clone(record);
    const mapping = {...JSON.parse(mappingJson), ...(fingerprint === undefined ? {} : {localProductFingerprint: fingerprint})};
    const now = new Date().toISOString();
    // Identity guard, product CAS, mapping CAS and both SQL writes execute without yielding.
    db.run('BEGIN TRANSACTION');
    try {
      db.run("UPDATE records SET data = ?, updated_at = ? WHERE collection = 'products' AND id = ?", [JSON.stringify(saved), now, saved.id]);
      db.run("UPDATE records SET data = ?, updated_at = ? WHERE collection = 'remoteMaps' AND id = ?", [JSON.stringify(mapping), now, mapId]);
      db.run('COMMIT');
    } catch (error) {db.run('ROLLBACK'); throw error;}
    markMutation('products');
    await enqueuePersist();
    return clone(saved);
  }

  async function fenceImportAttempt(record, expectedRecord) {
    if (!expectedRecord || record?.id !== expectedRecord.id || record.kind !== 'bridge-import-attempt' || record.state !== 'abandoned' ||
      record.ownerId !== expectedRecord.ownerId || JSON.stringify(record.assetIds) !== JSON.stringify(expectedRecord.assetIds)) throw new Error('Invalid import owner fence');
    const current = await get('customizations', expectedRecord.id);
    if (JSON.stringify(current) !== JSON.stringify(expectedRecord)) throw Object.assign(new Error('Import attempt changed.'), {code: 'REVISION_CONFLICT', status: 409});
    const owner = await get('customizations', expectedRecord.ownerId), active = await get('customizations', expectedRecord.scopeKey);
    if (owner?.publication?.activationAttempted || active?.kind === 'publication' && active.templateId === expectedRecord.ownerId) throw Object.assign(new Error('Import has activation.'), {status: 409});
    if (await hasSnapshotReferences({templateId: expectedRecord.ownerId, templateVersion: owner?.template?.version || '', productId: expectedRecord.productId || ''})) throw Object.assign(new Error('Import has snapshot history.'), {status: 409});
    const snapshotScope = expectedRecord.shopifyBinding ? expectedRecord.scopeKey : `snapshot-template-${expectedRecord.ownerId}`;
    const pending = db.prepare("SELECT 1 FROM records WHERE collection='customizations' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END IN ('snapshot-write','template-import-write') AND CASE WHEN json_valid(data) THEN json_extract(data,'$.scopeKey') END=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.kind') END='snapshot-write' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.state') END='pending' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.templateId') END=? AND CASE WHEN json_valid(data) THEN json_extract(data,'$.parentWriteId') END=? LIMIT 1");
    pending.bind([snapshotScope, expectedRecord.ownerId, expectedRecord.ownerId]); const busy = pending.step(); pending.free();
    if (busy) throw Object.assign(new Error('Import has an admitted snapshot write.'), {status: 409});
    // No await separates the admission facts, receipt tombstone and durable owner fence.
    db.run("UPDATE records SET data=?,updated_at=? WHERE collection='customizations' AND id=?", [JSON.stringify(record), new Date().toISOString(), record.id]);
    db.run('INSERT OR IGNORE INTO snapshot_write_cancellations(write_id,canceled_at,scope_key,asset_ids) VALUES(?,?,?,?)', [record.ownerId, new Date().toISOString(), record.scopeKey, JSON.stringify(record.assetIds)]);
    await enqueuePersist(); return clone(record);
  }

  async function compareImportAttempt(record, expectedRecord = null, {expectedMutationVersion} = {}) {
    if (expectedMutationVersion !== undefined && expectedMutationVersion !== mutationVersion()) throw Object.assign(new Error('Import recovery state changed. Reload before retrying.'), {code: 'REVISION_CONFLICT', status: 409});
    if (!record || !/^bridge-import-(?:intent|attempt)-[a-z0-9-]+$/i.test(record.id || '') ||
      !['bridge-import-intent', 'bridge-import-attempt'].includes(record.kind) || JSON.stringify(record).length > 50000) {
      throw new Error('Invalid private import attempt');
    }
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'customizations' AND id = ?");
    statement.bind([record.id]);
    const current = statement.step() ? statement.getAsObject().data : null;
    statement.free();
    if (current !== (expectedRecord === null ? null : JSON.stringify(expectedRecord))) {
      throw Object.assign(new Error('Import attempt changed. Reconcile before retrying.'), {code: 'REVISION_CONFLICT', status: 409});
    }
    // Private proof survives session-only credential loss without changing the public record or CAS shape.
    const boundStoreId = record.kind === 'bridge-import-intent' ? record.shopifyBinding?.storeId : null;
    const newAttempt = current === null || JSON.parse(current).attemptId !== record.attemptId;
    let verifier;
    if (boundStoreId && publicationNeedsRecovery(record) && newAttempt) {
      const owner = await get('stores', boundStoreId);
      const identity = owner && storeCredentialIdentity(owner);
      const boundSecret = identity && await getSecret('store', boundStoreId, identity);
      if (boundSecret) {
        const salt = crypto.randomBytes(32).toString('hex');
        verifier = [record.id, record.attemptId || null, boundStoreId, identity, salt, (await recoveryDigest(boundSecret, salt)).toString('hex')];
      }
    }
    db.run('BEGIN TRANSACTION');
    try {
      if (record.kind === 'bridge-import-intent' && (newAttempt || !publicationNeedsRecovery(record))) {
        db.run('DELETE FROM store_recovery_verifiers WHERE intent_id = ?', [record.id]);
      }
      if (verifier) db.run('INSERT INTO store_recovery_verifiers(intent_id,attempt_id,store_id,credential_identity,salt,digest) VALUES(?,?,?,?,?,?)', verifier);
      db.run("INSERT INTO records(collection,id,data,updated_at) VALUES('customizations',?,?,?) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
        [record.id, JSON.stringify(record), new Date().toISOString()]);
      db.run('COMMIT');
    } catch (error) {db.run('ROLLBACK'); throw error;}
    await enqueuePersist();
    return clone(record);
  }

  async function upsertSnapshot(collection, record, expectedRecord, {expectedMutationVersion, requiredStoreIds, requiredProductTypeId} = {}) {
    assertRequiredStores(requiredStoreIds);
    assertRequiredProductType(requiredProductTypeId);
    if (expectedMutationVersion !== undefined && expectedMutationVersion !== mutationVersion()) {
      throw Object.assign(new Error('Approval state changed. Reload before saving.'), {code: 'REVISION_CONFLICT'});
    }
    assertCollection(collection);
    if (!record || typeof record !== 'object' || Array.isArray(record) || !record.id) throw new Error('Record id is required');
    const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
    statement.bind([collection, record.id]);
    const current = statement.step() ? statement.getAsObject().data : null;
    statement.free();
    if (!expectedRecord || current !== JSON.stringify(expectedRecord)) {
      const error = new Error('Snapshot conflict');
      error.code = 'REVISION_CONFLICT';
      throw error;
    }
    // Compare and write without yielding so a legacy record cannot be replaced after a concurrent edit/delete.
    const saved = clone(record);
    db.run('UPDATE records SET data = ?, updated_at = ? WHERE collection = ? AND id = ?',
      [JSON.stringify(saved), new Date().toISOString(), collection, saved.id]);
    markMutation(collection);
    await enqueuePersist();
    return clone(saved);
  }

  function deleteStoreMappings(storeId) {
    const statement = db.prepare("SELECT id, data FROM records WHERE collection = 'remoteMaps' AND (json_extract(data, '$.storeId') = ? OR json_type(data, '$.storeId') IS NULL)");
    statement.bind([storeId]);
    const ownedIds = [];
    try {
      while (statement.step()) {
        const row = statement.getAsObject(), mapping = JSON.parse(row.data);
        const parts = row.id.split(':');
        // Infer missing ownership only from the same unambiguous legacy key accepted by mapping reads.
        const legacyOwned = mapping.storeId === undefined && parts.length === 2 && parts[0] === storeId && parts[1] !== ''
          && shopifyMappingOwnsPair(mapping, storeId, parts[1]);
        if (mapping.storeId === storeId || legacyOwned) ownedIds.push(row.id);
      }
    } finally {statement.free();}
    // This runs inside the caller's transaction, without yielding between ownership checks and deletion.
    for (const id of ownedIds) db.run("DELETE FROM records WHERE collection = 'remoteMaps' AND id = ?", [id]);
  }

  function deleteProductMappings(productId) {
    const statement = db.prepare("SELECT id, data FROM records WHERE collection = 'remoteMaps' AND (json_extract(data, '$.productId') = ? OR json_type(data, '$.productId') IS NULL)");
    statement.bind([productId]);
    const ownedIds = [];
    try {
      while (statement.step()) {
        const row = statement.getAsObject(), mapping = JSON.parse(row.data);
        const parts = row.id.split(':');
        // A fieldless legacy owner is inferred only from the same two-part key accepted by reads.
        const legacyOwned = mapping.productId === undefined && parts.length === 2 && parts[0] !== '' && parts[1] === productId
          && shopifyMappingOwnsPair(mapping, parts[0], productId);
        if (mapping.productId === productId || legacyOwned) ownedIds.push(row.id);
      }
    } finally {statement.free();}
    // The caller owns the transaction; ownership checks and mapping removal never yield.
    for (const id of ownedIds) db.run("DELETE FROM records WHERE collection = 'remoteMaps' AND id = ?", [id]);
  }

  function deleteStoreOrders(storeId) {
    const owner = db.prepare("SELECT data FROM records WHERE collection = 'stores' AND id = ?");
    owner.bind([storeId]);
    const current = owner.step() ? JSON.parse(owner.getAsObject().data) : null;
    owner.free();
    if (!current?.domain) return;
    let domain;
    try {domain = normalizeShopDomain(current.domain);} catch {return;}
    const statement = db.prepare("SELECT id, data FROM records WHERE collection = 'orders' AND json_extract(data, '$.storeId') = ?");
    statement.bind([storeId]);
    const ownedIds = [];
    try {
      while (statement.step()) {
        const row = statement.getAsObject(), order = JSON.parse(row.data);
        let capturedDomain;
        try {capturedDomain = normalizeShopDomain(order.remoteStoreDomain);} catch {continue;}
        if (capturedDomain === domain && typeof order.remoteId === 'string' && /^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(order.remoteId)) ownedIds.push(row.id);
      }
    } finally {statement.free();}
    // Keep legacy and foreign-domain history whose immutable ownership cannot be proven.
    for (const orderId of ownedIds) db.run("DELETE FROM records WHERE collection = 'orders' AND id = ?", [orderId]);
  }

  function hasRecoveryOwners({productId, storeId, remoteIdentity} = {}) {
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'customizations' AND json_extract(data, '$.kind') = 'bridge-import-intent'");
    try {
      while (statement.step()) {
        const intent = JSON.parse(statement.getAsObject().data);
        if (publicationNeedsRecovery(intent) && (productId !== undefined && productId === intent.productId || storeId !== undefined && storeId === intent.shopifyBinding?.storeId || remoteIdentity !== undefined && remoteIdentity !== intent.remoteIdentity)) {
          return true;
        }
      }
    } finally {statement.free();}
    return false;
  }

  function recoveryDigest(secret, salt) {
    return new Promise((resolve, reject) => crypto.scrypt(secret, Buffer.from(salt, 'hex'), 32, {N: 16384, r: 8, p: 1}, (error, digest) => error ? reject(error) : resolve(digest)));
  }

  async function matchesRecoveryCredential(storeId, identity, secret) {
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'customizations' AND json_extract(data, '$.kind') = 'bridge-import-intent'");
    const owners = [];
    try {
      while (statement.step()) {
        const intent = JSON.parse(statement.getAsObject().data);
        if (publicationNeedsRecovery(intent) && intent.shopifyBinding?.storeId === storeId) owners.push(intent);
      }
    } finally {statement.free();}
    if (!owners.length) return false;
    for (const intent of owners) {
      const proof = db.prepare('SELECT * FROM store_recovery_verifiers WHERE intent_id = ?');
      let verifier;
      try {proof.bind([intent.id]); verifier = proof.step() ? proof.getAsObject() : null;} finally {proof.free();}
      // Historical or unreadable proof cannot authorize an arbitrary replacement credential.
      if (!verifier || verifier.store_id !== storeId || verifier.credential_identity !== identity ||
        verifier.attempt_id !== (intent.attemptId || null) || !/^[a-f0-9]{64}$/.test(verifier.salt) || !/^[a-f0-9]{64}$/.test(verifier.digest)) return false;
      const digest = await recoveryDigest(secret, verifier.salt);
      if (!crypto.timingSafeEqual(digest, Buffer.from(verifier.digest, 'hex'))) return false;
    }
    return true;
  }

  function assertRecoveryOwners(ownership) {
    if (hasRecoveryOwners(ownership)) throw Object.assign(new Error('Publication recovery is pending. Reconcile before changing its credential or deleting its product or store.'), {code: 'REVISION_CONFLICT', status: 409});
  }

  async function remove(collection, id, {requireUnusedStore = false, requireUnusedProductType = false} = {}) {
    assertCollection(collection);
    if (collection === 'productTypes' && requireUnusedProductType) {
      const statement = db.prepare("SELECT 1 FROM records WHERE collection = 'products' AND json_type(data, '$.catalog.typeId') = 'text' AND json_extract(data, '$.catalog.typeId') = ? LIMIT 1");
      let used;
      try {statement.bind([id]); used = statement.step();} finally {statement.free();}
      if (used) throw Object.assign(new Error('Product type is in use and must be archived instead'), {code: 'REVISION_CONFLICT'});
    }
    if (collection === 'stores' && requireUnusedStore) {
      const statement = db.prepare(`SELECT 1 FROM records AS product,
        json_each(CASE WHEN json_type(product.data, '$.storeOverrides') = 'object'
          THEN json_extract(product.data, '$.storeOverrides') ELSE '{}' END) AS override
        WHERE product.collection = 'products' AND override.key = ? LIMIT 1`);
      let used;
      try {statement.bind([id]); used = statement.step();} finally {statement.free();}
      if (used) throw Object.assign(new Error('Store overrides are in use. Disable them before deleting the store.'), {code: 'REVISION_CONFLICT'});
    }
    if (collection === 'products') assertRecoveryOwners({productId: id});
    if (collection === 'stores') assertRecoveryOwners({storeId: id});
    const scope = collection === 'connections' ? 'connection' : collection === 'stores' ? 'store' : null;
    db.run('BEGIN TRANSACTION');
    try {
      if (collection === 'stores') deleteStoreOrders(id);
      if (collection === 'products') db.run("DELETE FROM records WHERE collection = 'mockups' AND json_type(data, '$.productId') = 'text' AND json_extract(data, '$.productId') = ?", [id]);
      db.run('DELETE FROM records WHERE collection = ? AND id = ?', [collection, id]);
      if (collection === 'stores') db.run("DELETE FROM records WHERE collection = 'orderRefreshes' AND json_extract(data, '$.storeId') = ?", [id]);
      if (collection === 'stores') deleteStoreMappings(id);
      if (collection === 'products') deleteProductMappings(id);
      if (scope) db.run(`DELETE FROM ${secretTable} WHERE scope = ? AND id = ?`, [scope, id]);
      db.run('COMMIT');
    } catch (error) {db.run('ROLLBACK'); throw error;}
    markMutation(collection === 'stores' ? 'remoteMaps' : collection);
    if (scope) sessionSecrets.delete(`${scope}:${id}`);
    if (collection === 'stores') storeIdentityEpochs.set(id, (storeIdentityEpochs.get(id) || 0) + 1);
    await enqueuePersist();
    return true;
  }

  function saveAsset({name, dataUrl, id = crypto.randomUUID(), writeId}) {
    return assetLifecycle(id, () => saveAssetUnlocked({name, dataUrl, id, writeId}));
  }

  async function saveAssetUnlocked({ name, dataUrl, id, writeId }) {
    assertWriteActive(writeId);
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid asset id');
    if (typeof name !== 'string' || !name.trim() || name.length > 240) throw new Error('Invalid asset name');
    if (typeof dataUrl !== 'string') throw new Error('dataUrl is required');
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!match) throw new Error('Only PNG, JPEG, and WebP data URLs are accepted');
    const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw new Error('Asset must be between 1 byte and 25 MB');
    let metadata;
    try { metadata = await sharp(bytes).metadata(); } catch { throw new Error('Asset image data is invalid'); }
    const expectedFormat = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' }[match[1]];
    if (metadata.format !== expectedFormat) throw new Error('Asset media type does not match its image data');
    const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
    const fileName = `${id}.${extensions[match[1]]}`;
    assertWriteActive(writeId);
    await fs.writeFile(path.join(assetDir, fileName), bytes, { flag: 'wx', mode: 0o600 });
    try {
      await durableMutation(async () => {
        assertWriteActive(writeId);
        db.run('INSERT INTO assets(id,name,mime_type,file_name,created_at) VALUES(?,?,?,?,?)', [
          id, path.basename(name), match[1], fileName, new Date().toISOString()
        ]);
        await enqueuePersist();
      });
    } catch (cause) {
      try { await fs.rm(path.join(assetDir, fileName), {force: true}); }
      catch (cleanup) { throw new AggregateError([cause, cleanup], `Asset metadata failed and owned file cleanup incomplete: ${id}`); }
      throw cause;
    }
    return { id, url: `/assets/${id}`, name: path.basename(name), mimeType: match[1], path: path.join(assetDir, fileName) };
  }

  async function assetById(id) {
    const statement = db.prepare('SELECT id,name,mime_type,file_name,created_at FROM assets WHERE id = ?');
    statement.bind([id]);
    let value = null;
    if (statement.step()) {
      const row = statement.getAsObject();
      const candidate = path.resolve(assetDir, row.file_name);
      if (!candidate.startsWith(`${assetDir}${path.sep}`)) throw new Error('Invalid asset path');
      value = { id: row.id, name: row.name, mimeType: row.mime_type, path: candidate, url: `/assets/${row.id}`, createdAt: row.created_at };
    }
    statement.free();
    return value;
  }

  function deleteAsset(id) {
    return assetLifecycle(id, () => deleteAssetUnlocked(id));
  }

  async function deleteAssetUnlocked(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid asset id');
    const files = await durableMutation(async () => {
      const asset = await assetById(id);
      const files = asset ? [asset.path] : ['png', 'jpg', 'webp'].map(extension => path.join(assetDir, `${id}.${extension}`));
      db.run('DELETE FROM assets WHERE id = ?', [id]);
      await enqueuePersist();
      return files;
    });
    // Metadata is already acknowledged. File cleanup failure must not resurrect it.
    try { await Promise.all(files.map(file => fs.rm(file, {force: true}))); }
    catch (cause) { throw new AggregateError([cause], `Asset cleanup incomplete: ${id}`); }
    return true;
  }

  function readStoreRecord(id) {
    const statement = db.prepare("SELECT data FROM records WHERE collection = 'stores' AND id = ?");
    try {statement.bind([id]); return statement.step() ? JSON.parse(statement.getAsObject().data) : null;}
    finally {statement.free();}
  }

  function fenceStoreCredentialWrite(record, secret) {
    if (!record || secret && sessionSecrets.get(`store:${record.id}`) === secret) return;
    markMutation('remoteMaps');
    storeIdentityEpochs.set(record.id, (storeIdentityEpochs.get(record.id) || 0) + 1);
  }

  async function assertStoreRecoveryCredential(record, {secret, clearSecret = false}) {
    if (!record || !hasRecoveryOwners({storeId: record.id})) return;
    if (secret && !clearSecret && await matchesRecoveryCredential(record.id, storeCredentialIdentity(record), secret)) return;
    let previousSecret;
    try {previousSecret = await getSecret('store', record.id);}
    catch {throw Object.assign(new Error('Publication recovery credential cannot be read. Restore it before changing store credentials.'), {code: 'REVISION_CONFLICT', status: 409});}
    if (clearSecret || secret && secret !== previousSecret) assertRecoveryOwners({storeId: record.id});
  }

  async function clearSecret(scope, id) {
    if (scope === 'store') {
      const record = readStoreRecord(id);
      await assertStoreRecoveryCredential(record, {clearSecret: true});
      fenceStoreCredentialWrite(record);
    }
    const key = `${scope}:${id}`;
    sessionSecrets.delete(key);
    sessionGrantExpirations.delete(key);
    db.run(`DELETE FROM ${secretTable} WHERE scope = ? AND id = ?`, [scope, id]);
    await enqueuePersist();
    return true;
  }

  async function setSecret(scope, id, secret, {expiresAt, writeId} = {}) {
    assertWriteActive(writeId);
    const grant = scope === 'storefront-asset-access';
    if (expiresAt !== undefined && (!grant || !Number.isSafeInteger(expiresAt) || expiresAt < 1)) throw new Error('Invalid secret expiration');
    if (grant && expiresAt === undefined) expiresAt = Date.now() + 30 * 60 * 1000;
    if (!secret || typeof secret !== 'string') throw new Error('Secret is required');
    const key = `${scope}:${id}`;
    const storefront = scope === 'settings' && id === 'storefront';
    const remoteIdentity = storefront ? (() => {const value = JSON.parse(secret); return storefrontImportIdentity({origin: new URL(value.url).origin, token: value.secret});})() : undefined;
    if (typeof encrypt !== 'function' || typeof decrypt !== 'function') {
      return durableMutation(async () => {
        assertWriteActive(writeId);
        if (storefront) {assertRecoveryOwners({remoteIdentity}); markMutation('remoteMaps');}
        if (scope === 'store') {
          const record = readStoreRecord(id);
          await assertStoreRecoveryCredential(record, {secret});
          fenceStoreCredentialWrite(record, secret);
          db.run(`DELETE FROM ${secretTable} WHERE scope = 'store' AND id = ?`, [id]);
          await enqueuePersist();
        }
        sessionSecrets.set(key, secret);
        if (grant) {sessionGrantExpirations.set(key, expiresAt); pushExpiration({key, expiresAt}); pruneSessionGrants();}
        return { persisted: false, warning: 'Secret is available for this session only because secure storage is unavailable.' };
      });
    }
    const encrypted = await encrypt(secret);
    return durableMutation(async () => {
      assertWriteActive(writeId);
      if (storefront) {assertRecoveryOwners({remoteIdentity}); markMutation('remoteMaps');}
      if (scope === 'store') {
        const record = readStoreRecord(id);
        await assertStoreRecoveryCredential(record, {secret});
        fenceStoreCredentialWrite(record, secret);
      }
      db.run(
        `INSERT INTO ${secretTable}(scope,id,encrypted,expires_at) VALUES(?,?,?,?)
         ON CONFLICT(scope,id) DO UPDATE SET encrypted=excluded.encrypted,expires_at=excluded.expires_at`,
        [scope, id, normalizeEncrypted(encrypted), grant ? expiresAt : null]
      );
      if (grant) db.run(`DELETE FROM ${secretTable} WHERE scope = 'storefront-asset-access' AND id IN (
        SELECT id FROM ${secretTable} WHERE scope = 'storefront-asset-access' AND expires_at <= ? ORDER BY expires_at,id LIMIT 64
      )`, [Date.now()]);
      await enqueuePersist();
      return { persisted: true };
    });
  }

  function updateCredentialStatus(collection, id, expectedIdentity, patch) {
    if (!['stores', 'connections'].includes(collection)) throw new Error('Credential collection is required');
    if (Object.keys(patch).some(key => !['connected', 'error', 'capabilities', 'lastSync'].includes(key))) throw new Error('Invalid credential status field');
    const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
    statement.bind([collection, id]);
    const current = statement.step() ? JSON.parse(statement.getAsObject().data) : null;
    statement.free();
    if (!current || (collection === 'stores' ? storeCredentialIdentity(current) : current.provider) !== expectedIdentity) return Promise.resolve(null);
    // No await separates the identity check and the synchronous SQL write in upsert.
    return upsert(collection, {...current, ...patch});
  }

  async function upsertCredential(collection, record, {secret, clearSecret = false, expectedRecord}) {
    if (!['connections', 'stores'].includes(collection) || !record?.id) throw new Error('Credential record is required');
    record = clone(record);
    expectedRecord = clone(expectedRecord);
    const scope = collection === 'connections' ? 'connection' : 'store';
    const persistent = typeof encrypt === 'function' && typeof decrypt === 'function';
    const encrypted = secret && persistent ? normalizeEncrypted(await encrypt(secret)) : null;
    return durableMutation(async () => {
      const statement = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
      statement.bind([collection, record.id]);
      const current = statement.step() ? statement.getAsObject().data : null;
      statement.free();
      if (current !== (expectedRecord == null ? null : JSON.stringify(expectedRecord))) {
        throw Object.assign(new Error('Credential record changed. Reload before saving.'), {code: 'REVISION_CONFLICT'});
      }
      const saved = clone(record);
      const identityChanged = collection === 'stores' && current !== null &&
        storeCredentialIdentity(JSON.parse(current)) !== storeCredentialIdentity(saved);
      if (identityChanged) assertRecoveryOwners({storeId: saved.id});
      if (collection === 'stores' && (secret || clearSecret)) await assertStoreRecoveryCredential(saved, {secret, clearSecret});
      db.run('BEGIN TRANSACTION');
      try {
        // Read current mappings only after encryption and credential CAS have succeeded.
        if (identityChanged) deleteStoreMappings(saved.id);
        db.run(`INSERT INTO records(collection,id,data,updated_at) VALUES(?,?,?,?)
          ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
          [collection, saved.id, JSON.stringify(saved), new Date().toISOString()]);
        if (clearSecret || (secret && !persistent)) db.run(`DELETE FROM ${secretTable} WHERE scope = ? AND id = ?`, [scope, saved.id]);
        if (encrypted) db.run(`INSERT INTO ${secretTable}(scope,id,encrypted) VALUES(?,?,?)
          ON CONFLICT(scope,id) DO UPDATE SET encrypted=excluded.encrypted`, [scope, saved.id, encrypted]);
        db.run('COMMIT');
      } catch (error) {db.run('ROLLBACK'); throw error;}
      const credentialChanged = collection === 'stores' && current !== null && Boolean(secret || clearSecret);
      if (identityChanged || credentialChanged) markMutation('remoteMaps');
      if (identityChanged || credentialChanged) storeIdentityEpochs.set(saved.id, (storeIdentityEpochs.get(saved.id) || 0) + 1);
      const key = `${scope}:${saved.id}`;
      if (clearSecret || encrypted) sessionSecrets.delete(key);
      if (secret && !persistent) sessionSecrets.set(key, secret);
      await enqueuePersist();
      return {record: clone(saved), ...(secret ? {credentialStorage: persistent ? {persisted: true} : {
        persisted: false, warning: 'Secret is available for this session only because secure storage is unavailable.',
      }} : {})};
    });
  }

  async function getSecret(scope, id, expectedIdentity) {
    if (['connection', 'store'].includes(scope) && expectedIdentity !== undefined) {
      const record = db.prepare('SELECT data FROM records WHERE collection = ? AND id = ?');
      record.bind([scope === 'connection' ? 'connections' : 'stores', id]);
      const current = record.step() ? JSON.parse(record.getAsObject().data) : null;
      record.free();
      if (!current || (scope === 'connection' ? current.provider : storeCredentialIdentity(current)) !== expectedIdentity) return null;
    }
    const key = `${scope}:${id}`;
    if (sessionSecrets.has(key)) return sessionSecrets.get(key);
    if (typeof decrypt !== 'function') return null;
    const statement = db.prepare(`SELECT encrypted FROM ${secretTable} WHERE scope = ? AND id = ?`);
    statement.bind([scope, id]);
    const encrypted = statement.step() ? statement.getAsObject().encrypted : null;
    statement.free();
    if (!encrypted) return null;
    return await decrypt(restoreEncrypted(encrypted));
  }

  async function needsReconnect(scope,id) {
    if (!nativeStorage || await hasSecret(scope,id)) return false;
    if (!db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='secrets'").length) return false;
    const statement=db.prepare('SELECT 1 FROM secrets WHERE scope = ? AND id = ?');
    try { statement.bind([scope,id]); return statement.step(); } finally { statement.free(); }
  }

  async function hasSecret(scope, id) {
    if (sessionSecrets.has(`${scope}:${id}`)) return true;
    const statement = db.prepare(`SELECT 1 FROM ${secretTable} WHERE scope = ? AND id = ?`);
    statement.bind([scope, id]);
    const exists = statement.step();
    statement.free();
    return exists;
  }

  let closePromise;
  function close() {
    if (closePromise) return closePromise;
    acceptingWrites = false;
    closePromise = (async () => {
      await Promise.allSettled([...assetLifecycles.values()]);
      await waitForIdle();
      try { if (storageFailure) throw storageFailure; await persist(); }
      finally { closed = true; db.close(); }
    })();
    return closePromise;
  }

  function forStoreIdentity(storeRecord) {
    const identity = storeCredentialIdentity(storeRecord);
    const epoch = storeIdentityEpochs.get(storeRecord.id) || 0;
    function assertIdentity() {
      const statement = db.prepare("SELECT data FROM records WHERE collection = 'stores' AND id = ?");
      statement.bind([storeRecord.id]);
      const current = statement.step() ? JSON.parse(statement.getAsObject().data) : null;
      statement.free();
      if (!current || storeCredentialIdentity(current) !== identity || (storeIdentityEpochs.get(storeRecord.id) || 0) !== epoch) {
        throw Object.assign(new Error('Store identity changed during the operation. Retry with the current store.'), {status: 409});
      }
    }
    // Guards and synchronous SQL reads/writes run without yielding. Epochs also reject an A -> B -> A replacement.
    const scoped = {...storage, assertStoreIdentity: assertIdentity};
    for (const method of ['get', 'list', 'readOrderRefreshBatch', 'upsert', 'upsertRevision', 'upsertSnapshot', 'compareImportAttempt', 'fenceImportAttempt', 'commitProductMapping', 'commitProductSync', 'commitOrderRecord', 'commitOrderRefresh', 'updateCredentialStatus', 'getSecret']) {
      scoped[method] = (...args) => {
        if (!activeMutation) assertIdentity();
        return mutators.has(method)
          ? identityContext.run(assertIdentity, () => storage[method](...args))
          : committedRead(() => {assertIdentity(); return storage[method](...args);});
      };
    }
    assertIdentity();
    return scoped;
  }

  const storage = { list, readOrderRefreshBatch, listSnapshotWriteJournals, hasSnapshotReferences, get, upsert, assertProductTypeReference, updateCredentialStatus, upsertCredential, upsertRevision, upsertSnapshot, compareImportAttempt, fenceImportAttempt, commitProductMapping, commitProductSync, commitMockupMutation, commitOrderRecord, commitOrderRefresh, delete: remove, assetById, saveAsset, deleteAsset, clearSecret, cancelWrite, recoverCanceledAssets, setSecret, getSecret, hasSecret, needsReconnect, close, mutationVersion, forStoreIdentity, dataDir: root };
  const mutators = new Set(['upsert', 'upsertRevision', 'upsertSnapshot', 'compareImportAttempt', 'fenceImportAttempt', 'assertProductTypeReference', 'commitProductMapping', 'commitProductSync', 'commitMockupMutation', 'commitOrderRecord', 'commitOrderRefresh', 'delete', 'clearSecret', 'updateCredentialStatus']);
  for (const method of mutators) {
    const operation = storage[method];
    storage[method] = (...args) => {
      let submitted;
      try {submitted = clone(args);} catch (cause) {return Promise.reject(cause);}
      return durableMutation(() => operation(...submitted));
    };
  }
  for (const method of ['list', 'get', 'readOrderRefreshBatch', 'listSnapshotWriteJournals', 'hasSnapshotReferences', 'assetById', 'getSecret', 'hasSecret']) {
    const operation = storage[method];
    storage[method] = (...args) => committedRead(() => {
      if (closed) throw new Error('Storage is closed');
      return operation(...args);
    });
  }
  return storage;
}
