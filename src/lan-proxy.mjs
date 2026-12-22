import http from 'node:http';
import net from 'node:net';

function sendProxyError(res, status, message) {
  if (res.headersSent) { res.destroy(); return; }
  const body = JSON.stringify({ error: message });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** HTTP + WebSocket reverse proxy whose local address can be filtered per adapter. */
export function createLanProxy({
  resolveTarget,
  isAddressDisabled,
  upstreamName = 'OpenCode service',
  noTargetError = 'No upstream target is available',
} = {}) {
  const getTarget = resolveTarget || (() => null);
  const sockets = new Map();
  const blocked = (address) => Boolean(isAddressDisabled?.(address));
  const server = http.createServer((req, res) => {
    if (blocked(req.socket.localAddress)) {
      req.socket.destroy();
      return;
    }
    const target = getTarget();
    if (!target) {
      sendProxyError(res, 502, noTargetError);
      return;
    }
    const proxyReq = http.request({
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
    });
    proxyReq.on('response', (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', (error) => {
      sendProxyError(res, 502, `${upstreamName} is unreachable: ${error.message}`);
    });
    res.on('close', () => {
      if (!res.writableEnded) proxyReq.destroy();
    });
    req.on('error', () => proxyReq.destroy());
    req.pipe(proxyReq);
  });

  server.on('connection', (socket) => {
    if (blocked(socket.localAddress)) {
      socket.destroy();
      return;
    }
    sockets.set(socket, socket.localAddress);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req, socket, head) => {
    if (blocked(socket.localAddress)) {
      socket.destroy();
      return;
    }
    const target = getTarget();
    if (!target) {
      try { socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); } catch {}
      socket.destroy();
      return;
    }
    const upstream = net.connect({ host: target.host, port: target.port });
    upstream.setNoDelay(true);
    socket.setNoDelay(true);
    upstream.on('connect', () => {
      let raw = `${req.method || 'GET'} ${req.url || '/'} HTTP/1.1\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      }
      raw += '\r\n';
      upstream.write(raw);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const tearDown = () => { socket.destroy(); upstream.destroy(); };
    upstream.on('error', tearDown);
    socket.on('error', tearDown);
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
  });

  server.on('clientError', (_error, socket) => {
    try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {}
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  server.destroyConnections = () => {
    for (const socket of [...sockets.keys()]) socket.destroy();
    sockets.clear();
  };
  server.destroyConnectionsForAddress = (address) => {
    for (const [socket, localAddress] of [...sockets.entries()]) {
      if (localAddress === address) socket.destroy();
    }
  };
  return server;
}
