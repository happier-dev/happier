import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readClaudeDesktopSessions,ClaudeDesktopLiveState,ClaudeDesktopLiveReader} from './claudeDesktopLive';
const procStart='Tue Nov 10 07:34:44 2026';
const record=(status='busy',extra:Record<string,unknown>={})=>({pid:1234,sessionId:'synthetic-session',procStart,kind:'interactive',entrypoint:'claude-desktop',status,updatedAt:Date.now(),statusUpdatedAt:Date.now(),name:' Synthetic source title ',...extra});
const inspectProcess=async(pid:number)=>pid===1234?{startedAt:procStart,executable:'/synthetic/claude'}:undefined;
const testRoots: string[] = [];
afterEach(async () => { for (const home of testRoots.splice(0)) await fs.rm(home, { recursive: true, force: true }); });
async function fixture(_t?: unknown){const home=await fs.mkdtemp(path.join(os.tmpdir(),'sourcepet-claude-live-'));testRoots.push(home);const directory=path.join(home,'.claude','sessions');await fs.mkdir(directory,{recursive:true});return{home,directory,file:path.join(directory,'1234.json')};}
test('Claude Desktop live metadata reconnects an existing process without reading body, sockets, or key files',async t=>{
 const {home,directory,file}=await fixture(t);
 await fs.writeFile(file,JSON.stringify(record('busy',{prompt:'SYNTHETIC_BODY',messagingSocketPath:'SYNTHETIC_SOCKET'})));
 await fs.writeFile(path.join(directory,'1234.private.key'),'SYNTHETIC_PRIVATE_KEY');
 const result=await readClaudeDesktopSessions(home,{inspectProcess});
 assert.equal(result.available,true);assert.equal(result.sessions.length,1);
 assert.deepEqual(result.sessions[0],{sessionId:'synthetic-session',pid:1234,procStart,status:'busy',statusUpdatedAt:result.sessions[0]!.statusUpdatedAt,title:'Synthetic source title'});
 assert.ok(!JSON.stringify(result).includes('SYNTHETIC_'));
});
test('Claude metadata excludes reused/dead PIDs, non-Claude executables, Cowork, spare and background sessions',async t=>{
 const {home,file}=await fixture(t);
 for(const extra of [{entrypoint:'local-agent'},{entrypoint:'cli'},{kind:'background'},{spare:true},{pid:5678},{procStart:'different process'},{status:'unknown'}]){
  await fs.writeFile(file,JSON.stringify(record('busy',extra)));
  assert.deepEqual((await readClaudeDesktopSessions(home,{inspectProcess})).sessions,[]);
 }
 await fs.writeFile(file,JSON.stringify(record()));
 assert.deepEqual((await readClaudeDesktopSessions(home,{inspectProcess:async()=>undefined})).sessions,[]);
 assert.deepEqual((await readClaudeDesktopSessions(home,{inspectProcess:async()=>({startedAt:procStart,executable:'/synthetic/unrelated'})})).sessions,[]);
});
test('Claude metadata treats idle as observed idle and rejects malformed, oversized or symlinked records',async t=>{
 const {home,directory,file}=await fixture(t);
 await fs.writeFile(file,JSON.stringify(record('idle')));
 assert.equal((await readClaudeDesktopSessions(home,{inspectProcess})).sessions[0]?.status,'idle');
 for(const data of ['invalid json','x'.repeat(16385),JSON.stringify(record('busy',{name:'invalid\nname',statusUpdatedAt:Date.now()+120000}))]){
  await fs.writeFile(file,data);assert.deepEqual((await readClaudeDesktopSessions(home,{inspectProcess})).sessions,[]);
 }
 await fs.rm(file);const outside=path.join(home,'outside.json');await fs.writeFile(outside,JSON.stringify(record()));
 try{await fs.symlink(outside,file,'file');}catch(error){if((error as NodeJS.ErrnoException).code==='EPERM'){t.skip('OS denied file symlink');return;}throw error;}
 assert.deepEqual((await readClaudeDesktopSessions(home,{inspectProcess})).sessions,[]);
 assert.equal((await fs.readdir(directory)).length,1);
});
test('Claude metadata missing directory is unavailable without creating settings or directories',async t=>{
 const {home,directory}=await fixture(t);await fs.rm(directory,{recursive:true});
 const result=await readClaudeDesktopSessions(home,{inspectProcess});assert.equal(result.available,false);assert.deepEqual(result.sessions,[]);
 await assert.rejects(fs.stat(directory));
});
test('Claude live state isolates sessions and maps busy/waiting/resumed without inventing idle terminal states',()=>{
 const mapper=new ClaudeDesktopLiveState('claude-code');
 const first=mapper.observe([{sessionId:'one',status:'busy',statusUpdatedAt:10},{sessionId:'two',status:'waiting',statusUpdatedAt:11}],20);
 assert.deepEqual(first.map(e=>[e.sessionId,e.kind]),[['one','started'],['two','started'],['two','waiting']]);
 assert.deepEqual(mapper.observe([{sessionId:'one',status:'waiting',statusUpdatedAt:12},{sessionId:'two',status:'busy',statusUpdatedAt:13}],21).map(e=>e.kind),['waiting','resumed']);
 assert.deepEqual(mapper.observe([{sessionId:'one',status:'idle',statusUpdatedAt:14}],22),[]);
 const next=mapper.observe([{sessionId:'one',status:'busy',statusUpdatedAt:15}],23);
 assert.equal(next[0]?.kind,'started');assert.notEqual(next[0]?.runId,first[0]?.runId);
});
test('Claude live reader connects an existing busy session, then idle clears health activity without fake completion',async t=>{
 const {home,file}=await fixture(t);await fs.writeFile(file,JSON.stringify(record()));
 const events:any[]=[],health:any[]=[],titles:any[]=[];
 const reader=new ClaudeDesktopLiveReader({home,sourceId:'claude-code',inspectProcess,intervalMs:0,onEvents:async batch=>{events.push(...batch);},onHealth:value=>health.push(value),onTitles:value=>titles.push(value)});
 await reader.poll();assert.deepEqual(events.map(e=>e.kind),['started']);assert.deepEqual(health.at(-1).activeSessionIds,['synthetic-session']);assert.deepEqual(titles.at(-1),{'synthetic-session':'Synthetic source title'});
 await fs.writeFile(file,JSON.stringify(record('idle')));await reader.poll();
 assert.deepEqual(events.map(e=>e.kind),['started']);assert.equal(health.at(-1).state,'connected');assert.deepEqual(health.at(-1).activeSessionIds,[]);
 reader.pause();await reader.poll();assert.equal(health.length,2);
 reader.dispose();reader.resume();await reader.poll();assert.equal(health.length,2);
});

test('Claude live reader publishes a whitelisted RAM snapshot and separates busy from permission-wait health',async t=>{
 const {home,file}=await fixture(t);await fs.writeFile(file,JSON.stringify(record('waiting',{prompt:'SYNTHETIC_BODY'})));
 const snapshots:any[]=[],health:any[]=[];
 const reader=new ClaudeDesktopLiveReader({home,sourceId:'claude-code',inspectProcess,onEvents:async()=>{},onHealth:value=>health.push(value),onSessions:value=>snapshots.push(value)});
 await reader.poll();reader.dispose();
 assert.equal(snapshots.length,1);
 assert.deepEqual(snapshots[0][0],{sessionId:'synthetic-session',pid:1234,procStart,status:'waiting',statusUpdatedAt:snapshots[0][0].statusUpdatedAt,title:'Synthetic source title'});
 assert.deepEqual(health.at(-1).activeSessionIds,[]);
 assert.deepEqual(health.at(-1).waitingSessionIds,['synthetic-session']);
});
test('paused Claude metadata read cannot deliver callbacks late',async t=>{
 const {home,file}=await fixture(t);await fs.writeFile(file,JSON.stringify(record()));
 let ready!:()=>void,release!:(value:{startedAt:string;executable:string})=>void;
 const started=new Promise<void>(resolve=>{ready=resolve;});
 const identity=new Promise<{startedAt:string;executable:string}>(resolve=>{release=resolve;});
 let callbacks=0;
 const reader=new ClaudeDesktopLiveReader({home,sourceId:'claude-code',inspectProcess:async()=>{ready();return identity;},onEvents:async()=>{callbacks++;},onHealth:()=>{callbacks++;},onSessions:()=>{callbacks++;}});
 const poll=reader.poll();await started;reader.pause();release({startedAt:procStart,executable:'/synthetic/claude'});await poll;reader.dispose();
 assert.equal(callbacks,0);
});
