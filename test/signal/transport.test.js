import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createRpcProcess } from '../../src/signal/process.js';
import { createSignalTransport, inspectDeviceCandidates } from '../../src/signal/transport.js';
const aci = '11111111-1111-4111-8111-111111111111', number = '+12025550123';
const baseConfig = { v: 3, node: 'desk', selfDevice: 2, peers: { laptop: {deviceId: 3}, studio: {deviceId: 4} }, ...Object.fromEntries(['java','signalHome','profile','privateDir','globalConfig','cwd','stateDir'].map(k => [k, path.resolve(path.parse(process.cwd()).root, 'synthetic-external', k)])) };
baseConfig.stateDir = baseConfig.profile + '.pi-signal-state';
const config = { ...baseConfig, deviceLabels: {desk:'Desk', laptop:'Laptop', studio:'Studio'} };
const payload = { v: 1, kind: 'ask', id: '22222222-2222-4222-8222-222222222222', created_at: 1, expires_at: 2, text: 'synthetic 🧭\nsecond' };
const raw = JSON.stringify(payload);
const ok = { timestamp: 1, results: [{ type: 'SUCCESS' }] };
const tick = () => new Promise(r => setImmediate(r));
function incoming(overrides = {}, route = {}) { return { jsonrpc: '2.0', method: 'receive', params: { subscription: 0, result: { account: number, envelope: { sourceUuid: aci, sourceNumber: number, sourceDevice: 3, syncMessage: { sentMessage: { destinationUuid: aci, destinationNumber: number, message: JSON.stringify({ v: 4, from: 'laptop', to: 'desk', payload, ...route }), hasProfileKey: true } }, ...overrides } } } }; }
function fixture(opts = {}) {
  const messages = [], closes = [], calls = [], queries = []; let handlers, dead = false;
  const client = { isClosed: () => dead, async request(method, params, extra) { calls.push({ method, params, extra }); if (method === 'subscribeReceive') { opts.early?.(handlers); return opts.subscription ?? 0; } if (method === 'send') { if (opts.sendError) throw Error(opts.sendError); return opts.sendResult ?? ok; } return null; }, async close() { if (opts.closeGate) await opts.closeGate; dead = true; handlers?.onClose(); } };
  const t = createSignalTransport(baseConfig, { prepareRuntime: opts.prepareRuntime ?? (async () => ({})), runJsonCommand: async (_r, args, extra) => { queries.push({ args, extra }); if (opts.query) return opts.query(extra); return opts.accounts ?? [{ aci, number }]; }, createRpcProcess: (_r, args, h) => { queries.push({ args }); handlers = h; return client; } });
  return { t, messages, closes, calls, queries, async start() { return t.start((text, from) => messages.push([text, from]), x => closes.push(x)); }, emit: x => handlers.onNotification(x), fault: x => handlers.onFault(x) };
}
test('cold constructor has no effect; private sole account and manual receive with flags', async () => {
  const f = fixture(); assert.equal(f.queries.length, 0); await f.start(); assert.deepEqual(f.queries[0].args, ['listAccounts']);
  assert.deepEqual(f.queries[1].args, ['-a',number,'jsonRpc','--receive-mode','manual','--ignore-attachments','--ignore-stories','--ignore-avatars','--ignore-stickers']); await f.t.stop();
});
test('subscription zero and racing notifications admit only bound senders in order', async () => {
  const f = fixture({ early: h => {
    const wrongSubscription = incoming(); wrongSubscription.params.subscription = 1;
    for (const e of [wrongSubscription, incoming(), incoming({}, {from: 'studio'}), incoming({sourceDevice: 4}, {from: 'studio'})]) h.onNotification(e);
  } });
  await f.start(); await tick();
  assert.deepEqual(f.messages, [[raw, 'laptop'], [raw, 'studio']]);
  await f.t.stop();
});
test('wrong account/source/device/destination/wrapper never reaches callback', async () => {
  const f = fixture(); await f.start();
  for (const change of [{ sourceUuid: 'other' }, { sourceDevice: 2 }, { sourceDevice: 1 }, { sourceDevice: 4 }, { dataMessage: { message: 'private' } }]) f.emit(incoming(change));
  for (const route of [{ from: 'studio' }, { from: 'stranger' }, { from: 'Laptop' }, { to: 'studio' }, { v: 3 }, { deviceId: 3 }]) f.emit(incoming({}, route));
  const wrong = incoming(); wrong.params.result.account = 'other'; f.emit(wrong);
  const wrongDest = incoming(); wrongDest.params.result.envelope.syncMessage.sentMessage.destinationUuid = 'other'; f.emit(wrongDest);
  await tick(); assert.equal(f.messages.length, 0);
  f.emit(incoming()); f.emit(incoming({sourceDevice: 4}, {from: 'studio'}));
  await tick(); assert.deepEqual(f.messages, [[raw, 'laptop'], [raw, 'studio']]); await f.t.stop();
});
test('outbound allows either configured alias but RPC is exclusively noteToSelf', async () => {
  const f = fixture(); await f.start(); const {signal} = new AbortController();
  for (const to of ['laptop', 'studio']) await f.t.send(raw, {to, signal});
  const sends = f.calls.filter(x => x.method === 'send');
  assert.equal(sends.length, 2);
  for (const [i, to] of ['laptop', 'studio'].entries()) {
    const {params, extra} = sends[i];
    assert.deepEqual(Object.keys(params).sort(), ['message','noteToSelf']);
    assert.equal(params.noteToSelf, true);
    assert.deepEqual(JSON.parse(params.message), { v: 4, from: 'desk', to, payload });
    assert.equal(extra.signal, signal);
  }
  await f.t.stop();
});
test('all post-submission errors/mixed failures uncertain with no retries', async () => {
  for (const opts of [{ sendError: 'account secret/body/path' }, { sendResult: { timestamp: 1, results: [{ type: 'SUCCESS' }, { type: 'NETWORK_FAILURE' }] } }, { sendResult: {} }]) { const f = fixture(opts); await f.start(); await assert.rejects(f.t.send(raw, {to: 'laptop'}), { message: 'send_uncertain' }); assert.equal(f.calls.filter(x => x.method === 'send').length, 1); await f.t.stop(); }
});
test('invalid text, preaborted send or unauthorized/missing alias rejected before RPC', async () => {
  const f = fixture(); await f.start(); const c = new AbortController(); c.abort();
  await assert.rejects(f.t.send(raw, { to:'laptop', signal: c.signal }), { message: 'send_rejected' });
  await assert.rejects(f.t.send('not-json', {to:'laptop'}), { message: 'send_rejected' });
  await assert.rejects(f.t.send(raw), { message: 'send_rejected' });
  for (const to of ['stranger', 'desk', 'Laptop', 'constructor', 3, ['laptop']]) await assert.rejects(f.t.send(raw, {to}), { message: 'send_rejected' });
  assert(!f.calls.some(x => x.method === 'send')); await f.t.stop();
});
test('missing or ambiguous accounts and malformed subscription fail closed', async () => {
  for (const [opts, code] of [[{ accounts: [] },'account_missing'], [{ accounts: [{aci,number},{aci,number}] },'account_ambiguous'], [{ subscription: -1 },'invalid_rpc']]) { const f = fixture(opts); await assert.rejects(f.start(), { message: code }); assert.equal(f.messages.length, 0); await f.t.stop(); }
});
test('start cancellation waits private metadata subprocess close and creates no later RPC', async () => {
  let finish; const gate = new Promise(r => { finish = r; }); const f = fixture({ query: async () => { await gate; return [{ aci, number }]; } }); const starting = f.start(); await tick(); let stopped = false; const stop = f.t.stop().then(() => { stopped = true; }); await tick(); assert.equal(stopped, false); finish(); await assert.rejects(starting, { message: 'start_cancelled' }); await stop; assert.equal(f.queries.length, 1);
});
test('stop retains pending live client and blocks unsafe restart until real closure', async () => {
  let finish; const gate = new Promise(r => { finish = r; }); const f = fixture({ closeGate: gate }); await f.start(); let stopped = false; const p = f.t.stop().then(() => { stopped = true; }); await tick(); assert.equal(stopped, false); await assert.rejects(f.start(), { message: 'already_started' }); finish(); await p; f.emit(incoming()); assert.equal(f.messages.length, 0);
});
test('synchronous preflight failure can be retried only by a new explicit start', async () => {
  let n = 0; const f = fixture({ prepareRuntime: () => { if (++n === 1) throw Error('private path'); return {}; } }); await assert.rejects(f.start(), { message: 'startup_failed' }); await f.start(); assert.equal(n, 2); await f.t.stop();
});
test('finite causal fault closes callback once, no raw error content', async () => {
  const f = fixture(); await f.start(); f.fault('invalid_frame'); f.fault('private path'); assert.deepEqual(f.closes, ['invalid_rpc']); await f.t.stop();
});
test('device matching rejects ambiguous labels, duplicate IDs and invalid IDs', async () => {
  const query = devices => ({prepareRuntime: async () => ({}), runJsonCommand: async (_r, args) => args[0] === 'listAccounts' ? [{aci, number}] : devices});
  const studio = {name:'Studio', id:4};
  for (const devices of [
    [{name:'Desk', id:2}, {name:'Desk', id:null}, {name:'Laptop', id:3}, studio],
    [{name:'Desk', id:2}, {name:'Laptop', id:2}, studio],
    [{name:'Desk', id:2}, {name:'Laptop', id:3}, studio, {name:'Unrelated', id:4}],
    [{name:'Desk', id:0}, {name:'Laptop', id:3}, studio],
    [{name:'Desk', id:'2'}, {name:'Laptop', id:3}, studio],
    [{name:'Desk', id:2}, {name:'Laptop', id:3}, {name:'studio', id:4}],
    [{name:'Desk', id:2}, {name:'Other', id:3}, studio],
  ]) await assert.rejects(inspectDeviceCandidates(config, query(devices)), {message:'invalid_binding'});
});
test('missing or incomplete labels fail before runtime preparation or metadata queries', async () => {
  const calls = [];
  const deps = { prepareRuntime: () => { calls.push('prepareRuntime'); }, runJsonCommand: () => { calls.push('runJsonCommand'); } };
  for (const input of [baseConfig, {...config, deviceLabels: {desk:'Desk', laptop:'Laptop'}}]) {
    await assert.rejects(inspectDeviceCandidates(input, deps), {message:'invalid_config'});
  }
  assert.deepEqual(calls, []);
});
test('human metadata utility returns only local and peer candidates, never pins', async () => {
  const calls = [];
  const input = { ...config, selfDevice: null, peers: { laptop: {deviceId: null}, studio: {deviceId: null} } };
  const original = structuredClone(input);
  const r = await inspectDeviceCandidates(input, {
    prepareRuntime: async (cfg, options) => { assert.equal(options.requirePins, false); assert.equal(cfg.selfDevice, null); return {}; },
    runJsonCommand: async (_r, args) => {
      calls.push(args);
      return args[0] === 'listAccounts' ? [{ aci, number }] : [{ id: 7, name: 'Desk' }, { id: 8, name: 'Laptop' }, { id: 9, name: 'Studio' }, { id: 1, name: 'private unrelated device' }];
    },
  });
  assert.deepEqual(r, { desk: 7, laptop: 8, studio: 9 });
  assert.deepEqual(calls, [['listAccounts'], ['-a',number,'listDevices']]);
  assert.deepEqual(input, original);
});

test('serialized RPC accepts a chunked, pre-subscription v4 frame only from its bound peer', async t => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const requests = [], messages = [], faults = [];
  const frame = value => Buffer.from(JSON.stringify(value) + '\r\n');
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      const request = JSON.parse(chunk.toString('utf8')); requests.push(request);
      const {id, method} = request;
      const ack = frame({jsonrpc:'2.0', id, result: method === 'subscribeReceive' ? 0 : method === 'send' ? ok : null});
      if (method === 'subscribeReceive') {
        child.stdout.write(frame(incoming({sourceDevice: 3}, {from: 'studio'})));
        const valid = frame(incoming({sourceDevice: 4}, {from: 'studio'}));
        const split = valid.indexOf(Buffer.from('🧭')) + 1;
        assert(split > 0);
        child.stdout.write(valid.subarray(0, split));
        child.stdout.write(Buffer.concat([valid.subarray(split), ack]));
      } else child.stdout.write(ack);
      done();
    },
    final(done) { done(); queueMicrotask(() => child.emit('close', 0, null)); },
  });
  const transport = createSignalTransport(baseConfig, {
    prepareRuntime: async () => ({java: 'synthetic', baseArgs: [], cwd: 'synthetic', env: {}}),
    runJsonCommand: async () => [{aci, number}],
    createRpcProcess: (runtime, args, options) => createRpcProcess(runtime, args, {...options, spawn: () => child}),
  });
  t.after(() => transport.stop());
  await transport.start((...args) => messages.push(args), code => faults.push(code));
  assert.deepEqual(messages, [[raw, 'studio']]);
  assert.deepEqual(faults, []);
  await transport.send(raw, {to: 'studio'});
  assert.deepEqual(requests.map(({method, params}) => ({method, params})), [
    {method: 'subscribeReceive', params: {}},
    {method: 'send', params: {noteToSelf: true, message: JSON.stringify({v: 4, from: 'desk', to: 'studio', payload})}},
  ]);
});
