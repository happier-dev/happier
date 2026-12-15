import { test } from 'vitest';
import assert from 'node:assert/strict';
import * as monitoring from './monitoring';
import type { SessionState } from './types';

const session = (overrides: Partial<SessionState> = {}): SessionState => ({id:'a\0same',sourceId:'a',sessionId:'same',runId:'run-1',sequence:1,updatedAt:1000,kind:'started',retiredRuns:[],eventIds:['e1'],...overrides});

test('old settings receive independent defaults and source profiles use own keys', () => {
 const settings = monitoring.validateMonitoring({});
 assert.deepEqual(settings,{staleAfterSeconds:120,profiles:{},manualEnds:{}});
 assert.deepEqual(monitoring.profileFor(settings,'constructor'),{entrypoint:'desktop'});
 const configured=monitoring.validateMonitoring({profiles:{a:{entrypoint:'cli',cliPath:'/bin/tool'}}});
 assert.deepEqual(monitoring.profileFor(configured,'a'),{entrypoint:'cli',cliPath:'/bin/tool'});
 assert.deepEqual(monitoring.defaultMonitoring().profiles,{});
});

test('validation rejects malformed settings instead of silently repairing them', () => {
 const invalid: unknown[] = [null,[],false, {staleAfterSeconds:29},{staleAfterSeconds:86401},{staleAfterSeconds:30.5},{staleAfterSeconds:'120'}, {profiles:[]},{profiles:null}, {profiles:{a:{entrypoint:'other'}}}, {profiles:{a:{entrypoint:'cli',cliPath:'a\0b'}}}, {profiles:{a:{entrypoint:'desktop',cliPath:42}}}, {profiles:{a:{entrypoint:'cli',cliPath:'a'.repeat(4097)}}}, {manualEnds:[]},{manualEnds:{a:{runId:'',endedAt:1000}}},{manualEnds:{a:{runId:'a\0b',endedAt:1000}}},{manualEnds:{a:{runId:'r'.repeat(1025),endedAt:1000}}}, {manualEnds:{a:{runId:'r',endedAt:Infinity}}},{manualEnds:{a:{runId:'r',endedAt:-1}}},{manualEnds:{a:{runId:'r',endedAt:1e20}}}];
 for(const input of invalid) assert.throws(()=>monitoring.validateMonitoring(input),JSON.stringify(input));
 for(const threshold of [30,86400]) assert.equal(monitoring.validateMonitoring({staleAfterSeconds:threshold}).staleAfterSeconds,threshold);
 const entries=Object.fromEntries(Array.from({length:1001},(_,i)=>[String(i),{entrypoint:'desktop'}]));
 assert.throws(()=>monitoring.validateMonitoring({profiles:entries}));
 assert.throws(()=>monitoring.validateMonitoring({manualEnds:Object.fromEntries(Array.from({length:1001},(_,i)=>[String(i),{runId:'r',endedAt:1000}]))}));
});

test('prototype-like keys and namespaced session IDs survive validation safely', () => {
 const settings=monitoring.validateMonitoring(JSON.parse('{"profiles":{"__proto__":{"entrypoint":"cli"},"constructor":{"entrypoint":"cli"}},"manualEnds":{"a\\u0000same":{"runId":"r","endedAt":1000},"__proto__":{"runId":"r","endedAt":1000}}}'));
 assert.deepEqual(monitoring.profileFor(settings,'__proto__'),{entrypoint:'cli'});
 assert.deepEqual(monitoring.profileFor(settings,'constructor'),{entrypoint:'cli'});
 assert.equal(Object.getPrototypeOf(settings.profiles),Object.prototype);
 assert.equal(settings.manualEnds['a\0same'].runId,'r');
 assert.equal(Object.hasOwn(settings.manualEnds,'__proto__'),true);
});

test('active states expire at the threshold and recover only from fresh real state', () => {
 const settings=monitoring.defaultMonitoring();
 for(const kind of ['started','resumed','waiting'] as const){
  const original=session({kind});
  assert.equal(monitoring.presentation(original,settings,1119).kind,kind);
  assert.deepEqual(monitoring.presentation(original,settings,1120),{kind:'unconfirmed',lastKnownKind:kind,lastUpdatedAt:1000,reason:'stale'});
  assert.equal(original.kind,kind);
  assert.equal(monitoring.presentation(session({kind,updatedAt:1120}),settings,1121).kind,kind);
 }
});

test('terminal states retain their real outcome despite age or future clocks', () => {
 for(const kind of ['completed','failed','cancelled'] as const) for(const now of [0,99999]){
  assert.deepEqual(monitoring.presentation(session({kind}),monitoring.defaultMonitoring(),now),{kind,lastKnownKind:kind,lastUpdatedAt:1000});
 }
});

test('future clock tolerance ends strictly after sixty seconds', () => {
 const settings=monitoring.defaultMonitoring();
 assert.equal(monitoring.presentation(session(),settings,940).kind,'started');
 assert.deepEqual(monitoring.presentation(session(),settings,939),{kind:'unconfirmed',lastKnownKind:'started',lastUpdatedAt:1000,reason:'clock-skew'});
});

test('manual tracking end persists, isolates full IDs, restores and ignores new runs', () => {
 const original=session(); const settings=monitoring.defaultMonitoring();
 const ended=monitoring.withManualEnd(settings,original,1100);
 assert.deepEqual(settings.manualEnds,{});
 assert.equal(original.kind,'started');
 const restored=monitoring.validateMonitoring(JSON.parse(JSON.stringify(ended)));
 assert.deepEqual(monitoring.presentation(original,restored,9000),{kind:'tracking-ended',lastKnownKind:'started',lastUpdatedAt:1000,manualEndedAt:1100,reason:'manual'});
 assert.equal(monitoring.presentation(session({id:'b\0same',sourceId:'b'}),restored,1100).kind,'started');
 assert.equal(monitoring.presentation(session({runId:'run-2'}),restored,1100).kind,'started');
 assert.equal(monitoring.presentation(original,monitoring.withoutManualEnd(restored,original.id),1100).kind,'started');
 assert.equal(restored.manualEnds[original.id].endedAt,1100);
 assert.equal(monitoring.presentation(session({kind:'completed'}),restored,1100).kind,'tracking-ended');
});

test('manual end retains the newest thousand timestamps and handles prototype keys', () => {
 let settings=monitoring.defaultMonitoring();
 settings.manualEnds=Object.fromEntries(Array.from({length:1000},(_,i)=>['id'+i,{runId:'r',endedAt:i+1}]));
 settings=monitoring.withManualEnd(settings,session({id:'__proto__'}),2000);
 assert.equal(Object.keys(settings.manualEnds).length,1000);
 assert.equal(Object.hasOwn(settings.manualEnds,'id0'),false);
 assert.equal(Object.hasOwn(settings.manualEnds,'__proto__'),true);
 assert.equal(Object.hasOwn(monitoring.withoutManualEnd(settings,'__proto__').manualEnds,'__proto__'),false);
});

test('transport health describes observed events without treating manual or auth times as activity', () => {
 const settings=monitoring.withManualEnd(monitoring.defaultMonitoring(),session(),5000);
 const source={id:'a',enabled:true};
 assert.deepEqual(monitoring.transportHealth({...source,enabled:false},[],settings,{directoryError:true},1120),{state:'disabled'});
 assert.deepEqual(monitoring.transportHealth(source,[],settings,{directoryError:true},1120),{state:'unavailable'});
 assert.deepEqual(monitoring.transportHealth(source,[session({sourceId:'b'})],settings,undefined,1120),{state:'unseen'});
 assert.deepEqual(monitoring.transportHealth(source,[session()],settings,undefined,1119),{state:'recent',lastEventAt:1000});
 assert.deepEqual(monitoring.transportHealth(source,[session()],settings,{auth:{adapter:'a',entrypoint:'cli',state:'credentials-present',checkedAt:5000}},1120),{state:'quiet',lastEventAt:1000});
 assert.deepEqual(monitoring.transportHealth(source,[session()],settings,undefined,939),{state:'quiet',lastEventAt:1000});
 assert.deepEqual(monitoring.transportHealth(source,[session(),session({updatedAt:1100,kind:'completed'})],settings,undefined,1120),{state:'recent',lastEventAt:1100});
});

test('directory failures immediately make active sessions unconfirmed while preserving terminals and manual priority', () => {
 const settings=monitoring.defaultMonitoring();
 for(const kind of ['started','resumed','waiting'] as const) {
  assert.deepEqual(monitoring.presentation(session({kind}),settings,1001,{directoryError:true}),{kind:'unconfirmed',lastKnownKind:kind,lastUpdatedAt:1000,reason:'unavailable'});
 }
 for(const kind of ['completed','failed','cancelled'] as const) {
  assert.deepEqual(monitoring.presentation(session({kind}),settings,1001,{directoryError:true}),{kind,lastKnownKind:kind,lastUpdatedAt:1000});
 }
 const ended=monitoring.withManualEnd(settings,session(),1001);
 assert.deepEqual(monitoring.presentation(session(),ended,1002,{directoryError:true}),{kind:'tracking-ended',lastKnownKind:'started',lastUpdatedAt:1000,manualEndedAt:1001,reason:'manual'});
});

test('directory recovery follows event freshness and cannot be faked by fresh authentication', () => {
 const settings=monitoring.defaultMonitoring();
 const auth={adapter:'a',entrypoint:'desktop',state:'credentials-present',checkedAt:2000} as const;
 assert.equal(monitoring.presentation(session(),settings,1001,{directoryError:true,auth}).reason,'unavailable');
 assert.equal(monitoring.presentation(session(),settings,1119,{directoryError:false}).kind,'started');
 assert.equal(monitoring.presentation(session(),settings,1120,{directoryError:false,auth}).reason,'stale');
 assert.equal(monitoring.presentation(session({updatedAt:1120}),settings,1121,{directoryError:false,auth}).kind,'started');
});
