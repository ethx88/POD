import crypto from 'node:crypto';
import {assertLegacyRemoteShape, captureLegacyVariantIds} from './legacy-variants.mjs';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { shopifyMappingKey, readShopifyMapping } from './shopify-mapping.mjs';
import {assertLegacyVariantMapping} from './legacy-variants.mjs';
export { shopifyMappingKey, shopifyMappingOwnsPair, readShopifyMapping } from './shopify-mapping.mjs';
import {escapeToHtml, sanitizeRichHtml} from '../shared/html.mjs';
import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, migrateCatalog, assertCatalogLabelLimits, hasCatalogSnapshot, validateStoreOverrides} from '../shared/catalog.mjs';
import {CURRENT_MOCKUP_RECIPE_REVISION, stableVisualValue, catalogVisualState, catalogMockupVariants, isCurrentApprovedMockup, mockupDrawsInk} from '../shared/mockup-readiness.mjs';

const API_VERSION = '2026-07';
const MEDIA_NORMALIZATION_VERSION = 'webp-v1';
const APPROVED_MOCKUP_STATUSES = new Set(['approved', 'ready']);
const MAX_SHOPIFY_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_SHOPIFY_IMAGE_EDGE = 2048;
const MEDIA_STATUS_BACKOFF_MS = [1000, 2000, 4000];
const REQUEST_RETRY_BACKOFF_MS = [250, 1000];
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const MAX_RETRY_AFTER_MS = 5000;
const LEGACY_HTML_DESCRIPTION = /<\/?[a-z][a-z0-9]*\b[^>]*>/i;
const syncLocks = new Map();
const clientCredentialTokens = new Map();

export function normalizeShopDomain(value) {
  if (typeof value !== 'string') throw new Error('Shop domain is required');
  const input = value.trim().toLowerCase();
  const domain = input.replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw new Error('Use a valid *.myshopify.com domain');
  return domain;
}

export function storeCredentialIdentity(record) {
  return JSON.stringify([
    normalizeShopDomain(record.domain),
    record.authMode ?? 'token',
    record.authMode === 'client_credentials' ? (record.clientId ?? '').trim() : '',
  ]);
}

async function responseValue(response) {
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : {}; } catch { value = {}; }
  return value;
}

function requestError(response, value) {
  const errors = Array.isArray(value?.errors) ? value.errors.map(error => error.message || String(error)).join('; ') : value?.errors;
  return Object.assign(new Error(value?.error_description || errors || `Shopify request failed (${response.status})`), {shopifyHttpStatus: response.status});
}

function retryAfterMs(response, fallback) {
  const value = response.headers.get('retry-after');
  if (!value) return fallback;
  const seconds = Number(value);
  const parsed = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(parsed, MAX_RETRY_AFTER_MS));
}

function requestTimeout(storage) {
  const configured = Number(storage.shopifyRequestTimeoutMs);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_REQUEST_TIMEOUT_MS;
}

async function requestWait(storage, milliseconds, signal) {
  const wait = typeof storage.shopifyRequestWait === 'function'
    ? storage.shopifyRequestWait
    : delay => new Promise(resolve => setTimeout(resolve, delay));
  if (signal?.aborted) throw signal.reason || new Error('Shopify request aborted');
  if (!signal) return await wait(milliseconds);
  await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || new Error('Shopify request aborted'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(wait(milliseconds)).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function fetchWithTimeout(url, options, storage, callerSignal, consumeResponse) {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(callerSignal.reason);
  if (callerSignal?.aborted) abortFromCaller();
  else callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, requestTimeout(storage));
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return consumeResponse ? await consumeResponse(response) : response;
  } catch (error) {
    if (timedOut && !callerSignal?.aborted) {
      throw Object.assign(new Error('Shopify request timed out'), { status: 504, cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', abortFromCaller);
  }
}

async function jsonRequest(url, options, storage, signal, { retryable = false, retryOnValue } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const { response, value } = await fetchWithTimeout(
      url,
      options,
      storage,
      signal,
      async response => ({ response, value: await responseValue(response) })
    );
    const retryHttp = response.status === 429 || response.status >= 500;
    const retryPayload = response.ok && retryOnValue?.(value) === true;
    if (retryable && attempt < REQUEST_RETRY_BACKOFF_MS.length && (retryHttp || retryPayload)) {
      await requestWait(storage, retryAfterMs(response, REQUEST_RETRY_BACKOFF_MS[attempt]), signal);
      continue;
    }
    if (!response.ok) throw requestError(response, value);
    return value;
  }
}

async function accessToken(storeRecord, storage, signal) {
  const secret = await storage.getSecret('store', storeRecord.id, storeCredentialIdentity(storeRecord));
  if (!secret) throw new Error('Store secret is missing');
  if (storeRecord.authMode !== 'client_credentials') return secret;
  if (!storeRecord.clientId) throw new Error('Client ID is required for client credentials');
  const domain = normalizeShopDomain(storeRecord.domain);
  const cacheKey = crypto.createHash('sha256')
    .update(`${storeRecord.id}\0${domain}\0${storeRecord.clientId}\0${secret}`)
    .digest('hex');
  const cached = clientCredentialTokens.get(cacheKey);
  if (cached?.expiresAt > Date.now()) return cached.token;
  const body = new URLSearchParams({
    grant_type: 'client_credentials', client_id: storeRecord.clientId.trim(), client_secret: secret
  });
  const value = await jsonRequest(`https://${domain}/admin/oauth/access_token`, {
    method: 'POST', signal, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body
  }, storage, signal, { retryable: true });
  if (!value.access_token) throw new Error('Shopify did not return an access token');
  const expiresIn = Number(value.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 60) {
    clientCredentialTokens.set(cacheKey, { token: value.access_token, expiresAt: Date.now() + (expiresIn * 1000) - 60_000 });
  }
  return value.access_token;
}

async function graphql(storeRecord, storage, query, variables = {}, signal, beforeDispatch, requestPolicy = {}) {
  const domain = normalizeShopDomain(storeRecord.domain);
  const token = await accessToken(storeRecord, storage, signal);
  storage.assertSyncCheckpoint?.();
  if (beforeDispatch) beforeDispatch();
  const retryable = requestPolicy.retryable ?? !/^\s*mutation\b/.test(query);
  const value = await jsonRequest(`https://${domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
    body: JSON.stringify({ query, variables })
  }, storage, signal, {
    retryable,
    retryOnValue: response => response.errors?.length > 0
      && response.errors.every(error => error.extensions?.code === 'THROTTLED')
  });
  if (value.errors?.length) throw new Error(value.errors.map(item => item.message).join('; '));
  return value.data;
}

function assertNoUserErrors(payload, operation) {
  const errors = payload?.userErrors || [];
  if (errors.length) {
    const message = errors.map(error => `${error.field?.join('.') || operation}: ${error.message}`).join('; ');
    throw new Error(message);
  }
  return payload;
}

function assertSafeUploadTarget(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Shopify returned an invalid staged upload URL'); }
  const allowed = ['googleapis.com', 'amazonaws.com', 'shopify.com', 'myshopify.com'];
  if (url.protocol !== 'https:' || !allowed.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) {
    throw new Error('Shopify returned an unsafe staged upload target');
  }
  return url.toString();
}

export async function shopifyStorefrontOrigins(storeRecord, storage, signal) {
  const data = await graphql(storeRecord, storage, `query PodStudioStorefrontOrigins { shop { myshopifyDomain primaryDomain { url } } }`, {}, signal);
  const canonical = data?.shop?.myshopifyDomain;
  if (typeof canonical !== 'string' || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(canonical)) throw new Error('Shopify returned an invalid canonical shop domain');
  const origins = [`https://${canonical.toLowerCase()}`, data?.shop?.primaryDomain?.url];
  for (const value of origins) {
    let parsed;
    try { parsed = new URL(value); } catch { throw new Error('Shopify returned an invalid storefront origin'); }
    if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error('Shopify returned an unsafe storefront origin');
  }
  return [...new Set(origins.map(value => new URL(value).origin))].sort();
}

export async function testShopifyStore(storeRecord, storage, signal) {
  const data = await graphql(storeRecord, storage, `query PodStudioShop { shop { id name myshopifyDomain } }`, {}, signal);
  if (!data?.shop?.id) throw new Error('Shopify returned no shop identity');
  return { name: data.shop.name, domain: data.shop.myshopifyDomain };
}

async function uploadProductMedia(storeRecord, storage, productId, asset, signal, beforeRegister) {
  const staged = await graphql(storeRecord, storage, `
    mutation PodStudioStage($input: [StagedUploadInput!]!) {
      stagedUploadsCreate(input: $input) {
        stagedTargets { url resourceUrl parameters { name value } }
        userErrors { field message }
      }
    }`, { input: [{ filename: asset.markerFilename, mimeType: asset.mimeType, httpMethod: 'POST', resource: 'IMAGE' }] }, signal);
  const stagedPayload = assertNoUserErrors(staged.stagedUploadsCreate, 'stagedUploadsCreate');
  const target = stagedPayload.stagedTargets?.[0];
  if (!target?.url || !target?.resourceUrl) throw new Error('Shopify returned no staged upload target');
  const uploadUrl = assertSafeUploadTarget(target.url);
  const form = new FormData();
  for (const parameter of target.parameters || []) form.append(parameter.name, parameter.value);
  form.append('file', new Blob([asset.bytes], { type: asset.mimeType }), asset.markerFilename);
  const upload = await fetchWithTimeout(uploadUrl, { method: 'POST', body: form, redirect: 'error' }, storage, signal);
  if (!upload.ok) throw new Error(`Shopify media upload failed (${upload.status})`);
  await beforeRegister?.();
  const mediaData = await graphql(storeRecord, storage, `
    mutation PodStudioMedia($productId: ID!, $media: [CreateMediaInput!]!) {
      productCreateMedia(productId: $productId, media: $media) {
        media { id status }
        mediaUserErrors { field message }
      }
    }`, { productId, media: [{ mediaContentType: 'IMAGE', originalSource: target.resourceUrl, alt: asset.name }] }, signal);
  const errors = mediaData.productCreateMedia?.mediaUserErrors || [];
  if (errors.length) throw new Error(errors.map(error => `${error.field?.join('.') || 'media'}: ${error.message}`).join('; '));
  return mediaData.productCreateMedia?.media?.[0] || null;
}

function mediaFilename(value) {
  if (typeof value !== 'string') return null;
  try { return decodeURIComponent(new URL(value).pathname.split('/').pop() || ''); } catch { return null; }
}

async function productMediaState(storeRecord, storage, productId, signal) {
  let after = null;
  const mediaNodes = [];
  const seenCursors = new Set();
  while (true) {
    const data = await graphql(storeRecord, storage, `
      query PodStudioProductMedia($id: ID!, $after: String) {
        product: node(id: $id) {
          ... on Product {
            media(first: 100, after: $after) {
              nodes {
                id status
                ... on MediaImage { image { url } originalSource { url } }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      }`, { id: productId, after }, signal);
    if (!data.product) throw new Error('The mapped Shopify product no longer exists');
    if (!Array.isArray(data.product.media?.nodes) || typeof data.product.media.pageInfo?.hasNextPage !== 'boolean'
      || data.product.media.nodes.some(media => !media || typeof media.id !== 'string' || !/^gid:\/\/shopify\/[^/]+\/[^/]+$/.test(media.id) || typeof media.status !== 'string' || !media.status)) {
      throw new Error('Shopify returned no verifiable product media state');
    }
    mediaNodes.push(...data.product.media.nodes);
    const pageInfo = data.product.media?.pageInfo || {};
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
    if (!after || seenCursors.has(after)) throw new Error('Shopify returned an invalid product media cursor');
    seenCursors.add(after);
  }
  return mediaNodes;
}

function matchingProductMedia(mediaNodes, filename) {
  const matches = mediaNodes.filter(media => [media.originalSource?.url, media.image?.url].map(mediaFilename).includes(filename));
  return matches.find(media => media.status === 'READY') || matches.find(media => media.status !== 'FAILED') || matches[0] || null;
}

async function findProductMediaByFilename(storeRecord, storage, productId, filename, signal) {
  return matchingProductMedia(await productMediaState(storeRecord, storage, productId, signal), filename);
}

async function remoteMediaStatus(storeRecord, storage, mediaId, signal) {
  const data = await graphql(storeRecord, storage, `
    query PodStudioMediaStatus($id: ID!) {
      node(id: $id) { ... on MediaImage { id status } }
    }`, { id: mediaId }, signal);
  return data.node?.status || null;
}

async function waitForMediaStatus(storeRecord, storage, mediaId, initialStatus, signal) {
  let status = initialStatus;
  const wait = typeof storage.shopifyMediaStatusWait === 'function'
    ? storage.shopifyMediaStatusWait
    : ms => new Promise(resolve => setTimeout(resolve, ms));
  if (status === 'READY' || status === 'FAILED') return status;
  for (let attempt = 0; attempt <= MEDIA_STATUS_BACKOFF_MS.length; attempt += 1) {
    if (attempt > 0) await wait(MEDIA_STATUS_BACKOFF_MS[attempt - 1]);
    status = await remoteMediaStatus(storeRecord, storage, mediaId, signal);
    if (status === 'READY' || status === 'FAILED') return status;
  }
  return status || 'PROCESSING';
}

function stableHandle(productId) {
  const normalized = String(productId).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 160);
  const identity = crypto.createHash('sha256').update(String(productId)).digest('hex');
  return `pod-studio-${normalized || 'product'}-${identity}`;
}

function assertPendingCreateOwner(mapping, product, {allowChangedProduct = false} = {}) {
  const attempt = mapping.createAttempt;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(product)).digest('hex');
  if (attempt?.version !== 1 || typeof attempt.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attempt.id)
    || typeof attempt.productFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(attempt.productFingerprint)
    || (!allowChangedProduct && attempt.productFingerprint !== fingerprint) || mapping.handle !== stableHandle(`${product.id}:${attempt.id}`)) {
    throw Object.assign(new Error('Pending Shopify creation needs explicit ownership review before retrying.'), {status: 409});
  }
}

function normalizedSizes(product) {
  const sizes = product.sizes || [];
  if (!Array.isArray(sizes)) {
    throw Object.assign(new Error('Size legacy không hợp lệ. Hãy sửa thành danh sách tên size trước khi đồng bộ hoặc reconcile.'), {status: 400});
  }
  const normalized = new Set();
  for (const value of sizes) {
    if (typeof value !== 'string' || !value.trim()) {
      throw Object.assign(new Error('Size legacy không hợp lệ. Hãy sửa thành danh sách tên size trước khi đồng bộ hoặc reconcile.'), {status: 400});
    }
    normalized.add(value.trim());
    if (normalized.size > 2048) {
      throw Object.assign(new Error('Sản phẩm legacy hỗ trợ tối đa 2048 size riêng biệt. Hãy sửa danh sách size trước khi đồng bộ hoặc reconcile.'), {status: 400});
    }
  }
  return [...normalized];
}

export function validateProductTags(tags) {
  if (tags === undefined) return;
  if (!Array.isArray(tags) || tags.length > 100) throw Object.assign(new Error('Invalid product tags'), {status: 400});
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.trim() || tag.length > 240) throw Object.assign(new Error('Invalid product tag'), {status: 400});
  }
}

export function validateProductDescription(product) {
  for (const field of ['description', 'descriptionHtml']) {
    const value = product[field];
    if (value != null && (typeof value !== 'string' || value.length > 50000)) {
      throw Object.assign(new Error(`Invalid product ${field}`), {status: 400});
    }
  }
}

export function validateShopifyProductCatalog(product) {
  if (product.catalog && !hasCatalogSnapshot(product)) throw preflightError('Catalog snapshot needs explicit repair before Shopify sync.');
}

function catalogPreflight(product, storeId) {
  validateShopifyProductCatalog(product);
  if (!product.catalog) return null;
  const source = product.catalog;
  const snapshot = source.typeSnapshot;
  const currency = String(snapshot?.currency || '').trim().toUpperCase();
  if (!currency) throw preflightError('Catalog product currency is required before Shopify sync.');
  const sizeLabel = String(snapshot?.sizeLabel || '').trim();
  if (!sizeLabel || sizeLabel.toLowerCase() === 'color') {
    throw preflightError('Catalog size option label must be present and different from Color.');
  }
  try { assertCatalogLabelLimits(snapshot); } catch (error) {
    if (error.status !== 400) throw error;
    throw preflightError(error.message);
  }
  const colors = new Map((snapshot.colors || []).map(color => [color.id, color]));
  const sizes = new Map((snapshot.sizes || []).map(size => [size.id, size]));
  const combinations = new Map((snapshot.combinations || []).map(item => [`${item.colorId}\0${item.sizeId}`, item]));
  const enabled = [];
  const ids = new Set();
  const optionPairs = new Set();
  for (const variant of source.variants || []) {
    if (!variant?.enabled) continue;
    const id = String(variant.id || '').trim();
    const color = colors.get(variant.colorId);
    const size = sizes.get(variant.sizeId);
    const combination = combinations.get(`${variant.colorId}\0${variant.sizeId}`);
    if (!id || !color || !size || !combination?.enabled) {
      throw preflightError(`Catalog variant ${id || '(missing id)'} is enabled but is not an enabled color and size combination in its type snapshot.`);
    }
    const colorName = String(variant.colorName || color.name || '').trim();
    const sizeName = String(variant.sizeName || size.name || '').trim();
    if (colorName.length > 255 || sizeName.length > 255) throw preflightError('Catalog variant option names must be at most 255 characters before Shopify sync.');
    const sku = String(variant.sku || '').trim();
    if (String(variant.sku || '').length > 255) throw preflightError(`Catalog variant ${id} SKU must be at most 255 characters before Shopify sync.`);
    const price = Number(variant.price);
    const cost = variant.cost == null ? null : Number(variant.cost);
    if (!colorName || !sizeName || !sku || !Number.isFinite(price) || price < 0
      || (cost !== null && (!Number.isFinite(cost) || cost < 0))) {
      throw preflightError(`Catalog variant ${id} needs valid option names, SKU, price and cost before Shopify sync.`);
    }
    const optionPair = `${colorName}\0${sizeName}`;
    if (ids.has(id) || optionPairs.has(optionPair)) {
      throw preflightError(`Catalog variant ${id} duplicates a local ID or Color and ${sizeLabel} combination.`);
    }
    ids.add(id);
    optionPairs.add(optionPair);
    enabled.push({id, colorId: variant.colorId, sizeId: variant.sizeId, colorName, sizeName, sku, price, cost});
  }
  if (!enabled.length) throw preflightError('Catalog product needs at least one enabled variant before Shopify sync.');
  if (enabled.length > 2048) throw preflightError('Catalog product exceeds Shopify\'s 2048 variant limit. Disable combinations before syncing.');
  const override = product.storeOverrides?.[storeId];
  let syncCurrency = currency;
  let variants = enabled;
  if (override) {
    syncCurrency = String(override.currency || '').trim().toUpperCase();
    if (!syncCurrency) throw preflightError(`Store override ${storeId} needs an explicit currency.`);
    const prices = override.prices && typeof override.prices === 'object' ? override.prices : {};
    const foreignCurrency = syncCurrency !== currency;
    if (foreignCurrency) {
      const missing = enabled.filter(variant => !Object.hasOwn(prices, variant.id)).map(variant => variant.id);
      if (missing.length) {
        throw preflightError(`Store override ${storeId} uses ${syncCurrency} instead of ${currency} and needs explicit prices for every enabled variant. Missing: ${missing.join(', ')}.`);
      }
    }
    variants = enabled.map(variant => {
      if (!Object.hasOwn(prices, variant.id)) return variant;
      const price = Number(prices[variant.id]);
      if (!Number.isFinite(price) || Number(price.toFixed(2)) <= 0) throw preflightError(`Store override ${storeId} needs a positive sale price for variant ${variant.id}.`);
      return {...variant, price, ...(foreignCurrency ? {cost: null} : {})};
    });
  }
  for (const variant of variants) {
    if (Number(variant.price.toFixed(2)) <= 0) throw preflightError(`Catalog variant ${variant.id} needs a positive effective sale price before Shopify sync.`);
  }
  return {
    currency: syncCurrency,
    sourceCurrency: currency,
    title: override?.title ?? product.title,
    descriptionHtml: resolveDescriptionHtml(override, product),
    optionNames: ['Color', sizeLabel],
    sizeLabel,
    variants,
    colorValues: [...new Set(variants.map(variant => variant.colorName))],
    sizeValues: [...new Set(variants.map(variant => variant.sizeName))]
  };
}

// Never trusts the client: the whitelist runs again here before descriptionHtml reaches Shopify.
// Legacy records kept markup in the plain description field, so those keep flowing through as HTML.
function resolveDescriptionHtml(override, product) {
  const source = override && (override.descriptionHtml != null || override.description != null) ? override : product;
  validateProductDescription(source);
  if (source.descriptionHtml) return sanitizeRichHtml(source.descriptionHtml);
  const text = source.description ?? '';
  return sanitizeRichHtml(LEGACY_HTML_DESCRIPTION.test(text) ? text : escapeToHtml(text));
}

function storeContent(product, storeId) {
  const override = product.storeOverrides?.[storeId];
  if (!product.catalog && override !== undefined) {
    try { validateStoreOverrides({...product, storeOverrides: {[storeId]: override}}); }
    catch (error) { throw preflightError(error.message); }
  }
  return {title: override?.title ?? product.title, descriptionHtml: resolveDescriptionHtml(override, product)};
}

async function assertCatalogStoreCurrency(storeRecord, storage, catalog, signal) {
  if (!catalog) return;
  const data = await graphql(storeRecord, storage, `
    query PodStudioShopCurrency { shop { currencyCode } }
  `, {}, signal);
  const storeCurrency = String(data.shop?.currencyCode || '').trim().toUpperCase();
  if (!storeCurrency) throw new Error('Shopify returned no store currency');
  if (storeCurrency !== catalog.currency) {
    throw preflightError(`Catalog currency ${catalog.currency} does not match Shopify store currency ${storeCurrency}. Set store-specific prices before syncing.`);
  }
}

function assertCatalogRemoteShape(remoteProduct, catalog) {
  if (!catalog) return;
  const remoteNames = (remoteProduct.options || []).map(option => String(option.name || ''));
  if (remoteNames.length !== catalog.optionNames.length
    || remoteNames.some((name, index) => name !== catalog.optionNames[index])) {
    throw Object.assign(new Error(
      `The mapped Shopify product has an unsafe option shape (${remoteNames.join(', ') || 'none'}). Expected Color, ${catalog.sizeLabel}. Review and migrate the remote options before retrying.`
    ), {status: 409});
  }
}

function unmappedCatalogRemoteVariants(mapping, remoteProduct, catalog, recoverOptionPairs = true) {
  if (!catalog) return [];
  const remoteVariants = remoteProduct.variants?.nodes || [];
  const enabledIds = new Set(catalog.variants.map(variant => variant.id));
  const used = new Set(Object.entries(mapping.catalogVariantIds || {})
    .filter(([localId]) => enabledIds.has(localId)).map(([, remoteId]) => remoteId));
  // Recover only a unique option-pair match for a local variant that has no live mapping.
  for (const local of recoverOptionPairs ? catalog.variants : []) {
    const mappedId = mapping.catalogVariantIds?.[local.id];
    if (remoteVariants.some(remote => remote.id === mappedId)) continue;
    const candidates = remoteVariants.filter(remote => !used.has(remote.id)
      && remoteVariantOption(remote, 'Color') === local.colorName
      && remoteVariantOption(remote, catalog.sizeLabel) === local.sizeName);
    if (candidates.length === 1) used.add(candidates[0].id);
  }
  return remoteVariants.filter(remote => !used.has(remote.id)).map(remote => remote.id);
}

function uncoveredVariantMessage(ids) {
  return `Shopify variants have no enabled local catalog mapping: ${ids.join(', ')}. Review the remote variants and local catalog before syncing or attaching a customizer.`;
}

async function preflightCatalogVariantMapping(storage, mapId, mapping, remoteProduct, catalog) {
  if (!catalog) return mapping;
  const remoteIds = new Set((remoteProduct.variants?.nodes || []).map(variant => variant.id));
  const enabledIds = new Set(catalog.variants.map(variant => variant.id));
  const blocked = Object.entries(mapping.catalogVariantIds || {})
    .filter(([localId, remoteId]) => !enabledIds.has(localId) && remoteIds.has(remoteId));
  if (blocked.length) {
    const details = blocked.map(([localId, remoteId]) => `${localId} -> ${remoteId}`).join(', ');
    throw Object.assign(new Error(
      `Variant local đã tắt hoặc không còn trong catalog nhưng Shopify variant được map vẫn tồn tại: ${details}. Hãy review và chủ động xóa variant trên Shopify rồi reconcile, hoặc bật lại variant local trước khi đồng bộ.`
    ), {status: 409});
  }
  const uncovered = unmappedCatalogRemoteVariants(mapping, remoteProduct, catalog);
  if (uncovered.length) {
    await storage.upsert('remoteMaps', {...mapping, unmappedRemoteVariantIds: uncovered, needsReconcile: true, lastError: uncoveredVariantMessage(uncovered), updatedAt: new Date().toISOString()});
    throw Object.assign(new Error(uncoveredVariantMessage(uncovered)), {status: 409});
  }
  mapping = {...mapping, unmappedRemoteVariantIds: []};
  const catalogVariantIds = Object.fromEntries(Object.entries(mapping.catalogVariantIds || {})
    .filter(([, remoteId]) => remoteIds.has(remoteId)));
  if (Object.keys(catalogVariantIds).length === Object.keys(mapping.catalogVariantIds || {}).length) return mapping;
  const catalogMediaAssignments = Object.fromEntries(Object.entries(mapping.catalogMediaAssignments || {}).flatMap(([key, assignment]) => {
    const variantIds = (assignment?.variantIds || []).filter(remoteId => remoteIds.has(remoteId));
    return variantIds.length ? [[key, {...assignment, variantIds}]] : [];
  }));
  const cleaned = {...mapping, catalogVariantIds, catalogMediaAssignments, updatedAt: new Date().toISOString()};
  await storage.upsert('remoteMaps', cleaned);
  return cleaned;
}

function chunks(values, size = 250) {
  const result = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

function remoteVariantOption(variant, name) {
  return variant.selectedOptions?.find(option => option.name === name)?.value;
}

function catalogVariantInput(variant, remoteVariant, catalog) {
  return {
    ...(remoteVariant ? {id: remoteVariant.id} : {}),
    price: variant.price.toFixed(2),
    ...(remoteVariant?.inventoryPolicy ? {inventoryPolicy: remoteVariant.inventoryPolicy} : {}),
    optionValues: [
      {optionName: 'Color', name: variant.colorName},
      {optionName: catalog.sizeLabel, name: variant.sizeName}
    ],
    inventoryItem: {
      sku: variant.sku,
      ...(variant.cost === null ? {} : {cost: variant.cost.toFixed(2)})
    }
  };
}

async function addCatalogOptionValues(storeRecord, storage, remoteProduct, catalog, signal) {
  for (const [index, desiredValues] of [catalog.colorValues, catalog.sizeValues].entries()) {
    const option = remoteProduct.options[index];
    const known = new Set((option.optionValues || []).map(value => value.name));
    const valuesToAdd = desiredValues.filter(value => !known.has(value)).map(name => ({name}));
    for (const batch of chunks(valuesToAdd)) {
      const data = await graphql(storeRecord, storage, `
      mutation PodStudioCatalogOptionValues($productId: ID!, $option: OptionUpdateInput!, $valuesToAdd: [OptionValueCreateInput!]) {
        productOptionUpdate(
          productId: $productId
          option: $option
          optionValuesToAdd: $valuesToAdd
          variantStrategy: LEAVE_AS_IS
        ) { userErrors { field message } }
      }`, {productId: remoteProduct.id, option: {id: option.id}, valuesToAdd: batch}, signal);
      assertNoUserErrors(data.productOptionUpdate, 'productOptionUpdate');
    }
  }
}

async function syncCatalogVariants(storeRecord, storage, remoteProduct, catalog, mapping, signal) {
  assertCatalogRemoteShape(remoteProduct, catalog);
  await addCatalogOptionValues(storeRecord, storage, remoteProduct, catalog, signal);
  const existing = remoteProduct.variants?.nodes || [];
  const byId = new Map(existing.map(variant => [variant.id, variant]));
  const usedRemoteIds = new Set();
  const catalogVariantIds = {...(mapping?.catalogVariantIds || {})};
  const updates = [];
  const creates = [];
  for (const variant of catalog.variants) {
    const mappedId = catalogVariantIds[variant.id];
    let remoteVariant = mappedId ? byId.get(mappedId) : null;
    if (mappedId && !remoteVariant) {
      throw Object.assign(new Error(`The mapped Shopify variant for local variant ${variant.id} no longer exists. Review the remote mapping before retrying.`), {status: 409});
    }
    if (!remoteVariant) {
      remoteVariant = existing.find(candidate => !usedRemoteIds.has(candidate.id)
        && remoteVariantOption(candidate, 'Color') === variant.colorName
        && remoteVariantOption(candidate, catalog.sizeLabel) === variant.sizeName);
      if (remoteVariant) catalogVariantIds[variant.id] = remoteVariant.id;
    }
    if (remoteVariant) {
      usedRemoteIds.add(remoteVariant.id);
      updates.push(catalogVariantInput(variant, remoteVariant, catalog));
    } else {
      creates.push({variant, input: catalogVariantInput(variant, null, catalog)});
    }
  }
  for (const batch of chunks(updates)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioCatalogVariantUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) {
          productVariants { id }
          userErrors { field message }
        }
      }`, {productId: remoteProduct.id, variants: batch}, signal);
    assertNoUserErrors(data.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
  }
  for (const batch of chunks(creates)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioCatalogVariantCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkCreate(productId: $productId, variants: $variants) {
          productVariants { id selectedOptions { name value } }
          userErrors { field message }
        }
      }`, {productId: remoteProduct.id, variants: batch.map(item => item.input)}, signal);
    const payload = assertNoUserErrors(data.productVariantsBulkCreate, 'productVariantsBulkCreate');
    const unmatched = new Set(batch.map(item => item.variant.id));
    for (const created of payload.productVariants || []) {
      const local = batch.find(item => unmatched.has(item.variant.id)
        && remoteVariantOption(created, 'Color') === item.variant.colorName
        && remoteVariantOption(created, catalog.sizeLabel) === item.variant.sizeName)?.variant;
      if (local && created?.id) {
        catalogVariantIds[local.id] = created.id;
        unmatched.delete(local.id);
      }
    }
    if (unmatched.size) {
      throw Object.assign(new Error(`Shopify did not return created variant identities for: ${[...unmatched].join(', ')}`), {status: 409});
    }
  }
  return catalogVariantIds;
}

function compareCanonical(left, right) {
  const leftJson = JSON.stringify(left);
  const rightJson = JSON.stringify(right);
  return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0;
}

function remoteProductFingerprint(product, catalog = false) {
  const options = (product.options || []).map(option => ({
    name: String(option.name || ''),
    values: (option.optionValues || []).map(value => String(value.name || '')).sort()
  })).sort(compareCanonical);
  const variants = (product.variants?.nodes || []).map(variant => ({
    price: String(variant.price ?? ''),
    selectedOptions: (variant.selectedOptions || []).map(option => ({
      name: String(option.name || ''),
      value: String(option.value || '')
    })).sort(compareCanonical),
    ...(catalog ? {
      sku: String(variant.inventoryItem?.sku || ''),
      unitCost: variant.inventoryItem?.unitCost == null ? null : {
        amount: String(variant.inventoryItem.unitCost.amount ?? ''),
        currencyCode: String(variant.inventoryItem.unitCost.currencyCode || '')
      }
    } : {})
  })).sort(compareCanonical);
  const canonical = JSON.stringify({
    title: String(product.title || ''),
    descriptionHtml: String(product.descriptionHtml || ''),
    tags: (product.tags || []).map(String).sort(),
    status: String(product.status || ''),
    handle: String(product.handle || ''),
    options,
    variants
  });
  return `owned-v${catalog ? 2 : 1}:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

async function remoteProductState(storeRecord, storage, identifier, signal, {paginateVariants = false, requireValidLookup = false} = {}) {
  let variantsAfter = null;
  let product = null;
  const variants = [];
  const seenCursors = new Set();
  while (true) {
    const data = await graphql(storeRecord, storage, `
      query PodStudioRemoteProduct($identifier: ProductIdentifierInput!, $variantsAfter: String) {
        product: productByIdentifier(identifier: $identifier) {
          id title descriptionHtml tags status handle updatedAt
          options { id name optionValues { id name } }
          variants(first: ${paginateVariants ? 250 : 100}, after: $variantsAfter) {
            nodes {
              id price inventoryPolicy selectedOptions { name value }
              inventoryItem { sku unitCost { amount currencyCode } }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`, {identifier, variantsAfter}, signal);
    if (requireValidLookup && (!Object.hasOwn(data, 'product') || (data.product !== null && (typeof data.product !== 'object' || !Array.isArray(data.product.variants?.nodes) || typeof data.product.variants?.pageInfo?.hasNextPage !== 'boolean')))) throw Object.assign(new Error('Shopify pending handle lookup returned an incomplete response.'), {status: 502});
    if (!data.product) return null;
    if (!paginateVariants && !product && !data.product.variants?.pageInfo?.hasNextPage) return data.product;
    if (!product) product = data.product;
    variants.push(...(data.product.variants?.nodes || []));
    const pageInfo = data.product.variants?.pageInfo || {};
    if (!pageInfo.hasNextPage) break;
    variantsAfter = pageInfo.endCursor;
    if (typeof variantsAfter !== 'string' || !variantsAfter || seenCursors.has(variantsAfter)) {
      throw new Error('Shopify returned an invalid product variant cursor');
    }
    seenCursors.add(variantsAfter);
  }
  return {...product, variants: {...product.variants, nodes: variants, pageInfo: {hasNextPage: false, endCursor: variantsAfter}}};
}

async function syncVariants(storeRecord, storage, remoteProduct, product, signal) {
  if (remoteProduct.variants?.pageInfo?.hasNextPage) throw new Error('Products with more than 100 variants are not supported');
  const sizes = normalizedSizes(product);
  const price = Number(product.price).toFixed(2);
  let existing = remoteProduct.variants?.nodes || [];
  if (!sizes.length) {
    if (!existing[0]) throw new Error('Shopify product has no variant to price');
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantPrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variants: [{
        id: existing[0].id,
        price,
        inventoryPolicy: existing[0].inventoryPolicy
      }] }, signal);
    assertNoUserErrors(data.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
    const staleIds = existing.slice(1).map(variant => variant.id);
    for (const batch of chunks(staleIds)) {
      const removed = await graphql(storeRecord, storage, `
        mutation PodStudioVariantDelete($productId: ID!, $variantIds: [ID!]!) {
          productVariantsBulkDelete(productId: $productId, variantsIds: $variantIds) { userErrors { field message } }
        }`, { productId: remoteProduct.id, variantIds: batch }, signal);
      assertNoUserErrors(removed.productVariantsBulkDelete, 'productVariantsBulkDelete');
    }
    const sizeOption = remoteProduct.options?.find(option => option.name === 'Size');
    if (sizeOption) {
      const removedOption = await graphql(storeRecord, storage, `
        mutation PodStudioOptionDelete($productId: ID!, $options: [ID!]!) {
          productOptionsDelete(productId: $productId, options: $options, strategy: POSITION) { userErrors { field message } }
        }`, { productId: remoteProduct.id, options: [sizeOption.id] }, signal);
      assertNoUserErrors(removedOption.productOptionsDelete, 'productOptionsDelete');
    }
    return;
  }
  let sizeOption = remoteProduct.options?.find(option => option.name === 'Size');
  if (!sizeOption) {
    const created = await graphql(storeRecord, storage, `
      mutation PodStudioOptionCreate($productId: ID!, $options: [OptionCreateInput!]!) {
        productOptionsCreate(productId: $productId, options: $options, variantStrategy: LEAVE_AS_IS) {
          userErrors { field message }
        }
      }`, { productId: remoteProduct.id, options: [{ name: 'Size', values: sizes.slice(0, 250).map(name => ({ name })) }] }, signal);
    assertNoUserErrors(created.productOptionsCreate, 'productOptionsCreate');
    remoteProduct = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal, {paginateVariants: sizes.length > 100});
    if (!remoteProduct) throw new Error('Shopify product disappeared while creating its Size option');
    existing = remoteProduct.variants?.nodes || [];
    sizeOption = remoteProduct.options?.find(option => option.name === 'Size');
    if (!sizeOption) throw new Error('Shopify did not create the Size option');
  }
  {
    const knownValues = new Set((sizeOption.optionValues || []).map(value => value.name));
    const valuesToAdd = sizes.filter(size => !knownValues.has(size)).map(name => ({ name }));
    for (const batch of chunks(valuesToAdd)) {
      const updated = await graphql(storeRecord, storage, `
        mutation PodStudioOptionValues($productId: ID!, $option: OptionUpdateInput!, $valuesToAdd: [OptionValueCreateInput!]) {
          productOptionUpdate(
            productId: $productId
            option: $option
            optionValuesToAdd: $valuesToAdd
            variantStrategy: LEAVE_AS_IS
          ) { userErrors { field message } }
        }`, { productId: remoteProduct.id, option: { id: sizeOption.id }, valuesToAdd: batch }, signal);
      assertNoUserErrors(updated.productOptionUpdate, 'productOptionUpdate');
    }
    if (valuesToAdd.length) {
      remoteProduct = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal, {paginateVariants: sizes.length > 100});
      if (!remoteProduct) throw new Error('Shopify product disappeared while updating its Size values');
      existing = remoteProduct.variants?.nodes || [];
      sizeOption = remoteProduct.options?.find(option => option.name === 'Size');
    }
  }
  const bySize = new Map(existing.map(variant => [variant.selectedOptions?.find(option => option.name === 'Size')?.value, variant]));
  const updates = sizes.filter(size => bySize.has(size)).map(size => ({
    id: bySize.get(size).id,
    price,
    inventoryPolicy: bySize.get(size).inventoryPolicy
  }));
  for (const batch of chunks(updates)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantPrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variants: batch }, signal);
    assertNoUserErrors(data.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
  }
  const creates = sizes.filter(size => !bySize.has(size)).map(size => ({ price, optionValues: [{ optionName: 'Size', name: size }] }));
  for (const batch of chunks(creates)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkCreate(productId: $productId, variants: $variants) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variants: batch }, signal);
    assertNoUserErrors(data.productVariantsBulkCreate, 'productVariantsBulkCreate');
  }
  const desired = new Set(sizes);
  const staleIds = existing.filter(variant => {
    const currentSize = variant.selectedOptions?.find(option => option.name === 'Size')?.value;
    return !desired.has(currentSize);
  }).map(variant => variant.id);
  for (const batch of chunks(staleIds)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantDelete($productId: ID!, $variantIds: [ID!]!) {
        productVariantsBulkDelete(productId: $productId, variantsIds: $variantIds) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variantIds: batch }, signal);
    assertNoUserErrors(data.productVariantsBulkDelete, 'productVariantsBulkDelete');
  }
  const staleValueIds = (sizeOption?.optionValues || [])
    .filter(value => value.id && !desired.has(value.name))
    .map(value => value.id);
  for (const batch of chunks(staleValueIds)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioOptionValueDelete($productId: ID!, $option: OptionUpdateInput!, $valueIdsToDelete: [ID!]) {
        productOptionUpdate(
          productId: $productId
          option: $option
          optionValuesToDelete: $valueIdsToDelete
          variantStrategy: LEAVE_AS_IS
        ) { userErrors { field message } }
      }`, { productId: remoteProduct.id, option: { id: sizeOption.id }, valueIdsToDelete: batch }, signal);
    assertNoUserErrors(data.productOptionUpdate, 'productOptionUpdate');
  }
}

function assetIdFromUrl(value) {
  if (typeof value !== 'string') return null;
  return /^\/assets\/([0-9a-f-]+)$/i.exec(value)?.[1] || null;
}

function normalizedMediaKey(assetId) {
  return `${MEDIA_NORMALIZATION_VERSION}:${assetId}`;
}

async function migratedLifestyleMockupVariants(mockup, product, storage, {allowSuperseded = false} = {}) {
  if (mockup.templateRecipe || mockup.lifestyleRecipe || !mockup.recipe?.productSnapshot || product.catalog?.typeSnapshot?.legacyProductId !== product.id) return null;
  const backup = await storage.get('catalogBackups', 'catalog-v1');
  const original = backup?.products?.find(item => item.id === product.id && !item.catalog);
  const saved = backup?.mockups?.find(item => item.id === mockup.id && item.productId === product.id);
  const snapshot = mockup.recipe.productSnapshot;
  const same = (left, right) => JSON.stringify(stableVisualValue(left)) === JSON.stringify(stableVisualValue(right));
  if (!original || !saved || saved.imageUrl !== mockup.imageUrl || !same(saved.recipe, mockup.recipe)
    || !same({artworkUrl: snapshot.artworkUrl, placement: snapshot.placement, exportWidth: snapshot.exportWidth, exportHeight: snapshot.exportHeight},
      {artworkUrl: original.artworkUrl, placement: original.placement, exportWidth: original.exportWidth ?? 1800, exportHeight: original.exportHeight ?? 2400})) {
    throw preflightError(`Mockup ${mockup.id} is missing verified legacy lifestyle evidence. Render and approve a current mockup before Shopify sync.`);
  }
  // Rebuild the original migration in disposable memory; never rewrite the approved image or saved records.
  const records = new Map([['products', [structuredClone(original)]]]);
  await migrateCatalog({
    async list(collection) { return records.get(collection) || []; },
    async get(collection, id) { return (records.get(collection) || []).find(item => item.id === id) || null; },
    async upsert(collection, item) {
      const rows = records.get(collection) || [];
      records.set(collection, [...rows.filter(row => row.id !== item.id), item]);
    },
  });
  const baseline = records.get('products')[0];
  const colorId = baseline.catalog.selectedColorId;
  const view = 'front';
  const visualKey = JSON.stringify(catalogVisualState(baseline, CURRENT_MOCKUP_RECIPE_REVISION, view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION));
  const enabledColors = new Set(product.catalog.variants.filter(variant => variant.enabled).map(variant => variant.colorId));
  const variantIds = enabledColors.size === 1 ? product.catalog.variants.filter(variant => {
    if (!variant.enabled || variant.colorId !== colorId) return false;
    const candidate = {...product, catalog: {...product.catalog, selectedColorId: colorId, selectedSizeId: variant.sizeId}};
    return visualKey === JSON.stringify(catalogVisualState(candidate, CURRENT_MOCKUP_RECIPE_REVISION, view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION));
  }).map(variant => variant.id) : [];
  if (!variantIds.length && !allowSuperseded) throw preflightError(`Mockup ${mockup.id} was approved for an older visual layout or no matching enabled size. Render and approve a current mockup before Shopify sync.`);
  return {colorId, variantIds, visualKey};
}

async function currentMockupVariantEvidence(mockup, product, storage) {
  const migrated = await migratedLifestyleMockupVariants(mockup, product, storage, {allowSuperseded: true});
  if (migrated) return migrated.variantIds.length ? migrated : {...migrated, supersededError: preflightError(`Mockup ${mockup.id} was approved for an older visual layout or no matching enabled size. Render and approve a current mockup before Shopify sync.`)};
  const recipe = mockup.lifestyleRecipe || mockup.templateRecipe;
  const snapshot = recipe?.product;
  const validNativeRecipe = mockup.lifestyleRecipe || (recipe && [1, 2].includes(recipe.version)
    && ['front', 'back'].includes(recipe.view)
    && (recipe.version !== 2 || ['native-alpha-v3', 'native-alpha-v4'].includes(recipe.templateRevision)));
  if (!validNativeRecipe) throw preflightError(`Mockup ${mockup.id} has an invalid visual recipe.`);
  if (snapshot && snapshot.id !== product.id) throw preflightError(`Mockup ${mockup.id} has a foreign product snapshot.`);
  try {return catalogMockupVariants(mockup, product);}
  catch (error) {
    if (error.status !== 400) throw error;
    if (snapshot?.id !== product.id || !hasCatalogSnapshot(snapshot)) throw error;
    // Skip only a verified frozen visual that still matches its own product, not malformed evidence.
    try {if (catalogMockupVariants(mockup, snapshot).variantIds.length) return {variantIds: [], supersededError: error};}
    catch (snapshotError) {if (snapshotError.status !== 400) throw snapshotError;}
    throw error;
  }
}

function preflightError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function normalizeMockupAsset(asset, mockupId, propagateStorageErrors = false) {
  let bytes;
  try { bytes = await fs.readFile(asset.path); }
  catch (error) {
    // Mutation evidence must not disguise a storage outage as absent media.
    if (propagateStorageErrors && !['ENOENT', 'EACCES', 'EISDIR'].includes(error.code)) throw error;
    throw preflightError(`Không tìm thấy tệp ảnh của mockup ${mockupId}.`);
  }
  let metadata;
  try { metadata = await sharp(bytes).metadata(); }
  catch { throw preflightError(`Mockup ${mockupId} phải là ảnh PNG, JPEG hoặc WebP hợp lệ.`); }
  const mimeByFormat = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
  if (!mimeByFormat[metadata.format] || asset.mimeType !== mimeByFormat[metadata.format]) {
    throw preflightError(`Mockup ${mockupId} phải là ảnh PNG, JPEG hoặc WebP hợp lệ.`);
  }
  const canPassThrough = metadata.format === 'webp'
    && (metadata.pages || 1) === 1
    && metadata.width <= MAX_SHOPIFY_IMAGE_EDGE
    && metadata.height <= MAX_SHOPIFY_IMAGE_EDGE
    && bytes.length < MAX_SHOPIFY_IMAGE_BYTES;
  let webpBytes = bytes;
  if (!canPassThrough) {
    try {
      webpBytes = await sharp(bytes)
        .autoOrient()
        .resize({ width: MAX_SHOPIFY_IMAGE_EDGE, height: MAX_SHOPIFY_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 95, alphaQuality: 100 })
        .toBuffer();
    } catch {
      throw preflightError(`Không thể chuẩn hóa ảnh của mockup ${mockupId} sang WebP.`);
    }
  }
  if (webpBytes.length >= MAX_SHOPIFY_IMAGE_BYTES) {
    throw preflightError(`Ảnh của mockup ${mockupId} phải nhỏ hơn 20 MB sau khi xử lý.`);
  }
  const stem = String(asset.name || '').replace(/\.[^.]*$/, '') || `mockup-${asset.id}`;
  return {
    id: asset.id,
    checkpointKey: normalizedMediaKey(asset.id),
    name: `${stem}.webp`,
    markerFilename: `pod-studio-${crypto.createHash('sha256').update(webpBytes).digest('hex')}.webp`,
    mimeType: 'image/webp',
    bytes: webpBytes
  };
}

export async function deriveMockupApprovals(product, mockups, storage) {
  const mockupIds = [];
  if (product.catalog && !hasCatalogSnapshot(product)) return {productId: product.id, productRevision: product.revision ?? 0, mockupIds};
  for (const mockup of mockups) {
    if (mockup.productId !== product.id || !mockup.imageUrl) continue;
    const migratedCanonical = product.catalog?.typeSnapshot?.legacyProductId === product.id && !!(mockup.templateRecipe || mockup.lifestyleRecipe);
    if (!migratedCanonical && Array.isArray(product.mockupIds) && !product.mockupIds.includes(mockup.id)) continue;
    if (product.catalog ? mockup.status !== 'approved' : !APPROVED_MOCKUP_STATUSES.has(mockup.status)) continue;
    const assetId = assetIdFromUrl(mockup.imageUrl);
    if (!assetId) continue;
    const asset = await storage.assetById(assetId);
    if (!asset) continue;
    try {
      if (!(await fs.stat(asset.path)).isFile()) continue;
      await fs.access(asset.path, fs.constants.R_OK);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES') continue;
      throw error;
    }
    try {
      if ((isCurrentApprovedMockup(mockup, product)
        || (product.catalog && await migratedLifestyleMockupVariants(mockup, product, storage))) && mockupDrawsInk(mockup, product)) mockupIds.push(mockup.id);
    } catch (error) {
      if (error.status !== 400) throw error;
    }
  }
  return {productId: product.id, productRevision: product.revision ?? 0, mockupIds};
}

async function collectMockupMedia(product, storage, allMockups, strict) {
  const isApproved = mockup => product.catalog
    ? mockup.status === 'approved'
    : APPROVED_MOCKUP_STATUSES.has(mockup.status);
  let mockups;
  if (Array.isArray(product.mockupIds)) {
    const selectedIds = [...new Set(product.mockupIds)];
    const currentCanonical = product.catalog?.typeSnapshot?.legacyProductId === product.id
      ? allMockups.filter(mockup => !!(mockup.templateRecipe || mockup.lifestyleRecipe) && isCurrentApprovedMockup(mockup, product) && mockupDrawsInk(mockup, product))
      : [];
    if (strict && !selectedIds.length && !currentCanonical.length) throw preflightError('Hãy chọn ít nhất một mockup đã duyệt hoặc sẵn sàng trước khi đồng bộ Shopify.');
    mockups = selectedIds.map(id => {
      const mockup = allMockups.find(candidate => candidate.id === id && candidate.productId === product.id);
      if (!mockup && !strict) return undefined;
      if (!mockup) throw preflightError(`Không tìm thấy mockup đã chọn ${String(id)} trong sản phẩm này.`);
      if (!isApproved(mockup) && !strict) return undefined;
      if (!isApproved(mockup)) {
        throw preflightError(product.catalog
          ? `Mockup ${mockup.id} must be explicitly approved before catalog sync.`
          : `Mockup ${mockup.id} chưa được duyệt hoặc chưa sẵn sàng.`);
      }
      return mockup;
    }).filter(Boolean);
    mockups = [...new Map([...mockups, ...currentCanonical].map(mockup => [mockup.id, mockup])).values()];
  } else {
    mockups = allMockups.filter(mockup => mockup.productId === product.id && isApproved(mockup));
  }
  if (strict && !mockups.length) throw preflightError('Hãy chọn ít nhất một mockup đã duyệt hoặc sẵn sàng trước khi đồng bộ Shopify.');

  const prepared = new Map();
  const currentMockups = [];
  let supersededError;
  for (const mockup of mockups) {
    try {
      const assetId = assetIdFromUrl(mockup.imageUrl);
      if (!assetId) throw preflightError(`Mockup ${mockup.id} không tham chiếu đến ảnh cục bộ hợp lệ.`);
      const evidence = product.catalog ? await currentMockupVariantEvidence(mockup, product, storage) : undefined;
      if (product.catalog && !evidence.variantIds.length) {
        supersededError ??= evidence.supersededError;
        continue;
      }
      const asset = await storage.assetById(assetId);
      if (!asset) throw preflightError(`Không tìm thấy tệp ảnh của mockup ${mockup.id}.`);
      const normalized = await normalizeMockupAsset(asset, mockup.id, !strict);
      const colorId = evidence?.colorId;
      if (product.catalog) {
        const validColor = product.catalog.variants?.some(variant => variant.enabled && variant.colorId === colorId);
        if (!colorId || !validColor) {
          throw preflightError(`Mockup ${mockup.id} needs a snapshot catalog color that matches an enabled variant before Shopify sync.`);
        }
      }
      const existing = prepared.get(normalized.checkpointKey);
      if (existing && evidence && existing.visualKey !== evidence.visualKey) {
        throw preflightError(`Mockup ${mockup.id} reuses an image asset with incompatible catalog visual snapshots. Render separate assets before Shopify sync.`);
      }
      const colorIds = [...new Set([...(existing?.colorIds || []), ...(colorId ? [colorId] : [])])];
      const variantIds = [...new Set([...(existing?.variantIds || []), ...(evidence?.variantIds || [])])];
      const media = strict ? normalized : {checkpointKey: normalized.checkpointKey, markerFilename: normalized.markerFilename};
      prepared.set(normalized.checkpointKey, {...media, colorIds, variantIds, visualKey: evidence?.visualKey});
      currentMockups.push(mockup);
    } catch (error) {
      if (strict || error.status !== 400) throw error;
    }
  }
  if (strict && product.catalog && !currentMockups.some(mockup => mockupDrawsInk(mockup, product))) {
    if (supersededError) throw supersededError;
    throw preflightError('Hãy duyệt ít nhất một mockup có thiết kế trên mặt in hiện tại trước khi đồng bộ Shopify. Ảnh mặt trống chỉ là ảnh bổ sung.');
  }
  return [...prepared.values()];
}

async function prepareMockupMedia(product, storage) {
  if (!['ready', 'synced'].includes(product.status)) throw preflightError('Sản phẩm phải ở trạng thái sẵn sàng trước khi đồng bộ Shopify.');
  return collectMockupMedia(product, storage, await storage.list('mockups'), true);
}

export async function deriveApprovedMockupMediaState(product, mockups, storage) {
  const media = await collectMockupMedia(product, storage, mockups, false);
  return media.map(asset => ({checkpointKey: asset.checkpointKey, markerFilename: asset.markerFilename, visualKey: asset.visualKey,
    colorIds: [...asset.colorIds].sort(), variantIds: [...asset.variantIds].sort(),
  })).sort((left, right) => left.checkpointKey.localeCompare(right.checkpointKey));
}

async function syncCatalogMedia(storeRecord, storage, productId, catalog, preparedMedia, mapping, signal) {
  if (!catalog) return mapping?.catalogMediaAssignments || {};
  const catalogVariantIds = mapping?.catalogVariantIds || {};
  const mediaIdsByAsset = {...(mapping?.mediaIdsByAsset || {})};
  const previousAssignments = mapping?.catalogMediaAssignments || {};
  const catalogMediaAssignments = {};
  for (const asset of preparedMedia) {
    if ((asset.colorIds || []).length !== 1) {
      throw preflightError(`Shopify catalog media ${asset.name} must represent exactly one product color.`);
    }
    let mediaId = mediaIdsByAsset[asset.checkpointKey];
    if (!mediaId && (mapping?.mediaAssetIds || []).includes(asset.checkpointKey)) {
      const recovered = await findProductMediaByFilename(storeRecord, storage, productId, asset.markerFilename, signal);
      mediaId = recovered?.id;
      if (mediaId) mediaIdsByAsset[asset.checkpointKey] = mediaId;
    }
    if (!mediaId) throw Object.assign(new Error(`Shopify media mapping is missing for ${asset.name}. Reconcile the product media before retrying.`), {status: 409});
    const colorId = asset.colorIds[0];
    const variantIds = catalog.variants
      .filter(variant => variant.colorId === colorId && asset.variantIds.includes(variant.id))
      .map(variant => catalogVariantIds[variant.id])
      .filter(Boolean)
      .sort();
    if (!variantIds.length) throw new Error(`No Shopify variants are mapped for mockup color ${colorId}`);
    catalogMediaAssignments[asset.checkpointKey] = {mediaId, colorId, variantIds};
  }

  const assignmentPairs = assignments => new Set(Object.values(assignments).flatMap(item =>
    (item?.variantIds || []).map(variantId => `${item.mediaId}\0${variantId}`)));
  const previousPairs = assignmentPairs(previousAssignments);
  const desiredPairs = assignmentPairs(catalogMediaAssignments);
  const groupPairs = pairs => {
    const grouped = new Map();
    for (const pair of pairs) {
      const [mediaId, variantId] = pair.split('\0');
      const mediaIds = grouped.get(variantId) || [];
      if (!mediaIds.includes(mediaId)) mediaIds.push(mediaId);
      grouped.set(variantId, mediaIds);
    }
    return [...grouped].map(([variantId, mediaIds]) => ({variantId, mediaIds}));
  };

  const detachMedia = groupPairs([...previousPairs].filter(pair => !desiredPairs.has(pair)));
  for (const batch of chunks(detachMedia)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioCatalogDetachMedia($productId: ID!, $variantMedia: [ProductVariantDetachMediaInput!]!) {
        productVariantDetachMedia(productId: $productId, variantMedia: $variantMedia) { userErrors { field message } }
      }`, {productId, variantMedia: batch}, signal);
    assertNoUserErrors(data.productVariantDetachMedia, 'productVariantDetachMedia');
  }

  const variantMedia = groupPairs([...desiredPairs].filter(pair => !previousPairs.has(pair)));
  for (const batch of chunks(variantMedia)) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioCatalogAppendMedia($productId: ID!, $variantMedia: [ProductVariantAppendMediaInput!]!) {
        productVariantAppendMedia(productId: $productId, variantMedia: $variantMedia) { userErrors { field message } }
      }`, {productId, variantMedia: batch}, signal);
    assertNoUserErrors(data.productVariantAppendMedia, 'productVariantAppendMedia');
  }

  const firstMediaByVariant = new Map();
  for (const item of Object.values(catalogMediaAssignments)) {
    for (const variantId of item.variantIds) {
      if (!firstMediaByVariant.has(variantId)) firstMediaByVariant.set(variantId, item.mediaId);
    }
  }
  const changedVariantIds = new Set([...variantMedia, ...detachMedia].map(item => item.variantId));
  const featured = new Map([...firstMediaByVariant].filter(([variantId]) => changedVariantIds.has(variantId)));
  for (const batch of chunks([...featured].map(([id, mediaId]) => ({id, mediaId})))) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioCatalogFeaturedMedia($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
      }`, {productId, variants: batch}, signal);
    assertNoUserErrors(data.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
  }
  await storage.upsert('remoteMaps', {...mapping, mediaIdsByAsset, catalogMediaAssignments, updatedAt: new Date().toISOString()});
  return catalogMediaAssignments;
}

async function pruneObsoleteOwnedMedia(storeRecord, storage, productId, preparedMedia, mapping, signal) {
  const desired = new Set(preparedMedia.map(asset => asset.checkpointKey));
  const byAsset = {...(mapping.mediaIdsByAsset || {})};
  const obsolete = Object.keys(byAsset).filter(key => !desired.has(key));
  const desiredIds = new Set(Object.entries(byAsset).filter(([key]) => desired.has(key)).map(([, id]) => id));
  const pendingIds = [];
  const pendingMedia = {...(mapping.pendingMedia || {})};
  for (const [key, pending] of Object.entries(pendingMedia)) {
    if (desired.has(key)) continue;
    let mediaId = typeof pending === 'string' ? pending : pending?.mediaId;
    if (!mediaId && /^pod-studio-[0-9a-f]{64}\.webp$/.test(pending?.markerFilename || '')) {
      mediaId = (await findProductMediaByFilename(storeRecord, storage, productId, pending.markerFilename, signal))?.id;
      if (mediaId) {
        pendingMedia[key] = {...pending, mediaId};
        await storage.upsert('remoteMaps', {...mapping, pendingMedia});
      }
    }
    if (!mediaId) throw Object.assign(new Error('Cannot verify obsolete pending media. Reconcile before pruning its checkpoint.'), {status: 409});
    pendingIds.push(mediaId);
  }
  const unknownKeys = (mapping.mediaAssetIds || []).filter(key => !desired.has(key) && !byAsset[key]
    && !(typeof pendingMedia[key] === 'string' ? pendingMedia[key] : pendingMedia[key]?.mediaId));
  if (unknownKeys.length) throw Object.assign(new Error('Obsolete media checkpoints lack verified ownership IDs. Reconcile before pruning.'), {status: 409});
  const ownedIds = [...new Set([...obsolete.map(key => byAsset[key]), ...pendingIds].filter(id => !desiredIds.has(id)))];
  if (ownedIds.some(id => typeof id !== 'string' || !/^gid:\/\/shopify\/MediaImage\/[^/]+$/.test(id))) {
    throw Object.assign(new Error('Invalid app-owned media checkpoint. Reconcile before deleting media.'), {status: 409});
  }
  if (ownedIds.length) {
    const present = new Set();
    let after = null;
    const cursors = new Set();
    while (true) {
      const data = await graphql(storeRecord, storage, `query PodStudioOwnedMedia($id: ID!, $after: String) {
        product: node(id: $id) { ... on Product { media(first: 100, after: $after) { nodes { id } pageInfo { hasNextPage endCursor } } } }
      }`, {id: productId, after}, signal);
      if (!data.product) throw Object.assign(new Error('Mapped product disappeared while pruning media.'), {status: 409});
      for (const item of data.product.media?.nodes || []) present.add(item.id);
      const page = data.product.media?.pageInfo;
      if (!page?.hasNextPage) break;
      after = page.endCursor;
      if (!after || cursors.has(after)) throw new Error('Shopify returned an invalid media cursor');
      cursors.add(after);
    }
    for (const mediaIds of chunks(ownedIds.filter(id => present.has(id)))) {
      const data = await graphql(storeRecord, storage, `mutation PodStudioDeleteOwnedMedia($productId: ID!, $mediaIds: [ID!]!) {
        productDeleteMedia(productId: $productId, mediaIds: $mediaIds) { deletedMediaIds mediaUserErrors { field message } }
      }`, {productId, mediaIds}, signal);
      const payload = data.productDeleteMedia;
      if (payload?.mediaUserErrors?.length) throw new Error(payload.mediaUserErrors.map(error => error.message).join('; '));
      if (!mediaIds.every(id => payload?.deletedMediaIds?.includes(id))) throw new Error('Shopify did not confirm deletion of owned media. Retry to reconcile.');
    }
  }
  for (const key of obsolete) delete byAsset[key];
  const updated = {...mapping, mediaIdsByAsset: byAsset, mediaAssetIds: (mapping.mediaAssetIds || []).filter(key => desired.has(key)),
    pendingMedia: Object.fromEntries(Object.entries(pendingMedia).filter(([key]) => desired.has(key)))};
  await storage.upsert('remoteMaps', updated);
  return updated;
}

async function syncShopifyProductUnlocked(storeRecord, product, storage, { publish = false, signal, expectedMutationVersion } = {}) {
  let mapping = await readShopifyMapping(storage, storeRecord.id, product.id);
  if (mapping && !mapping.remoteId) assertPendingCreateOwner(mapping, product);
  const mapId = mapping?.id || shopifyMappingKey(storeRecord.id, product.id);
  let ownedCheckpoint = mapping;
  let ownedMutationVersion = expectedMutationVersion;
  const checkpointUpsert = storage.upsert;
  const checkpointCompareAndSet = storage.upsertSnapshot;
  // Error recovery may mark only the last mapping acknowledged by this sync, never a newer owner.
  const trackCheckpoint = operation => async (collection, record, ...args) => {
    if (collection !== 'remoteMaps' || record.id !== mapId) return operation(collection, record, ...args);
    if (typeof storage.commitProductMapping !== 'function') throw Object.assign(new Error('Sync storage requires atomic product mapping checkpoints.'), {status: 503});
    if (operation === checkpointCompareAndSet && JSON.stringify(args[0]) !== JSON.stringify(ownedCheckpoint)) throw Object.assign(new Error('Mapping ownership changed during sync.'), {code: 'REVISION_CONFLICT'});
    const next = {...record, storeId: record.storeId ?? storeRecord.id, productId: record.productId ?? product.id};
    const saved = await storage.commitProductMapping(next, ownedCheckpoint, product, {expectedMutationVersion: ownedMutationVersion});
    ownedCheckpoint = structuredClone(saved.record);
    ownedMutationVersion = saved.mutationVersion;
    return saved.record;
  };
  const assertSyncCheckpoint = () => {
    storage.assertStoreIdentity?.();
    if (storage.mutationVersion?.() !== ownedMutationVersion) throw Object.assign(new Error('Sync ownership changed before Shopify dispatch.'), {code: 'REVISION_CONFLICT'});
  };
  storage = {...storage, assertSyncCheckpoint, upsert: trackCheckpoint(checkpointUpsert), upsertSnapshot: trackCheckpoint(checkpointCompareAndSet)};
  const catalog = catalogPreflight(product, storeRecord.id);
  const legacyCustomizable = !catalog && Array.isArray(product.slots) && product.slots.length > 0;
  const content = catalog ?? storeContent(product, storeRecord.id);
  const preparedMedia = await prepareMockupMedia(product, storage);
  await assertCatalogStoreCurrency(storeRecord, storage, catalog, signal);
  let handle = mapping?.handle || stableHandle(product.id);
  const sizes = catalog ? [] : normalizedSizes(product);
  const input = {
    title: content.title,
    descriptionHtml: content.descriptionHtml,
    tags: Array.isArray(product.tags) ? product.tags : [],
    status: publish === true ? 'ACTIVE' : 'DRAFT',
    handle,
    ...(catalog ? {productOptions: [
      {name: 'Color', values: catalog.colorValues.slice(0, 250).map(name => ({name}))},
      {name: catalog.sizeLabel, values: catalog.sizeValues.slice(0, 250).map(name => ({name}))}
    ]} : sizes.length ? { productOptions: [{ name: 'Size', values: sizes.slice(0, 250).map(name => ({ name })) }] } : {})
  };
  let remoteProduct;
  let syncAttemptStarted = false;
  try {
    if (mapping?.remoteId) {
    if (mapping.syncInProgress) {
      throw Object.assign(new Error('The previous Shopify sync was interrupted. Review the remote product and reset the sync state before retrying.'), { status: 409 });
    }
    const current = await remoteProductState(storeRecord, storage, { id: mapping.remoteId }, signal, {paginateVariants: Boolean(catalog) || sizes.length > 100});
    if (!current) throw Object.assign(new Error('The mapped Shopify product no longer exists'), { status: 409 });
    assertCatalogRemoteShape(current, catalog);
    if (legacyCustomizable) assertLegacyRemoteShape(product, current);
    mapping = await preflightCatalogVariantMapping(storage, mapId, mapping, current, catalog);
    if (mapping.needsReconcile && !mapping.remoteUpdatedAt) {
      throw Object.assign(new Error('The previous Shopify sync state is unknown. Review the remote product before retrying.'), { status: 409 });
    }
    if (mapping.remoteUpdatedAt && current.updatedAt !== mapping.remoteUpdatedAt
      && (!mapping.remoteFingerprint || remoteProductFingerprint(current, Boolean(catalog)) !== mapping.remoteFingerprint)) {
      throw Object.assign(new Error('The Shopify product changed remotely. Review it before syncing again.'), { status: 409 });
    }
    // Existing mappings are trusted ownership evidence; preserve their established storefront handle.
    input.handle = current.handle || mapping.handle || handle;
    await storage.upsert('remoteMaps', { ...mapping, syncInProgress: true, needsReconcile: false, lastError: undefined });
    syncAttemptStarted = true;
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioProductUpdate($product: ProductUpdateInput!) {
        productUpdate(product: $product) { product { id title status updatedAt } userErrors { field message } }
      }`, { product: { id: mapping.remoteId, ...input, productOptions: undefined } }, signal);
    remoteProduct = assertNoUserErrors(data.productUpdate, 'productUpdate').product;
    } else {
    const productFingerprint = crypto.createHash('sha256').update(JSON.stringify(product)).digest('hex');
    if (!mapping) {
      const attemptId = crypto.randomUUID();
      handle = stableHandle(`${product.id}:${attemptId}`);
      mapping = {id: mapId, storeId: storeRecord.id, productId: product.id, handle, createdAt: new Date().toISOString(), syncInProgress: true,
        createAttempt: {version: 1, id: attemptId, productFingerprint}};
      mapping = await storage.upsert('remoteMaps', mapping);
    }
    syncAttemptStarted = true;
    input.handle = handle;
    remoteProduct = await remoteProductState(storeRecord, storage, { handle }, signal, {paginateVariants: Boolean(catalog) || sizes.length > 100});
    if (remoteProduct) {
      assertCatalogRemoteShape(remoteProduct, catalog);
      if (legacyCustomizable) assertLegacyRemoteShape(product, remoteProduct);
    }
    if (!remoteProduct) {
      const data = await graphql(storeRecord, storage, `
        mutation PodStudioProductCreate($product: ProductCreateInput!) {
          productCreate(product: $product) { product { id title status updatedAt } userErrors { field message } }
        }`, { product: input }, signal);
      remoteProduct = assertNoUserErrors(data.productCreate, 'productCreate').product;
      if (!remoteProduct?.id) throw new Error('Shopify returned no product ID');
    }
    mapping = {...mapping, remoteId: remoteProduct.id, syncInProgress: true, needsReconcile: false, lastError: undefined};
    mapping = await storage.upsert('remoteMaps', mapping);
    syncAttemptStarted = true;
    }
    const detailed = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal, {paginateVariants: Boolean(catalog) || sizes.length > 100});
    if (catalog) {
      const catalogVariantIds = await syncCatalogVariants(storeRecord, storage, detailed, catalog, mapping, signal);
      mapping = {...(await storage.get('remoteMaps', mapId)), catalogVariantIds};
      await storage.upsert('remoteMaps', mapping);
    } else {
      if (legacyCustomizable) assertLegacyRemoteShape(product, detailed);
      await syncVariants(storeRecord, storage, detailed, product, signal);
      if (legacyCustomizable) {
        const current = await remoteProductState(storeRecord, storage, {id: remoteProduct.id}, signal, {paginateVariants: true});
        const legacyVariantIds = captureLegacyVariantIds(product, current);
        mapping = {...(await storage.get('remoteMaps', mapId)), legacyVariantIds};
        await storage.upsert('remoteMaps', mapping);
      }
    }

    const checkpoint = await storage.get('remoteMaps', mapId);
    const previousMedia = new Set(checkpoint?.mediaAssetIds || []);
    let mediaAssetIds = [...previousMedia];
    let mediaIdsByAsset = {...(checkpoint?.mediaIdsByAsset || {})};
    let pendingMedia = { ...(checkpoint?.pendingMedia || {}) };
    const committedAssets = preparedMedia.filter(asset => previousMedia.has(asset.checkpointKey));
    if (committedAssets.length) {
      const liveMedia = await productMediaState(storeRecord, storage, remoteProduct.id, signal);
      const catalogMediaAssignments = {...(checkpoint?.catalogMediaAssignments || {})};
      let invalidated = false;
      for (const asset of committedAssets) {
        const committedId = mediaIdsByAsset[asset.checkpointKey];
        const live = liveMedia.find(media => media.id === committedId);
        if (live?.status === 'READY') continue;
        previousMedia.delete(asset.checkpointKey);
        delete mediaIdsByAsset[asset.checkpointKey];
        delete catalogMediaAssignments[asset.checkpointKey];
        const recovered = live || matchingProductMedia(liveMedia, asset.markerFilename);
        if (recovered?.id) pendingMedia[asset.checkpointKey] = {mediaId: recovered.id};
        invalidated = true;
      }
      if (invalidated) {
        mediaAssetIds = mediaAssetIds.filter(key => previousMedia.has(key));
        await storage.upsertSnapshot('remoteMaps', {...checkpoint, mediaAssetIds, mediaIdsByAsset, catalogMediaAssignments, pendingMedia, syncInProgress: true}, checkpoint);
      } else if (JSON.stringify(await storage.get('remoteMaps', mapId)) !== JSON.stringify(checkpoint)) {
        throw Object.assign(new Error('Shopify media checkpoint changed while checking remote images. Reconcile before retrying.'), {code: 'REVISION_CONFLICT'});
      }
    }
    for (const asset of preparedMedia) {
      if (previousMedia.has(asset.checkpointKey)) continue;
      const pending = pendingMedia[asset.checkpointKey];
      let mediaId = typeof pending === 'string' ? pending : pending?.mediaId;
      let mediaStatus;
      if (mediaId) {
        mediaStatus = await waitForMediaStatus(storeRecord, storage, mediaId, 'PROCESSING', signal);
      } else if (pending?.markerFilename) {
        const recovered = await findProductMediaByFilename(storeRecord, storage, remoteProduct.id, pending.markerFilename, signal);
        if (!recovered?.id) {
          pendingMedia[asset.checkpointKey] = { ...pending, unresolved: true };
          await storage.upsert('remoteMaps', {
            ...(await storage.get('remoteMaps', mapId)), pendingMedia, syncInProgress: false, needsReconcile: true,
            lastError: `Unable to verify whether Shopify registered ${pending.markerFilename}`,
            updatedAt: new Date().toISOString()
          });
          throw Object.assign(new Error(`Không thể xác minh Shopify đã tạo ảnh ${asset.name} hay chưa. Hãy kiểm tra và reconcile trước khi thử lại.`), { status: 409 });
        }
        mediaId = recovered.id;
        pendingMedia[asset.checkpointKey] = mediaId;
        await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), pendingMedia, syncInProgress: true, updatedAt: new Date().toISOString() });
        mediaStatus = await waitForMediaStatus(storeRecord, storage, mediaId, recovered.status, signal);
      } else {
        const media = await uploadProductMedia(storeRecord, storage, remoteProduct.id, asset, signal, async () => {
          pendingMedia[asset.checkpointKey] = { markerFilename: asset.markerFilename, registeredAt: new Date().toISOString() };
          await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), pendingMedia, syncInProgress: true, updatedAt: new Date().toISOString() });
        });
        if (!media?.id) throw new Error('Shopify returned no media ID');
        mediaId = media.id;
        mediaStatus = media.status;
        if (mediaStatus !== 'READY' && mediaStatus !== 'FAILED') {
          pendingMedia[asset.checkpointKey] = mediaId;
          await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), pendingMedia, syncInProgress: true, updatedAt: new Date().toISOString() });
          mediaStatus = await waitForMediaStatus(storeRecord, storage, mediaId, mediaStatus, signal);
        }
      }
      if (mediaStatus === 'FAILED') {
        delete pendingMedia[asset.checkpointKey];
        await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), pendingMedia, syncInProgress: true, updatedAt: new Date().toISOString() });
        throw Object.assign(new Error(`Shopify không thể xử lý ảnh ${asset.name}. Hãy thử đồng bộ lại.`), { status: 502 });
      }
      if (mediaStatus !== 'READY') {
        throw Object.assign(new Error(`Shopify vẫn đang xử lý ảnh ${asset.name}. Hãy bấm đồng bộ lại sau ít phút.`), { status: 503 });
      }
      delete pendingMedia[asset.checkpointKey];
      previousMedia.add(asset.checkpointKey);
      mediaAssetIds.push(asset.checkpointKey);
      mediaIdsByAsset[asset.checkpointKey] = mediaId;
      await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), mediaAssetIds, mediaIdsByAsset, pendingMedia, syncInProgress: true, updatedAt: new Date().toISOString() });
    }
    const catalogMediaAssignments = await syncCatalogMedia(
      storeRecord,
      storage,
      remoteProduct.id,
      catalog,
      preparedMedia,
      {...(await storage.get('remoteMaps', mapId)), mediaAssetIds, mediaIdsByAsset},
      signal
    );
    const pruned = await pruneObsoleteOwnedMedia(storeRecord, storage, remoteProduct.id, preparedMedia, await storage.get('remoteMaps', mapId), signal);
    ({mediaAssetIds, mediaIdsByAsset, pendingMedia} = pruned);
    const expectedFinalMapping = await storage.get('remoteMaps', mapId);
    const finalRemote = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal, {paginateVariants: Boolean(catalog) || sizes.length > 100});
    if (preparedMedia.length) {
      const liveMedia = await productMediaState(storeRecord, storage, remoteProduct.id, signal);
      for (const asset of preparedMedia) {
        const mediaId = mediaIdsByAsset[asset.checkpointKey];
        if (!liveMedia.some(media => media.id === mediaId && media.status === 'READY')) {
          throw Object.assign(new Error(`Shopify mockup media ${asset.name} disappeared or is not ready. Reconcile before retrying.`), {status: 409});
        }
      }
    }
    const finalMapping = expectedFinalMapping;
    const uncovered = unmappedCatalogRemoteVariants(finalMapping, finalRemote, catalog, false);
    if (uncovered.length) {
      await storage.upsertSnapshot('remoteMaps', {...finalMapping, unmappedRemoteVariantIds: uncovered}, expectedFinalMapping);
      throw Object.assign(new Error(uncoveredVariantMessage(uncovered)), {status: 409});
    }
    await storage.upsertSnapshot('remoteMaps', {
      ...finalMapping,
      unmappedRemoteVariantIds: [],
      remoteUpdatedAt: finalRemote.updatedAt,
      remoteFingerprint: remoteProductFingerprint(finalRemote, Boolean(catalog)),
      mediaAssetIds,
      mediaIdsByAsset,
      ...(catalog ? {catalogMediaAssignments} : {}),
      pendingMedia,
      syncInProgress: false,
      needsReconcile: false,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    }, expectedFinalMapping);
    return { remoteId: remoteProduct.id, status: remoteProduct.status, title: remoteProduct.title };
  } catch (error) {
    if (syncAttemptStarted && ownedCheckpoint && error.code !== 'REVISION_CONFLICT') {
      const failedMapping = ownedCheckpoint;
      let remoteUpdatedAt = failedMapping?.remoteUpdatedAt;
      if (failedMapping.remoteId) try { remoteUpdatedAt = (await remoteProductState(storeRecord, storage, { id: failedMapping.remoteId }, signal, {paginateVariants: Boolean(catalog) || sizes.length > 100}))?.updatedAt || remoteUpdatedAt; } catch {}
      try {
        await storage.upsertSnapshot('remoteMaps', { ...failedMapping, remoteUpdatedAt, syncInProgress: false, needsReconcile: true, lastError: String(error?.message || error).slice(0, 500), updatedAt: new Date().toISOString() }, failedMapping);
      } catch (markError) {
        if (markError.code !== 'REVISION_CONFLICT') throw markError;
        // A concurrent replacement owns its own recovery state; preserve the original request failure.
      }
    }
    throw error;
  }
}

export async function syncShopifyProduct(storeRecord, product, storage, options = {}) {
  validateProductTags(product.tags);
  validateProductDescription(product);
  validateShopifyProductCatalog(product);
  if (!product.catalog) normalizedSizes(product);
  const key = shopifyMappingKey(storeRecord.id, product.id);
  const expectedMutationVersion = options.expectedMutationVersion ?? storage.mutationVersion?.();
  return await withSyncLock(key, () => syncShopifyProductUnlocked(storeRecord, product, storage, {...options, expectedMutationVersion}));
}

async function withSyncLock(key, operation) {
  const previous = syncLocks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  syncLocks.set(key, current);
  try { return await current; } finally { if (syncLocks.get(key) === current) syncLocks.delete(key); }
}

export async function reconcileShopifyProduct(storeRecord, product, storage, { expectedRemoteUpdatedAt, recoverPendingCreate = false, signal, expectedMutationVersion = storage.mutationVersion?.() } = {}) {
  validateProductTags(product.tags);
  validateProductDescription(product);
  validateShopifyProductCatalog(product);
  if (!product.catalog) normalizedSizes(product);
  const legacyCustomizable = !product.catalog && Array.isArray(product.slots) && product.slots.length > 0;
  return await withSyncLock(shopifyMappingKey(storeRecord.id, product.id), async () => {
    const mapping = await readShopifyMapping(storage, storeRecord.id, product.id);
    if (mapping && !mapping.remoteId) {
      assertPendingCreateOwner(mapping, product, {allowChangedProduct: true});
      if (mapping.storeId !== storeRecord.id || mapping.productId !== product.id) throw Object.assign(new Error('Pending Shopify creation ownership does not match this product and store.'), {status: 409});
      const current = await remoteProductState(storeRecord, storage, {handle: mapping.handle}, signal, {paginateVariants: Boolean(product.catalog) || legacyCustomizable || normalizedSizes(product).length > 100, requireValidLookup: true});
      storage.assertStoreIdentity?.();
      if (storage.mutationVersion?.() !== expectedMutationVersion) throw Object.assign(new Error('Product or mapping changed while reviewing pending Shopify creation.'), {status: 409});
      if (current && (current.handle !== mapping.handle || typeof current.id !== 'string' || !/^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(current.id) || typeof current.updatedAt !== 'string' || !current.updatedAt)) throw Object.assign(new Error('Shopify pending handle lookup returned invalid ownership metadata.'), {status: 409});
      if (current) assertCatalogRemoteShape(current, catalogPreflight(product, storeRecord.id));
      const result = {pendingCreate: true, recoverable: true, localTitle: product.title, remoteId: current?.id, remoteTitle: current?.title, remoteUpdatedAt: current?.updatedAt, status: current?.status};
      if (!recoverPendingCreate) return result;
      if (current && legacyCustomizable) assertLegacyRemoteShape(product, current);
      if (typeof storage.commitProductMapping !== 'function') throw Object.assign(new Error('Reconciliation storage requires atomic product mapping checkpoints.'), {status: 503});
      const attemptId = crypto.randomUUID();
      const next = current ? {...mapping, remoteId: current.id, remoteUpdatedAt: current.updatedAt, remoteFingerprint: remoteProductFingerprint(current, Boolean(product.catalog)), syncInProgress: true, needsReconcile: true, lastError: undefined}
        : {...mapping, handle: stableHandle(`${product.id}:${attemptId}`), createAttempt: {version: 1, id: attemptId, productFingerprint: crypto.createHash('sha256').update(JSON.stringify(product)).digest('hex')}, syncInProgress: true, needsReconcile: false, lastError: undefined};
      await storage.commitProductMapping({...next, updatedAt: new Date().toISOString()}, mapping, product, {expectedMutationVersion});
      return {...result, pendingCreate: false, recovered: true, requiresRemoteConfirmation: Boolean(current)};
    }
    if (!mapping?.remoteId) {
      throw Object.assign(new Error('No Shopify product mapping exists for this product.'), { status: 409 });
    }
    const current = await remoteProductState(storeRecord, storage, { id: mapping.remoteId }, signal, {paginateVariants: Boolean(product.catalog) || legacyCustomizable || normalizedSizes(product).length > 100, requireValidLookup: legacyCustomizable});
    if (!current) {
      throw Object.assign(new Error('The mapped Shopify product no longer exists.'), { status: 409 });
    }
    const result = {
      remoteId: current.id,
      remoteTitle: current.title,
      remoteUpdatedAt: current.updatedAt,
      status: current.status,
      localTitle: product.title
    };
    if (expectedRemoteUpdatedAt == null) return result;
    if (current.updatedAt !== expectedRemoteUpdatedAt) {
      throw Object.assign(new Error('The Shopify product changed after it was reviewed. Review the latest remote state before retrying.'), { status: 409 });
    }
    const catalog = catalogPreflight(product, storeRecord.id);
    assertCatalogRemoteShape(current, catalog);
    if (legacyCustomizable) assertLegacyRemoteShape(product, current);
    const unmappedRemoteVariantIds = unmappedCatalogRemoteVariants(mapping, current, catalog, false);
    const pendingMedia = Object.fromEntries(Object.entries(mapping.pendingMedia || {})
      .filter(([, pending]) => !(pending && typeof pending === 'object' && pending.unresolved)));
    if (typeof storage.commitProductMapping !== 'function') throw Object.assign(new Error('Reconciliation storage requires atomic product mapping checkpoints.'), {status: 503});
    await storage.commitProductMapping({
      ...mapping,
      storeId: mapping.storeId ?? storeRecord.id,
      productId: mapping.productId ?? product.id,
      remoteUpdatedAt: current.updatedAt,
      remoteFingerprint: remoteProductFingerprint(current, Boolean(product.catalog)),
      pendingMedia,
      syncInProgress: false,
      needsReconcile: unmappedRemoteVariantIds.length > 0,
      unmappedRemoteVariantIds,
      lastError: unmappedRemoteVariantIds.length ? uncoveredVariantMessage(unmappedRemoteVariantIds) : undefined,
      updatedAt: new Date().toISOString()
    }, mapping, product, {expectedMutationVersion});
    return { ...result, reconciled: unmappedRemoteVariantIds.length === 0, unmappedRemoteVariantIds };
  });
}

export async function assertShopifyCustomizerMapping(storeRecord, product, storage, {expectedRemoteProductId, signal} = {}) {
  const mapping = await readShopifyMapping(storage, storeRecord.id, product.id);
  if (!/^gid:\/\/shopify\/Product\/\d+$/.test(mapping?.remoteId || '') || expectedRemoteProductId !== undefined && mapping.remoteId !== expectedRemoteProductId) {
    throw Object.assign(new Error('Shopify listing mapping changed before customizer attachment.'), {status: 409});
  }
  const remoteProduct = await remoteProductState(storeRecord, storage, {id: mapping.remoteId}, signal, {paginateVariants: true, requireValidLookup: true});
  if (!remoteProduct) throw Object.assign(new Error('The mapped Shopify product no longer exists.'), {status: 409});
  if (typeof remoteProduct.id !== 'string' || !Array.isArray(remoteProduct.options) || remoteProduct.options.some(option => !option || typeof option.name !== 'string') ||
    remoteProduct.variants.nodes.some(variant => !variant || typeof variant.id !== 'string' || !Array.isArray(variant.selectedOptions) || variant.selectedOptions.some(option => !option || typeof option.name !== 'string' || typeof option.value !== 'string'))) {
    throw Object.assign(new Error('Shopify returned an incomplete customizer product shape.'), {status: 502});
  }
  if (remoteProduct.id !== mapping.remoteId) throw Object.assign(new Error('Shopify returned a different mapped product.'), {status: 409});
  const catalog = catalogPreflight(product, storeRecord.id);
  if (!catalog) {assertLegacyVariantMapping(product, mapping, remoteProduct); return remoteProduct;}
  assertCatalogRemoteShape(remoteProduct, catalog);
  const nodes = remoteProduct.variants.nodes, ids = new Set(), mappedIds = new Set();
  for (const variant of nodes) {
    if (!variant || !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variant.id || '') || ids.has(variant.id)) throw Object.assign(new Error('Shopify returned an unsafe customizer variant identity.'), {status: 409});
    ids.add(variant.id);
  }
  for (const local of catalog.variants) {
    const id = mapping.catalogVariantIds?.[local.id], remoteVariant = nodes.find(variant => variant.id === id);
    if (!remoteVariant || mappedIds.has(id) || !Array.isArray(remoteVariant.selectedOptions) || remoteVariant.selectedOptions.length !== catalog.optionNames.length ||
      new Set(remoteVariant.selectedOptions.map(option => option?.name)).size !== catalog.optionNames.length ||
      remoteVariantOption(remoteVariant, 'Color') !== local.colorName || remoteVariantOption(remoteVariant, catalog.sizeLabel) !== local.sizeName) {
      throw Object.assign(new Error('Shopify customizer variant IDs or options changed. Reconcile the listing before attaching.'), {status: 409});
    }
    mappedIds.add(id);
  }
  if (ids.size !== mappedIds.size || [...ids].some(id => !mappedIds.has(id))) throw Object.assign(new Error('Shopify has variants without an enabled local customizer mapping. Reconcile the listing before attaching.'), {status: 409});
  return remoteProduct;
}

export async function readShopifyCustomizerAttachment(storeRecord, product, storage, {expectedRemoteProductId, signal} = {}) {
  const mapping = await readShopifyMapping(storage, storeRecord.id, product.id);
  if (!/^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(mapping?.remoteId || '') ||
    expectedRemoteProductId !== undefined && mapping.remoteId !== expectedRemoteProductId) {
    throw Object.assign(new Error('Shopify listing mapping changed before customizer recovery.'), {status: 409});
  }
  const data = await graphql(storeRecord, storage, `
    query PodStudioCustomizerAttachment($id: ID!) {
      product(id: $id) {
        id
        metafield(namespace: "pod_studio", key: "customizer") { id type value }
      }
    }`, {id: mapping.remoteId}, signal);
  storage.assertStoreIdentity?.();
  if (!Object.hasOwn(data, 'product') || data.product !== null &&
    (!data.product || typeof data.product !== 'object' || typeof data.product.id !== 'string' || !Object.hasOwn(data.product, 'metafield'))) {
    throw Object.assign(new Error('Shopify returned an incomplete customizer attachment lookup.'), {status: 502});
  }
  if (!data.product || data.product.id !== mapping.remoteId) throw Object.assign(new Error('The mapped Shopify product changed before customizer recovery.'), {status: 409});
  const currentMapping = await readShopifyMapping(storage, storeRecord.id, product.id);
  if (currentMapping?.remoteId !== mapping.remoteId) throw Object.assign(new Error('Shopify listing mapping changed during customizer recovery.'), {status: 409});
  const field = data.product.metafield;
  if (field === null) return null;
  let value, endpoint;
  try {
    if (!field || typeof field !== 'object' || typeof field.id !== 'string' || !/^gid:\/\/shopify\/Metafield\/[1-9]\d*$/.test(field.id) || field.type !== 'json' || typeof field.value !== 'string') throw new Error();
    value = JSON.parse(field.value);
    if (!value || Array.isArray(value) || typeof value.endpoint !== 'string' || typeof value.token !== 'string' || !value.token.trim() || value.token.length > 4096) throw new Error();
    endpoint = new URL(value.endpoint);
    if (endpoint.protocol !== 'https:') throw new Error();
  } catch {
    throw Object.assign(new Error('Shopify returned an invalid customizer attachment metafield.'), {status: 502});
  }
  return {id: field.id, productId: data.product.id, endpoint: endpoint.toString(), token: value.token};
}

export async function attachShopifyCustomizer(storeRecord, product, storage, { endpoint, token, expectedRemoteProductId, signal, beforeDispatch } = {}) {
  const mapping = await readShopifyMapping(storage, storeRecord.id, product.id);
  if (!mapping?.remoteId || !/^gid:\/\/shopify\/Product\/\d+$/.test(mapping.remoteId)) {
    throw Object.assign(new Error('No mapped Shopify product exists for this product.'), { status: 409 });
  }
  if (product.catalog && (mapping.needsReconcile || mapping.lastError || mapping.unmappedRemoteVariantIds?.length)) throw Object.assign(new Error('Shopify variant mapping must be reviewed before attaching a customizer.'), {status: 409});
  if (expectedRemoteProductId !== undefined && mapping.remoteId !== expectedRemoteProductId) throw Object.assign(new Error('Shopify listing mapping changed before customizer attachment. Reconcile before retrying.'), {status: 409});
  let endpointUrl;
  try { endpointUrl = new URL(endpoint); } catch { throw preflightError('Customizer endpoint must be a valid HTTPS URL.'); }
  if (endpointUrl.protocol !== 'https:') throw preflightError('Customizer endpoint must be a valid HTTPS URL.');
  if (typeof token !== 'string' || !token.trim() || token.length > 4096) {
    throw preflightError('Customizer public token is required.');
  }
  let data;
  try { data = await graphql(storeRecord, storage, `
    mutation PodStudioCustomizer($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id }
        userErrors { field message }
      }
    }`, { metafields: [{
      ownerId: mapping.remoteId,
      namespace: 'pod_studio',
      key: 'customizer',
      type: 'json',
      value: JSON.stringify({ endpoint: endpointUrl.toString(), token })
    }] }, signal, beforeDispatch);
  } catch (error) {
    if (error.shopifyHttpStatus >= 400 && error.shopifyHttpStatus < 500) error.customizerDefinitelyRejected = true;
    throw error;
  }
  let payload;
  try { payload = assertNoUserErrors(data.metafieldsSet, 'metafieldsSet'); }
  catch (error) {
    const errors = data?.metafieldsSet?.userErrors;
    if (Array.isArray(errors) && errors.length && errors.every(item => item && typeof item.message === 'string' && item.message.trim())) error.customizerDefinitelyRejected = true;
    throw error;
  }
  const metafieldId = payload.metafields?.[0]?.id;
  if (!metafieldId) throw new Error('Shopify returned no customizer metafield ID');
  return { id: metafieldId, productId: mapping.remoteId };
}

const ORDER_REFRESH_LIMITS = {graphql: 4, resolutions: 32, completed: 20, associations: 500};
const ORDER_FIELDS = `id name createdAt updatedAt displayFinancialStatus displayFulfillmentStatus
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  lineItems(first: 100) { nodes { id title quantity sku product { id } variant { id } customAttributes { key value } } pageInfo { hasNextPage endCursor } }`;
function checkedPage(connection, field, limit) {
  if (!connection || !Array.isArray(connection.nodes) || connection.nodes.length > limit ||
    typeof connection.pageInfo?.hasNextPage !== 'boolean' ||
    (field === 'line-item' && connection.nodes.some(node => !node || typeof node.id !== 'string' || !node.id ||
      (node.customAttributes != null && (!Array.isArray(node.customAttributes) || node.customAttributes.some(attribute => !attribute || typeof attribute.key !== 'string'))))) ||
    (connection.pageInfo.hasNextPage && (typeof connection.pageInfo.endCursor !== 'string' || !connection.pageInfo.endCursor))) {
    throw Object.assign(new Error(`Shopify returned an invalid ${field} page`), {invalidOrderPage: true});
  }
  return connection;
}

function reviewedOrderLineContent(order) {
  const lines = Array.isArray(order?.lineItems) ? order.lineItems : order?.lineItems?.nodes;
  if (!Array.isArray(lines)) return null;
  const content = [];
  for (const line of lines) {
    if (!line || typeof line !== 'object' || Array.isArray(line) || typeof line.id !== 'string' || !line.id ||
      [line.product, line.variant].some(value => value != null && (typeof value !== 'object' || Array.isArray(value))) ||
      [line.title, line.sku, line.product?.id, line.variant?.id].some(value => value != null && typeof value !== 'string') ||
      (line.quantity != null && (!Number.isFinite(line.quantity) || line.quantity < 0))) return null;
    const attributes = line.customAttributes ?? [];
    if (!Array.isArray(attributes) || attributes.some(attribute => !attribute || Array.isArray(attribute) || typeof attribute.key !== 'string' ||
      (attribute.value != null && typeof attribute.value !== 'string'))) return null;
    const attributeContent = attributes.map(attribute => JSON.stringify([attribute.key, attribute.value ?? null])).sort();
    // Positional tuples retain title and SKU, unlike the visual fingerprint's ignored metadata.
    content.push(JSON.stringify([line.id, line.title ?? null, line.quantity ?? null, line.sku ?? null,
      line.product?.id ?? null, line.variant?.id ?? null, attributeContent]));
  }
  return JSON.stringify(content.sort());
}
function preservesOrderReview(previous, incoming) {
  const before = reviewedOrderLineContent(previous);
  return before !== null && before === reviewedOrderLineContent(incoming);
}

export async function readShopifyOrders(storeRecord, storage, signal, {resolveSnapshot} = {}) {
  const identity = storeCredentialIdentity(storeRecord);
  const digest = crypto.createHash('sha256').update(identity).digest('hex');
  const key = `orders:${storeRecord.id}:${digest}`;
  if (storage.forStoreIdentity && !storage.assertStoreIdentity) storage = storage.forStoreIdentity(storeRecord);
  // The queue is shared with listing operations but keyed separately by captured store identity.
  return withSyncLock(key, () => readOrderWindow(storeRecord, storage, signal, resolveSnapshot, identity, digest));
}

async function readOrderWindow(storeRecord, storage, signal, resolveSnapshot, identity, digest) {
  const id = `orders:${storeRecord.id}:${digest}`;
  let expected = await storage.get('orderRefreshes', id);
  const start = new Date().toISOString();
  let checkpoint = expected ? structuredClone(expected) : {id, version: 1, storeId: storeRecord.id, identity,
    highWatermark: start, turn: 'history', history: {upper: start, after: null, done: false, cursors: []}, recent: null};
  if (checkpoint.identity !== identity || checkpoint.version !== 1) throw new Error('Invalid order refresh checkpoint');
  const laneName = checkpoint.history.done ? 'recent' : checkpoint.turn;
  checkpoint.turn = laneName === 'history' ? 'recent' : 'history';
  if (laneName === 'recent' && !checkpoint.recent) checkpoint.recent = {
    lower: new Date(Date.parse(checkpoint.highWatermark) - 5 * 60 * 1000).toISOString(), upper: start, after: null, done: false, cursors: [],
  };
  const lane = checkpoint[laneName];
  const budget = {...ORDER_REFRESH_LIMITS}, orders = [], snapshots = new Map();
  let commitFailed = false, remoteResolutionFailed = false;
  async function persist(order, expectedOrder) {
    if (!order && lane.pending) lane.pending.staged = true;
    checkpoint.revision = (expected?.revision || 0) + 1;
    try {const saved = await storage.commitOrderRefresh(checkpoint, expected, order, expectedOrder); expected = structuredClone(saved);}
    catch (error) {commitFailed = true; throw error;}
  }
  async function query(text, variables) {
    budget.graphql--;
    return graphql(storeRecord, storage, text, variables, signal, storage.assertStoreIdentity, {retryable: false});
  }
  async function resolveLine(line) {
    const token = line.customAttributes?.find(attribute => attribute.key === '_pod_customization_token')?.value;
    if (!token) return line;
    let snapshot, reason;
    try {
      if (typeof token === 'string' && token.length <= 4096 && /^[A-Za-z0-9_-]{32,}$/.test(token)) {
        if (!snapshots.has(token)) {
          if (!budget.resolutions) return null;
          budget.resolutions--;
          snapshots.set(token, (async () => {
            const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
            const snapshotId = await storage.getSecret('storefront-snapshot', tokenHash);
            const local = snapshotId ? await storage.get('customizations', snapshotId) : null;
            if (local || !resolveSnapshot) return local;
            // An outage is shared by this refresh only; local bindings and later durable retries still work.
            if (remoteResolutionFailed) throw Object.assign(new Error('Snapshot backend unavailable during this refresh'), {snapshotResolutionFailure: true});
            try {return await resolveSnapshot(token);}
            catch (error) {
              if (error.status === 409 || error.code === 'REVISION_CONFLICT') throw error;
              remoteResolutionFailed = true;
              throw Object.assign(new Error('Snapshot resolution failed', {cause: error}), {snapshotResolutionFailure: true});
            }
          })());
        }
        snapshot = await snapshots.get(token);
      }
    } catch (error) {
      if (!error.snapshotResolutionFailure) throw error;
      reason = 'snapshot_resolution_failed';
    }
    const binding = snapshot?.template?.shopifyBinding;
    const orderedVariant = /^gid:\/\/shopify\/ProductVariant\/([1-9]\d*)$/.exec(line.variant?.id || '')?.[1];
    const selectedVariant = /^(?:gid:\/\/shopify\/ProductVariant\/)?([1-9]\d*)$/.exec(snapshot?.template?.shopifyVariantId || '')?.[1];
    if (!reason) {
      if (snapshot?.kind !== 'snapshot' || typeof snapshot.id !== 'string' || !snapshot.id) reason = 'snapshot_not_found';
      else if (!binding?.storeId || !binding?.remoteProductId || !selectedVariant || !snapshot.template.shopifyVariants?.[selectedVariant]) reason = 'snapshot_binding_missing';
      else if (!line.product?.id || !orderedVariant) reason = 'order_identity_missing';
      else if (binding.storeId !== storeRecord.id) reason = 'snapshot_store_mismatch';
      else if (binding.remoteProductId !== line.product.id) reason = 'snapshot_product_mismatch';
      else if (selectedVariant !== orderedVariant) reason = 'snapshot_variant_mismatch';
    }
    const {customizationReviewReason: previousReason, customizationSnapshotId: previousSnapshot, ...source} = line;
    return {...source, ...(reason ? {customizationReviewReason: reason} : {customizationSnapshotId: snapshot.id})};
  }
  async function retryStoredAssociations() {
    const retry = checkpoint.retry || (checkpoint.retry = {after: '', progress: {}, pruneAfter: ''});
    const progress = retry.progress;
    const domain = normalizeShopDomain(storeRecord.domain);
    const owns = order => order?.storeId === storeRecord.id && order.remoteStoreDomain === domain && /^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(order.remoteId || '');
    // Two point reads plus fourteen indexed scan rows bound local retry reads to sixteen.
    const progressIds = Object.keys(progress).sort();
    let pruneIds = progressIds.filter(id => id > retry.pruneAfter).slice(0, 2);
    if (!pruneIds.length) {retry.pruneAfter = ''; pruneIds = progressIds.slice(0, 2);}
    for (const id of pruneIds) {
      const current = await storage.get('orders', id);
      if (!owns(current)) delete progress[id];
      retry.pruneAfter = id;
    }
    const batch = await storage.readOrderRefreshBatch(retry.after, 14);
    if (!batch.length) {retry.after = ''; return;}
    let candidates = 0;
    for (const current of batch) {
      if (!owns(current) || !Array.isArray(current.lineItems) || current.lineItemsIncomplete) {retry.after = current.id; delete progress[current.id]; continue;}
      candidates++;
      const lines = current.lineItems;
      const cursor = Object.hasOwn(progress, current.id) ? progress[current.id] : {nextLine: 0, checked: 0, failures: 0};
      let nextLine = cursor.nextLine % (lines.length || 1), checked = cursor.checked || 0, failures = cursor.failures || 0;
      let inspected = 0, attempts = 0, changed = false;
      const updated = structuredClone(current);
      while (inspected < Math.min(64, lines.length) && budget.associations) {
        const source = lines[nextLine];
        if (source?.customizationReviewReason === 'snapshot_resolution_failed') {
          if (attempts === 4 || !budget.resolutions) break;
          const before = budget.resolutions;
          const resolved = await resolveLine(source);
          if (!resolved) break;
          attempts += before - budget.resolutions;
          updated.lineItems[nextLine] = resolved; changed = true;
          if (resolved.customizationReviewReason === 'snapshot_resolution_failed') failures++;
        }
        budget.associations--; inspected++; checked++; nextLine = (nextLine + 1) % (lines.length || 1);
      }
      if (!lines.length || (checked >= lines.length && !failures)) delete progress[current.id];
      else Object.defineProperty(progress, current.id, {value:{nextLine, checked: checked >= lines.length ? 0 : checked, failures: checked >= lines.length ? 0 : failures},enumerable:true,configurable:true,writable:true});
      retry.after = current.id;
      if (changed) {await persist(updated, current); orders.push(updated); budget.completed--;}
      if (candidates === 2) break;
    }
    if (batch.length < 14 && retry.after === batch.at(-1).id) retry.after = '';
  }
  try {
    await retryStoredAssociations();
    while (budget.completed && budget.associations) {
      if (!lane.page) {
        if (!budget.graphql || lane.done) break;
        const filter = laneName === 'history' ? `created_at:<='${lane.upper}'`
          : `updated_at:>='${lane.lower}' updated_at:<='${lane.upper}'`;
        const data = await query(`query PodStudioOrders($after: String, $filter: String) {
          orders(first: 20, after: $after, query: $filter, sortKey: ${laneName === 'history' ? 'CREATED_AT' : 'UPDATED_AT'}, reverse: ${laneName === 'history'}) {
            nodes { ${ORDER_FIELDS} } pageInfo { hasNextPage endCursor }
          }
        }`, {after: lane.after, filter});
        lane.page = {...checkedPage(data?.orders, 'orders', 20), index: 0};
      }
      if (lane.page.index >= lane.page.nodes.length) {
        const pageInfo = lane.page.pageInfo;
        if (pageInfo.hasNextPage) {
          if (pageInfo.endCursor === lane.after || lane.cursors.includes(pageInfo.endCursor)) throw Object.assign(new Error('Shopify returned an invalid orders cursor'), {invalidOrderPage: true});
          lane.after = pageInfo.endCursor;
          lane.cursors = [...lane.cursors.slice(-31), lane.after];
        } else lane.done = true;
        delete lane.page;
        if (lane.done) break;
        continue;
      }
      if (!lane.pending) {
        const node = lane.page.nodes[lane.page.index];
        if (!/^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(node?.id || '')) throw Object.assign(new Error('Shopify returned an invalid order identity'), {invalidOrderPage: true});
        const lines = checkedPage(node.lineItems, 'line-item', 100);
        lane.pending = {node, lines: [...lines.nodes], pageInfo: lines.pageInfo, cursors: [], associationIndex: 0, resolved: []};
      }
      const pending = lane.pending;
      if (pending.pageInfo.hasNextPage) {
        if (!budget.graphql) break;
        const after = pending.pageInfo.endCursor;
        if (pending.cursors.includes(after)) throw Object.assign(new Error(`Shopify returned an invalid line-item cursor for order ${pending.node.id}`), {invalidOrderPage: true});
        const data = await query(`query PodStudioOrderLineItems($id: ID!, $after: String) {
          order: node(id: $id) { ... on Order { updatedAt lineItems(first: 100, after: $after) {
            nodes { id title quantity sku product { id } variant { id } customAttributes { key value } } pageInfo { hasNextPage endCursor }
          } } }
        }`, {id: pending.node.id, after});
        if (!data?.order) throw Object.assign(new Error(`Shopify order ${pending.node.id} disappeared while reading line items`), {invalidOrderPage: true});
        if (data.order.updatedAt && pending.node.updatedAt && data.order.updatedAt !== pending.node.updatedAt) {
          delete lane.pending; delete lane.page; lane.after = null; lane.cursors = [];
          throw Object.assign(new Error('Shopify order changed during pagination. Retry the current window.'), {status: 409});
        }
        const page = checkedPage(data.order.lineItems, 'line-item', 100);
        pending.lines.push(...page.nodes); pending.pageInfo = page.pageInfo; pending.cursors.push(after);
        continue;
      }
      while (pending.associationIndex < pending.lines.length && budget.associations) {
        const resolved = await resolveLine(pending.lines[pending.associationIndex]);
        if (!resolved) break;
        budget.associations--; pending.resolved.push(resolved); pending.associationIndex++;
      }
      if (pending.associationIndex < pending.lines.length) break;
      if (pending.staged && pending.node.updatedAt) {
        if (!budget.graphql) break;
        const fresh = await query(`query PodStudioOrderResume($id: ID!) {
          order: node(id: $id) { ... on Order { ${ORDER_FIELDS} } }
        }`, {id: pending.node.id});
        if (!fresh?.order || fresh.order.id !== pending.node.id) throw Object.assign(new Error('Shopify order disappeared before completing its refresh'), {invalidOrderPage: true});
        if (fresh.order.updatedAt !== pending.node.updatedAt) {
          checkedPage(fresh.order.lineItems, 'line-item', 100);
          lane.page.nodes[lane.page.index] = fresh.order; delete lane.pending;
          continue;
        }
        pending.staged = false;
      }
      const item = pending.node, domain = normalizeShopDomain(storeRecord.domain);
      const legacyId = `${storeRecord.id}:${item.id.split('/').pop()}`;
      const scopedId = `${storeRecord.id}:${digest}:${item.id.split('/').pop()}`;
      let localId, existingOrder;
      for (const candidate of [legacyId, scopedId, ...Array.from({length: 63}, (_, index) => `${scopedId}:${index + 1}`)]) {
        const existing = await storage.get('orders', candidate);
        if (!existing || (existing.storeId === storeRecord.id && existing.remoteId === item.id && existing.remoteStoreDomain === domain)) {
          localId = candidate; existingOrder = existing; break;
        }
      }
      if (!localId) throw Object.assign(new Error('Order identity slots are occupied. Review local history before retrying.'), {status: 409});
      const order = {id: localId, remoteId: item.id, remoteStoreDomain: domain, name: item.name, storeId: storeRecord.id,
        createdAt: item.createdAt, remoteUpdatedAt: item.updatedAt, total: item.currentTotalPriceSet?.shopMoney?.amount,
        currency: item.currentTotalPriceSet?.shopMoney?.currencyCode, financialStatus: item.displayFinancialStatus,
        fulfillmentStatus: item.displayFulfillmentStatus, lineItems: pending.resolved, lineItemsIncomplete: false,
        ...(existingOrder?.reviewStatus ? {reviewStatus: preservesOrderReview(existingOrder, {lineItems: pending.resolved}) ? existingOrder.reviewStatus : 'new'} : {})};
      lane.page.index++; delete lane.pending;
      if (existingOrder?.remoteUpdatedAt && item.updatedAt && Date.parse(existingOrder.remoteUpdatedAt) > Date.parse(item.updatedAt)) {
        await persist(); budget.completed--; continue;
      }
      await persist(order, existingOrder); orders.push(order); budget.completed--;
    }
    // A full page can finish exactly at the completion budget boundary.
    if (lane.page && lane.page.index === lane.page.nodes.length) {
      const info = lane.page.pageInfo;
      if (info.hasNextPage) {
        if (info.endCursor === lane.after || lane.cursors.includes(info.endCursor)) throw Object.assign(new Error('Shopify returned an invalid orders cursor'), {invalidOrderPage: true});
        lane.after = info.endCursor; lane.cursors = [...lane.cursors.slice(-31), lane.after];
      } else lane.done = true;
      delete lane.page;
    }
    if (laneName === 'recent' && lane.done) {checkpoint.highWatermark = lane.upper; checkpoint.recent = null;}
    await persist();
    return orders;
  } catch (error) {
    if (error.invalidOrderPage) {delete lane.page; delete lane.pending;}
    if (!commitFailed && error.code !== 'REVISION_CONFLICT') await persist();
    throw error;
  }
}

export { API_VERSION };
