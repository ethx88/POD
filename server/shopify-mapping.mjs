import crypto from 'node:crypto';

export function shopifyMappingKey(storeId, productId) {
  // Keep unambiguous existing IDs stable; colon-containing pairs need a separate namespace.
  if (!storeId.includes(':') && !productId.includes(':')) return `${storeId}:${productId}`;
  return `map:v2:${crypto.createHash('sha256').update(JSON.stringify([storeId, productId])).digest('hex')}`;
}

export function shopifyMappingOwnsPair(mapping, storeId, productId) {
  const unambiguousLegacy = !storeId.includes(':') && !productId.includes(':');
  return Boolean(mapping &&
    (mapping.storeId === storeId || (unambiguousLegacy && mapping.storeId === undefined)) &&
    (mapping.productId === productId || (unambiguousLegacy && mapping.productId === undefined)));
}

export async function readShopifyMapping(storage, storeId, productId) {
  const key = shopifyMappingKey(storeId, productId);
  const mapping = await storage.get('remoteMaps', key);
  if (mapping) {
    if (!shopifyMappingOwnsPair(mapping, storeId, productId)) throw Object.assign(new Error('Shopify mapping ownership does not match this store and product.'), {status: 409});
    return mapping;
  }
  const legacyKey = `${storeId}:${productId}`;
  if (legacyKey === key) return null;
  const legacy = await storage.get('remoteMaps', legacyKey);
  // Never infer ownership from an ambiguous legacy key, including records without owner fields.
  return shopifyMappingOwnsPair(legacy, storeId, productId) ? legacy : null;
}
