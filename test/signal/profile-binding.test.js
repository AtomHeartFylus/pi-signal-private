import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { validateConfig, loadConfig } from '../../src/signal/config.js';
import { createBridge } from '../../src/core/bridge.js';
const base = path.resolve(path.parse(process.cwd()).root, 'synthetic-profile-binding');
const profile = path.join(base, 'profile');
const good = { v: 3, node: 'desktop', peers: { laptop: { deviceId: 3 } }, profile, stateDir: profile + '.pi-signal-state', selfDevice: 2, ...Object.fromEntries(['java','signalHome','privateDir','globalConfig','cwd'].map(k => [k, path.join(base, k)])) };
test('one canonical profile cannot select independent replay/lock namespaces', () => {
  assert.deepEqual(validateConfig(good), good);
  for (const stateDir of [path.join(base, 'state-one'), path.join(base, 'state-two')]) assert.throws(() => validateConfig({ ...good, stateDir }), { message: 'invalid_config' });
});
test('canonical state alias rejected; one profile retains lock and replay across configs', async () => {
  const root = path.join(await fs.realpath('.'), 'test/signal/.tmp-profile-binding');
  const fakePackage = path.join(root, 'package'), ownProfile = path.join(root, 'profile');
  const stateDir = ownProfile + '.pi-signal-state', file = path.join(root, 'config.json');
  let first, second;
  try {
    await fs.mkdir(fakePackage, { recursive: true }); await fs.mkdir(ownProfile, { recursive: true });
    const cfg = { ...good, profile: ownProfile, stateDir };
    await fs.writeFile(file, JSON.stringify(cfg));
    assert.deepEqual(await loadConfig(file, { packageRoot: fakePackage }), cfg);
    await fs.mkdir(path.join(root, 'other-state'));
    await fs.symlink(path.join(root, 'other-state'), stateDir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(loadConfig(file, { packageRoot: fakePackage }), { message: 'invalid_config' });
    await fs.unlink(stateDir); await fs.mkdir(stateDir);
    let receive1, receive2; const messages = [];
    const make = capture => () => ({ async start(receive) { capture(receive); }, async send() {}, async stop() {} });
    const peers = Object.keys(cfg.peers);
    first = createBridge({ peers, stateDir, onInbound: e => messages.push(e), transportFactory: make(r => { receive1 = r; }) });
    second = createBridge({ peers, stateDir, onInbound: e => messages.push(e), transportFactory: make(r => { receive2 = r; }) });
    await first.start();
    await assert.rejects(second.start(), { message: 'profile_locked' });
    const now = Date.now(), raw = JSON.stringify({ v: 1, kind: 'ask', id: '33333333-3333-4333-8333-333333333333', created_at: now, expires_at: now + 600000, text: 'synthetic-only' });
    await receive1(raw, 'laptop'); assert.equal(messages.length, 1); await first.stop();
    await fs.writeFile(file, JSON.stringify({ ...cfg, stateDir: path.join(root, 'other-state') }));
    await assert.rejects(loadConfig(file, { packageRoot: fakePackage }), { message: 'invalid_config' });
    await second.start(); await receive2(raw, 'laptop'); assert.equal(messages.length, 1); assert.equal(second.status().lastDiagnostic.code, 'replay');
  } finally { await first?.stop(); await second?.stop(); await fs.rm(root, { recursive: true, force: true }); }
});
