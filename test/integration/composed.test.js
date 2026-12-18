import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawn as spawnNode } from 'node:child_process';
import { registerSignal } from '../../src/adapter.js';
import { createBridge } from '../../src/core/bridge.js';
import { createSignalTransport } from '../../src/signal/transport.js';
import { runJsonCommand, createRpcProcess } from '../../src/signal/process.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = await readFile(path.join(here, 'fake-native.txt'), 'utf8');
const peerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const waitFor = async (predicate, label, describe) => {
  const end = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error(`timeout: ${label}${describe ? ' ' + JSON.stringify(describe()) : ''}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

for (const acknowledge of [false, true]) test(`explicit ask and one-use reply through actual Node RPC pipes (unsubscribe ACK=${acknowledge})`, async t => {
  const tmpRoot = path.join(here, '.tmp');
  await mkdir(tmpRoot, {recursive:true});
  const dir = await mkdtemp(path.join(tmpRoot, 'composed-'));
  const stateDir = path.join(dir, 'ledger'); await mkdir(stateDir);
  const syntheticRoot = path.resolve(here, '../../../synthetic-not-accessed');
  const synthetic = name => path.join(syntheticRoot, name);
  const config = {v:3,node:'desk',peers:{laptop:{deviceId:3}},java:synthetic('java'),signalHome:synthetic('home'),profile:synthetic('profile'),privateDir:synthetic('private'),globalConfig:synthetic('config'),cwd:synthetic('cwd'),stateDir:synthetic('profile') + '.pi-signal-state',selfDevice:2};
  const runtime = {java:config.java,baseArgs:['synthetic-base'],env:{},cwd:dir};
  const children = [], events = [];
  function spawn(java, args, options) {
    assert.equal(java, config.java); assert.equal(options.shell, false);
    assert.deepEqual(options.stdio, ['pipe','pipe','pipe']);
    let mode;
    if (JSON.stringify(args) === JSON.stringify(['synthetic-base','listAccounts'])) mode = 'accounts';
    else {
      assert.deepEqual(args, ['synthetic-base','-a','+15550101010','jsonRpc','--receive-mode','manual','--ignore-attachments','--ignore-stories','--ignore-avatars','--ignore-stickers']);
      mode = 'rpc';
    }
    const child = spawnNode(process.execPath, ['-e', fixture, mode, acknowledge ? 'ack' : 'noack'], {cwd:dir,env:{},stdio:['pipe','pipe','pipe'],windowsHide:true});
    const record = {mode,pid:child.pid,exit:null,close:null,stderr:''}; children.push(record);
    child.stderr.on('data', chunk => { record.stderr += chunk.toString(); });
    child.once('exit', (code, signal) => { record.exit = {code,signal}; });
    child.once('close', (code, signal) => { record.close = {code,signal}; });
    return child;
  }
  const pi = {
    commands:new Map(), tools:new Map(), handlers:new Map(), messages:[],
    registerCommand(name, value) { this.commands.set(name,value); },
    registerTool(value) { this.tools.set(value.name,value); },
    on(name, fn) { this.handlers.set(name, [...this.handlers.get(name) ?? [], fn]); },
    sendMessage(message, options) { this.messages.push({message,options,session:ctx.sessionManager.getSessionId(),file:ctx.sessionManager.getSessionFile()}); },
  };
  const ctx = {mode:'tui',hasUI:true,sessionManager:{getSessionId:()=> 'synthetic-saved-session',getSessionFile:()=>path.join(dir,'saved-session.jsonl')},ui:{confirm:async()=>true,notify:(...args)=>events.push(args)}};
  const transportFactory = value => createSignalTransport(value, {
    prepareRuntime: async () => runtime,
    runJsonCommand: (r,a,o) => runJsonCommand(r,a,{...o,spawn}),
    createRpcProcess: (r,a,o) => createRpcProcess(r,a,{...o,spawn}),
  });
  let bridge;
  const bridgeFactory = options => (bridge = createBridge(options));
  // Include only bounded status and counts, never frames, stderr or message bodies.
  const snapshot = () => ({
    bridge: bridge?.status(), messages: pi.messages.length,
    rpcLines: children.find(c => c.mode === 'rpc')?.stderr.split('\n').length - 1,
    closed: children.filter(c => c.close !== null).length,
  });
  registerSignal(pi, {bridgeFactory,loadConfig:async()=>config,getEnv:()=>({PI_SIGNAL_CONFIG:synthetic('input.json')}),prepareStateDir:async()=>stateDir,transportFactory});
  const command = name => pi.commands.get('signal').handler(name,ctx);
  const tool = (name,args) => pi.tools.get(name).execute('synthetic-call',args,undefined,undefined,ctx);
  t.after(async () => {
    await command('stop');
    await waitFor(() => children.every(c => c.close !== null), 'child close');
    await rm(dir,{recursive:true,force:true});
  });
  await command('start');
  assert(events.some(([message]) => message === 'Signal: running in this saved session. Send acceptance is not delivery.'), JSON.stringify(events));
  await waitFor(() => pi.messages.length === 1, 'peer ask', snapshot);
  assert.equal(pi.messages[0].message.details.id,peerId);
  assert.match(pi.messages[0].message.content,/peer ask café/);
  assert(!pi.handlers.has('agent_end')); assert(!pi.handlers.has('tool_result'));
  // Synthetic host events contain history/tool output, never forwarded by the fixture.
  for (const [name, event] of [['agent_end',{messages:[{content:'synthetic history'}]}],['tool_result',{content:'synthetic tool output'}]]) {
    for (const handler of pi.handlers.get(name) ?? []) await handler(event,ctx);
  }
  const rpc = children.find(c => c.mode === 'rpc');
  const requests = () => rpc.stderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.equal(requests().filter(r=>r.method==='send').length,0);
  const ask = await tool('signal_ask',{text:'desk ask café'});
  assert.equal(ask.details.accepted,true);
  await waitFor(() => pi.messages.length === 2, 'correlated reply', snapshot);
  const reply = pi.messages.find(x => x.message.details.kind === 'reply');
  assert.equal(reply.message.details.reply_to,ask.details.id);
  assert.equal(reply.message.details.from,'laptop');
  assert.match(reply.message.content,/peer reply café/);
  const result = await tool('signal_reply',{request_id:peerId,status:'done',text:'explicit answer café'});
  assert.equal(result.details.accepted,true);
  const second = await tool('signal_reply',{request_id:peerId,status:'done',text:'must not send'});
  assert.equal(second.details.code,'invalid_capability');
  for (const msg of pi.messages) {
    assert.equal(msg.session,'synthetic-saved-session'); assert.equal(msg.file,ctx.sessionManager.getSessionFile());
    assert.equal(msg.message.customType,'signal-inbound'); assert.match(msg.message.content,/UNTRUSTED/);
    assert.deepEqual(msg.options,{triggerTurn:true,deliverAs:'followUp'});
  }
  assert(!JSON.stringify({messages:pi.messages,events}).includes('PRIVATE_UNRELATED'));
  await command('stop');
  await waitFor(() => children.every(c=>c.close !== null), 'actual close');
  const sent = requests().filter(r=>r.method==='send').map(r=>JSON.parse(r.params.message).payload);
  assert.deepEqual(sent.map(e=>e.kind),['ask','reply']);
  assert.equal(sent[0].text,'desk ask café'); assert.equal(sent[1].reply_to,peerId); assert.equal(sent[1].text,'explicit answer café');
  assert.deepEqual(requests().map(r=>r.method),['subscribeReceive','send','send','unsubscribeReceive']);
  assert.deepEqual(children.map(c=>c.mode),['accounts','rpc']);
  for (const child of children) {
    if (acknowledge && child.mode === 'rpc') {
      // Owner intentionally sends SIGTERM after ACK/EOF. Windows may terminate
      // before EOF handling; this is confirmed termination, not native exit 0.
      assert(child.close.code === 0 && child.close.signal === null || child.close.code === null && child.close.signal === 'SIGTERM');
      assert.deepEqual(child.exit, child.close);
    } else {
      assert.deepEqual(child.exit,{code:0,signal:null},`${child.mode} exit`);
      assert.deepEqual(child.close,{code:0,signal:null},`${child.mode} close`);
    }
    assert.throws(()=>process.kill(child.pid,0), e=>e.code==='ESRCH',`${child.mode} still alive`);
  }
  const ledger = JSON.parse(await readFile(path.join(stateDir,'signal-replay.json'),'utf8'));
  assert.equal(ledger.length,2); assert(ledger.every(entry=>Array.isArray(entry) && entry.length===2));
  assert(!JSON.stringify(ledger).includes('café'));
  console.log(`COMPOSED ACK=${acknowledge} evidence: messages=2 sends=2 duplicate_rejected=1 private_delivered=0; children=` + JSON.stringify(children.map(({mode,exit,close})=>({mode,exit,close}))));
});
