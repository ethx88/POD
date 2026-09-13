import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import sharp from 'sharp';

const API_VERSION = '2026-07';
const MEDIA_NORMALIZATION_VERSION = 'webp-v1';
const APPROVED_MOCKUP_STATUSES = new Set(['approved', 'ready']);
const MAX_SHOPIFY_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_SHOPIFY_IMAGE_EDGE = 2048;
const MEDIA_STATUS_BACKOFF_MS = [1000, 2000, 4000];
const REQUEST_RETRY_BACKOFF_MS = [250, 1000];
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const MAX_RETRY_AFTER_MS = 5000;
const syncLocks = new Map();
const clientCredentialTokens = new Map();

export function normalizeShopDomain(value) {
  if (typeof value !== 'string') throw new Error('Shop domain is required');
  const input = value.trim().toLowerCase();
  const domain = input.replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw new Error('Use a valid *.myshopify.com domain');
  return domain;
}

async function responseValue(response) {
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : {}; } catch { value = {}; }
  return value;
}

function requestError(response, value) {
  const errors = Array.isArray(value?.errors) ? value.errors.map(error => error.message || String(error)).join('; ') : value?.errors;
  return new Error(value?.error_description || errors || `Shopify request failed (${response.status})`);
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
  const secret = await storage.getSecret('store', storeRecord.id);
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
    grant_type: 'client_credentials', client_id: storeRecord.clientId, client_secret: secret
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

async function graphql(storeRecord, storage, query, variables = {}, signal) {
  const domain = normalizeShopDomain(storeRecord.domain);
  const token = await accessToken(storeRecord, storage, signal);
  const retryable = !/^\s*mutation\b/.test(query);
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

async function findProductMediaByFilename(storeRecord, storage, productId, filename, signal) {
  let after = null;
  const matches = [];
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
    for (const media of data.product.media?.nodes || []) {
      const filenames = [media.originalSource?.url, media.image?.url].map(mediaFilename);
      if (filenames.includes(filename)) matches.push(media);
    }
    const pageInfo = data.product.media?.pageInfo || {};
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
    if (!after || seenCursors.has(after)) throw new Error('Shopify returned an invalid product media cursor');
    seenCursors.add(after);
  }
  return matches.find(media => media.status === 'READY') || matches.find(media => media.status !== 'FAILED') || matches[0] || null;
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
  const normalized = String(productId).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 220);
  return `pod-studio-${normalized || crypto.createHash('sha256').update(String(productId)).digest('hex').slice(0, 20)}`;
}

function normalizedSizes(product) {
  return [...new Set((product.sizes || []).map(String).map(value => value.trim()).filter(Boolean))];
}

function compareCanonical(left, right) {
  const leftJson = JSON.stringify(left);
  const rightJson = JSON.stringify(right);
  return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0;
}

function remoteProductFingerprint(product) {
  const options = (product.options || []).map(option => ({
    name: String(option.name || ''),
    values: (option.optionValues || []).map(value => String(value.name || '')).sort()
  })).sort(compareCanonical);
  const variants = (product.variants?.nodes || []).map(variant => ({
    price: String(variant.price ?? ''),
    selectedOptions: (variant.selectedOptions || []).map(option => ({
      name: String(option.name || ''),
      value: String(option.value || '')
    })).sort(compareCanonical)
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
  return `owned-v1:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

async function remoteProductState(storeRecord, storage, identifier, signal) {
  const data = await graphql(storeRecord, storage, `
    query PodStudioRemoteProduct($identifier: ProductIdentifierInput!) {
      product: productByIdentifier(identifier: $identifier) {
        id title descriptionHtml tags status handle updatedAt
        options { id name optionValues { id name } }
        variants(first: 100) { nodes { id price inventoryPolicy selectedOptions { name value } } pageInfo { hasNextPage } }
      }
    }`, { identifier }, signal);
  return data.product;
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
    if (staleIds.length) {
      const removed = await graphql(storeRecord, storage, `
        mutation PodStudioVariantDelete($productId: ID!, $variantIds: [ID!]!) {
          productVariantsBulkDelete(productId: $productId, variantsIds: $variantIds) { userErrors { field message } }
        }`, { productId: remoteProduct.id, variantIds: staleIds }, signal);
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
      }`, { productId: remoteProduct.id, options: [{ name: 'Size', values: sizes.map(name => ({ name })) }] }, signal);
    assertNoUserErrors(created.productOptionsCreate, 'productOptionsCreate');
    remoteProduct = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal);
    if (!remoteProduct) throw new Error('Shopify product disappeared while creating its Size option');
    existing = remoteProduct.variants?.nodes || [];
    sizeOption = remoteProduct.options?.find(option => option.name === 'Size');
    if (!sizeOption) throw new Error('Shopify did not create the Size option');
  } else {
    const knownValues = new Set((sizeOption.optionValues || []).map(value => value.name));
    const valuesToAdd = sizes.filter(size => !knownValues.has(size)).map(name => ({ name }));
    if (valuesToAdd.length) {
      const updated = await graphql(storeRecord, storage, `
        mutation PodStudioOptionValues($productId: ID!, $option: OptionUpdateInput!, $valuesToAdd: [OptionValueCreateInput!]) {
          productOptionUpdate(
            productId: $productId
            option: $option
            optionValuesToAdd: $valuesToAdd
            variantStrategy: LEAVE_AS_IS
          ) { userErrors { field message } }
        }`, { productId: remoteProduct.id, option: { id: sizeOption.id }, valuesToAdd }, signal);
      assertNoUserErrors(updated.productOptionUpdate, 'productOptionUpdate');
      remoteProduct = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal);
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
  if (updates.length) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantPrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variants: updates }, signal);
    assertNoUserErrors(data.productVariantsBulkUpdate, 'productVariantsBulkUpdate');
  }
  const creates = sizes.filter(size => !bySize.has(size)).map(size => ({ price, optionValues: [{ optionName: 'Size', name: size }] }));
  if (creates.length) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkCreate(productId: $productId, variants: $variants) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variants: creates }, signal);
    assertNoUserErrors(data.productVariantsBulkCreate, 'productVariantsBulkCreate');
  }
  const desired = new Set(sizes);
  const staleIds = existing.filter(variant => {
    const currentSize = variant.selectedOptions?.find(option => option.name === 'Size')?.value;
    return !desired.has(currentSize);
  }).map(variant => variant.id);
  if (staleIds.length) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioVariantDelete($productId: ID!, $variantIds: [ID!]!) {
        productVariantsBulkDelete(productId: $productId, variantsIds: $variantIds) { userErrors { field message } }
      }`, { productId: remoteProduct.id, variantIds: staleIds }, signal);
    assertNoUserErrors(data.productVariantsBulkDelete, 'productVariantsBulkDelete');
  }
  const staleValueIds = (sizeOption?.optionValues || [])
    .filter(value => value.id && !desired.has(value.name))
    .map(value => value.id);
  if (staleValueIds.length) {
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioOptionValueDelete($productId: ID!, $option: OptionUpdateInput!, $valueIdsToDelete: [ID!]) {
        productOptionUpdate(
          productId: $productId
          option: $option
          optionValuesToDelete: $valueIdsToDelete
          variantStrategy: LEAVE_AS_IS
        ) { userErrors { field message } }
      }`, { productId: remoteProduct.id, option: { id: sizeOption.id }, valueIdsToDelete: staleValueIds }, signal);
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

function preflightError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function normalizeMockupAsset(asset, mockupId) {
  let bytes;
  try { bytes = await fs.readFile(asset.path); }
  catch { throw preflightError(`Không tìm thấy tệp ảnh của mockup ${mockupId}.`); }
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

async function prepareMockupMedia(product, storage) {
  if (!['ready', 'synced'].includes(product.status)) {
    throw preflightError('Sản phẩm phải ở trạng thái sẵn sàng trước khi đồng bộ Shopify.');
  }
  const allMockups = await storage.list('mockups');
  let mockups;
  if (Array.isArray(product.mockupIds)) {
    const selectedIds = [...new Set(product.mockupIds)];
    if (!selectedIds.length) throw preflightError('Hãy chọn ít nhất một mockup đã duyệt hoặc sẵn sàng trước khi đồng bộ Shopify.');
    mockups = selectedIds.map(id => {
      const mockup = allMockups.find(candidate => candidate.id === id && candidate.productId === product.id);
      if (!mockup) throw preflightError(`Không tìm thấy mockup đã chọn ${String(id)} trong sản phẩm này.`);
      if (!APPROVED_MOCKUP_STATUSES.has(mockup.status)) throw preflightError(`Mockup ${mockup.id} chưa được duyệt hoặc chưa sẵn sàng.`);
      return mockup;
    });
  } else {
    mockups = allMockups.filter(mockup => mockup.productId === product.id && APPROVED_MOCKUP_STATUSES.has(mockup.status));
  }
  if (!mockups.length) throw preflightError('Hãy chọn ít nhất một mockup đã duyệt hoặc sẵn sàng trước khi đồng bộ Shopify.');

  const prepared = new Map();
  for (const mockup of mockups) {
    const assetId = assetIdFromUrl(mockup.imageUrl);
    if (!assetId) throw preflightError(`Mockup ${mockup.id} không tham chiếu đến ảnh cục bộ hợp lệ.`);
    const asset = await storage.assetById(assetId);
    if (!asset) throw preflightError(`Không tìm thấy tệp ảnh của mockup ${mockup.id}.`);
    const normalized = await normalizeMockupAsset(asset, mockup.id);
    prepared.set(normalized.checkpointKey, normalized);
  }
  return [...prepared.values()];
}

async function syncShopifyProductUnlocked(storeRecord, product, storage, { publish = false, signal } = {}) {
  const mapId = `${storeRecord.id}:${product.id}`;
  let mapping = await storage.get('remoteMaps', mapId);
  const preparedMedia = await prepareMockupMedia(product, storage);
  const handle = stableHandle(product.id);
  const sizes = normalizedSizes(product);
  const input = {
    title: product.title,
    descriptionHtml: product.description || '',
    tags: Array.isArray(product.tags) ? product.tags : [],
    status: publish === true ? 'ACTIVE' : 'DRAFT',
    handle,
    ...(sizes.length ? { productOptions: [{ name: 'Size', values: sizes.map(name => ({ name })) }] } : {})
  };
  let remoteProduct;
  let syncAttemptStarted = false;
  try {
    if (mapping?.remoteId) {
    if (mapping.syncInProgress) {
      throw Object.assign(new Error('The previous Shopify sync was interrupted. Review the remote product and reset the sync state before retrying.'), { status: 409 });
    }
    const current = await remoteProductState(storeRecord, storage, { id: mapping.remoteId }, signal);
    if (!current) throw Object.assign(new Error('The mapped Shopify product no longer exists'), { status: 409 });
    if (mapping.needsReconcile && !mapping.remoteUpdatedAt) {
      throw Object.assign(new Error('The previous Shopify sync state is unknown. Review the remote product before retrying.'), { status: 409 });
    }
    if (mapping.remoteUpdatedAt && current.updatedAt !== mapping.remoteUpdatedAt
      && (!mapping.remoteFingerprint || remoteProductFingerprint(current) !== mapping.remoteFingerprint)) {
      throw Object.assign(new Error('The Shopify product changed remotely. Review it before syncing again.'), { status: 409 });
    }
    await storage.upsert('remoteMaps', { ...mapping, syncInProgress: true, needsReconcile: false, lastError: undefined });
    syncAttemptStarted = true;
    const data = await graphql(storeRecord, storage, `
      mutation PodStudioProductUpdate($product: ProductUpdateInput!) {
        productUpdate(product: $product) { product { id title status updatedAt } userErrors { field message } }
      }`, { product: { id: mapping.remoteId, ...input, productOptions: undefined } }, signal);
    remoteProduct = assertNoUserErrors(data.productUpdate, 'productUpdate').product;
    } else {
    remoteProduct = await remoteProductState(storeRecord, storage, { handle }, signal);
    if (!remoteProduct) {
      const data = await graphql(storeRecord, storage, `
        mutation PodStudioProductCreate($product: ProductCreateInput!) {
          productCreate(product: $product) { product { id title status updatedAt } userErrors { field message } }
        }`, { product: input }, signal);
      remoteProduct = assertNoUserErrors(data.productCreate, 'productCreate').product;
      if (!remoteProduct?.id) throw new Error('Shopify returned no product ID');
    }
    mapping = { id: mapId, storeId: storeRecord.id, productId: product.id, remoteId: remoteProduct.id, handle, createdAt: new Date().toISOString(), syncInProgress: true };
    await storage.upsert('remoteMaps', mapping);
    syncAttemptStarted = true;
    }
    const detailed = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal);
    await syncVariants(storeRecord, storage, detailed, product, signal);

    const checkpoint = await storage.get('remoteMaps', mapId);
    const previousMedia = new Set(checkpoint?.mediaAssetIds || []);
    const mediaAssetIds = [...previousMedia];
    const pendingMedia = { ...(checkpoint?.pendingMedia || {}) };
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
      await storage.upsert('remoteMaps', { ...(await storage.get('remoteMaps', mapId)), mediaAssetIds, pendingMedia, syncInProgress: true, updatedAt: new Date().toISOString() });
    }
    const finalRemote = await remoteProductState(storeRecord, storage, { id: remoteProduct.id }, signal);
    await storage.upsert('remoteMaps', {
      ...(await storage.get('remoteMaps', mapId)),
      remoteUpdatedAt: finalRemote.updatedAt,
      remoteFingerprint: remoteProductFingerprint(finalRemote),
      mediaAssetIds,
      pendingMedia,
      syncInProgress: false,
      needsReconcile: false,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    });
    return { remoteId: remoteProduct.id, status: remoteProduct.status, title: remoteProduct.title };
  } catch (error) {
    if (syncAttemptStarted) {
      const failedMapping = await storage.get('remoteMaps', mapId);
      let remoteUpdatedAt = failedMapping?.remoteUpdatedAt;
      try { remoteUpdatedAt = (await remoteProductState(storeRecord, storage, { id: failedMapping.remoteId }, signal))?.updatedAt || remoteUpdatedAt; } catch {}
      await storage.upsert('remoteMaps', { ...failedMapping, remoteUpdatedAt, syncInProgress: false, needsReconcile: true, lastError: String(error?.message || error).slice(0, 500), updatedAt: new Date().toISOString() });
    }
    throw error;
  }
}

export async function syncShopifyProduct(storeRecord, product, storage, options = {}) {
  const key = `${storeRecord.id}:${product.id}`;
  return await withSyncLock(key, () => syncShopifyProductUnlocked(storeRecord, product, storage, options));
}

async function withSyncLock(key, operation) {
  const previous = syncLocks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  syncLocks.set(key, current);
  try { return await current; } finally { if (syncLocks.get(key) === current) syncLocks.delete(key); }
}

export async function reconcileShopifyProduct(storeRecord, product, storage, { expectedRemoteUpdatedAt, signal } = {}) {
  const mapId = `${storeRecord.id}:${product.id}`;
  return await withSyncLock(mapId, async () => {
    const mapping = await storage.get('remoteMaps', mapId);
    if (!mapping?.remoteId) {
      throw Object.assign(new Error('No Shopify product mapping exists for this product.'), { status: 409 });
    }
    const current = await remoteProductState(storeRecord, storage, { id: mapping.remoteId }, signal);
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
    const pendingMedia = Object.fromEntries(Object.entries(mapping.pendingMedia || {})
      .filter(([, pending]) => !(pending && typeof pending === 'object' && pending.unresolved)));
    await storage.upsert('remoteMaps', {
      ...mapping,
      remoteUpdatedAt: current.updatedAt,
      remoteFingerprint: remoteProductFingerprint(current),
      pendingMedia,
      syncInProgress: false,
      needsReconcile: false,
      lastError: undefined,
      updatedAt: new Date().toISOString()
    });
    return { ...result, reconciled: true };
  });
}

export async function attachShopifyCustomizer(storeRecord, product, storage, { endpoint, token, signal } = {}) {
  const mapping = await storage.get('remoteMaps', `${storeRecord.id}:${product.id}`);
  if (!mapping?.remoteId || !/^gid:\/\/shopify\/Product\/\d+$/.test(mapping.remoteId)) {
    throw Object.assign(new Error('No mapped Shopify product exists for this product.'), { status: 409 });
  }
  let endpointUrl;
  try { endpointUrl = new URL(endpoint); } catch { throw preflightError('Customizer endpoint must be a valid HTTPS URL.'); }
  if (endpointUrl.protocol !== 'https:') throw preflightError('Customizer endpoint must be a valid HTTPS URL.');
  if (typeof token !== 'string' || !token.trim() || token.length > 4096) {
    throw preflightError('Customizer public token is required.');
  }
  const data = await graphql(storeRecord, storage, `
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
    }] }, signal);
  const payload = assertNoUserErrors(data.metafieldsSet, 'metafieldsSet');
  const metafieldId = payload.metafields?.[0]?.id;
  if (!metafieldId) throw new Error('Shopify returned no customizer metafield ID');
  return { id: metafieldId, productId: mapping.remoteId };
}

async function orderLineItems(storeRecord, storage, order, signal) {
  const lineItems = [...(order.lineItems?.nodes || [])];
  let pageInfo = order.lineItems?.pageInfo || {};
  const seenCursors = new Set();
  while (pageInfo.hasNextPage) {
    const after = pageInfo.endCursor;
    if (!after || seenCursors.has(after)) throw new Error(`Shopify returned an invalid line-item cursor for order ${order.id}`);
    seenCursors.add(after);
    const data = await graphql(storeRecord, storage, `
      query PodStudioOrderLineItems($id: ID!, $after: String) {
        order: node(id: $id) {
          ... on Order {
            lineItems(first: 100, after: $after) {
              nodes { id title quantity sku customAttributes { key value } }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      }`, { id: order.id, after }, signal);
    if (!data.order) throw new Error(`Shopify order ${order.id} disappeared while reading line items`);
    lineItems.push(...(data.order.lineItems?.nodes || []));
    pageInfo = data.order.lineItems?.pageInfo || {};
  }
  return lineItems;
}

export async function readShopifyOrders(storeRecord, storage, signal) {
  const orders = [];
  let after = null;
  const seenCursors = new Set();
  while (true) {
    const data = await graphql(storeRecord, storage, `
      query PodStudioOrders($after: String) {
        orders(first: 50, after: $after, sortKey: CREATED_AT, reverse: true) {
          nodes {
            id name createdAt displayFinancialStatus displayFulfillmentStatus
            currentTotalPriceSet { shopMoney { amount currencyCode } }
            lineItems(first: 100) { nodes { id title quantity sku customAttributes { key value } } pageInfo { hasNextPage endCursor } }
          }
          pageInfo { hasNextPage endCursor }
        }
      }`, { after }, signal);
    for (const item of data.orders.nodes || []) {
      const lineItems = [];
      for (const line of await orderLineItems(storeRecord, storage, item, signal)) {
        const customizationToken = line.customAttributes?.find(attribute => attribute.key === '_pod_customization_token')?.value;
        let customizationSnapshotId;
        if (customizationToken) {
          const tokenHash = crypto.createHash('sha256').update(customizationToken).digest('hex');
          const snapshotId = await storage.getSecret('storefront-snapshot', tokenHash);
          const snapshot = snapshotId ? await storage.get('customizations', snapshotId) : null;
          if (snapshot?.kind === 'snapshot') customizationSnapshotId = snapshot.id;
        }
        lineItems.push({ ...line, ...(customizationSnapshotId ? { customizationSnapshotId } : {}) });
      }
      const localId = `${storeRecord.id}:${String(item.id).split('/').pop()}`;
      const existingOrder = await storage.get('orders', localId);
      const order = {
        id: localId, remoteId: item.id, name: item.name, storeId: storeRecord.id, createdAt: item.createdAt,
        total: item.currentTotalPriceSet?.shopMoney?.amount,
        currency: item.currentTotalPriceSet?.shopMoney?.currencyCode,
        financialStatus: item.displayFinancialStatus,
        fulfillmentStatus: item.displayFulfillmentStatus,
        lineItems,
        lineItemsIncomplete: false,
        ...(existingOrder?.reviewStatus ? { reviewStatus: existingOrder.reviewStatus } : {})
      };
      orders.push(await storage.upsert('orders', order));
    }
    if (!data.orders.pageInfo?.hasNextPage) break;
    after = data.orders.pageInfo.endCursor;
    if (!after || seenCursors.has(after)) throw new Error('Shopify returned an invalid orders cursor');
    seenCursors.add(after);
  }
  return orders;
}

export { API_VERSION };
