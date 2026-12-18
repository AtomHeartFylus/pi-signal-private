import test from 'node:test';
import assert from 'node:assert/strict';
import { filterReceive } from '../../src/signal/wire.js';

// Expected DTO keys follow pinned JsonSyncDataMessage(@JsonUnwrapped) and
// JsonDataMessage. This is source-derived data, not a live SDK emission.
const aci = '11111111-1111-4111-8111-111111111111';
const number = '+12025550123';
const binding = { subscription: 0, selector: number, aci, number, node: 'desk', peers: { laptop: {deviceId: 3}, studio: {deviceId: 4} } };
const payload = { v: 1, kind: 'ask', id: '22222222-2222-4222-8222-222222222222', created_at: 1, expires_at: 2, text: 'synthetic' };
const expected = {raw: JSON.stringify(payload), from: 'laptop'};
function event(flags) { return { jsonrpc: '2.0', method: 'receive', params: { subscription: 0, result: { account: number, envelope: { source: number, sourceNumber: number, sourceUuid: aci, sourceName: 'not authentication', sourceDevice: 3, timestamp: 1, serverReceivedTimestamp: 1, serverDeliveredTimestamp: 1, isUnidentifiedSender: false, syncMessage: { sentMessage: { destination: number, destinationNumber: number, destinationUuid: aci, timestamp: 1, message: JSON.stringify({ v: 4, from: 'laptop', to: 'desk', payload }), expiresInSeconds: 0, isExpirationUpdate: false, viewOnce: false, isEndSession: false, isProfileKeyUpdate: false, hasProfileKey: true, ...flags } } } } } }; }
test('native boolean profile-key presence metadata is not key material or a nontext message', () => {
  assert.deepEqual(filterReceive(event({}), binding), expected);
  assert.deepEqual(filterReceive(event({ hasProfileKey: false }), binding), expected);
  assert.equal(filterReceive(event({ hasProfileKey: 'secret' }), binding), null);
  assert.equal(filterReceive(event({ isProfileKeyUpdate: true }), binding), null);
});
test('duplicate wrapper members use the same parsed alias for device binding and delivery', () => {
  const e = event({ hasProfileKey: false });
  const s = e.params.result.envelope.syncMessage.sentMessage;
  s.message = '{"v":9,"v":4,"from":"studio","from":"laptop","to":"desk","payload":'+expected.raw+'}';
  assert.deepEqual(filterReceive(e, binding), expected);
  s.message = '{"v":4,"from":"laptop","from":"studio","to":"desk","payload":'+expected.raw+'}';
  assert.equal(filterReceive(e, binding), null);
});
