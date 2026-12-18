import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createBridge as createCore, validateEnvelope } from '../../src/core/bridge.js';
import { diagnostic } from '../../src/core/diagnostics.js';

const createBridge = options => createCore({ peers: ['laptop'], ...options });
const clock = 1700000000000;
const envelope = (kind = 'ask', extra = {}) => ({ v: 1, kind, id: randomUUID(), created_at: clock, expires_at: clock + 10000, text: 'ciao 🌍', ...extra });
async function setup(t) {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [], sent = []; let receive, close, failSend = false;
  const factory = () => ({ async start(m,c) { receive = m; close = c; }, async send(s, { to }) { sent.push({ ...JSON.parse(s), to }); if (failSend) throw Error('private data'); }, async stop() {} });
  const make = (peers = ['laptop'], now = () => clock) => createBridge({ stateDir: dir, peers, transportFactory: factory, onInbound: e => events.push(e), now });
  return { dir, events, sent, make, receive: (e, from = 'laptop') => receive(JSON.stringify(e), from), close: () => close(), fail: () => { failSend = true; } };
}
test('envelope validation enforces fields, time, size and UTF-16 limits', () => {
  const e = envelope(); assert.deepEqual(validateEnvelope(JSON.stringify(e), clock), e);
  for (const patch of [{ unknown: 1 }, { id: 'bad' }, { expires_at: clock }, { created_at: clock + 30001 }, { expires_at: clock + 600001 }, { text: '' }, { text: '😀'.repeat(1001) }]) assert.throws(() => validateEnvelope(JSON.stringify({ ...e, ...patch }), clock), /invalid_envelope/);
  assert.equal(validateEnvelope(JSON.stringify({ ...e, text: '😀'.repeat(1000) }), clock).text.length, 2000);
  assert.throws(() => validateEnvelope(JSON.stringify(e) + ' '.repeat(16384), clock), /invalid_envelope/);
});
test('Signal diagnostics are finite and redact unknown values', () => {
  for (const code of ['account_missing','account_ambiguous','invalid_config','invalid_binding','rpc_timeout','invalid_rpc','spawn_failed'])
    assert.deepEqual(diagnostic('startup', code), { stage: 'startup', code });
  assert.deepEqual(diagnostic('transport', 'stop_unconfirmed'), { stage: 'transport', code: 'stop_unconfirmed' });
  assert.deepEqual(diagnostic('startup', 'private_marker'), { stage: 'startup', code: 'startup_failed' });
  assert.equal(diagnostic('private_marker', 'private_marker'), undefined);
});
test('ledger persists metadata, replay blocked after restart, lock exclusive', async t => {
  const x = await setup(t), a = x.make(), b = x.make(), e = envelope();
  await a.start(); await assert.rejects(b.start(), /profile_locked/); await x.receive(e); await x.receive(e);
  assert.equal(x.events.length, 1); const ledger = await readFile(path.join(x.dir, 'signal-replay.json'), 'utf8'); assert(!ledger.includes(e.text)); assert(ledger.includes(e.id));
  await a.stop(); await b.start(); await x.receive(e); assert.equal(x.events.length, 1); await b.stop();
});
test('correlation, single-use capability and uncertain send', async t => {
  const x = await setup(t), b = x.make(); await b.start(); t.after(() => b.stop());
  const ask = await b.ask('hello'); const sent = x.sent[0];
  await x.receive(envelope('reply', { reply_to: ask.id, status: 'done', expires_at: sent.expires_at + 1 })); assert.equal(x.events.length, 0);
  const reply = envelope('reply', { reply_to: ask.id, status: 'done' }); await x.receive(reply); await x.receive({ ...reply, id: randomUUID() }); assert.equal(x.events.length, 1);
  const incoming = envelope(); await x.receive(incoming); x.fail(); await assert.rejects(b.reply(incoming.id, 'done', 'ok'), /send_uncertain/); await assert.rejects(b.reply(incoming.id, 'done', 'ok'), /invalid_capability/);
});
test('core binding requires a nonempty set of distinct valid aliases', () => {
  for (const peers of [undefined, 'desk', [], ['desk','desk'], [null], [2], Array(1),
    [''], ['Desk'], ['desk', 'bad alias'], ['a'.repeat(33)], ['constructor'], ['prototype'], ['__proto__']]) {
    assert.throws(() => createCore({ stateDir: path.resolve('unused'), peers }), {message:'invalid_binding'});
  }
});

for (const offset of [-30000, -5000, -1, 0, 1, 5000, 30000]) {
  test(`two bridges correlate a reply with responder clock offset ${offset} ms`, async t => {
    const sender = await setup(t), responder = await setup(t);
    const a = sender.make(), b = responder.make(['desk'], () => clock + offset);
    await a.start(); t.after(() => a.stop());
    await b.start(); t.after(() => b.stop());
    const request = await a.ask('question');
    const { to: destination, ...ask } = sender.sent[0];
    assert.equal(destination, 'laptop');
    assert.equal(ask.expires_at, clock + 600000);
    await responder.receive(ask, 'desk');
    assert.equal(b.status().pendingIncoming, 1);
    await b.reply(request.id, 'done', 'answer');
    const { to, ...reply } = responder.sent[0];
    assert.equal(to, 'desk');
    assert.equal(reply.created_at, clock + offset);
    assert.equal(reply.expires_at, offset < 0 ? clock + offset + 600000 : ask.expires_at);
    assert.equal(b.status().pendingIncoming, 0);
    await sender.receive(reply, 'laptop');
    assert.equal(a.status().pendingOutgoing, 0);
    assert.deepEqual(sender.events.map(e => [e.from, e.reply_to, e.text]), [['laptop', request.id, 'answer']]);
  });
}

test('invalid local reply does not spend the capability; a valid reply respects a shorter deadline', async t => {
  const x = await setup(t), b = x.make();
  await b.start(); t.after(() => b.stop());
  const ask = envelope();
  await x.receive(ask);
  await assert.rejects(b.reply(ask.id, 'done', ''), {message:'invalid_envelope'});
  assert.equal(x.sent.length, 0);
  assert.equal(b.status().pendingIncoming, 1);
  await b.reply(ask.id, 'done', 'valid');
  assert.equal(x.sent[0].expires_at, ask.expires_at);
  await assert.rejects(b.reply(ask.id, 'done', 'again'), {message:'invalid_capability'});
  assert.equal(x.sent.length, 1);
});

test('restart rejects cross-peer reuse of a claimed UUID and cannot restore a reply capability', async t => {
  const x = await setup(t), peers = ['desk', 'studio'], ask = envelope();
  const first = x.make(peers), next = x.make(peers);
  await first.start();
  try { await x.receive(ask, 'desk'); } finally { await first.stop(); }
  await next.start(); t.after(() => next.stop());
  await x.receive({ ...ask, id: ask.id.toUpperCase() }, 'studio');
  assert.deepEqual(x.events.map(e => e.from), ['desk']);
  assert.equal(next.status().lastDiagnostic.code, 'replay');
  await assert.rejects(next.reply(ask.id, 'done', 'stale'), {message:'invalid_capability'});
  assert.equal(x.sent.length, 0);
});

test('multiple authorized senders cannot redirect requests, consume another reply or replace a capability', async t => {
  const x = await setup(t), b = x.make(['laptop','studio']);
  await b.start(); t.after(() => b.stop());
  await assert.rejects(b.ask('ambiguous'), { message: 'peer_required' });
  await assert.rejects(b.ask('unknown', { to: 'mobile' }), { message: 'unknown_peer' });
  assert.equal(x.sent.length, 0);
  const [a,c] = await Promise.all(['laptop','studio'].map(to => b.ask('same text', {to})));
  assert.deepEqual(x.sent.map(e => e.to), ['laptop','studio']);
  const ans = envelope('reply', { reply_to: a.id, status: 'done' });
  await x.receive(ans, 'studio');
  assert.equal(b.status().lastDiagnostic.code, 'correlation');
  assert.equal(b.status().pendingOutgoing, 2);
  assert.equal(x.events.length, 0);
  await x.receive(envelope('reply', { reply_to: c.id, status:'done' }), 'studio');
  await x.receive(ans, 'laptop');
  assert.deepEqual(x.events.map(e => [e.from,e.reply_to]), [['studio',c.id],['laptop',a.id]]);
  assert.equal(b.status().pendingOutgoing, 0);
  const ask = envelope();
  await x.receive(ask, 'mobile');
  assert.equal(b.status().pendingIncoming, 0);
  await x.receive(ask, 'studio');
  await x.receive(ask, 'laptop');
  assert.equal(x.events.length, 3);
  assert.equal(b.status().lastDiagnostic.code, 'replay');
  await b.reply(ask.id, 'done', 'ok', {to:'laptop'});
  assert.equal(x.sent.at(-1).to, 'studio');
  await assert.rejects(b.reply(ask.id,'done','again'), {message:'invalid_capability'});
  const ledger = await readFile(path.join(x.dir,'signal-replay.json'),'utf8');
  assert.doesNotMatch(ledger, /studio|laptop|same text/);
});
test('an expired request ID cannot be rebound to a different sender in the same session', async t => {
  const x = await setup(t);
  let now = clock, receive;
  const b = createCore({ stateDir: x.dir, peers: ['desk', 'studio'], now: () => now,
    onInbound: e => x.events.push(e), transportFactory: () => ({
      async start(fn) { receive = fn; }, async stop() {}, async send(raw) { x.sent.push(raw); },
    }) });
  await b.start(); t.after(() => b.stop());
  const ask = envelope();
  await receive(JSON.stringify(ask), 'desk');
  now = ask.expires_at + 1;
  await receive(JSON.stringify({ ...ask, created_at: now, expires_at: now + 10000 }), 'studio');
  assert.deepEqual(x.events.map(e => e.from), ['desk']);
  await assert.rejects(b.reply(ask.id, 'done', 'late reply'), {message:'invalid_capability'});
  assert.equal(x.sent.length, 0);
});
test('bounded diagnostics record inbound rejection, capacity, ledger failure and closure', async t => {
  const x = await setup(t), b = x.make(); await b.start(); t.after(() => b.stop());
  const diag = code => assert.deepEqual(b.status().lastDiagnostic, { stage: 'inbound', code });
  await x.receive({ private_marker: 'private_marker' }); diag('invalid_envelope');
  const e = envelope(); await x.receive(e); await x.receive(e); diag('replay');
  await x.receive(envelope('reply', { reply_to: randomUUID(), status: 'done' })); diag('correlation');
  for (let i = 0; i < 31; i++) await x.receive(envelope());
  await x.receive(envelope()); diag('capacity');
  await assert.rejects(b.reply(randomUUID(), 'done', 'x'), /invalid_capability/);
  assert.deepEqual(b.status().lastDiagnostic, { stage: 'outbound', code: 'invalid_capability' });
  x.close(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(b.status().lastDiagnostic, { stage: 'transport', code: 'transport_closed' });
  await b.start(); await rm(path.join(x.dir, 'signal-replay.json')); await mkdir(path.join(x.dir, 'signal-replay.json'));
  await x.receive(envelope()); assert.equal(b.status().state, 'stopped'); diag('ledger_write_failed');
  assert(!JSON.stringify(b.status()).includes('private_marker'));
});
for (const cause of ['closure', 'ledger']) for (const operation of ['ask', 'reply']) {
  test(`${cause} preserves root diagnostic when pending ${operation} is interrupted`, async t => {
    const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let receive, close, rejectSend, markSending;
    const sending = new Promise(resolve => { markSending = resolve; });
    const transportFactory = () => ({
      async start(m, c) { receive = m; close = c; },
      send() { markSending(); return new Promise((resolve, reject) => { rejectSend = reject; }); },
      async stop() { rejectSend?.(Error('send_uncertain')); },
    });
    const b = createBridge({ stateDir: dir, transportFactory, onInbound() {}, now: () => clock });
    await b.start(); t.after(() => b.stop());
    const incoming = envelope();
    if (operation === 'reply') await receive(JSON.stringify(incoming), 'laptop');
    const result = operation === 'ask' ? b.ask('hello') : b.reply(incoming.id, 'done', 'hello');
    const rejected = assert.rejects(result, { message: 'send_uncertain' });
    await sending;
    if (cause === 'closure') {
      close('transport_closed');
      await b.stop();
    } else {
      const ledger = path.join(dir, 'signal-replay.json');
      await rm(ledger, { force: true }); await mkdir(ledger);
      await receive(JSON.stringify(envelope()), 'laptop');
    }
    await rejected;
    assert.equal(b.status().state, 'stopped');
    assert.deepEqual(b.status().lastDiagnostic, cause === 'closure'
      ? { stage: 'transport', code: 'transport_closed' }
      : { stage: 'inbound', code: 'ledger_write_failed' });
    if (operation === 'reply') {
      if (cause === 'ledger') await rm(path.join(dir, 'signal-replay.json'), { recursive: true });
      await b.start();
      await assert.rejects(b.reply(incoming.id, 'done', 'again'), { message: 'invalid_capability' });
    }
  });
}
test('invalid ledger and unknown startup errors are categorical', async t => {
  const x = await setup(t); await writeFile(path.join(x.dir, 'signal-replay.json'), '{');
  const b = x.make(); await assert.rejects(b.start(), { message: 'invalid_ledger' });
  assert.deepEqual(b.status().lastDiagnostic, { stage: 'startup', code: 'invalid_ledger' });
  await rm(path.join(x.dir, 'signal-replay.json'));
  const c = createBridge({ stateDir: x.dir, transportFactory: () => ({ async start() { throw Error('private_marker'); }, async stop() {} }), onInbound() {} });
  await assert.rejects(c.start(), { message: 'startup_failed' }); assert(!JSON.stringify(c.status()).includes('private_marker'));
});
test('failed stop retains transport and exclusive lock until a confirmed later stop', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let attempts = 0;
  const factory = () => ({ async start() {}, async send() {}, async stop() { if (++attempts === 1) throw Error('private stop error'); } });
  const make = () => createBridge({ stateDir: dir, transportFactory: factory, onInbound() {} });
  const a = make(), b = make();
  await a.start();
  await assert.rejects(a.stop(), { message: 'stop_unconfirmed' });
  assert.equal(a.status().state, 'stopping');
  assert.deepEqual(a.status().lastDiagnostic, { stage: 'transport', code: 'stop_unconfirmed' });
  await assert.rejects(a.start(), { message: 'already_started' });
  await assert.rejects(b.start(), { message: 'profile_locked' });
  assert.equal(attempts, 1);
  await a.stop(); assert.equal(attempts, 2);
  await b.start(); await b.stop();
});
test('failed cleanup preserves causal transport diagnostic', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let close, attempts = 0;
  const b = createBridge({ stateDir: dir, onInbound() {}, transportFactory: () => ({
    async start(_m, c) { close = c; }, async stop() { if (++attempts === 1) throw Error('private'); },
  }) });
  await b.start(); close('invalid_rpc');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(b.status().state, 'stopping');
  assert.deepEqual(b.status().lastDiagnostic, { stage: 'transport', code: 'invalid_rpc' });
  await b.stop();
});
test('ledger failure and failed stop retain causal diagnostic and lock', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let receive, attempts = 0;
  const factory = () => ({ async start(m) { receive = m; }, async stop() { if (++attempts === 1) throw Error('private'); } });
  const make = () => createBridge({ stateDir: dir, onInbound() {}, transportFactory: factory, now: () => clock });
  const b = make(), other = make(); await b.start();
  await mkdir(path.join(dir, 'signal-replay.json'));
  await receive(JSON.stringify(envelope()), 'laptop');
  assert.equal(b.status().state, 'stopping');
  assert.deepEqual(b.status().lastDiagnostic, { stage: 'inbound', code: 'ledger_write_failed' });
  await assert.rejects(other.start(), /profile_locked/);
  await b.stop();
});
test('failed stop during pending start retains lock until later confirmation', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let started, finishStart, attempts = 0;
  const ready = new Promise(resolve => { started = resolve; });
  const factory = () => ({ start() { started(); return new Promise(resolve => { finishStart = resolve; }); }, async stop() { if (++attempts === 1) throw Error('private'); } });
  const make = () => createBridge({ stateDir: dir, onInbound() {}, transportFactory: factory });
  const b = make(), other = make();
  const start = b.start(); const rejected = assert.rejects(start, /start_cancelled/);
  await ready; const stop = b.stop(); const stopRejected = assert.rejects(stop, /stop_unconfirmed/);
  await new Promise(resolve => setImmediate(resolve)); finishStart(); await rejected; await stopRejected;
  assert.equal(b.status().state, 'stopping'); await assert.rejects(other.start(), /profile_locked/);
  assert.equal(attempts, 1); await b.stop();
});
test('stop while start is pending retains ownership until startup settles', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let started, finishStart;
  const ready = new Promise(resolve => { started = resolve; });
  const b = createBridge({ stateDir: dir, onInbound() {}, transportFactory: () => ({
    start() { started(); return new Promise(resolve => { finishStart = resolve; }); }, async stop() {},
  }) });
  const start = b.start(); const rejected = assert.rejects(start, { message: 'start_cancelled' });
  await ready; const stop = b.stop(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(b.status().state, 'stopping'); await assert.rejects(b.start(), /already_started/);
  finishStart(); await rejected; await stop; assert.equal(b.status().state, 'stopped');
});
test('late client is stopped after early successful stop; unconfirmed stop retains lock', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let started, finish, early, attempts = 0, alive = false;
  const ready = new Promise(resolve => { started = resolve; });
  const earlyStop = new Promise(resolve => { early = resolve; });
  const factory = () => ({
    async start() { started(); await new Promise(resolve => { finish = resolve; }); alive = true; },
    async stop() { if (++attempts === 1) { early(); return; } if (attempts === 2) throw Error('private'); alive = false; },
  });
  const make = () => createBridge({ stateDir: dir, onInbound() {}, transportFactory: factory });
  const b = make(), other = make();
  const start = assert.rejects(b.start(), { message: 'start_cancelled' });
  await ready; const stop = assert.rejects(b.stop(), { message: 'stop_unconfirmed' });
  await earlyStop; finish(); await start; await stop;
  assert.equal(alive, true); assert.equal(attempts, 2); assert.equal(b.status().state, 'stopping');
  await assert.rejects(other.start(), { message: 'profile_locked' });
  await b.stop(); assert.equal(alive, false); assert.equal(b.status().state, 'stopped');
});
for (const [cause, expected] of [['invalid_rpc', 'invalid_rpc'], ['transport_closed', 'transport_closed'], ['privateString', 'transport_closed']]) {
  test(`startup closure ${expected} retains finite cause`, async t => {
    const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let close, finish, started; const ready = new Promise(resolve => { started = resolve; });
    const b = createBridge({ stateDir: dir, onInbound() {}, transportFactory: () => ({
      async start(_m, c) { close = c; started(); await new Promise(resolve => { finish = resolve; }); }, async stop() {},
    }) });
    const start = assert.rejects(b.start(), { message: expected });
    await ready; close(cause); finish(); await start;
    assert.deepEqual(b.status().lastDiagnostic, { stage: 'transport', code: expected });
    assert.equal(b.status().state, 'stopped'); assert(!JSON.stringify(b.status()).includes('privateString'));
  });
}
test('human stop wins over later startup close callback and re-stops late client', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let started, finish, close, early, alive = false, attempts = 0;
  const ready = new Promise(resolve => { started = resolve; });
  const earlyStop = new Promise(resolve => { early = resolve; });
  const b = createBridge({ stateDir: dir, onInbound() {}, transportFactory: () => ({
    async start(_m, c) { close = c; started(); await new Promise(resolve => { finish = resolve; }); alive = true; },
    async stop() { if (++attempts === 1) early(); else alive = false; },
  }) });
  const start = assert.rejects(b.start(), { message: 'start_cancelled' });
  await ready; const stop = b.stop(); await earlyStop; close('invalid_rpc'); finish();
  await start; await stop; assert.equal(attempts, 2); assert.equal(alive, false);
  assert.equal(b.status().state, 'stopped'); assert.equal(b.status().lastDiagnostic, undefined);
});
test('startup closure survives unconfirmed cleanup and lock retention', async t => {
  const dir = await mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let started, finish, close, attempts = 0; const ready = new Promise(resolve => { started = resolve; });
  const factory = () => ({
    async start(_m, c) { close = c; started(); await new Promise(resolve => { finish = resolve; }); },
    async stop() { if (++attempts === 1) throw Error('private'); },
  });
  const make = () => createBridge({ stateDir: dir, onInbound() {}, transportFactory: factory });
  const b = make(), other = make(); const start = assert.rejects(b.start(), { message: 'invalid_rpc' });
  await ready; close('invalid_rpc'); finish(); await start;
  assert.equal(b.status().state, 'stopping');
  assert.deepEqual(b.status().lastDiagnostic, { stage: 'transport', code: 'invalid_rpc' });
  await assert.rejects(other.start(), { message: 'profile_locked' }); await b.stop();
});
test('oversized ledger is rejected and lock released; valid ledger remains usable', async t => {
  const x = await setup(t), ledger = path.join(x.dir, 'signal-replay.json'), b = x.make();
  await writeFile(ledger, '[]' + ' '.repeat(1024 * 1024 - 1));
  await assert.rejects(b.start(), { message: 'invalid_ledger' });
  assert.equal(b.status().state, 'stopped');
  await writeFile(ledger, '[]' + ' '.repeat(1024 * 1024 - 2));
  await b.start(); await b.stop();
  await writeFile(ledger, '{'); await assert.rejects(b.start(), { message: 'invalid_ledger' });
  await writeFile(ledger, JSON.stringify([[randomUUID(), clock + 10000]]));
  await b.start(); await b.stop();
});
test('stop invalidates and lifetime per-run asks are capped', async t => {
  const x = await setup(t), b = x.make(); await b.start();
  for (let i=0;i<32;i++) await b.ask('x'); await assert.rejects(b.ask('x'), /ask_limit/);
  const e = envelope(); await x.receive(e); await b.stop(); await assert.rejects(b.reply(e.id, 'done', 'x'), /not_running/);
  await b.start(); await assert.rejects(b.reply(e.id, 'done', 'x'), /invalid_capability/); await b.stop();
});
