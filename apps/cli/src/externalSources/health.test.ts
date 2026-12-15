import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAuthentication, authForProfile, parseAuthentication, abortAuthenticationChecks, type AuthRunner } from './health';
const cli = { entrypoint: 'cli' as const, cliPath: '/usr/local/bin/codex' };
const ok: AuthRunner = async () => ({ exitCode: 0, stdout: 'Logged in using ChatGPT\n', stderr: '' });

test('Desktop and unsupported adapters never execute a CLI or reuse its credentials', async () => {
 const never:AuthRunner=async()=>{throw new Error('must not run');};
 for(const adapter of ['codex','claude-code','opencode','claude-cowork','custom']) {
  assert.equal((await inspectAuthentication(adapter,{entrypoint:'desktop',cliPath:cli.cliPath},{runner:never})).state,'unsupported');
 }
 for(const adapter of ['opencode','claude-cowork','custom']) assert.equal((await inspectAuthentication(adapter,cli,{runner:never})).state,'unsupported');
 const previous=await inspectAuthentication('codex',cli,{runner:ok});
 assert.equal(authForProfile('codex',{entrypoint:'desktop'},previous).state,'unsupported');
 assert.equal(authForProfile('codex',{...cli,cliPath:'/other/codex'},previous).state,'unchecked');
 assert.equal(authForProfile('claude-code',cli,previous).state,'unchecked');
 assert.equal(authForProfile('codex',cli,previous).state,'credentials-present');
});

test('only absolute adapter-matching executable paths are accepted',async()=>{
 const never:AuthRunner=async()=>{throw new Error('must not run');};
 assert.equal((await inspectAuthentication('codex',{entrypoint:'cli'},{runner:never})).code,'missing-binary');
 for(const path of ['codex','./codex','/bin/claude','/bin/codex.cmd','/bin/codex.bat','/bin/codex\0','/bin/codex\n']) {
  assert.equal((await inspectAuthentication('codex',{...cli,cliPath:path},{runner:never})).code,'invalid-binary',path);
 }
});

test('Codex parsing requires a known unambiguous response and matching exit code',()=>{
 for(const [exitCode,stdout,stderr,state] of [
  [0,'','Logged in using ChatGPT\n','credentials-present'],
  [0,'Logged in using an API key - sk-secret','','credentials-present'],
  [1,'','Not logged in\n','unauthenticated'],
  [1,'','Error loading config: secret','error'],
  [2,'','Not logged in','error'],
  [1,'Logged in using ChatGPT','','error'],
  [0,'Logged in using ChatGPT\nNot logged in','','error'],
  [0,'Logged in using ChatGPT','secret config warning','error'],
 ] as const) assert.equal(parseAuthentication('codex',{exitCode,stdout,stderr}).state,state);
});

test('Claude reads only JSON loggedIn boolean and never reports account data',async()=>{
 for(const [exitCode,stdout,state] of [
  [0,'{"loggedIn":true,"email":"SECRET","token":"SECRET"}','credentials-present'],
  [1,'{"loggedIn":false,"account":"SECRET"}','unauthenticated'],
  [2,'{"loggedIn":false}','error'],
  [0,'{"loggedIn":"true"}','error'],
  [0,'{"account":"SECRET"}','error'],
  [1,'config error SECRET','error'],
 ] as const) {
  const result=await inspectAuthentication('claude-code',{...cli,cliPath:'/bin/claude'},{runner:async request=>{
   assert.deepEqual(request.args,['auth','status']);assert.equal(request.shell,false);assert.ok(request.timeoutMs<=8000);assert.ok(request.maxOutputBytes<=16384);
   assert.notEqual(request.cwd,process.cwd());
   return {exitCode,stdout,stderr:''};
  }});
  assert.equal(result.state,state);assert.ok(!JSON.stringify(result).includes('SECRET'));
 }
});

test('bounded runner failures stay errors and never leak captured output or exceptions',async()=>{
 const cases:AuthRunner[]=[
  async()=>({exitCode:0,stdout:'Logged in using ChatGPT',stderr:'',timedOut:true}),
  async()=>({exitCode:0,stdout:'Logged in using ChatGPT',stderr:'',truncated:true}),
  async()=>({exitCode:0,stdout:'SECRET'.repeat(5000),stderr:''}),
  async()=>{throw new Error('SECRET');},
 ];
 const codes=['timeout','unrecognized-output','unrecognized-output','spawn-error'];
 for(const [i,runner] of cases.entries()) {
  const result=await inspectAuthentication('codex',cli,{runner});
  assert.equal(result.state,'error');assert.equal(result.code,codes[i]);assert.ok(!JSON.stringify(result).includes('SECRET'));
 }
});

test('actual executable stub receives only fixed status arguments in an empty temporary cwd', {skip:process.platform==='win32'},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sourcepet-auth-test-'));
 const binary=join(dir,'codex');
 try {
  await writeFile(binary,`#!${process.execPath}\nconst fs=require('node:fs');if(JSON.stringify(process.argv.slice(2))!=='["login","status"]'||fs.readdirSync(process.cwd()).length)process.exit(2);process.stderr.write('Logged in using ChatGPT\\n');`);
  await chmod(binary,0o700);
  assert.equal((await inspectAuthentication('codex',{...cli,cliPath:binary})).state,'credentials-present');
  await writeFile(binary,`#!${process.execPath}\nprocess.stdout.write('SECRET'.repeat(10000));`);
  assert.equal((await inspectAuthentication('codex',{...cli,cliPath:binary})).code,'unrecognized-output');
  await writeFile(binary,`#!${process.execPath}\nsetInterval(()=>{},1000);`);
  assert.equal((await inspectAuthentication('codex',{...cli,cliPath:binary},{timeoutMs:60})).code,'timeout');
  await rm(binary);
  assert.equal((await inspectAuthentication('codex',{...cli,cliPath:binary})).code,'spawn-error');
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('profile defaults distinguish unsupported entrypoints and checkedAt uses Unix seconds',async()=>{
 assert.equal(authForProfile('codex',{entrypoint:'desktop'}).state,'unsupported');
 assert.equal(authForProfile('opencode',cli).state,'unsupported');
 assert.equal(authForProfile('codex',cli).state,'unchecked');
 const before=Date.now()/1000;
 const report=await inspectAuthentication('codex',cli,{runner:ok});
 assert.ok(report.checkedAt!>=before && report.checkedAt!<=Date.now()/1000);
 const desktop={adapter:'codex',entrypoint:'desktop' as const,state:'unsupported' as const,checkedAt:123};
 assert.equal(authForProfile('codex',{entrypoint:'desktop'},desktop).checkedAt,123);
});


test('abort stops only owned pending real status processes and completes their reports as errors', {skip:process.platform==='win32'},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sourcepet-auth-abort-test-'));
 const binary=join(dir,'codex'), marker=join(dir,'started');
 try {
  await writeFile(binary,`#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)},'');process.stderr.write('Logged in using ChatGPT\\n');setInterval(()=>{},1000);`);
  await chmod(binary,0o700);
  const pending=inspectAuthentication('codex',{...cli,cliPath:binary});
  let started=false;
  for(let i=0;i<100;i++) {
   try {await access(marker);started=true;break;} catch {await new Promise(resolve=>setTimeout(resolve,20));}
  }
  assert.ok(started,'owned status stub must be running before abort');
  abortAuthenticationChecks();
  const result=await Promise.race([pending,new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('abort left status pending')),1000).unref())]);
  assert.equal(result.state,'error');assert.equal(result.code,'spawn-error');
  abortAuthenticationChecks();
  assert.equal((await inspectAuthentication('codex',cli,{runner:ok})).state,'credentials-present');
 } finally {abortAuthenticationChecks();await rm(dir,{recursive:true,force:true});}
});

test('abort also prevents a pending temporary-directory setup from spawning afterward', {skip:process.platform==='win32'},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sourcepet-auth-preflight-test-'));
 const binary=join(dir,'codex');
 try {
  await writeFile(binary,`#!${process.execPath}\nprocess.stderr.write('Logged in using ChatGPT\\n');`);
  await chmod(binary,0o700);
  const pending=inspectAuthentication('codex',{...cli,cliPath:binary});
  abortAuthenticationChecks();
  assert.equal((await pending).state,'error');
 } finally {await rm(dir,{recursive:true,force:true});}
});
