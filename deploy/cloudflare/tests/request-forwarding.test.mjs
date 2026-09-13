import assert from 'node:assert/strict';
import test from 'node:test';

import { forwardedContainerRequest } from '../src/request-forwarding.ts';

test('Cloud entry overwrites a spoofed internal client IP with Cloudflare metadata', () => {
  const forwarded = forwardedContainerRequest(new Request('https://custom.example/api/customize/snapshots', {
    method: 'POST',
    headers: {
      'cf-connecting-ip': '2001:db8::10',
      'x-pod-client-ip': '192.0.2.99',
      'content-type': 'application/json',
    },
    body: '{}',
  }));
  assert.equal(forwarded.headers.get('x-pod-client-ip'), '2001:db8::10');
});

test('Cloud entry removes the internal client IP when trusted metadata is absent or invalid', () => {
  for (const clientIp of [null, 'spoofed-address']) {
    const headers = new Headers({ 'x-pod-client-ip': '192.0.2.99' });
    if (clientIp) headers.set('cf-connecting-ip', clientIp);
    const forwarded = forwardedContainerRequest(new Request('https://custom.example/health', { headers }));
    assert.equal(forwarded.headers.has('x-pod-client-ip'), false);
  }
});
