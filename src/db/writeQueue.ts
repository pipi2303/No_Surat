// Local admission control only. PostgreSQL still enforces quotas and numbering across replicas.
export class QueueBusy extends Error {}

export class TenantWriteQueue {
  private readonly queues = new Map<number, Set<() => void>>();

  constructor(private readonly maxWaiting = 64, private readonly waitMs = 15000) {}

  async run<T>(tenant: number, task: () => Promise<T>): Promise<T> {
    let queue = this.queues.get(tenant);
    if (!queue) {
      queue = new Set();
      this.queues.set(tenant, queue);
    } else {
      if (queue.size >= this.maxWaiting) throw new QueueBusy();
      const waiting = queue;
      await new Promise<void>((resolve, reject) => {
        const next = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waiting.delete(next);
          reject(new QueueBusy());
        }, this.waitMs);
        waiting.add(next);
      });
    }
    try {
      return await task();
    } finally {
      const next = queue.values().next().value;
      if (next) {
        queue.delete(next);
        next();
      } else {
        this.queues.delete(tenant);
      }
    }
  }
}

export function databaseFailure(error: unknown): string | undefined {
  for (let i = 0; i < 6 && error instanceof Error; i++) {
    if (error instanceof QueueBusy) return 'queue_busy';
    const code = (error as NodeJS.ErrnoException).code;
    if (code && ['40001','40P01','55P03','57014','53300','57P01','57P03','08006',
      'ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE'].includes(code)) return code;
    if (/^(timeout exceeded when trying to connect|Connection terminated unexpectedly|Connection terminated due to connection timeout)$/i.test(error.message))
      return 'connection_unavailable';
    error = error.cause;
  }
}
