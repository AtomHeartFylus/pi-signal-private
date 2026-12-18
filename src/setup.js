import { isNodeAlias, resolveConfigFile, loadConfig } from './signal/config.js';

// Human-only convenience; TTY checks are not an OS security boundary.
export async function runDeviceSetup(options = {}) {
  const { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, args = process.argv } = options;
  if (!stdin.isTTY || !stdout.isTTY || !stderr.isTTY || args.length !== 2) {
    stderr.write('DEVICE_SETUP_REQUIRES_HUMAN_TTY\n');
    return 1;
  }
  try {
    const { configFile = resolveConfigFile(options.env ?? process.env), load = loadConfig, inspect } = options;
    const config = await load(configFile, { requirePins: false });
    if (!Object.hasOwn(config, 'deviceLabels') || !config.deviceLabels) throw new Error('invalid_config');
    const aliases = [config.node, ...Object.keys(config.peers)];
    if (aliases.length < 2 || aliases.some(alias => !isNodeAlias(alias)) || new Set(aliases).size !== aliases.length) throw new Error('invalid_config');
    const inspectDeviceCandidates = inspect ?? (await import('./signal/transport.js')).inspectDeviceCandidates;
    const ids = await inspectDeviceCandidates(config);
    if (!ids || typeof ids !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(ids)) || Reflect.ownKeys(ids).length !== aliases.length) throw new Error('invalid_binding');
    const seen = new Set();
    const lines = aliases.map(alias => {
      const id = Object.getOwnPropertyDescriptor(ids, alias)?.value;
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) throw new Error('invalid_binding');
      seen.add(id);
      return `${alias} device ID: ${id}\n`;
    });
    stdout.write(lines.join('') + 'Verify the linked devices on your phone. In each private config, explicitly pin selfDevice and the deviceId for each entry under peers. Names alone are not authentication.\n');
    return 0;
  } catch {
    stderr.write('DEVICE_SETUP_FAILED\n');
    return 1;
  }
}
