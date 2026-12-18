import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createRpcProcess, runJsonCommand } from '../../src/signal/process.js';

const runtime = { java: 'private-path', baseArgs: ['base'], env: {}, cwd: 'private-cwd' };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const code = expected => e => { assert.equal(e.code, expected); assert.equal(e.message, expected); return true; };
class Fake extends EventEmitter {
  constructor(kill = () => true) {
    super(); this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.lines = [];
    this.stdin = new Writable({ write: (chunk, enc, cb) => { this.lines.push(chunk.toString()); cb(); } });
    this.killCalls = []; this.killImpl = kill;
  }
  kill(sig) { this.killCalls.push(sig); return this.killImpl(sig); }
  finish(exit = 0) { this.emit('close', exit, null); }
  send(value) { this.stdout.write(Buffer.from(value)); }
}
const opts = child => ({ spawn: () => child, killGraceMs: 5 });
const req = (child, index = 0) => JSON.parse(child.lines[index]);
const response = (id, result) => JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n';

test('command launch, close required, JSON and private stderr', async () => {
  const child = new Fake(); let captured;
  const promise = runJsonCommand(runtime, ['tail'], { spawn: (...args) => { captured = args; return child; } });
  assert.deepEqual(captured, ['private-path', ['base', 'tail'], { env: {}, cwd: 'private-cwd', shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }]);
  let done = false; promise.finally(() => { done = true; });
  child.stderr.write('private secret'); child.send('{"ok":true}\n');
  await delay(5); assert.equal(done, false); child.finish();
  assert.deepEqual(await promise, { ok: true });
});

test('command failures redacted and bounded, timeout awaits real close', { timeout: 2000 }, async () => {
  for (const [data, exit, expected] of [['secret', 0, 'invalid_json'], ['{}', 1, 'exit_nonzero'], ['x'.repeat(65537), 0, 'output_too_large']]) {
    const child = new Fake(); const p = runJsonCommand(runtime, [], opts(child));
    child.send(data); child.finish(exit); await assert.rejects(p, code(expected));
  }
  let escalated;
  const afterEscalation = new Promise(resolve => { escalated = resolve; });
  const child = new Fake(sig => { if (sig === 'SIGKILL') escalated(); return false; });
  const p = runJsonCommand(runtime, [], { ...opts(child), timeoutMs: 5 });
  let done = false; p.then(() => { done = true; }, () => { done = true; });
  await afterEscalation; assert.equal(done, false); assert.deepEqual(child.killCalls, ['SIGTERM', 'SIGKILL']);
  child.finish(); await assert.rejects(p, code('timeout'));
});

test('fixed frame, interleaving, correlation, zero and redacted errors', async () => {
  const child = new Fake(); const notes = [];
  let i = 0; const rpc = createRpcProcess(runtime, [], { ...opts(child), uuid: () => `id-${++i}`, onNotification: x => notes.push(x) });
  const a = rpc.request('subscribeReceive', {}); const b = rpc.request('send', { text: 'secret' });
  assert.equal(child.lines[0], '{"jsonrpc":"2.0","method":"subscribeReceive","params":{},"id":"id-1"}\n');
  child.send('{"jsonrpc":"2.0","method":"receive","params":{"text":"hi"}}\r\n');
  child.send('{"jsonrpc":"2.0","id":"id-2","error":{"message":"private secret"}}\n');
  child.send(response('id-1', 0));
  assert.equal(await a, 0); await assert.rejects(b, code('rpc_error'));
  assert.equal(notes.length, 1); assert.equal(child.lines.length, 2);
  const closing = rpc.close(); child.finish(); await closing; assert.equal(rpc.isClosed(), true);
});

test('unknown id and late response discarded, capacity, allowlist and no retry', async () => {
  const child = new Fake(); let i = 0;
  const rpc = createRpcProcess(runtime, [], { ...opts(child), uuid: () => `u${++i}`, requestTimeoutMs: 30 });
  await assert.rejects(rpc.request('forbidden', {}), code('method_not_allowed'));
  const first = rpc.request('send', {}); await assert.rejects(first, code('request_timeout'));
  child.send(response('u1', 'late')); child.send(response('unknown', 'x'));
  const promises = Array.from({ length: 32 }, () => rpc.request('send', {}));
  await assert.rejects(rpc.request('send', {}), code('pending_limit'));
  assert.equal(child.lines.length, 33);
  for (let n = 1; n <= 32; n++) child.send(response(req(child, n).id, n));
  assert.deepEqual(await Promise.all(promises), Array.from({ length: 32 }, (_, n) => n + 1));
  const p = rpc.close(); child.finish(); await p;
});

test('cancellation before and after submission', async () => {
  const child = new Fake(); const rpc = createRpcProcess(runtime, [], opts(child));
  const before = new AbortController(); before.abort();
  await assert.rejects(rpc.request('send', {}, { signal: before.signal }), code('aborted')); assert.equal(child.lines.length, 0);
  const after = new AbortController(); const p = rpc.request('send', {}, { signal: after.signal }); after.abort();
  await assert.rejects(p, code('aborted')); assert.equal(child.lines.length, 1);
  const stop = rpc.close(); child.finish(); await stop;
});

test('bad and oversized frames fault and wait for actual close', async () => {
  for (const [input, expected] of [['not-json\n', 'invalid_frame'], ['{"jsonrpc":"2.0","wat":1}\n', 'invalid_frame'], ['x'.repeat(262145), 'frame_too_large']]) {
    const child = new Fake(); const faults = []; let closes = 0;
    const rpc = createRpcProcess(runtime, [], { ...opts(child), onFault: x => faults.push(x), onClose: () => closes++ });
    const p = rpc.request('send', {}); child.send(input); await assert.rejects(p, code(expected));
    assert.deepEqual(faults, [expected]); assert.equal(rpc.isClosed(), false);
    child.finish(); assert.equal(rpc.isClosed(), true); assert.equal(closes, 1);
  }
});

test('failed kill, thrown kill and process error cannot fake closure', { timeout: 2000 }, async () => {
  for (const kill of [() => false, () => { throw Error('private'); }]) {
    let escalated;
    const afterEscalation = new Promise(resolve => { escalated = resolve; });
    const child = new Fake(sig => { if (sig === 'SIGKILL') escalated(); return kill(sig); }); let closes = 0;
    const rpc = createRpcProcess(runtime, [], { ...opts(child), onClose: () => closes++ });
    const stop = rpc.close(); let done = false; stop.then(() => { done = true; });
    child.emit('error', Error('private')); await afterEscalation;
    assert.equal(done, false); assert.equal(rpc.isClosed(), false); assert.equal(closes, 0);
    assert.deepEqual(child.killCalls, ['SIGTERM', 'SIGKILL']);
    child.finish(); await stop; assert.equal(closes, 1); assert.equal(rpc.isClosed(), true);
    await delay(10); assert.equal(child.killCalls.length, 2);
  }
});

test('request size, invalid UTF-8, command abort and listener cleanup', async () => {
  const child = new Fake(); const rpc = createRpcProcess(runtime, [], opts(child));
  await assert.rejects(rpc.request('send', { text: 'x'.repeat(262144) }), code('request_too_large'));
  assert.equal(child.lines.length, 0);
  const p = rpc.request('send', {});
  child.stdout.write(Buffer.from([0xff, 0x0a]));
  await assert.rejects(p, code('invalid_frame'));
  child.finish();
  assert.equal(child.stdout.listenerCount('data'), 0);
  assert.equal(child.stderr.listenerCount('data'), 0);
  const commandChild = new Fake(() => false);
  const controller = new AbortController();
  const command = runJsonCommand(runtime, [], { ...opts(commandChild), signal: controller.signal });
  controller.abort(); let settled = false;
  command.then(() => { settled = true; }, () => { settled = true; });
  await delay(15); assert.equal(settled, false);
  commandChild.finish(); await assert.rejects(command, code('aborted'));
  assert.equal(commandChild.stdout.listenerCount('data'), 0);
});

test('normal close clears kill timer and pre-aborted command never spawns', async () => {
  const child = new Fake(); const rpc = createRpcProcess(runtime, [], { ...opts(child), killGraceMs: 20 });
  const p = rpc.close(); child.finish(); await p; await delay(35);
  assert.deepEqual(child.killCalls, []);
  const controller = new AbortController(); controller.abort(); let spawned = false;
  await assert.rejects(runJsonCommand(runtime, [], { signal: controller.signal, spawn: () => { spawned = true; } }), code('aborted'));
  assert.equal(spawned, false);
});

test('EOF gets a grace period before any forced termination', async () => {
  const child = new Fake();
  child.stdin.on('finish', () => setTimeout(() => child.finish(), 2));
  const rpc = createRpcProcess(runtime, [], { ...opts(child), killGraceMs: 30 });
  await rpc.close();
  assert.deepEqual(child.killCalls, []);
  assert.equal(rpc.isClosed(), true);
});

test('real Node fake producer: JSON.stringify CRLF and split UTF-8', async () => {
  const java = process.execPath;
  const fixture = fileURLToPath(new URL('./fixtures/child.txt', import.meta.url));
  const nodeRuntime = { java, baseArgs: ['-e', "eval(require('node:fs').readFileSync(process.argv[1], 'utf8'))", fixture], env: process.env, cwd: process.cwd() };
  assert.deepEqual(await runJsonCommand(nodeRuntime, ['command']), { value: '雪\nline' });
  const notifications = [];
  const rpc = createRpcProcess(nodeRuntime, ['rpc'], { onNotification: n => notifications.push(n) });
  assert.equal(await rpc.request('subscribeReceive', {}), 0);
  assert.deepEqual(notifications, [{ jsonrpc: '2.0', method: 'receive', params: { text: '雪\nline' } }]);
  await rpc.close(); assert.equal(rpc.isClosed(), true);
});
