// Human-only, no pairing/send/receive. TTY is not an OS security boundary.
import { runDeviceSetup } from '../src/setup.js';
process.exitCode = await runDeviceSetup();
