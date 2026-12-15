import { test } from 'vitest';
import assert from 'node:assert/strict';
import { defaultExperience, validateExperience, withAlias, displayTitle, establishBaseline, withRead, isUnread, matchesStatus } from './experience';
import { defaultMonitoring, withManualEnd } from './monitoring';
import type { SessionState } from './types';
const session=(source='a',kind:SessionState['kind']='completed'):SessionState=>({id:source+'\0s',sourceId:source,sessionId:'s',runId:'r',sequence:2,updatedAt:1000,kind,retiredRuns:[],eventIds:[]});
test('explicit title and local aliases remain namespaced, bounded and body-free',()=>{
 const a={...session('a'),title:'Source title'},b={...session('b'),title:'Other title'};
 let settings=withAlias(defaultExperience(),a.id,'  Local title  ');
 assert.equal(displayTitle(a,settings.aliases),'Local title');assert.equal(displayTitle(b,settings.aliases),'Other title');
 settings=validateExperience(JSON.parse(JSON.stringify(settings)));assert.equal(displayTitle(a,settings.aliases),'Local title');
 settings=withAlias(settings,a.id,'');assert.equal(displayTitle(a,settings.aliases),'Source title');
 assert.throws(()=>withAlias(settings,a.id,'bad\nbody'));assert.throws(()=>withAlias(settings,a.id,'x'.repeat(161)));
 assert.match(displayTitle(session(),{}),/^会话 /);
});
test('historical terminal baseline is read; new run unread and explicit read survive restart',()=>{
 const a=session(),monitor=defaultMonitoring();let settings=establishBaseline(defaultExperience(),[a]);
 assert.equal(isUnread(a,settings,monitor,1100),false);
 const next={...a,runId:'next'};assert.equal(isUnread(next,settings,monitor,1100),true);
 settings=withRead(settings,next);settings=validateExperience(JSON.parse(JSON.stringify(settings)));assert.equal(isUnread(next,settings,monitor,1100),false);
 assert.equal(isUnread(next,settings,withManualEnd(monitor,next,1100),1100),false);
});
test('status filtering follows presentation and never rewrites source terminal states',()=>{
 const settings=establishBaseline(defaultExperience(),[]),monitor=defaultMonitoring(),a=session('a','started');
 assert.equal(matchesStatus(a,'running',settings,monitor,1050),true);assert.equal(matchesStatus(a,'attention',settings,monitor,1200),true);
 assert.equal(matchesStatus(a,'running',settings,monitor,1200),false);
 assert.equal(matchesStatus(session('a','failed'),'attention',settings,monitor,99999),true);
 assert.equal(matchesStatus(session('a','completed'),'ended',settings,monitor,99999),true);
 assert.equal(matchesStatus(session('a','completed'),'unread',settings,monitor,99999),true);
 const manual=withManualEnd(monitor,a,1050);assert.equal(matchesStatus(a,'ended',settings,manual,1050),true);assert.equal(matchesStatus(a,'attention',settings,manual,1050),false);
 assert.equal(a.kind,'started');
});
test('experience defaults keep notifications private and map keys cannot pollute prototypes',()=>{
 const value=validateExperience(JSON.parse('{"aliases":{"__proto__":"Label"},"notifications":{},"terminalRead":{},"baselineEstablished":false}'));
 assert.equal(Object.hasOwn(value.aliases,'__proto__'),true);assert.equal(value.notifications.enabled,false);assert.equal(value.notifications.showTitles,false);
 assert.throws(()=>validateExperience({notifications:{enabled:'yes'}}));
});
