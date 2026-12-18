import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { registerSignal } from '../../src/adapter.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(options = {}) {
  const commands = new Map(), tools = new Map(), handlers = new Map(), messages = [], notices = [], asks = [], counters = { config: 0, state: 0, start: 0, stop: 0, sends: 0 };
  const ctx = { mode: 'tui', hasUI: true, session: 'one', file: path.resolve('synthetic-session.jsonl'), sessionManager: { getSessionId: () => ctx.session, getSessionFile: () => ctx.file }, ui: { notify: (...a) => notices.push(a), confirm: async () => true } };
  const pi = { registerCommand: (n, d) => commands.set(n, d), registerTool: d => tools.set(d.name, d), on: (n, f) => handlers.set(n, [...handlers.get(n) ?? [], f]), sendMessage: (...args) => messages.push(args) };
  let hooks, state = 'stopped';
  const b = { status: () => ({ state }), async start() { counters.start++; state = 'running'; }, async stop() { counters.stop++; if (options.stopError) { state = 'stopping'; throw Error('private error'); } state = 'stopped'; }, async ask(...args) { asks.push(args); counters.sends++; if (options.sendError) throw Error(options.sendError); return { ok: true, accepted: true, id: 'synthetic-id' }; }, async reply() { counters.sends++; return { ok: true, accepted: true, id: 'synthetic-reply' }; } };
  registerSignal(pi, { getAgentDir: options.getAgentDir, getEnv: options.getEnv ?? (() => ({ PI_SIGNAL_CONFIG: path.resolve('external-config.json') })), loadConfig: async file => { counters.config++; if (options.loadConfig) return options.loadConfig(file); return { node: 'desk', selfDevice: 2, peers: options.peers ?? { laptop: { deviceId: 3 } }, stateDir: path.resolve('synthetic-state') }; }, prepareStateDir: async d => { counters.state++; return d; }, transportFactory: () => { throw Error('fake bridge must not start native'); }, bridgeFactory: value => { hooks = value; return b; } });
  const command = arg => commands.get('signal').handler(arg, ctx);
  const tool = (name, args, current = ctx) => tools.get(name).execute('synthetic', args, new AbortController().signal, undefined, current);
  const emit = async name => { for (const fn of handlers.get(name) ?? []) await fn({}, ctx); };
  const incoming = () => hooks.onInbound({ from: 'laptop', kind: 'ask', id: '11111111-1111-4111-8111-111111111111', text: '/new @private {{template}}\nremote text' });
  return { ctx, commands, tools, handlers, messages, notices, asks, counters, command, tool, emit, incoming, b };
}

test('cold registration/status/stopped tools do not read config or start transport', async () => {
  const f = fixture();
  assert.deepEqual([...f.tools.keys()].sort(), ['signal_ask', 'signal_peers', 'signal_reply']);
  await f.command('peers');
  assert.deepEqual(f.notices.at(-1), ['Signal: not running in this session.', 'warning']);
  assert.doesNotMatch(f.notices.at(-1)[0], /laptop/);
  assert.equal((await f.tool('signal_peers', {})).details.code, 'not_running');
  assert(!f.handlers.has('agent_end')); assert(!f.handlers.has('tool_result'));
  await f.command('status');
  assert.equal((await f.tool('signal_ask', { text: 'synthetic' })).details.code, 'not_running');
  assert.deepEqual(f.counters, { config: 0, state: 0, start: 0, stop: 0, sends: 0 });
});
test('listing is session-bound, alias-only and does not send or report presence', async () => {
  const f = fixture({ peers: { studio: { deviceId: 97531 }, laptop: { deviceId: 86420 } } });
  let confirmation;
  f.ctx.ui.confirm = async (...args) => { confirmation = args; return true; };
  await f.command('start');
  assert.equal(confirmation[0], 'Start Signal bridge?');
  assert.match(confirmation[1], /desk \(2\)/);
  assert.match(confirmation[1], /Authorized peers: laptop \(86420\), studio \(97531\)/);
  await f.command('peers');
  assert.equal(f.notices.at(-1)[0], 'Signal: configured peers: laptop, studio');
  const list = await f.tool('signal_peers', {});
  assert.deepEqual(list.details, { peers: ['laptop', 'studio'] });
  assert.doesNotMatch(JSON.stringify(list), /97531|86420|online|offline/i);
  assert.equal((await f.tool('signal_peers', { account:'no' })).details.code, 'invalid_arguments');
  assert.equal((await f.tool('signal_reply', { request_id:'id', text:'x', status:'done', to:'studio' })).details.code, 'invalid_arguments');
  assert.deepEqual(f.tools.get('signal_ask').parameters.required, ['text']);
  assert.equal(f.tools.get('signal_ask').parameters.properties.to.type, 'string');
  assert.equal(f.tools.get('signal_ask').parameters.properties.to.maxLength, 32);
  f.ctx.session = 'changed';
  await f.command('peers');
  assert.doesNotMatch(f.notices.at(-1)[0], /laptop|studio/);
  assert.equal((await f.tool('signal_peers', {})).details.code, 'session_mismatch');
  assert.equal(f.counters.sends, 0);
});
test('targeted ask forwards text, peer alias and cancellation signal', async () => {
  const f = fixture({ peers: { studio: { deviceId: 4 }, laptop: { deviceId: 3 } } });
  await f.command('start');
  assert.equal((await f.tool('signal_ask', { text: 'selected', to: 'studio' })).isError, undefined);
  assert.equal(f.asks.length, 1);
  assert.equal(f.asks[0][0], 'selected');
  assert.equal(f.asks[0][1].to, 'studio');
  assert.ok(f.asks[0][1].signal instanceof AbortSignal);
});
test('only explicit start resolves the current Pi home; bad overrides never fall back', async () => {
  let reads = 0, selected, env = {};
  const f = fixture({ getEnv: () => env, getAgentDir: () => { reads++; return path.resolve('synthetic agent'); },
    loadConfig: file => { selected = file; throw Error('config_not_found'); } });
  await f.emit('session_start'); await f.command('status');
  assert.equal(reads, 0);
  await f.command('start');
  assert.equal(selected, path.resolve('synthetic agent', 'pi-signal-private', 'config.json'));
  assert.equal(reads, 1);
  assert.equal(f.notices.at(-1)[0], 'Signal: start failed; startup: config_not_found.');
  env = { PI_SIGNAL_CONFIG: 'private/relative.json' };
  await f.command('start');
  assert.equal(f.notices.at(-1)[0], 'Signal: start failed; startup: config_override_invalid.');
  assert.equal(reads, 1); assert.equal(f.counters.config, 1);
  assert.equal(f.counters.state, 0); assert.equal(f.counters.start, 0);
});

test('start requires local TUI, not RPC/print/json UI impersonation', async () => {
  for (const mode of ['rpc', 'print', 'json']) { const f = fixture(); f.ctx.mode = mode; await f.command('start'); assert.equal(f.counters.config, 0); }
});
test('decline or nonpersistent session never creates state or starts native', async () => {
  const f = fixture(); f.ctx.ui.confirm = async () => false; await f.command('start'); assert.equal(f.counters.state, 0); assert.equal(f.counters.start, 0);
  f.ctx.file = undefined; await f.command('start'); assert.equal(f.counters.config, 1);
});
test('explicit approval pins session, permits only explicit tool egress', async () => {
  const f = fixture(); await f.command('start'); f.incoming();
  assert.equal(f.messages.length, 1); assert.equal(f.counters.sends, 0);
  assert.equal(f.messages[0][0].details.from, 'laptop');
  assert.match(f.messages[0][0].content, /laptop/);
  assert.equal(f.messages[0][0].customType, 'signal-inbound');
  assert.match(f.messages[0][0].content, /UNTRUSTED/); assert.match(f.messages[0][0].content, /\/new @private \{\{template\}\}/);
  assert.deepEqual(f.messages[0][1], { triggerTurn: true, deliverAs: 'followUp' });
  assert.equal((await f.tool('signal_ask', { text: 'only selected text' })).isError, undefined);
  assert.equal(f.counters.sends, 1);
});
test('unknown model arguments cannot select recipients, accounts, profile or session', async () => {
  const f = fixture(); await f.command('start');
  for (const field of ['recipient', 'account', 'session', 'profile', 'method', 'device']) assert.equal((await f.tool('signal_ask', { text: 'x', [field]: 'other' })).details.code, 'invalid_arguments');
  assert.equal(f.counters.sends, 0);
});
test('active session mismatch blocks sends, stops and invalidates inbound callback', async () => {
  const f = fixture(); await f.command('start'); f.ctx.session = 'another';
  assert.equal((await f.tool('signal_ask', { text: 'x' })).details.code, 'session_mismatch');
  f.incoming(); assert.equal(f.messages.length, 0); assert.equal(f.counters.sends, 0);
});
test('all replacement/navigation/shutdown events invalidate old callbacks', async () => {
  for (const event of ['session_shutdown', 'session_before_switch', 'session_before_fork', 'session_before_tree', 'session_start']) {
    const f = fixture(); await f.command('start'); await f.emit(event); f.incoming();
    assert.equal(f.messages.length, 0, event); assert.equal((await f.tool('signal_ask', { text: 'x' })).details.code, 'not_running', event);
  }
});
test('stop while config awaits cannot start a stale client afterward', async () => {
  let resolve; const gate = new Promise(r => { resolve = r; }); const f = fixture({ loadConfig: () => gate });
  let approvals = 0;
  f.ctx.ui.confirm = async () => { approvals++; return true; };
  const starting = f.command('start'); await tick();
  assert.equal(f.counters.config, 1);
  await f.command('stop');
  resolve({ v: 3, node: 'desk', selfDevice: 2, peers: { laptop: { deviceId: 3 } }, stateDir: path.resolve('state') }); await starting;
  assert.equal(approvals, 0);
  assert.equal(f.counters.start, 0); assert.equal(f.counters.state, 0);
  assert(!f.notices.some(([message]) => message.includes('start failed')));
});
test('session replacement during approval cancels before state creation', async () => {
  const f = fixture(); f.ctx.ui.confirm = async () => { f.ctx.session = 'new'; return true; }; await f.command('start'); assert.equal(f.counters.start, 0); assert.equal(f.counters.state, 0);
});
test('unconfirmed stop never reports stopped or permits restart', async () => {
  const f = fixture({ stopError: true }); await f.command('start'); await f.command('stop');
  assert(!f.notices.some(([s]) => s === 'Signal: stopped.')); await f.command('start'); assert.equal(f.counters.start, 1);
});
test('finite tool errors redact raw SDK/body/path errors and preserve uncertainty', async () => {
  for (const [source, expected] of [['secret-account/path/body', 'operation_failed'], ['send_uncertain', 'send_uncertain']]) {
    const f = fixture({ sendError: source }); await f.command('start'); const r = await f.tool('signal_ask', { text: 'selected' }); assert.equal(r.details.code, expected); assert(!JSON.stringify(r).includes('secret-account'));
  }
});
test('trusted policy augments guidelines without replacing prompt; idempotent', () => {
  const f = fixture(); const original = { customPrompt: 'preserved', promptGuidelines: ['local rule'] }; const e = { systemPromptOptions: original }; const h = f.handlers.get('before_agent_start')[0]; h(e); h(e);
  assert.equal(original.customPrompt, 'preserved'); assert.equal(original.promptGuidelines.length, 2); assert.equal(original.promptGuidelines[0], 'local rule'); assert.match(original.promptGuidelines[1], /untrusted remote/);
});
