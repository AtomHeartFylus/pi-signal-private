import test from 'node:test';
import assert from 'node:assert/strict';
import { runDeviceSetup } from '../../src/setup.js';

function selectorFixture(isTTY) {
  let reads = 0, output = '';
  const options = {
    stdin: { isTTY }, stdout: { isTTY, write: value => { output += value; } },
    stderr: { isTTY, write: value => { output += value; } }, args: ['node', 'helper'],
  };
  Object.defineProperty(options, 'configFile', { get() { reads++; throw new Error('private configuration selector'); } });
  return { options, reads: () => reads, output: () => output };
}

test('TTY refusal does not evaluate the private configuration selector', async () => {
  const f = selectorFixture(false);
  assert.equal(await runDeviceSetup(f.options), 1);
  assert.equal(f.reads(), 0);
  assert.equal(f.output(), 'DEVICE_SETUP_REQUIRES_HUMAN_TTY\n');
});

test('configuration selector failure after TTY approval stays finite', async () => {
  const f = selectorFixture(true);
  assert.equal(await runDeviceSetup(f.options), 1);
  assert.equal(f.reads(), 1);
  assert.equal(f.output(), 'DEVICE_SETUP_FAILED\n');
});
