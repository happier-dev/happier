import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
const testRoots: string[] = [];
afterEach(async () => { for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true }); });
import { claudeCoworkSessionsRoot, claudeCoworkSessionURL, findClaudeCoworkSession } from './claudeCoworkSessions';

test('maps a Cowork CLI session to its desktop conversation and deep link',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'sourcepet-cowork-index-'));testRoots.push(root);
 const org=path.join(root,'account','org');await mkdir(org,{recursive:true});
 const write=(id:string,body:Record<string,unknown>)=>writeFile(path.join(org,`${id}.json`),JSON.stringify({sessionId:id,...body}));
 await write('local_aaa-1',{cliSessionId:'cli-1',title:'First'});
 await write('local_bbb-2',{cliSessionId:'cli-2',isArchived:true});
 await write('local_ccc-3',{cliSessionId:'cli-3',isArchived:false});
 await writeFile(path.join(org,'other.json'),JSON.stringify({sessionId:'local_other',cliSessionId:'cli-4'}));
 await writeFile(path.join(org,'local_eee-5.json'),'{not json');
 const outside=path.join(root,'outside.json');await writeFile(outside,JSON.stringify({sessionId:'local_fff-6',cliSessionId:'cli-6'}));await symlink(outside,path.join(org,'local_fff-6.json'));
 assert.equal(await findClaudeCoworkSession(root,'cli-1'),'local_aaa-1');
 assert.equal(await findClaudeCoworkSession(root,'cli-3'),'local_ccc-3');
 for(const id of ['cli-2','cli-4','cli-6','missing',''])assert.equal(await findClaudeCoworkSession(root,id),undefined);
 assert.equal(claudeCoworkSessionURL('local_aaa-1'),'claude://cowork/agent/session/local_aaa-1');
 for(const bad of ['cli-1','local_a&b=c','local_'])assert.equal(claudeCoworkSessionURL(bad),undefined);
});
test('Cowork session root follows each platform',()=>{
 assert.equal(claudeCoworkSessionsRoot('darwin','/Users/demo'),'/Users/demo/Library/Application Support/Claude/local-agent-mode-sessions');
 assert.equal(claudeCoworkSessionsRoot('win32','C:\\Users\\demo',{APPDATA:'C:\\Users\\demo\\AppData\\Roaming'}),'C:\\Users\\demo\\AppData\\Roaming\\Claude\\local-agent-mode-sessions');
 assert.equal(claudeCoworkSessionsRoot('linux','/home/demo'),undefined);
});
