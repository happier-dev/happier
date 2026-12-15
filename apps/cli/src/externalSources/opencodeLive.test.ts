import { afterEach, test } from 'vitest';import assert from'node:assert/strict';
import{OpenCodeLiveState,openCodeReadArgs,isSubagentSession,openCodeRootState,openCodePermissionIds}from'./opencodeLive';
const info=(id:string,busy=1000,outcome?:string,idle?:number)=>({id,time:{busy,...idle?{idle}:{}},...outcome?{outcome}:{},title:'DO_NOT_STORE',metadata:{token:'DO_NOT_STORE'}});
test('active metadata bootstraps an already running task without retaining content',()=>{const state=new OpenCodeLiveState('opencode');const events=state.observe(new Set(['ses_a']),[info('ses_a')],2);assert.equal(events.length,1);assert.equal(events[0].kind,'started');assert.equal(events[0].occurredAt,1);assert.ok(!JSON.stringify(state).includes('DO_NOT_STORE'));assert.deepEqual(state.observe(new Set(['ses_a']),[info('ses_a')],3),[]);});
test('absence and stale outcomes never fabricate terminal state',()=>{const state=new OpenCodeLiveState('opencode');state.observe(new Set(['ses_a']),[info('ses_a',2000)],3);assert.deepEqual(state.observe(new Set(),[],4),[]);assert.deepEqual(state.observe(new Set(),[info('ses_a',1000,'succeeded',1500)],4),[]);const end=state.observe(new Set(),[info('ses_a',2000,'interrupted',4000)],4);assert.equal(end[0].kind,'cancelled');assert.equal(end[0].sequence,2);});
test('back-to-back runs are distinguished by the reported busy timestamp',()=>{const state=new OpenCodeLiveState('opencode');const a=state.observe(new Set(['ses_a']),[info('ses_a')],2)[0];const b=state.observe(new Set(['ses_a']),[info('ses_a',3000)],4)[0];assert.notEqual(a.runId,b.runId);assert.equal(b.sequence,1);});
test('read commands only allow status and one metadata endpoint',()=>{assert.deepEqual(openCodeReadArgs(),['api','GET','/api/session/active']);assert.deepEqual(openCodeReadArgs('ses_a'),['api','GET','/api/session/ses_a']);assert.throws(()=>openCodeReadArgs('ses_a/message'));});
test('child sessions are identified as subagents and stay out of capsules',()=>{
 assert.equal(isSubagentSession({id:'ses_child',parentID:'ses_parent'}),true);
 assert.equal(isSubagentSession({id:'ses_root',parentID:null}),false);
 assert.equal(isSubagentSession({id:'ses_root'}),false);
 assert.equal(isSubagentSession({id:'ses_root',parentID:123}),false);
});
test('permission probes cover root and child sessions once',()=>{
 assert.deepEqual(openCodePermissionIds([{id:'ses_root'},{id:'ses_child',parentID:'ses_root'},{id:'ses_root'},{id:'invalid/id'},{parentID:'ses_root'}]),['ses_root','ses_child']);
});
test('a subagent waiting for permission marks its parent conversation',()=>{
 const infos=[{id:'ses_parent'},{id:'ses_child',parentID:'ses_parent'}];
 assert.deepEqual(openCodeRootState(new Set(['ses_parent','ses_child']),infos,{ses_child:true}),{activeRoots:['ses_parent'],waitingRoots:['ses_parent']});
 assert.deepEqual(openCodeRootState(new Set(['ses_parent','ses_child']),infos,{ses_child:false}),{activeRoots:['ses_parent'],waitingRoots:[]});
 assert.deepEqual(openCodeRootState(new Set(['ses_parent']),infos,{ses_parent:true}),{activeRoots:['ses_parent'],waitingRoots:['ses_parent']});
});
import{presentation,defaultMonitoring}from'./monitoring';
const stored={id:'opencode\0ses_a',sourceId:'opencode',sessionId:'ses_a',runId:'api-busy-1000',sequence:1,kind:'started' as const,updatedAt:1,eventIds:[],retiredRuns:[]};
test('live active metadata refreshes confidence without changing source facts',()=>{const result=presentation(stored,defaultMonitoring(),500,{live:{state:'connected',checkedAt:500,activeSessionIds:['ses_a']}});assert.equal(result.kind,'started');assert.equal(result.lastUpdatedAt,500);assert.equal(stored.updatedAt,1);});
test('inactive or unavailable API does not imply success',()=>{assert.equal(presentation(stored,defaultMonitoring(),500,{live:{state:'connected',checkedAt:500,activeSessionIds:[]}}).kind,'unconfirmed');});
test('expired API heartbeat cannot keep a task busy forever',()=>{assert.equal(presentation(stored,defaultMonitoring(),500,{live:{state:'connected',checkedAt:100,activeSessionIds:['ses_a']}}).kind,'unconfirmed');});
test('explicit completed metadata hydrates a fast task missed between active snapshots',()=>{const state=new OpenCodeLiveState('opencode');const events=state.observe(new Set(),[info('ses_fast',1000,'succeeded',2000)],3);assert.deepEqual(events.map(e=>e.kind),['started','completed']);});
import{validateLocalService}from'./opencodeLive';
test('service connection refuses external hosts, userinfo and token query strings',()=>{for(const url of ['https://external.invalid','http://user:pass@127.0.0.1:1234','http://127.0.0.1:1234?token=fake'])assert.throws(()=>validateLocalService({url,password:'SYNTHETIC_TEST_ONLY'}));assert.equal(validateLocalService({url:'http://127.0.0.1:1234',password:'SYNTHETIC_TEST_ONLY'}).url,'http://127.0.0.1:1234');});
test('repeated metadata does not replay a completed run',()=>{const state=new OpenCodeLiveState('opencode');state.observe(new Set(),[info('ses_a',1000,'succeeded',2000)],3);assert.deepEqual(state.observe(new Set(),[info('ses_a',1000,'succeeded',2000)],4),[]);});
import{OpenCodeLiveReader}from'./opencodeLive';
test('paused readers cannot restart from a queued event until explicitly resumed',async()=>{let calls=0;const reader=new OpenCodeLiveReader({binary:'/missing/opencode-cli',sourceId:'test',onEvents:async()=>{},onHealth:()=>{calls++;}});reader.pause();reader.poll();await new Promise(r=>setTimeout(r,30));assert.equal(calls,0);reader.dispose();});
test('forgetting a deleted metadata entry does not complete or block other sessions',()=>{const state=new OpenCodeLiveState('opencode');state.observe(new Set(['ses_a','ses_b']),[info('ses_a'),info('ses_b')],2);state.forget('ses_a');assert.deepEqual(state.pending(),['ses_b']);assert.equal(state.observe(new Set(),[info('ses_b',1000,'succeeded',3000)],4)[0].kind,'completed');});
import{openCodeArchiveSnapshot}from'./opencodeLive';
test('OpenCode archive metadata is an in-memory projection without content',()=>{const raw=[{id:'ses_archived',time:{archived:123},title:'PRIVATE_TEST_TITLE'},{id:'ses_live',time:{}},{id:'invalid/id',time:{archived:123}}];assert.deepEqual(openCodeArchiveSnapshot(raw),{ses_archived:true,ses_live:false});assert.ok(!JSON.stringify(openCodeArchiveSnapshot(raw)).includes('PRIVATE_TEST_TITLE'));});
