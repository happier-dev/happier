import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultExperience, establishBaseline, validateExperience, withRead, isUnread, isConversationUnread } from './experience';
import { defaultMonitoring, withManualEnd } from './monitoring';
import type { SessionState } from './types';
const session=(overrides:Partial<SessionState>={}):SessionState=>({id:'synthetic\0session',sourceId:'synthetic',sessionId:'session',runId:'run',sequence:2,kind:'started',updatedAt:1000,retiredRuns:[],eventIds:[],...overrides});
const monitor=defaultMonitoring();
const baseline=()=>establishBaseline(defaultExperience(),[]);
test('conversation read marks active sessions and later sequence or run becomes unread',()=>{
 const active=session();
 assert.equal(isConversationUnread(active,defaultExperience(),monitor,1001),false);
 assert.equal(isConversationUnread(active,baseline(),monitor,1001),true);
 const read=validateExperience(JSON.parse(JSON.stringify(withRead(baseline(),active))));
 assert.deepEqual(read.conversationRead?.[active.id],{runId:'run',sequence:2});
 assert.deepEqual(read.terminalRead,{});
 assert.equal(isConversationUnread(active,read,monitor,1001),false);
 assert.equal(isConversationUnread({...active,sequence:1},read,monitor,1001),false);
 assert.equal(isConversationUnread({...active,kind:'waiting',sequence:3},read,monitor,1001),true);
 assert.equal(isConversationUnread({...active,runId:'next',sequence:1},read,monitor,1001),true);
 assert.equal(isUnread(active,read,monitor,1001),false);
});
test('terminal conversation unread falls back to legacy baseline and read markers',()=>{
 const completed=session({kind:'completed'});
 const historical=establishBaseline(defaultExperience(),[completed]);
 assert.equal(isConversationUnread(completed,historical,monitor,1001),false);
 const next={...completed,runId:'next'};
 assert.equal(isConversationUnread(next,historical,monitor,1001),true);
 const read=withRead(historical,next);
 assert.deepEqual(read.terminalRead[next.id],{runId:'next',kind:'completed'});
 assert.equal(isUnread(next,read,monitor,1001),false);
 assert.equal(isConversationUnread({...next,sequence:3},read,monitor,1001),true);
 assert.equal(isUnread({...next,sequence:3},read,monitor,1001),false);
});
test('matching manual end hides conversation unread without changing source sessions',()=>{
 const active=session(),settings=baseline(),original=structuredClone(active);
 assert.equal(isConversationUnread(active,settings,withManualEnd(monitor,active,1001),1001),false);
 assert.equal(isConversationUnread({...active,runId:'next'},settings,withManualEnd(monitor,active,1001),1001),true);
 assert.deepEqual(active,original);
});
test('optional conversation maps preserve legacy output and reject unsafe namespaces and invalid markers',()=>{
 const old=defaultExperience();assert.deepEqual(validateExperience(old),old);
 for(const key of ['__proto__','constructor','plain','\0session','source\0','source\0session\0extra','x'.repeat(1025)+'\0s']) {
  assert.throws(()=>validateExperience({conversationRead:{[key]:{runId:'r',sequence:1}}}));
 }
 for(const marker of [null,[],{runId:'r',sequence:0},{runId:'r',sequence:1.1},{runId:'r',sequence:Infinity},{runId:'r',sequence:1,extra:true},{runId:'',sequence:1},{runId:'bad\0id',sequence:1},{runId:'x'.repeat(1025),sequence:1}]) assert.throws(()=>validateExperience({conversationRead:{'a\0s':marker}}));
 for(const raw of [null,[],true]) {
  assert.throws(()=>validateExperience({conversationRead:raw}));
 }
});
test('conversation maps enforce 1000 entries and preserve source namespaces',()=>{
 const markers=Object.fromEntries(Array.from({length:1000},(_,i)=>[`source\0s${i}`,{runId:'r',sequence:1}]));
 const settings=validateExperience({conversationRead:markers,baselineEstablished:true});
 assert.throws(()=>validateExperience({conversationRead:{...markers,'other\0s':{runId:'r',sequence:1}}}));
 const read=withRead(settings,session());assert.equal(Object.keys(read.conversationRead??{}).length,1000);
 assert.equal(isConversationUnread(session({sourceId:'other',id:'other\0session'}),read,monitor,1001),true);
});

test('conversation marker validation works without Node Buffer and bounds UTF8 bytes',()=>{
 const original=globalThis.Buffer;
 try {
  Object.defineProperty(globalThis,'Buffer',{value:undefined,writable:true,configurable:true});
  const active=session();
  const read=withRead(baseline(),active);
  assert.deepEqual(validateExperience(read),read);
  assert.throws(()=>validateExperience({conversationRead:{['界'.repeat(342)+'\0s']:{runId:'r',sequence:1}}}));
  assert.throws(()=>validateExperience({conversationRead:{'a\0s':{runId:'界'.repeat(342),sequence:1}}}));
 } finally { globalThis.Buffer=original; }
});

test('reading active progress cannot acknowledge a completion at the same sequence',()=>{
 const active=session(),completed={...active,kind:'completed' as const};
 const progressRead=validateExperience(JSON.parse(JSON.stringify(withRead(baseline(),active))));
 assert.equal(isConversationUnread(completed,progressRead,monitor,1001),true);
 const resultRead=validateExperience(JSON.parse(JSON.stringify(withRead(progressRead,completed))));
 assert.equal(isConversationUnread(completed,resultRead,monitor,1001),false);
 assert.equal(isConversationUnread({...completed,sequence:3},resultRead,monitor,1001),true);
});

test('reading resumed progress clears the previous completion acknowledgement in the same run',()=>{
 const completed=session({kind:'completed'}),read=withRead(baseline(),completed);
 const resumed={...completed,kind:'resumed' as const,sequence:3};
 const progressRead=withRead(read,resumed);
 assert.equal(isUnread({...resumed,kind:'completed'},progressRead,monitor,1001),true);
 assert.equal(isConversationUnread({...resumed,kind:'completed'},progressRead,monitor,1001),true);
});
