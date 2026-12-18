import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isNodeAlias, validateConfig, loadConfig, resolveConfigFile } from '../../src/signal/config.js';

const p = path.resolve('test/signal/.tmp-runtime');
const config = { v: 3, node: 'desktop', deviceLabels: {desktop:'Desk', laptop:'Laptop', spare:'Spare'}, java: path.join(p,'java'), signalHome: p, profile: p, privateDir: p, globalConfig: path.join(p,'config'), cwd: p, stateDir: p + '.pi-signal-state', selfDevice: 1, peers: {laptop:{deviceId:2}, spare:{deviceId:3}} };
const opts = {packageRoot:path.join(p,'fake-package')};

test('config location is scoped to the current agent, never the project or a second choice', () => {
  const agent = path.resolve('custom agent');
  const from = (env, get = () => agent) => resolveConfigFile(env, get);
  assert.equal(from({}), path.join(agent, 'pi-signal-private', 'config.json'));
  assert.equal(resolveConfigFile({ PI_CODING_AGENT_DIR: agent }), from({}));
  assert.equal(from({ PI_CODING_AGENT_DIR: p }), from({})); // host owns agent-dir selection
  const alternate = path.join(p, 'explicit.json');
  assert.equal(from({ PI_SIGNAL_CONFIG: alternate }, () => assert.fail('unexpected fallback')), alternate);
  for (const bad of ['', 'relative', 'bad\0path', null]) {
    assert.throws(() => from({ PI_SIGNAL_CONFIG: bad }), {message:'config_override_invalid'});
  }
  assert.throws(() => from({}, () => 'relative'), {message:'invalid_config'});
});

test('module evaluation does not call filesystem operations', async () => {
  const names = ['realpath','lstat','stat','mkdir','open','opendir','readFile','writeFile'];
  const originals = Object.fromEntries(names.map(name => [name, fs[name]]));
  let calls = 0;
  try {
    for (const name of names) fs[name] = (...args) => { calls++; return originals[name](...args); };
    syncBuiltinESMExports();
    await import('../../src/signal/config.js?cold-test');
    await import('../../src/signal/runtime.js?cold-test');
    assert.equal(calls, 0);
  } finally {
    Object.assign(fs, originals);
    syncBuiltinESMExports();
  }
});
test('node aliases are strict ASCII tokens and reserved names are never valid', () => {
  for (const alias of ['a', 'desktop', 'desk-2_home', 'a'.repeat(32), 'tostring']) assert.equal(isNodeAlias(alias), true, alias);
  for (const alias of [undefined, null, 2, {}, '', 'Desktop', '2desk', '_desk', 'laptóp', 'desk/2', 'desk\n', 'desk ', 'a'.repeat(33), 'constructor', 'prototype', '__proto__']) assert.equal(isNodeAlias(alias), false, String(alias));
});
test('exact v3 shape, alias membership and path validation', () => {
  assert.deepEqual(validateConfig(config, opts), config);
  for (const v of [2, 4]) assert.throws(() => validateConfig({...config, v}, opts), {message:'invalid_config'});
  const actualRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  assert.throws(() => validateConfig({...config, profile:path.join(actualRoot,'profile')}), {message:'invalid_config'});
  const {deviceLabels, ...unlabeled} = config;
  assert.deepEqual(validateConfig(unlabeled, opts), unlabeled);
  const {node, peers, ...withoutRouting} = unlabeled;
  const invalid = [{...withoutRouting, v:2, endpoint:'coordinator', peerDevice:2}, {...config, extra:1},
    {...config, endpoint:'coordinator'}, {...config, peerDevice:2}, {...config, profile:'relative'},
    {...config, java:p+'\0'}, {...config, node:'constructor'}, withoutRouting, {...unlabeled, peers:{}},
    {...unlabeled, peers:[]}, {...unlabeled, peers:{[node]:{deviceId:2}}},
    {...unlabeled, peers:{laptop:null}}, {...unlabeled, peers:{laptop:{}}},
    {...unlabeled, peers:{laptop:{deviceId:2, extra:1}}},
    ...['__proto__', 'constructor', 'prototype', 'Laptop'].map(alias => ({...unlabeled, peers:{...peers, [alias]:{deviceId:4}}})),
    {...unlabeled, ['__proto__']:{}}];
  for (const bad of invalid) assert.throws(() => validateConfig(bad, opts), {message:'invalid_config'});
});
test('pins are positive distinct safe integers; setup alone permits null pins', () => {
  const withSpare = deviceId => ({...config, peers:{...config.peers, spare:{deviceId}}});
  const relaxed = {...opts, requirePins:false};
  const unset = {...config, selfDevice:null, peers:{laptop:{deviceId:null}, spare:{deviceId:null}}};
  assert.deepEqual(validateConfig(unset, relaxed), unset);
  assert.deepEqual(validateConfig(withSpare(null), relaxed), withSpare(null));
  for (const bad of [unset, withSpare(null), {...config, selfDevice:null}]) {
    assert.throws(() => validateConfig(bad, opts), {message:'invalid_binding'});
  }
  for (const bad of [{...config, selfDevice:0}, ...[0, -1, 1, 2, '3', 3.5, NaN, Number.MAX_SAFE_INTEGER+1].map(withSpare)]) {
    for (const options of [opts, relaxed]) assert.throws(() => validateConfig(bad, options), {message:'invalid_binding'});
  }
  assert.deepEqual(validateConfig(withSpare(Number.MAX_SAFE_INTEGER), opts), withSpare(Number.MAX_SAFE_INTEGER));
});
test('optional device labels are exact, distinct, bounded, trimmed and well formed', () => {
  const withDesktop = desktop => ({...config.deviceLabels, desktop});
  for (const deviceLabels of [withDesktop('A'.repeat(80)), withDesktop('🧭')]) {
    assert.deepEqual(validateConfig({...config, deviceLabels}, opts).deviceLabels, deviceLabels);
  }
  for (const deviceLabels of [null, undefined, [], {}, {desktop:'A', laptop:'B', wrong:'C'},
    {...config.deviceLabels, extra:'D'}, ...['Laptop', '', ' ', ' A', 'A ', 'A'.repeat(81), '\ud800', 'a\n', 'a\u0085', 'a\u2028', 'a\u2029'].map(withDesktop)]) {
    assert.throws(() => validateConfig({...config, deviceLabels}, opts), {message:'invalid_config'});
  }
  const copy = validateConfig(config, opts);
  copy.deviceLabels.laptop = 'Changed'; copy.peers.laptop.deviceId = 99; delete copy.peers.spare;
  assert.equal(config.deviceLabels.laptop, 'Laptop');
  assert.deepEqual(config.peers, {laptop:{deviceId:2}, spare:{deviceId:3}});
});
test('bounded load and canonical source containment on synthetic filesystem', async () => {
  const base = path.join(await fs.realpath('.'), 'test/signal/.tmp-runtime/config');
  const fakeRoot = path.join(base, 'package');
  const file = path.join(base, 'settings.json');
  await fs.mkdir(fakeRoot, {recursive:true});
  try {
    const valid = {...config, profile:path.join(base,'profile'), privateDir:path.join(base,'private'), globalConfig:path.join(base,'global'), stateDir:path.join(base,'profile') + '.pi-signal-state'};
    await fs.writeFile(file, JSON.stringify(valid));
    assert.deepEqual(await loadConfig(file, {packageRoot:fakeRoot}), valid);
    const {node, peers, deviceLabels, ...legacyPathsAndPin} = valid;
    const legacy = {...legacyPathsAndPin, v:2, endpoint:'coordinator', peerDevice:2, deviceLabels:{coordinator:'Desk', peer:'Laptop'}};
    await fs.writeFile(file, JSON.stringify(legacy));
    await assert.rejects(loadConfig(file, {packageRoot:fakeRoot}), {message:'invalid_config'});
    await fs.writeFile(file, JSON.stringify(valid));
    await assert.rejects(loadConfig(file), {message:'invalid_config'});
    const inside = path.join(fakeRoot, 'profile');
    await fs.writeFile(file, JSON.stringify({...valid, profile:inside, stateDir:inside + '.pi-signal-state'}));
    await assert.rejects(loadConfig(file, {packageRoot:fakeRoot}), {message:'invalid_config'});
    await fs.writeFile(file, ' '.repeat(16385));
    await assert.rejects(loadConfig(file, {packageRoot:fakeRoot}), {message:'invalid_config'});
    await fs.writeFile(file, Buffer.from([0xff]));
    await assert.rejects(loadConfig(file, {packageRoot:fakeRoot}), {message:'invalid_config'});
    const unpinned = {...valid, peers:{...valid.peers, laptop:{deviceId:null}}};
    await fs.writeFile(file, JSON.stringify(unpinned));
    await assert.rejects(loadConfig(file, {packageRoot:fakeRoot}), {message:'invalid_binding'});
    assert.deepEqual(await loadConfig(file, {packageRoot:fakeRoot,requirePins:false}), unpinned);
  } finally {
    await fs.rm(base, {recursive:true,force:true});
  }
});
test('file loader rejects duplicate JSON members by decoded key and object scope', async () => {
  const base = path.join(await fs.realpath('.'), 'test/signal/.tmp-runtime/duplicates');
  const packageRoot = path.join(base, 'package');
  const file = path.join(base, 'settings.json');
  await fs.mkdir(packageRoot, {recursive:true});
  try {
    const valid = {...config, deviceLabels:{...config.deviceLabels, desktop:'Text {"laptop": "different"} \\ desk'}};
    const encoded = JSON.stringify(valid, null, 2);
    await fs.writeFile(file, encoded.replace('"laptop"', '"lap\\u0074op"'));
    assert.deepEqual(await loadConfig(file, {packageRoot}), valid);
    for (const [member, duplicate] of [
      ['"v": 3,', '"v": 2, "\\u0076": 3,'],
      ['"deviceId": 2', '"deviceId": 9, "deviceId": 2'],
      ['"laptop": {', '"laptop": null, "laptop" : {'],
      ['"laptop": {', '"laptop": null, "lap\\u0074op" \t: {'],
      ['"laptop": "Laptop"', '"laptop": "Two", "lap\\u0074op": "Laptop"'],
    ]) {
      assert.ok(encoded.includes(member));
      await fs.writeFile(file, encoded.replace(member, duplicate));
      await assert.rejects(loadConfig(file, {packageRoot}), {message:'invalid_config'});
    }
    const {deviceLabels, ...unlabeled} = config;
    const many = {...unlabeled, peers:Object.fromEntries(Array.from({length:300}, (_, i) => [`peer-${i}`, {deviceId:i+2}]))};
    const compact = JSON.stringify(many);
    const bytes = Buffer.byteLength(compact);
    assert.ok(bytes < 16384);
    await fs.writeFile(file, compact + ' '.repeat(16384 - bytes));
    assert.deepEqual(await loadConfig(file, {packageRoot}), many);
  } finally {
    await fs.rm(base, {recursive:true,force:true});
  }
});
test('example templates have reciprocal aliases and intentionally unpinned bindings', async () => {
  const paths = ['java', 'signalHome', 'profile', 'privateDir', 'globalConfig', 'cwd', 'stateDir'];
  for (const [file, node, peer, pathStyle] of [
    ['config.windows.json', 'desktop', 'laptop', path.win32],
    ['config.macos.json', 'laptop', 'desktop', path.posix],
  ]) {
    const example = JSON.parse(await fs.readFile(new URL(`../../examples/${file}`, import.meta.url), 'utf8'));
    assert.equal(example.node, node);
    assert.equal(example.selfDevice, null);
    assert.deepEqual(example.peers, {[peer]:{deviceId:null}});
    for (const key of paths) assert.ok(pathStyle.isAbsolute(example[key]), key);
    assert.equal(example.stateDir, example.profile + '.pi-signal-state');
    // Substitute only the paths so the same schema check runs on every host.
    const local = {...example, ...Object.fromEntries(paths.map(key => [key, config[key]]))};
    assert.deepEqual(validateConfig(local, {...opts, requirePins:false}), local);
    assert.throws(() => validateConfig(local, opts), {message:'invalid_binding'});
  }
});
test('load fails closed without disclosing file path', async () => {
  await assert.rejects(loadConfig(path.join(p,'not-found')), { message: 'config_not_found' });
  await assert.rejects(loadConfig('relative'), { message: 'invalid_config' });
});
