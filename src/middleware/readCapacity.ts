import { recordAdmission } from '../lib/performance.ts';
import type { RequestHandler } from 'express';

// No queued request owns a DB connection. Other endpoints still share the pool.
export function readCapacity(poolSize: number, maxWaiting = 256, waitMs = 15000): RequestHandler {
  const slots = Math.max(1, poolSize);
  const readLimit = Math.max(1, slots - Math.ceil(slots / 5));
  const reads = new Set<() => void>();
  const writes = new Set<() => void>();
  let active = 0, reading = 0;
  let lastWrite = false;

  function drain() {
    while (active < slots) {
      const canRead = reads.size && reading < readLimit;
      // Prioritize publication until its reserved share is occupied, then alternate.
      const preferWrite = !canRead || active - reading < slots - readLimit || !lastWrite;
      const queue = writes.size && preferWrite ? writes : canRead ? reads : undefined;
      const start = queue?.values().next().value;
      if (!start) return;
      start();
    }
  }

  return (req, res, next) => {
    const write = req.method === 'POST' && /^\/letters(?:\/[^/]+\/register)?\/?$/i.test(req.path);
    if (!write && (!['GET','HEAD'].includes(req.method) || !/^\/(dashboard|letters|reports)\/?$/i.test(req.path))) {
      return next();
    }
    const queue = write ? writes : reads;
    const entered = performance.now();
    const busy = (reason: 'full'|'timeout') => {
      recordAdmission(res,entered,reason);
      res.setHeader?.('Retry-After', '2');
      res.status(503).json({error: 'Layanan sementara sibuk. Silakan coba kembali.'});
    };
    if (queue.size >= maxWaiting && (active >= slots || (!write && reading >= readLimit))) return busy('full');
    const cancel = () => {
      clearTimeout(timer);
      queue.delete(start);
      res.off('close', cancel);
    };
    const start = () => {
      cancel();
      recordAdmission(res,entered);
      lastWrite = write;
      active++;
      if (!write) reading++;
      const release = () => {
        res.off('finish', release);
        res.off('close', release);
        active--;
        if (!write) reading--;
        drain();
      };
      res.once('finish', release);
      res.once('close', release);
      next();
    };
    const timer = setTimeout(() => { cancel(); busy('timeout'); }, waitMs);
    res.once('close', cancel);
    queue.add(start);
    drain();
  };
}
