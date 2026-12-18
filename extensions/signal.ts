import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerSignal } from '../src/adapter.js';

export default function (pi: ExtensionAPI) {
  registerSignal(pi, { getAgentDir });
}
