import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { registerSignal } from '../../src/adapter.js';
import { createSignalTransport } from '../../src/signal/transport.js';

// Only the native service is substituted. Deliver every serialized Note to Self
// transcript to all linked clients, not just to the intended destination.
const aci = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const devices = { desk: 2, laptop: 3, studio: 4 };
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('timed out waiting for synthetic delivery');
    await delay(5);
  }
}

test('three Pi adapters: synchronized fan-out, point-to-point delivery and reverse-order replies', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'pi-signal-mesh-'));
  const clients = new Map(), frames = [], endpoints = [];
  t.after(async () => {
    for (const p of endpoints) await p.command('stop');
    assert.equal(clients.size, 0);
    await rm(root, { recursive: true, force: true });
  });
  const sync = (device, message) => {
    const event = { jsonrpc: '2.0', method: 'receive', params: { subscription: 0, result: {
      account: aci, envelope: { sourceUuid: aci, sourceDevice: device,
        syncMessage: { sentMessage: { destinationUuid: aci, message, hasProfileKey: true } } },
    } } };
    for (const receive of clients.values()) receive(JSON.parse(JSON.stringify(event)));
  };
  async function endpoint(node, aliases) {
    const dir = path.join(root, node), profile = path.join(dir, 'profile');
    const location = path.join(dir, 'pi-signal-private');
    await mkdir(location, { recursive: true });
    const config = {
      v: 3, node, selfDevice: devices[node], peers: Object.fromEntries(aliases.map(a => [a, { deviceId: devices[a] }])),
      profile, stateDir: profile + '.pi-signal-state', privateDir: dir, cwd: dir,
      java: path.join(dir, 'no-java'), signalHome: dir, globalConfig: path.join(dir, 'empty'),
    };
    await writeFile(path.join(location, 'config.json'), JSON.stringify(config));
    const messages = [], notices = [], tools = new Map();
    let handler;
    const ctx = { mode: 'tui', hasUI: true,
      sessionManager: { getSessionId: () => node, getSessionFile: () => path.join(dir, 'saved.jsonl') },
      ui: { confirm: async () => true, notify: text => notices.push(text) } };
    registerSignal({
      registerCommand(name, def) { assert.equal(name, 'signal'); handler = def.handler; },
      registerTool(def) { tools.set(def.name, def); }, on() {},
      sendMessage(message, options) { messages.push({ message, options }); },
    }, {
      getAgentDir: () => dir, getEnv: () => ({}),
      transportFactory: cfg => createSignalTransport(cfg, {
        prepareRuntime: async () => ({}), runJsonCommand: async () => [{ aci }],
        createRpcProcess(_runtime, _args, callbacks) {
          clients.set(node, callbacks.onNotification);
          return {
            isClosed: () => !clients.has(node),
            async close() { clients.delete(node); callbacks.onClose(); },
            async request(method, params) {
              if (method === 'subscribeReceive') return 0;
              if (method === 'unsubscribeReceive') return null;
              assert.equal(method, 'send');
              assert.deepEqual(Object.keys(params).sort(), ['message', 'noteToSelf']);
              assert.equal(params.noteToSelf, true);
              const wire = JSON.parse(params.message);
              assert.equal(wire.v, 4); assert.equal(wire.from, node);
              frames.push(wire);
              sync(devices[node], params.message);
              return { timestamp: 1, results: [{ type: 'SUCCESS' }] };
            },
          };
        },
      }),
    });
    const p = { messages, config, command: op => handler(op, ctx),
      tool: async (name, args) => (await tools.get(name).execute('test', args, undefined, undefined, ctx)).details };
    endpoints.push(p);
    await p.command('start');
    assert.match(notices.at(-1), /running in this saved session/);
    return p;
  }
  const desk = await endpoint('desk', ['studio', 'laptop']);
  const laptop = await endpoint('laptop', ['desk']);
  const studio = await endpoint('studio', ['desk', 'laptop']);
  assert.deepEqual(await desk.tool('signal_peers', {}), { peers: ['laptop', 'studio'] });
  for (const [args, code] of [[{}, 'peer_required'], [{to:'unknown'}, 'unknown_peer'], [{to:'desk'}, 'unknown_peer'], [{to:'constructor'}, 'unknown_peer'], [{to:3}, 'invalid_arguments']]) {
    assert.equal((await desk.tool('signal_ask', { text:'do not send', ...args })).code, code);
  }
  assert.equal(frames.length, 0);
  const [a,b] = await Promise.all(['laptop','studio'].map(to => desk.tool('signal_ask', { text:`only-${to}`, to })));
  assert.ok(a.accepted && b.accepted);
  await until(() => laptop.messages.length && studio.messages.length);
  assert.equal(laptop.messages[0].message.details.id, a.id);
  assert.equal(studio.messages[0].message.details.id, b.id);
  const forged = { v: 4, from: 'studio', to: 'desk', payload: { v: 1, kind: 'reply', id: randomUUID(),
    created_at: Date.now(), expires_at: Date.now() + 30000, reply_to: a.id, status: 'done', text: 'wrong-origin' } };
  sync(devices.studio, JSON.stringify(forged)); // allowed sender, wrong request
  sync(devices.studio, JSON.stringify({ ...forged, from: 'laptop' })); // spoofed label
  sync(devices.studio, JSON.stringify({ ...frames[0], from: 'studio', payload: { ...frames[0].payload, id: randomUUID() } })); // not in laptop allowlist
  const answer = (p,id) => p.tool('signal_reply', { request_id:id, text:'ok', status:'done' });
  assert.equal((await answer(studio,b.id)).accepted, true);
  assert.equal((await answer(laptop,a.id)).accepted, true);
  assert.equal((await answer(laptop,a.id)).code, 'invalid_capability');
  await until(() => desk.messages.length >= 2);
  assert.deepEqual(desk.messages.map(({message:m}) => [m.details.from, m.details.reply_to]), [['studio',b.id],['laptop',a.id]]);
  assert.deepEqual(frames.map(f => [f.from, f.to]), [['desk','laptop'],['desk','studio'],['studio','desk'],['laptop','desk']]);
  assert.equal((await laptop.tool('signal_ask',{text:'single-peer'})).accepted, true);
  await until(() => desk.messages.length >= 3);
  assert.equal(frames[4].to, 'desk');
  assert.equal(frames.length, 5);
  assert.deepEqual(endpoints.map(p => p.messages.length), [3,1,1]);
  for (const p of endpoints) {
    for (const { message, options } of p.messages) {
      assert.deepEqual(options, { triggerTurn:true, deliverAs:'followUp' });
      assert.match(message.content, /UNTRUSTED/);
      assert.doesNotMatch(JSON.stringify(message), /wrong-origin|sourceDevice|deviceId|aaaaaaaa-/);
    }
    const ledger = JSON.parse(await readFile(path.join(p.config.stateDir,'signal-replay.json'),'utf8'));
    assert.equal(ledger.length, p.messages.length);
    assert.ok(ledger.every(entry => entry.length === 2));
  }
});
