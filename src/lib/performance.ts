import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Server } from 'node:http';
import type { Pool, PoolClient } from 'pg';
import type { RequestHandler, Response } from 'express';

const bounds = [5,10,25,50,100,250,500,750,1000,1500,2000,3000,5000,10000,15000,30000,Infinity];
export class Timing {
  private bins = bounds.map(() => 0);
  count = 0;
  max = 0;
  add(ms: number) {
    this.count++;
    this.max = Math.max(this.max, Math.ceil(ms));
    this.bins[bounds.findIndex(bound => ms <= bound)]++;
  }
  toJSON() {
    let remaining = Math.ceil(this.count * .95);
    const bucket = bounds[this.bins.findIndex(n => (remaining -= n) <= 0)];
    return {count:this.count, p95UpperMs:this.count ? Math.min(bucket,this.max) : null, maxMs:this.max};
  }
}

const queueState = new WeakMap<Response, {wait:number; rejected?:'full'|'timeout'}>();
export function recordAdmission(res: Response, start: number, rejected?:'full'|'timeout') {
  queueState.set(res,{wait:performance.now()-start,rejected});
}

function endpoint() {
  return {duration:new Timing(), admission:new Timing(), full:0, timeout:0, other503:0, other5xx:0, aborted:0};
}

// Fixed labels only. Classification is approximate, never log the query itself.
export function queryGroup(text: string) {
  if (/\bfrom\s+"?letters\b/i.test(text)) {
    if (/\bilike\b/i.test(text)) return 'letterSearch';
    if (/\bgroup\s+by\b/i.test(text)) return 'letterSummary';
    if (/\bcount\s*\(/i.test(text)) return 'letterCount';
    return 'letterRead';
  }
  if (/\bfrom\s+"?tenants\b/i.test(text)) return /\bfor\s+share\b/i.test(text) ? 'tenantLock' : 'tenantLookup';
  if (/\blogin_sessions\b/i.test(text)) return 'session';
  if (/\b(?:numbering_counters|numbering_rules|letter_requests)\b/i.test(text)) return 'numbering';
  if (/\baudit_logs\b/i.test(text)) return 'audit';
  if (/\bletter_attachments\b/i.test(text)) return 'attachment';
  return 'other';
}

export function performanceMonitor() {
  const routes = new Map<string,ReturnType<typeof endpoint>>();
  const slowGroups = new Map<string,Timing>();
  const queries = new Map<string,{duration:Timing; slow:number; failed:number}>();
  let accepted = 0, socketErrors = 0, peakWaiting = 0, peakBusy = 0;
  const middleware: RequestHandler = (req,res,next) => {
    const start = performance.now();
    // Only static router prefixes and Express route definitions are safe labels.
    const prefix = /^\/(security|platform|custom-roles|subscriptions)(?:\/|$)/i.exec(req.path)?.[1]?.toLowerCase();
    // A rejection before routing has no req.route. Never substitute the raw URL.
    const earlyRoute = ['/letters','/reports','/dashboard','/health'].find(path =>
      req.path.toLowerCase().replace(/\/$/,'') === path);
    const fallback = earlyRoute ? '/api'+earlyRoute :
      /^\/letters\/[^/]+\/register\/?$/i.test(req.path) ? '/api/letters/:id/register' : 'unmatched';
    const method = ['GET','POST','PUT','PATCH','DELETE','HEAD'].includes(req.method) ? req.method : 'OTHER';
    const done = () => {
      res.off('finish',done);
      res.off('close',done);
      const pattern = req.route?.path;
      const route = typeof pattern === 'string' ? (prefix ? '/api/'+prefix : '') + pattern : fallback;
      const key = method+' '+route;
      const row = routes.get(key) ?? endpoint();
      routes.set(key,row);
      row.duration.add(performance.now()-start);
      const gate = queueState.get(res);
      if (gate) row.admission.add(gate.wait);
      if (!res.writableFinished) row.aborted++;
      else if (gate?.rejected) row[gate.rejected]++;
      else if (res.statusCode === 503) row.other503++;
      else if (res.statusCode >= 500) row.other5xx++;
    };
    res.once('finish',done);
    res.once('close',done);
    next();
  };

  function observe(client: PoolClient) {
    const original = client.query;
    // Preserve pg's callback and promise interfaces. Do not retain text or parameters.
    client.query = function(this:PoolClient, ...args:unknown[]) {
      const config = args[0] as {text?:string;submit?:unknown} | string;
      if (typeof config !== 'string' && config?.submit) return Reflect.apply(original,this,args);
      const text = typeof config === 'string' ? config : config?.text;
      const kind = /^\s*(SELECT|UPDATE|INSERT|DELETE|WITH|BEGIN|SET|COMMIT|ROLLBACK)\b/i.exec(text ?? '')?.[1].toUpperCase() ?? 'OTHER';
      const start = performance.now();
      function finish(failed:boolean) {
        const row = queries.get(kind) ?? {duration:new Timing(),slow:0,failed:0};
        queries.set(kind,row);
        const ms = performance.now()-start;
        row.duration.add(ms);
        if (ms >= 500) {
          row.slow++;
          const group = kind + '.' + queryGroup(text ?? '');
          const timing = slowGroups.get(group) ?? new Timing();
          timing.add(ms);
          slowGroups.set(group,timing);
        }
        if (failed) row.failed++;
      }
      const cb = args.at(-1);
      if (typeof cb === 'function') {
        args[args.length-1] = function(this:unknown,...values:unknown[]) {
          finish(Boolean(values[0]));
          return Reflect.apply(cb,this,values);
        };
      }
      try {
        const result = Reflect.apply(original,this,args);
        if (result?.then) result.then(() => finish(false), () => finish(true));
        return result;
      } catch (err) {
        finish(true);
        throw err;
      }
    } as PoolClient['query'];
  }

  function flush() {
    const report = {routes:Object.fromEntries(routes),queries:Object.fromEntries(queries),
      slowGroups:Object.fromEntries(slowGroups),
      accepted,socketErrors,peakWaiting,peakBusy};
    routes.clear();
    queries.clear();
    slowGroups.clear();
    accepted = socketErrors = peakWaiting = peakBusy = 0;
    return report;
  }

  function start(server:Server,pool:Pool,emit:(report:object)=>void) {
    const delay = monitorEventLoopDelay({resolution:20});
    delay.enable();
    server.on('connection',socket => {
      accepted++;
      socket.once('error',() => { socketErrors++; });
    });
    const sample = setInterval(() => {
      peakWaiting = Math.max(peakWaiting,pool.waitingCount);
      peakBusy = Math.max(peakBusy,pool.totalCount-pool.idleCount);
    },250).unref();
    const report = () => {
      const data = flush();
      if (data.accepted || data.socketErrors || Object.keys(data.routes).length || Object.keys(data.queries).length)
        emit({...data,loopP95Ms:Math.round(delay.percentile(95)/1e6),loopMaxMs:Math.round(delay.max/1e6),
          rssMiB:Math.round(process.memoryUsage.rss()/1048576)});
      delay.reset();
    };
    const timer = setInterval(report,60000).unref();
    server.once('close',() => {
      clearInterval(timer);
      clearInterval(sample);
      report();
      delay.disable();
    });
  }
  return {middleware,observe,flush,start};
}
