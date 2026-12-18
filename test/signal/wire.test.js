import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterReceive, wrapInner, unwrapOuter } from '../../src/signal/wire.js';

const aci = '11111111-1111-4111-8111-111111111111';
const number = '+15555550123';
const options = { subscription: 0, selector: number, aci, number, node: 'desk', peers: { laptop: {deviceId: 2}, studio: {deviceId: 3} } };
const payload = {v: 1, text: 'héllo 🌍'};
const raw = JSON.stringify(payload);
const wire = {v: 4, from: 'laptop', to: 'desk', payload};
const outer = JSON.stringify(wire);
const event = () => ({ jsonrpc: '2.0', method: 'receive', params: {subscription: 0, result: {account: number, envelope: {sourceUuid: aci, sourceNumber: number, sourceDevice: 2, syncMessage: {sentMessage: {destinationUuid: aci, destinationNumber: number, message: outer, timestamp: 1, expiresInSeconds: 0, viewOnce: false}}}}}});
const envelope = e => e.params.result.envelope;
const sent = e => envelope(e).syncMessage.sentMessage;
const accepted = x => filterReceive(x, options);

test('valid unwrapped sync transcript only returns inner JSON and authenticated alias', () => {
  assert.deepEqual(accepted(event()), {raw, from: 'laptop'});
  const e = event(); delete envelope(e).sourceNumber; delete sent(e).destinationNumber;
  assert.deepEqual(accepted(e), {raw, from: 'laptop'});
  const numberOnly = event(); delete sent(numberOnly).destinationUuid;
  assert.deepEqual(accepted(numberOnly), {raw, from: 'laptop'});
  const withDefaults = event(); Object.assign(sent(withDefaults), {attachments: [], contacts: [], previews: [], mentions: [], textStyles: [], groupInfo: null, isEndSession: false});
  assert.deepEqual(accepted(withDefaults), {raw, from: 'laptop'});
});
test('wrapper schema, byte boundaries and unicode', () => {
  assert.equal(wrapInner(raw, 'laptop', 'desk'), outer);
  assert.deepEqual(unwrapOuter(outer, 'desk'), {raw, from: 'laptop'});
  assert.equal(unwrapOuter(outer, 'laptop'), null);
  const maxOuter = outer + ' '.repeat(18432 - Buffer.byteLength(outer));
  assert.deepEqual(unwrapOuter(maxOuter, 'desk'), {raw, from: 'laptop'});
  assert.equal(unwrapOuter(maxOuter + ' ', 'desk'), null);
  assert.equal(unwrapOuter('{', 'desk'), null);
  const maxInner = JSON.stringify({v: 1, text: 'a'.repeat(16384 - Buffer.byteLength('{"v":1,"text":""}'))});
  assert.equal(Buffer.byteLength(maxInner), 16384);
  assert.deepEqual(unwrapOuter(wrapInner(maxInner, 'laptop', 'desk'), 'desk'), {raw: maxInner, from: 'laptop'});
  const overInner = {v:1, text:'a'.repeat(16384)};
  assert.equal(unwrapOuter(JSON.stringify({...wire, payload: overInner}), 'desk'), null);
  for (const invalid of [JSON.stringify(overInner), JSON.stringify({v:1, text:'🌍'.repeat(4096)}), '{"v":2}', '\ud800']) {
    assert.throws(() => wrapInner(invalid, 'laptop', 'desk'), {message:'invalid_inner'});
  }
});
test('legacy wrappers, malformed aliases and extra routing metadata are rejected', () => {
  for (const change of [{v:1}, {v:2}, {v:3}, {v:'4'}, {from:'Laptop'}, {from:'lap top'}, {from:'desk'}, {to:'laptop'}, {to:'studio'}, {from:[]}, {to:null}, {payload:[]}, {payload:{v:2}}, {payload:undefined}, {deviceId:2}, {deviceLabel:'Laptop'}, {extra:1}]) {
    assert.equal(unwrapOuter(JSON.stringify({...wire, ...change}), 'desk'), null, JSON.stringify(change));
  }
  assert.equal(unwrapOuter(outer, 'invalid node'), null);
  for (const [from, to] of [['Laptop','desk'], ['laptop','invalid node'], ['desk','desk'], ['laptop',undefined]]) {
    assert.throws(() => wrapInner(raw, from, to), {message:'invalid_route'});
  }
});
test('each sender alias requires its own pinned source device', () => {
  const e = event();
  sent(e).message = JSON.stringify({...wire, from: 'studio'});
  assert.equal(accepted(e), null); // Another authorized device cannot claim studio.
  envelope(e).sourceDevice = 3;
  assert.deepEqual(accepted(e), {raw, from: 'studio'});
  sent(e).message = JSON.stringify({...wire, from: 'stranger'});
  assert.equal(accepted(e), null);
  sent(e).message = outer;
  assert.equal(accepted(e), null); // Reverse claim also rejected.
  envelope(e).sourceDevice = 2;
  assert.equal(filterReceive(e, {...options, peers: Object.create(options.peers)}), null);
  assert.equal(filterReceive(e, {...options, peers: {laptop: Object.create({deviceId: 2})}}), null);
  envelope(e).sourceName = 'laptop';
  delete envelope(e).sourceDevice;
  Object.setPrototypeOf(envelope(e), {sourceDevice: 2});
  assert.equal(accepted(e), null);
});
test('identity, account, subscription and destination must all agree', () => {
  const changes = [
    e => e.params.subscription = 1,
    e => e.params.result.account = 'other',
    e => e.params.result.exception = {},
    e => e.params.result.envelope.sourceUuid = 'other',
    e => e.params.result.envelope.sourceNumber = '+15555550124',
    e => e.params.result.envelope.sourceDevice = 1,
    e => envelope(e).sourceDevice = 3,
    e => envelope(e).sourceDevice = '2',
    e => envelope(e).unexpectedBody = {},
    e => e.id = 1,
    e => e.params.unexpected = {},
    e => e.params.result.unexpected = {},
    e => sent(e).destinationUuid = 'other',
    e => sent(e).destinationNumber = '+15555550124',
    e => {delete sent(e).destinationNumber; delete sent(e).destinationUuid;},
    e => sent(e).message = wrapInner(raw, 'desk', 'laptop'),
    e => sent(e).message = wrapInner(raw, 'laptop', 'studio'),
    e => sent(e).message = JSON.stringify({...wire, v:3}),
  ];
  for (const change of changes) { const e = event(); change(e); assert.equal(accepted(e), null); }
});
test('reject direct, simultaneous and feature-bearing messages before callback seam', () => {
  const changes = [
    e => e.params.result.envelope.dataMessage = {},
    e => e.params.result.envelope.editMessage = {},
    e => e.params.result.envelope.syncMessage.sentStoryMessage = {},
    e => e.params.result.envelope.syncMessage.unknown = {},
    ...['attachments','groupInfo','storyContext','quote','reaction','contacts','pollCreate','previews','sticker','editMessage','dataMessage','unknown'].map(k => e => e.params.result.envelope.syncMessage.sentMessage[k] = {}),
    e => e.params.result.envelope.syncMessage.sentMessage.viewOnce = true,
    e => e.params.result.envelope.syncMessage.sentMessage.attachments = ['x'],
    e => e.params.result.envelope.syncMessage.sentMessage.expiresInSeconds = -1,
  ];
  for (const change of changes) { const e = event(); change(e); assert.equal(accepted(e), null); }
});
test('numberless accounts require consistent ACI destination and source', () => {
  const e = event();
  e.params.result.account = aci;
  e.params.result.envelope.sourceNumber = null;
  e.params.result.envelope.syncMessage.sentMessage.destinationNumber = null;
  const opts = {...options, number: null, selector: aci};
  assert.deepEqual(filterReceive(e, opts), {raw, from: 'laptop'});
  e.params.result.envelope.syncMessage.sentMessage.destinationNumber = number;
  assert.equal(filterReceive(e, opts), null);
  e.params.result.envelope.syncMessage.sentMessage.destinationNumber = null;
  e.params.result.envelope.sourceNumber = number;
  assert.equal(filterReceive(e, opts), null);
});
test('deprecated display identifiers cannot authenticate', () => {
  const e = event(); e.params.result.envelope.source = number; e.params.result.envelope.sourceName = 'trusted'; delete e.params.result.envelope.sourceUuid;
  assert.equal(accepted(e), null);
  const f = event(); f.params.result.envelope.syncMessage.sentMessage.destination = number; delete f.params.result.envelope.syncMessage.sentMessage.destinationNumber; delete f.params.result.envelope.syncMessage.sentMessage.destinationUuid;
  assert.equal(accepted(f), null);
});
