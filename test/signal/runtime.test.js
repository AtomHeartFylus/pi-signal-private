import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { prepareRuntime } from '../../src/signal/runtime.js';

const base = path.join(await fs.realpath('.'), 'test/signal/.tmp-runtime/runtime');
const at = (...p) => path.join(base,...p);
const fixture = { v:3, node:'laptop', java:at('jdk','bin','java.exe'), signalHome:at('signal'), profile:at('profile'), privateDir:at('private'), globalConfig:at('global.json'), cwd:at('work'), stateDir:at('profile') + '.pi-signal-state', selfDevice:2, peers:{desktop:{deviceId:1}, spare:{deviceId:3}} };
const deps = { packageRoot:at('package'), systemConfig:at('system-config'), parentEnv:{SystemRoot:at('windows'), NODE_OPTIONS:'secret', JAVA_TOOL_OPTIONS:'secret'} };
async function reset() {
  await fs.rm(base, {recursive:true,force:true});
  for (const dir of ['jdk/bin','signal/lib','profile','work','package','windows/System32']) await fs.mkdir(at(dir), {recursive:true});
  await fs.writeFile(fixture.java, '');
  await fs.writeFile(at('signal/lib/signal-cli-0.14.11.jar'), '');
  await fs.writeFile(fixture.globalConfig, '{}');
}

test('isolated launch preparation and fail-closed boundaries', async t => {
  await reset();
  t.after(() => fs.rm(base,{recursive:true,force:true}));
  await t.test('both platform arrays, deterministic environment, no profile traversal', async () => {
    const guarded = { ...fs, opendir: async p => { assert.notEqual(p, fixture.profile); return fs.opendir(p); } };
    await fs.writeFile(at('signal/lib/other.jar'), '');
    for (const platform of ['win32','linux','darwin']) {
      const r = await prepareRuntime(fixture, {...deps, platform, fs:guarded});
      assert.equal(r.java, fixture.java);
      assert.deepEqual(r.baseArgs, ['--enable-native-access=ALL-UNNAMED', `-Duser.home=${at('private/home')}`, `-Djava.io.tmpdir=${at('private/tmp')}`, '-Dfile.encoding=UTF-8', '-cp', [at('signal/lib/other.jar'), at('signal/lib/signal-cli-0.14.11.jar')].join(platform === 'win32' ? ';' : ':'), 'org.asamk.signal.Main', '-c', fixture.profile, '-o', 'json']);
      assert.equal(r.cwd, fixture.cwd);
      assert.equal(r.env.JAVA_HOME, at('jdk'));
      assert.equal(r.env.SIGNAL_CLI_CONFIG, fixture.globalConfig);
      assert.equal(r.env.PATH, platform === 'win32' ? [at('jdk/bin'),at('windows/System32'),at('windows')].join(';') : [at('jdk/bin'),'/usr/bin','/bin'].join(':'));
      assert.equal(r.env.NODE_OPTIONS, undefined);
      assert.equal(r.env.JAVA_TOOL_OPTIONS, undefined);
      assert.equal(r.env.JDK_JAVA_OPTIONS, undefined);
    }
  });
  await t.test('system guard present or uncheckable', async () => {
    await fs.writeFile(deps.systemConfig, '{}');
    await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux'}), {message:'invalid_config'});
    await fs.rm(deps.systemConfig);
    const broken = {...fs, lstat: async p => { if (p === deps.systemConfig) throw Object.assign(new Error('secret'), {code:'EACCES'}); return fs.lstat(p); }};
    await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux',fs:broken}), {message:'invalid_config'});
  });
  await t.test('global config bounded and empty', async () => {
    for (const content of ['{"x":1}', ' '.repeat(16385), '[]']) {
      await fs.writeFile(fixture.globalConfig, content);
      await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux'}), {message:'invalid_config'});
    }
    await fs.writeFile(fixture.globalConfig, '{}');
  });
  await t.test('source containment, links, java and jar bounds', async () => {
    await assert.rejects(prepareRuntime({...fixture,profile:deps.packageRoot}, {...deps,platform:'linux'}), {message:'invalid_config'});
    await assert.rejects(prepareRuntime({...fixture,java:fixture.globalConfig}, {...deps,platform:'linux'}), {message:'invalid_config'});
    const linked = {...fs, lstat:async p => p === fixture.profile ? {isSymbolicLink:()=>true} : fs.lstat(p)};
    await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux',fs:linked}), {message:'invalid_config'});
    const linkedJar = {...fs, lstat:async p => p === at('signal/lib/other.jar') ? {isSymbolicLink:()=>true} : fs.lstat(p)};
    await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux',fs:linkedJar}), {message:'invalid_config'});
    await fs.rm(at('signal/lib/signal-cli-0.14.11.jar'));
    await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux'}), {message:'invalid_config'});
    for (let i=0;i<257;i++) await fs.writeFile(at('signal/lib', `entry${i}`), '');
    await assert.rejects(prepareRuntime(fixture, {...deps,platform:'linux'}), {message:'invalid_config'});
  });
});
