import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { performanceMonitor, Timing } from '../src/lib/performance.ts';
import { readCapacity } from '../src/middleware/readCapacity.ts';

test('timings report bounded nearest-rank P95, including long outliers', () => {
  const t = new Timing();
  assert.equal(t.toJSON().p95UpperMs,null);
  for (let i=0;i<19;i++) t.add(126);
  t.add(40001);
  assert.deepEqual(t.toJSON(),{count:20,p95UpperMs:250,maxMs:40001});
  t.add(45000);
  assert.equal(t.toJSON().p95UpperMs,45000);
});

test('admission failures, aborts and other 503s are separate, and paths are private', async () => {
  const monitor = performanceMonitor();
  const gate = readCapacity(1,1,10);
  const run = () => {
    const req = {method:'GET',path:'/letters',originalUrl:'/api/letters?search=SECRET'} as Request;
    const res = Object.assign(new EventEmitter(), {
      writableFinished:false, statusCode:200,
      status(code:number) { this.statusCode=code; return this; },
      json() { this.writableFinished=true; res.emit('finish'); res.emit('close'); },
    });
    const response = res as unknown as Response;
    monitor.middleware(req,response,()=>gate(req,response,()=>{req.route={path:'/api/letters'};}));
    return res;
  };
  const active = run();
  run();
  run();
  await sleep(30);
  active.status(503).json();
  run().emit('close');
  const report = monitor.flush();
  assert.equal(report.routes['GET /api/letters'].full,1);
  assert.equal(report.routes['GET /api/letters'].timeout,1);
  const letters = report.routes['GET /api/letters'];
  assert.equal(letters.other503,1);
  assert.equal(letters.aborted,1);
  assert.equal(letters.duration.count,4);
  assert.equal(letters.admission.count,4);
  assert(!JSON.stringify(report).includes('SECRET'));
  assert.deepEqual(monitor.flush().routes,{});
});

test('pg monitor preserves callback, promise and error results without SQL or values', async () => {
  const monitor = performanceMonitor();
  const client = {
    query(statement:unknown, cb?:Function) {
      if (cb) return cb(null,42);
      if (typeof statement === 'string') return Promise.reject(new Error('SECRET'));
      return Promise.resolve(42);
    },
  };
  monitor.observe(client as unknown as PoolClient);
  assert.equal(await client.query({text:'SELECT SECRET',values:['SECRET']}),42);
  assert.equal(client.query('UPDATE SECRET',(_:unknown,n:number)=>n),42);
  await assert.rejects(client.query('DELETE SECRET'),/SECRET/);
  const report = monitor.flush();
  assert.equal(report.queries.SELECT.duration.count,1);
  assert.equal(report.queries.UPDATE.duration.count,1);
  assert.equal(report.queries.DELETE.failed,1);
  assert(!JSON.stringify(report).includes('SECRET'));
});

test('closing HTTP server emits one sanitized report for a templated route', async () => {
  const {default:express} = await import('express');
  const app = express();
  const monitor = performanceMonitor();
  const reports:object[] = [];
  app.use('/api',monitor.middleware);
  app.get('/api/letters/:id',(_req,res)=>res.json({ok:true}));
  const server = app.listen(0,'127.0.0.1');
  monitor.start(server,{totalCount:0,idleCount:0,waitingCount:0} as import('pg').Pool,
    data=>reports.push(data));
  await once(server,'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const result = await fetch('http://127.0.0.1:'+address.port+'/api/letters/SECRET?query=PRIVATE',
      {headers:{Connection:'close'}});
    assert.equal(result.status,200);
    await result.text();
  } finally {
    const closed = once(server,'close');
    server.close();
    await closed;
  }
  assert.equal(reports.length,1);
  const json = JSON.stringify(reports[0]);
  assert(!/SECRET|PRIVATE/.test(json));
  assert.equal(JSON.parse(json).routes['GET /api/letters/:id'].duration.count,1);
});
