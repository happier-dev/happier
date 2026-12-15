import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readCodexArchives, readCodexConversationMetadata } from './codexArchives';

const testRoots: string[] = [];
afterEach(async () => { for (const home of testRoots.splice(0)) await fs.rm(home, { recursive: true, force: true }); });
async function fixture(_t?: unknown) {
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'sourcepet-codex-archives-'));
 testRoots.push(home);
 const directory=path.join(home,'.codex');await fs.mkdir(directory);
 return {home,directory};
}
function database(file:string,rows:readonly (readonly [string,number|string|null])[]) {
 const db=new DatabaseSync(file);
 try {
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, archived INTEGER, synthetic_body TEXT)');
  const insert=db.prepare('INSERT INTO threads VALUES (?, ?, ?)');
  for(const [id,archived] of rows)insert.run(id,archived,'SYNTHETIC_BODY_MUST_NOT_LEAVE_SQLITE');
 }finally{db.close();}
}
test('Codex archives reads only requested IDs and returns archive booleans without content',async t=>{
 const {home,directory}=await fixture(t),file=path.join(directory,'state_5.sqlite');
 database(file,[['archived',1],['active',0],['unrequested',1],["id' OR 1=1 --",1]]);
 const before=await fs.readFile(file);
 assert.deepEqual(await readCodexArchives(home,['archived','active','absent',"id' OR 1=1 --"]),{archived:true,active:false,["id' OR 1=1 --"]:true});
 assert.deepEqual(await fs.readFile(file),before);
 assert.deepEqual(await fs.readdir(directory),['state_5.sqlite']);
});
test('Codex archive lookup leaves missing configuration untouched',async t=>{
 const {home,directory}=await fixture(t);await fs.rmdir(directory);
 assert.deepEqual(await readCodexArchives(home,['missing']),{});
 assert.deepEqual(await fs.readdir(home),[]);
});
test('Codex archives chooses newest numerically versioned compatible threads table',async t=>{
 const {home,directory}=await fixture(t);
 database(path.join(directory,'state_2.sqlite'),[['thread',1]]);
 database(path.join(directory,'state_10.sqlite'),[['thread',0]]);
 const unknown=new DatabaseSync(path.join(directory,'state_11.sqlite'));
 try{unknown.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, different_metadata INTEGER)');}finally{unknown.close();}
 assert.deepEqual(await readCodexArchives(home,['thread']),{thread:false});
});
test('Codex archives fails safely for unknown schemas and corrupt databases',async t=>{
 const {home,directory}=await fixture(t);
 const db=new DatabaseSync(path.join(directory,'state_4.sqlite'));
 try{db.exec('CREATE TABLE unrelated (metadata INTEGER)');}finally{db.close();}
 await fs.writeFile(path.join(directory,'state_5.sqlite'),'synthetic invalid database');
 assert.deepEqual(await readCodexArchives(home,['thread']),{});
});
test('Codex archives bounds requested IDs to the first 1000 unique IDs',async t=>{
 const {home,directory}=await fixture(t);
 const ids=Array.from({length:1001},(_,i)=>`thread-${i}`);
 database(path.join(directory,'state_5.sqlite'),[['thread-0',1],['thread-999',0],['thread-1000',1]]);
 assert.deepEqual(await readCodexArchives(home,[ids[0]!,...ids]),{'thread-0':true,'thread-999':false});
 assert.deepEqual(await readCodexArchives(home,[]),{});
});
test('Codex archives rejects nonboolean archive metadata and handles special object keys safely',async t=>{
 const {home,directory}=await fixture(t);
 database(path.join(directory,'state_5.sqlite'),[['__proto__',1],['constructor',0],['invalid',2],['unset',null],['text','unknown']]);
 const result=await readCodexArchives(home,['__proto__','constructor','invalid','unset','text']);
 assert.equal(Object.getPrototypeOf(result),Object.prototype);
 assert.deepEqual(result,{['__proto__']:true,constructor:false});
});
test('Codex archives ignores directories, nonmatching filenames, and final symlinks',async t=>{
 const {home,directory}=await fixture(t);
 database(path.join(directory,'state_5.sqlite'),[['thread',0]]);
 database(path.join(home,'outside.sqlite'),[['thread',1]]);
 database(path.join(directory,'unrelated.sqlite'),[['thread',1]]);
 await fs.mkdir(path.join(directory,'state_99.sqlite'));
 try{await fs.symlink(path.join(home,'outside.sqlite'),path.join(directory,'state_100.sqlite'),'file');}
 catch(error){if((error as NodeJS.ErrnoException).code!=='EPERM')throw error;}
 assert.deepEqual(await readCodexArchives(home,['thread']),{thread:false});
});

function titledDatabase(file:string,rows:readonly (readonly [string,number,string|number|null])[]) {
 const db=new DatabaseSync(file);
 try {
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, archived INTEGER, title, synthetic_body TEXT)');
  const insert=db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)');
  for(const [id,archived,title] of rows)insert.run(id,archived,title,'SYNTHETIC_BODY_MUST_NOT_LEAVE_SQLITE');
 }finally{db.close();}
}
test('Codex conversation metadata reads explicit source titles with archive flags in a readonly snapshot',async t=>{
 const {home,directory}=await fixture(t),file=path.join(directory,'state_5.sqlite');
 titledDatabase(file,[['active',0,'  修复来源标题 🐾  '],['archived',1,'真实来源名称'],['unrequested',0,'不应返回']]);
 const before=await fs.readFile(file);
 const result=await readCodexConversationMetadata(home,['active','archived','missing']);
 assert.deepEqual(result,{archives:{active:false,archived:true},titles:{active:'修复来源标题 🐾',archived:'真实来源名称'}});
 assert.ok(!JSON.stringify(result).includes('SYNTHETIC_BODY'));
 assert.deepEqual(await fs.readFile(file),before);
 assert.deepEqual(await fs.readdir(directory),['state_5.sqlite']);
 assert.deepEqual(await readCodexArchives(home,['active','archived']),{active:false,archived:true});
});
test('Codex conversation metadata omits invalid titles without losing archive metadata',async t=>{
 const {home,directory}=await fixture(t);
 const bad:[string,number,string|number|null][]=[['multiline',0,'line1\nline2'],['control',1,'bad\u0000title'],['separator',0,'bad\u2028title'],['long',0,'x'.repeat(161)],['empty',0,'  '],['number',0,42],['null',1,null]];
 titledDatabase(path.join(directory,'state_5.sqlite'),[...bad,['valid',0,'x'.repeat(160)],['__proto__',1,'Special source title']]);
 const result=await readCodexConversationMetadata(home,[...bad.map(row=>row[0]),'valid','__proto__']);
 assert.deepEqual(result.titles,{valid:'x'.repeat(160),['__proto__']:'Special source title'});
 assert.equal(Object.keys(result.archives).length,9);
 assert.equal(result.archives.control,true);
});
test('newest Codex schema without title remains archives-only instead of using stale titles',async t=>{
 const {home,directory}=await fixture(t);
 titledDatabase(path.join(directory,'state_4.sqlite'),[['thread',0,'Old source title']]);
 database(path.join(directory,'state_5.sqlite'),[['thread',1]]);
 assert.deepEqual(await readCodexConversationMetadata(home,['thread']),{archives:{thread:true},titles:{}});
 assert.deepEqual(await readCodexConversationMetadata(home,[]),{archives:{},titles:{}});
});
test('Codex conversation metadata safely returns an empty snapshot when no compatible database exists',async t=>{
 const {home}=await fixture(t);
 assert.deepEqual(await readCodexConversationMetadata(home,['missing']),{archives:{},titles:{}});
});

test('Codex display-name index overrides the initial SQLite title and covers desktop-only sessions',async t=>{
 const {home,directory}=await fixture(t);
 titledDatabase(path.join(directory,'state_5.sqlite'),[['renamed',0,'Initial prompt title']]);
 await fs.writeFile(path.join(directory,'session_index.jsonl'),[
  JSON.stringify({id:'renamed',thread_name:'Current source title',updated_at:'2026-11-11T01:00:00Z'}),
  JSON.stringify({id:'desktop-only',thread_name:'Desktop source title',updated_at:'2026-11-11T02:00:00Z'}),
  JSON.stringify({id:'unrequested',thread_name:'Do not return',updated_at:'2026-11-11T02:00:00Z'}),
 ].join('\n'));
 assert.deepEqual(await readCodexConversationMetadata(home,['renamed','desktop-only']),{archives:{renamed:false},titles:{renamed:'Current source title','desktop-only':'Desktop source title'}});
});
test('Codex index works without SQLite and keeps the latest valid requested title',async t=>{
 const {home,directory}=await fixture(t);
 await fs.writeFile(path.join(directory,'session_index.jsonl'),[
  '{invalid',
  JSON.stringify({id:'thread',thread_name:'Latest title',updated_at:'2026-11-11T02:00:00Z'}),
  JSON.stringify({id:'thread',thread_name:'Older title',updated_at:'2026-11-11T01:00:00Z'}),
  JSON.stringify({id:'thread',thread_name:'bad\ntitle',updated_at:'2026-11-11T03:00:00Z'}),
 ].join('\n'));
 assert.deepEqual(await readCodexConversationMetadata(home,['thread']),{archives:{},titles:{thread:'Latest title'}});
});
test('Codex name index rejects symlinks and oversized metadata without changing the source',async t=>{
 const {home,directory}=await fixture(t),outside=path.join(home,'outside.jsonl'),index=path.join(directory,'session_index.jsonl');
 const content=JSON.stringify({id:'thread',thread_name:'Outside title',updated_at:'2026-11-11T01:00:00Z'});
 await fs.writeFile(outside,content);
 try{await fs.symlink(outside,index,'file');assert.deepEqual(await readCodexConversationMetadata(home,['thread']),{archives:{},titles:{}});await fs.unlink(index);}
 catch(error){if((error as NodeJS.ErrnoException).code!=='EPERM')throw error;}
 await fs.writeFile(index,content);await fs.truncate(index,8*1024*1024+1);
 assert.deepEqual(await readCodexConversationMetadata(home,['thread']),{archives:{},titles:{}});
 assert.equal(await fs.readFile(outside,'utf8'),content);
});
test('Codex read receipts report unread state and the last published turn for requested threads only',async t=>{
 const {home,directory}=await fixture(t),file=path.join(directory,'state_5.sqlite');
 database(file,[['read',0],['unread',0],['never',0],['other',0]]);
 const db=new DatabaseSync(file);
 try{
  db.exec('CREATE TABLE thread_read_receipts (thread_id TEXT PRIMARY KEY NOT NULL, first_unread_turn TEXT, revision TEXT NOT NULL, last_published_turn TEXT)');
  const insert=db.prepare('INSERT INTO thread_read_receipts VALUES (?, ?, ?, ?)');
  insert.run('read',null,'r1','turn-2');insert.run('unread','turn-3','r2','turn-3');insert.run('other','turn-1','r3','turn-1');
 }finally{db.close();}
 const metadata=await readCodexConversationMetadata(home,['read','unread','never']);
 assert.deepEqual(metadata.receipts,{read:{unread:false,published:'turn-2'},unread:{unread:true,published:'turn-3'}});
 assert.deepEqual(metadata.archives,{read:false,unread:false,never:false});
});
test('Codex databases without read receipts still return archives',async t=>{
 const {home,directory}=await fixture(t);database(path.join(directory,'state_5.sqlite'),[['a',1]]);
 const metadata=await readCodexConversationMetadata(home,['a']);
 assert.deepEqual(metadata,{archives:{a:true},titles:{}});
});
