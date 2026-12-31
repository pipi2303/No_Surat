// Bootstrap for a disposable server only. The test driver uses its own direct DB connection.
import assert from 'node:assert/strict';
import { createServer, connect, type Socket } from 'node:net';
import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { once } from 'node:events';

assert.equal(process.env.QA_STABILITY, 'disposable');
assert.equal(process.env.SQL_HOST, '127.0.0.1');
const port = Number(process.env.PGPORT);
assert(Number.isInteger(port) && port > 0);
const links = new Set<Socket>();
let offline = false;
const bridge = createServer(client => {
  if (offline) return client.destroy();
  const upstream = connect(port, '127.0.0.1');
  for (const socket of [client, upstream]) {
    links.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      links.delete(socket);
      client.destroy();
      upstream.destroy();
    });
  }
  client.pipe(upstream).pipe(client);
});
bridge.listen(0,'127.0.0.1');
await once(bridge, 'listening');
const address = bridge.address();
assert(address && typeof address !== 'string');
process.env.PGPORT = String(address.port);
setInterval(() => {
  const requested = existsSync('qa-disconnect');
  if (requested === offline) return;
  offline = requested;
  if (offline) {
    for (const link of links) link.destroy();
    writeFileSync('qa-disconnected','');
  } else unlinkSync('qa-disconnected');
}, 20).unref();
await import('../server.ts');
