import crypto from 'node:crypto';

function conflict(message = 'Legacy listing variants need a fresh Shopify sync before customization.') {
  return Object.assign(new Error(message), {status: 409});
}

export function normalizeShopifyVariantId(value) {
  return typeof value === 'string' ? /^(?:gid:\/\/shopify\/ProductVariant\/)?([1-9]\d*)$/.exec(value)?.[1] || null : null;
}

export function legacyVariantDefinitions(product) {
  if (!product || typeof product !== 'object' || product.color !== undefined && typeof product.color !== 'string') throw conflict('Legacy product color needs explicit repair before customization.');
  const source = product.sizes || [];
  if (!Array.isArray(source) || source.some(size => typeof size !== 'string' || !size.trim())) throw conflict('Legacy sizes need explicit repair before customization.');
  const sizes = [...new Set(source.map(size => size.trim()))];
  if (sizes.length > 2048) throw conflict('Legacy listing has too many sizes for customization.');
  return sizes.length ? sizes.map(sizeName => ({id: `legacy-size-${crypto.createHash('sha256').update(JSON.stringify(sizeName)).digest('hex')}`, sizeName, colorName: product.color || ''}))
    : [{id: 'legacy-default', sizeName: 'Default', colorName: product.color || ''}];
}

export function resolveListingVariant(product, localId) {
  return product.catalog ? Array.isArray(product.catalog.variants) ? product.catalog.variants.find(item => item && item.id === localId && item.enabled) : undefined
    : legacyVariantDefinitions(product).find(item => item.id === localId);
}

// Legacy owns one physical color; merchant-added dimensions cannot be inferred from it.
export function assertLegacyRemoteShape(product, remote, {complete = false} = {}) {
  const desired = legacyVariantDefinitions(product);
  if (!remote) throw conflict('Legacy Shopify listing no longer exists.');
  if (!Array.isArray(remote.variants?.nodes) || typeof remote.variants?.pageInfo?.hasNextPage !== 'boolean') throw Object.assign(new Error('Shopify returned an incomplete legacy variant shape.'), {status: 502});
  if (remote.variants.pageInfo.hasNextPage) throw conflict('Legacy Shopify variants require a complete remote read.');
  const options = remote.options;
  if (!Array.isArray(options) || options.some(option => !option || typeof option !== 'object' || typeof option.name !== 'string')
    || remote.variants.nodes.some(variant => !variant || typeof variant !== 'object' || typeof variant.id !== 'string' || !Array.isArray(variant.selectedOptions)
      || variant.selectedOptions.some(option => !option || typeof option !== 'object' || typeof option.name !== 'string' || typeof option.value !== 'string'))) {
    throw Object.assign(new Error('Shopify returned an incomplete legacy variant shape.'), {status: 502});
  }
  if (!Array.isArray(options) || options.length > 1 || options.some(option => !['Size', 'Title'].includes(option.name))) throw conflict('Legacy customization supports only a Size option or a single default variant.');
  if (options.length === 1 && remote.variants.nodes.some(variant => variant.selectedOptions.length !== 1 || variant.selectedOptions[0].name !== options[0].name)
    || options.length === 0 && remote.variants.nodes.some(variant => variant.selectedOptions.length > 1 || variant.selectedOptions.some(option => option.name !== 'Title'))) {
    throw Object.assign(new Error('Shopify legacy selected options contradict the declared product option.'), {status: 502});
  }
  if ((options.length === 0 || options[0].name === 'Title') && remote.variants.nodes.length !== 1) throw conflict('Legacy default listing needs exactly one Shopify variant.');
  const ids = new Set(), sizes = new Set();
  for (const variant of remote.variants.nodes) {
    if (!normalizeShopifyVariantId(variant.id) || ids.has(normalizeShopifyVariantId(variant.id)) || !Array.isArray(variant.selectedOptions)
      || variant.selectedOptions.some(option => !['Size', 'Title'].includes(option.name)) || variant.selectedOptions.length > 1) throw conflict('Legacy Shopify variants are ambiguous or contain unsupported dimensions.');
    ids.add(normalizeShopifyVariantId(variant.id));
    const size = variant.selectedOptions.find(option => option.name === 'Size')?.value;
    if (size !== undefined) {
      if (typeof size !== 'string' || !size.trim() || sizes.has(size)) throw conflict('Legacy Shopify Size variants are ambiguous.');
      sizes.add(size);
    }
  }
  if (!complete) return;
  if (desired[0].id === 'legacy-default') {
    if (remote.variants.nodes.length !== 1 || sizes.size || options.some(option => option.name !== 'Title')) throw conflict('Legacy default listing needs exactly one default Shopify variant.');
  } else if (options.length !== 1 || options[0].name !== 'Size' || remote.variants.nodes.length !== desired.length
    || sizes.size !== desired.length || desired.some(variant => !sizes.has(variant.sizeName))) throw conflict('Legacy Shopify Size variants no longer match the captured product sizes.');
}

export function captureLegacyVariantIds(product, remote) {
  assertLegacyRemoteShape(product, remote, {complete: true});
  const desired = legacyVariantDefinitions(product);
  return Object.fromEntries(desired.map(local => [local.id, local.id === 'legacy-default' ? remote.variants.nodes[0].id
    : remote.variants.nodes.find(variant => variant.selectedOptions.some(option => option.name === 'Size' && option.value === local.sizeName)).id]));
}

export function assertLegacyVariantMapping(product, mapping, remote) {
  const desired = legacyVariantDefinitions(product);
  if (!mapping?.legacyVariantIds || typeof mapping.legacyVariantIds !== 'object' || Array.isArray(mapping.legacyVariantIds)) throw conflict();
  const entries = Object.entries(mapping.legacyVariantIds);
  if (entries.length !== desired.length || entries.some(([id, gid]) => !desired.some(item => item.id === id) || !normalizeShopifyVariantId(gid))
    || new Set(entries.map(([, gid]) => normalizeShopifyVariantId(gid))).size !== entries.length) throw conflict();
  if (remote) {
    const current = captureLegacyVariantIds(product, remote);
    if (entries.some(([id, gid]) => current[id] !== gid)) throw conflict('Legacy Shopify variants changed after sync. Sync again before customization.');
  }
  return mapping.legacyVariantIds;
}

export function validListingVariantMap(product, variants) {
  if (!variants || typeof variants !== 'object' || Array.isArray(variants)) return false;
  const entries = Object.entries(variants);
  if (entries.some(([id, localId]) => normalizeShopifyVariantId(id) !== id || typeof localId !== 'string' || !resolveListingVariant(product, localId))) return false;
  if (!product.catalog) {
    const desired = legacyVariantDefinitions(product);
    return entries.length === desired.length && new Set(entries.map(([, id]) => id)).size === desired.length;
  }
  return true;
}
