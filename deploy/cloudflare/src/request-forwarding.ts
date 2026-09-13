export function forwardedContainerRequest(request: Request) {
  const headers = new Headers(request.headers);
  headers.delete('x-pod-client-ip');
  const clientIp = request.headers.get('cf-connecting-ip') || '';
  if (/^[0-9a-f:.]{2,45}$/i.test(clientIp)) headers.set('x-pod-client-ip', clientIp);
  return new Request(request, { headers });
}
