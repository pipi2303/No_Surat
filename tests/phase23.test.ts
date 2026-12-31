import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Request, Response } from 'express';
import { readCapacity } from '../src/middleware/readCapacity.ts';

function setup(wait = 1000) {
  const gate = readCapacity(2, 2, wait);
  const calls: string[] = [];
  const request = (id: string, method = 'GET', path = '/letters') => {
    const res = Object.assign(new EventEmitter(), {
      status(code: number) { calls.push(id + ':' + code); return this; },
      json() {},
    });
    gate({method, path} as Request, res as unknown as Response, () => calls.push(id));
    return res;
  };
  return {calls, request};
}

test('reads wait FIFO while writes proceed and a closed request releases only once', () => {
  const {calls, request} = setup();
  const first = request('one');
  const second = request('two', 'HEAD', '/dashboard/');
  const third = request('three', 'GET', '/reports');
  request('overflow');
  const create = request('create','POST');
  request('publish','POST','/letters/1/register');
  assert.deepEqual(calls,['one','overflow:503','create']);
  create.emit('finish');
  assert.equal(calls.at(-1),'publish');
  first.emit('finish');
  first.emit('close');
  assert.equal(calls.at(-1),'two');
  second.emit('close');
  assert.equal(calls.at(-1),'three');
  third.emit('finish');
});

test('cancelled and expired reads never start later', async () => {
  const {calls, request} = setup(10);
  const active = request('one');
  request('cancelled').emit('close');
  request('expired');
  await sleep(25);
  active.emit('finish');
  request('new').emit('finish');
  assert.deepEqual(calls,['one','expired:503','new']);
});

test('writes borrow idle slots, then let a waiting reader through under sustained load', () => {
  const {calls, request} = setup();
  const first = request('a','POST');
  const second = request('b','POST');
  const third = request('c','POST');
  request('read');
  request('cancel','POST').emit('close');
  request('d','POST');
  request('overflow','POST');
  request('health','GET','/health');
  assert.deepEqual(calls,['a','b','overflow:503','health']);
  first.emit('finish');
  assert.equal(calls.at(-1),'read');
  second.emit('finish');
  assert.equal(calls.at(-1),'c');
  third.emit('close');
  assert.equal(calls.at(-1),'d');
});

test('a single connection alternates when both queues have work', () => {
  const gate = readCapacity(1);
  const calls: string[] = [];
  const run = (method:string) => {
    const res = new EventEmitter();
    gate({method,path:'/letters'} as Request, res as unknown as Response, () => calls.push(method));
    return res;
  };
  const one = run('GET');
  const three = run('GET');
  const two = run('POST');
  run('POST');
  one.emit('finish');
  two.emit('close');
  assert.deepEqual(calls,['GET','POST','GET']);
  three.emit('finish');
  assert.deepEqual(calls,['GET','POST','GET','POST']);
});
