import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
const testRoots: string[] = [];
afterEach(async () => { for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true }); });
import { findClaudeDesktopSession, claudeSessionURL, claudeDesktopSessionsRoot } from './claudeDesktopSessions';

test('maps a CLI session to its Claude Desktop conversation and builds the exact deep link',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'sourcepet-claude-index-'));testRoots.push(root);
 const org=path.join(root,'account','org');await mkdir(org,{recursive:true});
 const write=(id:string,body:Record<string,unknown>)=>writeFile(path.join(org,`${id}.json`),JSON.stringify({sessionId:id,...body,cwd:'/private/never-read'}));
 await write('local_aaa-1',{cliSessionId:'cli-1'});
 await write('local_bbb-2',{cliSessionId:'cli-old',lastAssistantCliSessionId:'cli-2'});
 await write('local_ccc-3',{cliSessionId:'cli-3',isArchived:true});
 await writeFile(path.join(org,'local_ddd-4.json'),JSON.stringify({sessionId:'local_other',cliSessionId:'cli-4'}));
 await writeFile(path.join(org,'local_eee-5.json'),'{not json');
 const outside=path.join(root,'outside.json');await writeFile(outside,JSON.stringify({sessionId:'local_fff-6',cliSessionId:'cli-6'}));await symlink(outside,path.join(org,'local_fff-6.json'));
 assert.equal(await findClaudeDesktopSession(root,'cli-1'),'local_aaa-1');
 assert.equal(await findClaudeDesktopSession(root,'cli-2'),'local_bbb-2');
 for(const id of ['cli-3','cli-4','cli-6','missing',''])assert.equal(await findClaudeDesktopSession(root,id),undefined);
 assert.equal(await findClaudeDesktopSession(path.join(root,'absent'),'cli-1'),undefined);
 assert.equal(claudeSessionURL('local_aaa-1'),'claude://code/continue?session=local_aaa-1');
 for(const bad of ['cli-1','local_a&b=c','local_'])assert.equal(claudeSessionURL(bad),undefined);
});
test('session index root follows each platform and is absent elsewhere',()=>{
 assert.equal(claudeDesktopSessionsRoot('darwin','/Users/demo'),'/Users/demo/Library/Application Support/Claude/claude-code-sessions');
 assert.equal(claudeDesktopSessionsRoot('win32','C:\\Users\\demo',{APPDATA:'C:\\Users\\demo\\AppData\\Roaming'}),'C:\\Users\\demo\\AppData\\Roaming\\Claude\\claude-code-sessions');
 assert.equal(claudeDesktopSessionsRoot('linux','/home/demo'),undefined);
});
