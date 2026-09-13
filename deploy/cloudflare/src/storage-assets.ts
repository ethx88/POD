const ASSET_ID_PATTERN = /^[0-9a-f-]{36}$/i;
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
      await bindings.DB.prepare('INSERT INTO assets(id,name,mime_type,object_key,created_at) VALUES(?,?,?,?,?)').bind(id, name, mimeType, objectKey, createdAt).run();
    } catch (cause) {
      await bindings.ASSETS.delete(objectKey);
      throw cause;
    }
    return json({ stored: true }, 201);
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
