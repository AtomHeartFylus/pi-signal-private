import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { runDeviceSetup } from '../../src/setup.js';

function fixture() {
  let out = '', err = '', calls = 0;
  const config = { node:'desktop', peers:{laptop:{deviceId:null}, spare:{deviceId:null}}, deviceLabels:{desktop:'Synthetic desk', laptop:'Synthetic laptop', spare:'Synthetic spare'} };
  const options = { stdin:{isTTY:true}, stdout:{isTTY:true, write:s => {out += s;}}, stderr:{isTTY:true, write:s => {err += s;}}, args:['node','helper'], configFile:'private', load:async (file, opts) => { calls++; assert.equal(file, 'private'); assert.deepEqual(opts, {requirePins:false}); return config; }, inspect:async input => { calls++; assert.equal(input, config); return {spare:4, desktop:2, laptop:3}; } };
  return {config, options, result:() => ({out, err, calls})};
}
test('TTY helper uses the same Pi home convention without a required override', async () => {
  for (const env of [{}, { PI_CODING_AGENT_DIR: path.resolve('other agent') }, { PI_SIGNAL_CONFIG: path.resolve('override.json') }]) {
    const f = fixture();
    delete f.options.configFile;
    f.options.env = env;
    let selected;
    f.options.load = async file => { selected = file; return f.config; };
    assert.equal(await runDeviceSetup(f.options), 0);
    const agent = env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.pi', 'agent');
    assert.equal(selected, env.PI_SIGNAL_CONFIG ?? path.join(agent, 'pi-signal-private', 'config.json'));
  }
});
test('all TTYs and argument count checked before loading or inspecting', async () => {
  for (const stream of ['stdin','stdout','stderr']) {
    const f = fixture(); f.options[stream].isTTY = false;
    assert.equal(await runDeviceSetup(f.options), 1);
    assert.deepEqual(f.result(), {out:'', err:'DEVICE_SETUP_REQUIRES_HUMAN_TTY\n', calls:0});
  }
  const f = fixture(); f.options.args.push('extra'); assert.equal(await runDeviceSetup(f.options), 1); assert.equal(f.result().calls, 0);
});
test('only configured aliases, their IDs and constant guidance appear', async () => {
  const f = fixture();
  assert.equal(await runDeviceSetup(f.options), 0);
  assert.deepEqual(f.result(), {
    out: 'desktop device ID: 2\nlaptop device ID: 3\nspare device ID: 4\nVerify the linked devices on your phone. In each private config, explicitly pin selfDevice and the deviceId for each entry under peers. Names alone are not authentication.\n',
    err: '', calls: 2,
  });
});
test('missing labels or unsafe aliases are rejected before inspection', async () => {
  for (const invalidate of [c => delete c.deviceLabels, c => { c.node = 'desktop\ninjected'; }]) {
    const f = fixture(); invalidate(f.config);
    assert.equal(await runDeviceSetup(f.options), 1);
    assert.deepEqual(f.result(), {out:'', err:'DEVICE_SETUP_FAILED\n', calls:1});
  }
});
test('private failures and malformed candidates produce only finite error, with no partial output', async () => {
  const valid = {desktop:2, laptop:3, spare:4};
  let accessorReads = 0;
  const invalid = [null, [], {desktop:2, laptop:3}, {desktop:2, laptop:3, other:4},
    {...valid, account:'private account'}, {...valid, spare:'private label'}, {...valid, spare:2},
    {...valid, spare:0}, {...valid, spare:1.5}, {...valid, spare:Number.MAX_SAFE_INTEGER+1}, Object.create(valid),
    {desktop:2, laptop:3, get spare() { accessorReads++; return 4; }}];
  for (const inspect of [async () => {throw Error('private account label path');}, ...invalid.map(ids => async () => ids)]) {
    const f = fixture(); f.options.inspect = inspect;
    assert.equal(await runDeviceSetup(f.options), 1);
    assert.equal(f.result().err, 'DEVICE_SETUP_FAILED\n');
    assert.equal(f.result().out, '');
  }
  assert.equal(accessorReads, 0);
});
