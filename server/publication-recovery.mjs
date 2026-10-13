import crypto from 'node:crypto';

export function publicationNeedsRecovery(record) {
  return record?.kind === 'bridge-import-intent' && (record.state === 'pending' ||
    record.state === 'known' && Boolean(record.shopifyBinding) && record.attachmentPhase !== 'active');
}

export function storefrontImportIdentity(remote) {
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  return hash(JSON.stringify([remote.origin, hash(remote.token)]));
}
