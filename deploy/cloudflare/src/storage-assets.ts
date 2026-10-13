const ASSET_ID_PATTERN = /^[0-9a-f-]{36}$/i;
const SNAPSHOT_WRITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ASSET_LIMIT = 25 * 1024 * 1024;

type AssetBindings = {
  DB: D1Database;
  ASSETS: R2Bucket;
};

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function error(status: number, message: string) {
  return json({ error: message }, status);
}

function concat(parts: Uint8Array[]) {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
  return output;
}

async function limitedBytes(request: Request, limit: number) {
  const declared = Number(request.headers.get('content-length') || '0');
  if (declared > limit) throw new RangeError('Request body is too large');
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new RangeError('Request body is too large');
    }
    chunks.push(value);
  }
  return concat(chunks);
}

function encodeName(name: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(name))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function handleAssetRequest(request: Request, bindings: AssetBindings, id: string) {
  if (!ASSET_ID_PATTERN.test(id)) return error(400, 'Invalid asset id');
  if (request.method === 'PUT') {
    const writeId = request.headers.get('x-pod-write-id');
    if (writeId !== null && !SNAPSHOT_WRITE_ID.test(writeId)) return error(400, 'Invalid snapshot write id');
    const existing = await bindings.DB.prepare('SELECT 1 FROM assets WHERE id = ?').bind(id).first();
    if (existing) return error(409, 'Asset already exists');

    const mimeType = request.headers.get('content-type') || '';
    const encodedName = request.headers.get('x-asset-name') || '';
    if (!IMAGE_TYPES.has(mimeType) || !/^[A-Za-z0-9_-]+$/.test(encodedName)) return error(400, 'Invalid asset metadata');
    const bytes = await limitedBytes(request, ASSET_LIMIT);
    if (!bytes.byteLength) return error(400, 'Asset is empty');
    let name: string;
    try { name = new TextDecoder().decode(Uint8Array.from(atob(encodedName.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))); }
    catch { return error(400, 'Invalid asset name'); }
    if (!name || name.length > 240 || name.includes('/') || name.includes('\\')) return error(400, 'Invalid asset name');

    const createdAt = new Date().toISOString();
    const objectKey = `assets/${id}`;
    const stored = await bindings.ASSETS.put(objectKey, bytes, {
      httpMetadata: { contentType: mimeType },
      onlyIf: { etagDoesNotMatch: '*' },
    });
    if (!stored) return error(409, 'Asset already exists');
    try {
      // R2.put may finish after rollback DELETE. Atomically fence metadata after that await,
      // then remove the late body when its owning snapshot write has been canceled.
      const values = writeId === null ? 'VALUES(?,?,?,?,?)' : 'SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM snapshot_write_cancellations WHERE write_id = ?)';
      const args = writeId === null ? [id, name, mimeType, objectKey, createdAt] : [id, name, mimeType, objectKey, createdAt, writeId];
      const inserted = await bindings.DB.prepare(`INSERT INTO assets(id,name,mime_type,object_key,created_at) ${values}`).bind(...args).run();
      if (writeId !== null && inserted.meta.changes !== 1) {
        await bindings.ASSETS.delete(objectKey);
        return error(409, 'Snapshot write was canceled');
      }
    } catch (cause) {
      await bindings.ASSETS.delete(objectKey);
      throw cause;
    }
    return json({ stored: true }, 201);
  }

  if (request.method === 'DELETE') {
    // Delete the predictable key even when PUT lost its response before metadata existed.
    const row = await bindings.DB.prepare('SELECT object_key FROM assets WHERE id = ?').bind(id).first<{ object_key: string }>();
    await bindings.ASSETS.delete(row?.object_key || `assets/${id}`);
    await bindings.DB.prepare('DELETE FROM assets WHERE id = ?').bind(id).run();
    return json({ deleted: true });
  }

  if (request.method === 'GET') {
    const row = await bindings.DB.prepare('SELECT name,mime_type,object_key,created_at FROM assets WHERE id = ?').bind(id).first<{ name: string; mime_type: string; object_key: string; created_at: string }>();
    if (!row) return error(404, 'Asset not found');
    const object = await bindings.ASSETS.get(row.object_key);
    if (!object) return error(404, 'Asset body not found');
    return new Response(object.body, { headers: {
      'content-type': row.mime_type,
      'content-length': String(object.size),
      'cache-control': 'no-store',
      'x-asset-name': encodeName(row.name),
      'x-asset-created-at': row.created_at,
    } });
  }

  return error(405, 'Method not allowed');
}
