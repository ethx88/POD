import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
const clone=value=>value == null ? value : structuredClone(value);
// Snapshot fixtures implement the same cancellation and owned-asset cleanup contract as storage.
export function createSnapshotMemoryStore({root}={}) {
  const records=new Map(),secrets=new Map(),assets=new Map(),canceledWrites=new Set(),canceledOwners=new Map();
  let recoveryOrder=0;
  function assertWriteActive(writeId) {
    if(writeId && canceledWrites.has(writeId)) throw Object.assign(new Error('Snapshot write canceled'),{status:409});
  }
  async function deleteAsset(id) {
    const asset=assets.get(id);
    if(root) await fs.rm(asset?.path || path.join(root,`${id}.png`),{force:true});
    return assets.delete(id);
  }
  return {
    async get(collection,id) {return clone(records.get(collection)?.get(id));},
    async list(collection) {return clone([...records.get(collection)?.values()||[]]);},
    async listSnapshotWriteJournals(scopeKey) {
      return clone([...records.get('customizations')?.values()||[]].filter(record =>
        ['snapshot-write','template-import-write'].includes(record.kind) && record.scopeKey === scopeKey).slice(0,17));
    },
    async hasSnapshotReferences({templateId,templateVersion,productId}) {
      return [...records.get('customizations')?.values()||[]].some(record => record.kind === 'snapshot' &&
        (record.templateId === templateId || (!record.templateId && record.template?.version === templateVersion && record.productId === productId)));
    },
    async upsert(collection,record,{writeId}={}) {
      assertWriteActive(writeId);
      if(!records.has(collection)) records.set(collection,new Map());
      records.get(collection).set(record.id,clone(record));return clone(record);
    },
    async delete(collection,id) {return Boolean(records.get(collection)?.delete(id));},
    async getSecret(scope,id) {return secrets.get(`${scope}:${id}`);},
    async setSecret(scope,id,value,{writeId}={}) {assertWriteActive(writeId);secrets.set(`${scope}:${id}`,value);},
    async clearSecret(scope,id) {return secrets.delete(`${scope}:${id}`);},
    async saveAsset({id=crypto.randomUUID(),name,dataUrl,writeId}) {
      assertWriteActive(writeId);
      const asset={id,name,dataUrl,url:`/assets/${id}`,mimeType:dataUrl.slice(5,dataUrl.indexOf(';'))};
      if(root) {
        asset.path=path.join(root,`${id}.png`);
        await fs.writeFile(asset.path,Buffer.from(dataUrl.split(',')[1],'base64'));
        if(writeId && canceledWrites.has(writeId)) {await fs.rm(asset.path,{force:true});assertWriteActive(writeId);}
      }
      assets.set(id,asset);return clone(asset);
    },
    async assetById(id) {return clone(assets.get(id));},
    assetCount() {return assets.size;},
    deleteAsset,
    async cancelWrite(writeId,{scopeKey='',assetIds=[]}={}) {
      canceledWrites.add(writeId);
      if(!canceledOwners.has(writeId)) canceledOwners.set(writeId,{scopeKey,assetIds:[...assetIds],lastChecked:0});
      return true;
    },
    async recoverCanceledAssets(scopeKey) {
      const owners=[...canceledOwners.values()].filter(owner=>owner.scopeKey===scopeKey).sort((a,b)=>a.lastChecked-b.lastChecked).slice(0,16),failures=[];
      for(const owner of owners) {
        for(const id of owner.assetIds) {try{await deleteAsset(id);}catch(cause){failures.push(cause);}}
        owner.lastChecked=++recoveryOrder;
      }
      if(failures.length) throw new AggregateError(failures,'Canceled asset recovery incomplete');
      return true;
    },
  };
}
