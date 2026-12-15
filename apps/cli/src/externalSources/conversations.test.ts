import { test } from 'vitest';
import assert from 'node:assert/strict';
import { runningConversations, capsuleConversations, needsAttention } from './conversations';
import { defaultMonitoring, withManualEnd } from './monitoring';
import { withRead, establishBaseline, defaultExperience } from './experience';
import type { SourceConfig, SessionState } from './types';
const source:SourceConfig={id:'synthetic',name:'Synthetic',adapter:'test',color:'#123456',enabled:true};
const session=(id:string,kind:SessionState['kind']='started',updatedAt=1000):SessionState=>({id:`synthetic\0${id}`,sessionId:id,sourceId:'synthetic',runId:'r',sequence:1,kind,updatedAt,retiredRuns:[],eventIds:[]});
test('running count includes started and resumed conversations and excludes waiting, terminal, stale, disabled and archived sessions',()=>{
 const running=session('running'),resumed=session('resumed','resumed'),waiting=session('waiting','waiting');
 const completed=session('completed','completed'),failed=session('failed','failed'),cancelled=session('cancelled','cancelled');
 const stale=session('stale','started',500),archived=session('archived');
 const disabled={...session('disabled'),id:'disabled\0disabled',sourceId:'disabled'};
 const unknown={...session('unknown'),id:'unknown\0unknown',sourceId:'unknown'};
 const states=[running,waiting,completed,failed,resumed,cancelled,stale,archived,disabled,unknown];
 const settings=withRead(establishBaseline(defaultExperience(),[]),running);
 assert.deepEqual(settings.conversationRead?.[running.id],{runId:'r',sequence:1});
 assert.deepEqual(runningConversations([source,{...source,id:'disabled',enabled:false}],states,defaultMonitoring(),1001,{}, {[archived.id]:true}),[running,resumed]);
});
test('capsules follow manual and live presentation even when raw state still says running',()=>{
 const manual=session('manual'),unavailable={...session('unavailable'),sourceId:'unavailable',id:'unavailable\0unavailable'};
 const monitor=withManualEnd(defaultMonitoring(),manual,1001);
 assert.deepEqual(runningConversations([source,{...source,id:'unavailable'}],[manual,unavailable],monitor,1001,{unavailable:{directoryError:true}}),[]);
 const old=session('live','resumed',100);
 assert.deepEqual(runningConversations([source],[old],defaultMonitoring(),1001,{synthetic:{live:{state:'connected',checkedAt:1000,activeSessionIds:['live']}}}),[old]);
 assert.deepEqual(runningConversations([source],[old],defaultMonitoring(),1001,{synthetic:{live:{state:'connected',checkedAt:1000,activeSessionIds:[]}}}),[]);
});
test('capsules sort newest first with stable ties without mutating sessions, source state or archive metadata',()=>{
 const older=session('older','started',1000),first=session('first','resumed',1002),second=session('second','started',1002);
 const states=[older,first,second],before=structuredClone(states),archives={[older.id]:false};
 assert.deepEqual(runningConversations([source],states,defaultMonitoring(),1003,{},archives),[first,second,older]);
 assert.deepEqual(states,before);assert.deepEqual(archives,{[older.id]:false});
 assert.deepEqual(runningConversations([source],[],defaultMonitoring(),1003),[]);
});

test('unread completed capsules persist while archives and manual ends stay excluded',()=>{
 const done=session('done','completed',100),running=session('active'),archived=session('archived','completed'),manual=session('manual','completed');
 const monitor=withManualEnd(defaultMonitoring(),manual,1001);
 const waiting=session('waiting','waiting');
 assert.deepEqual(capsuleConversations([source],[done,running,archived,manual,waiting,session('failed','failed')],monitor,1001,{}, {[archived.id]:true},establishBaseline(defaultExperience(),[])),[waiting,running,done]);
});

test('capsules surface conversations needing user action first, including live waiting reports, but not in the running count',()=>{
 const newer=session('newer','started',1000),hooked=session('hooked','waiting',900),live=session('live','started',950);
 const connections={synthetic:{live:{state:'connected' as const,checkedAt:1000,activeSessionIds:['newer'],waitingSessionIds:['live']}}};
 assert.deepEqual(capsuleConversations([source],[newer,live],defaultMonitoring(),1001,connections),[live,newer]);
 assert.deepEqual(capsuleConversations([source],[newer,hooked],defaultMonitoring(),1001),[hooked,newer]);
 assert.deepEqual(runningConversations([source],[newer,hooked],defaultMonitoring(),1001),[newer]);
 const stale=session('stale-waiting','waiting',100),staleRunning=session('stale-running','started',100);
 assert.deepEqual(capsuleConversations([source],[staleRunning,stale],defaultMonitoring(),1001),[stale]);
 assert.equal(needsAttention(stale,defaultMonitoring(),1001),true);
 assert.equal(needsAttention(stale,defaultMonitoring(),1001,{directoryError:true}),false);
 assert.equal(needsAttention({...stale,kind:'resumed'},defaultMonitoring(),1001),false);
 assert.equal(needsAttention(live,defaultMonitoring(),1001,{live:{state:'connected',checkedAt:1000,activeSessionIds:['live']}}),false);
});

test('reading a completed capsule hides it, reading active work does not, and a new completion reappears',()=>{
 const active=session('active'),done=session('done','completed');
 const initial=establishBaseline(defaultExperience(),[]),read=withRead(withRead(initial,done),active);
 assert.deepEqual(capsuleConversations([source],[active,done],defaultMonitoring(),1001,{}, {},read),[active]);
 const next={...done,runId:'next',sequence:2};
 assert.deepEqual(capsuleConversations([source],[next],defaultMonitoring(),1001,{}, {},read),[next]);
 assert.deepEqual(capsuleConversations([source],[done],defaultMonitoring(),1001,{}, {},establishBaseline(defaultExperience(),[done])),[]);
});

test('a legacy active-progress marker cannot hide the completed capsule',()=>{
 const done=session('done','completed');
 const settings={...establishBaseline(defaultExperience(),[]),conversationRead:{[done.id]:{runId:done.runId,sequence:done.sequence}}};
 assert.deepEqual(capsuleConversations([source],[done],defaultMonitoring(),1001,{}, {},settings),[done]);
 assert.deepEqual(capsuleConversations([source],[done],defaultMonitoring(),1001,{}, {},withRead(settings,done)),[]);
});
