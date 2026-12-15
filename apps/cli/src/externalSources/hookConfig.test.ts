import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateHookConfig, windowsArgumentString, windowsCommandInvocation } from './hookConfig';
const root = process.platform === 'win32' ? "C:\\Users\\Demo's 中文 account\\AppData\\Roaming\\SourcePet Desktop" : "/tmp/SourcePet's state $literal `text`";
const script = 'let s="";for await(const c of process.stdin)s+=c;process.stdout.write(JSON.stringify({args:process.argv.slice(1),input:JSON.parse(s)}));';
function execute(command:string,args:string[],input:string,windowsVerbatimArguments=false):Promise<{code:number|null;stdout:string;stderr:string}> { return new Promise((resolve,reject)=>{const child=spawn(command,args,{stdio:['pipe','pipe','pipe'],windowsVerbatimArguments});let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.on('error',reject);child.on('exit',code=>resolve({code,stdout,stderr}));child.stdin.end(input);}); }
function executeWindows(commandWindows:string,input:string) {const invocation=windowsCommandInvocation(commandWindows);return execute(invocation.command,invocation.args,input,invocation.windowsVerbatimArguments);}
test('Claude Code uses exec form and preserves all arguments without shell quoting',async()=>{
 const config=generateHookConfig({source:'claude-code',sourceId:'my-code',bridgePath:process.execPath,bridgeArgs:['--input-type=module','-e',script],root,platform:process.platform});
 const handler=config.hooks.UserPromptSubmit![0]!.hooks[0]!;
 assert.deepEqual(handler.args?.slice(-7),['hook','--source','my-code','--source-kind','claude-code','--root',root]);
 const result=await execute(handler.command,handler.args!,JSON.stringify({test:'状态 only'}));assert.equal(result.code,0,result.stderr);
 assert.deepEqual(JSON.parse(result.stdout),{args:['hook','--source','my-code','--source-kind','claude-code','--root',root],input:{test:'状态 only'}});
});
test('Codex uses quoted POSIX shell tokens and commandWindows encoded PowerShell',async()=>{
 const platform=process.platform;
 const config=generateHookConfig({source:'codex',sourceId:"codex's $source",bridgePath:process.execPath,bridgeArgs:['--input-type=module','-e',script],root,platform});
 const handler=config.hooks.UserPromptSubmit![0]!.hooks[0]!;
 assert.equal(handler.args,undefined);assert.ok(config.hooks.Interrupt);assert.equal(config.hooks.StopFailure,undefined);
 const result=platform==='win32'?await executeWindows(handler.commandWindows!,'{"test":"状态 only"}'):await execute('/bin/sh',['-c',handler.command],'{"test":"状态 only"}');
 assert.equal(result.code,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{args:['hook','--source',"codex's $source",'--source-kind','codex','--root',root],input:{test:'状态 only'}});
});
test('Windows generated command avoids cmd interpolation and escapes PowerShell single quotes',()=>{
 const config=generateHookConfig({source:'codex',sourceId:'source%ENV%$name',bridgePath:"C:\\Program Files\\Pet's App\\SourcePet.exe",bridgeArgs:['--bridge'],root:"C:\\Users\\Demo's 中文 account\\state",platform:'win32'});
 const handler=config.hooks.Stop![0]!.hooks[0]!;
 assert.match(handler.commandWindows!,/^"[A-Za-z]:\\[^"]+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe" -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
 const script=Buffer.from(handler.commandWindows!.split(' ').at(-1)!,'base64').toString('utf16le');
 assert.ok(script.includes("'C:\\Program Files\\Pet''s App\\SourcePet.exe'"));assert.ok(script.includes('"source%ENV%$name"'));assert.ok(script.includes('[Console]::In.Read('));assert.ok(script.includes('$info.UseShellExecute = $false'));assert.ok(!script.includes('$payload | &'));
 assert.deepEqual(generateHookConfig({source:'claude-code',bridgePath:'C:\\Program Files\\node.exe',root:'C:\\state',platform:'win32'}).hooks.Stop![0]!.hooks[0]!.args,['hook','--source','claude-code','--source-kind','claude-code','--root','C:\\state']);
});
test('rejects relative executable/root and Windows shell shims in exec form',()=>{
 assert.throws(()=>generateHookConfig({source:'codex',bridgePath:'node',root:'/tmp/state',platform:'darwin'}));
 assert.throws(()=>generateHookConfig({source:'claude-code',bridgePath:'/tmp/node',root:'relative',platform:'darwin'}));
 assert.throws(()=>generateHookConfig({source:'claude-code',bridgePath:'C:\\node.cmd',root:'C:\\state',platform:'win32'}));
});

test('Windows argument serialization preserves embedded quotes and trailing backslashes',()=>{
 assert.equal(windowsArgumentString(['plain', 'say "hello"', 'C:\\ends\\']), '"plain" "say \\"hello\\"" "C:\\ends\\\\"');
});

test('Windows packaged hooks carry status-only metadata through PowerShell', {skip:process.platform!=='win32'},async()=>{
 const capture='const a=process.argv.slice(1),i=a.indexOf("--hook-metadata");process.stdout.write(JSON.stringify({args:a.slice(0,i),metadata:JSON.parse(Buffer.from(a[i+1],"base64").toString("utf8"))}));';
 const metadata={session_id:'own-中文',hook_event_name:'UserPromptSubmit',turn_id:'own-turn',agent_id:null};
 const input=JSON.stringify({...metadata,prompt:'RAW_SECRET_BODY',tool_input:{secret:'RAW_SECRET_BODY'},files:['RAW_SECRET_BODY']});
 for(const source of ['claude-code','claude-cowork','codex'] as const){
  const config=generateHookConfig({source,sourceId:'own-source',bridgePath:process.execPath,bridgeArgs:['--input-type=module','-e',capture,'--','--bridge'],root,platform:'win32'}),handler=config.hooks.UserPromptSubmit![0]!.hooks[0]!;
  const result=source==='codex'?await executeWindows(handler.commandWindows!,input):await execute(handler.command,handler.args!,input);
  assert.equal(result.code,0,result.stderr);assert.ok(!result.stdout.includes('RAW_SECRET_BODY'));assert.deepEqual(JSON.parse(result.stdout),{args:['--bridge','hook','--source','own-source','--source-kind',source,'--root',root],metadata});
 }
});
test('Windows packaged hooks reject invalid agent metadata before invoking child', {skip:process.platform!=='win32'},async()=>{
 const handler=generateHookConfig({source:'claude-cowork',bridgePath:process.execPath,bridgeArgs:['--eval','process.stdout.write("CHILD_STARTED")','--','--bridge'],root,platform:'win32'}).hooks.UserPromptSubmit![0]!.hooks[0]!;
 const result=await execute(handler.command,handler.args!,JSON.stringify({session_id:'own-session',hook_event_name:'UserPromptSubmit',agent_id:{value:'RAW_SECRET_BODY'},prompt:'RAW_SECRET_BODY'}));
 assert.notEqual(result.code,0);assert.ok(!result.stdout.includes('CHILD_STARTED'));assert.ok(!result.stderr.includes('RAW_SECRET_BODY'));
 const malformed=await execute(handler.command,handler.args!,'{"prompt":"RAW_SECRET_BODY",not-valid');
 assert.notEqual(malformed.code,0);assert.ok(!malformed.stdout.includes('CHILD_STARTED'));assert.ok(!malformed.stderr.includes('RAW_SECRET_BODY'));
});
test('Windows Codex export rejects commands exceeding safe cmd command length',()=>{
 assert.throws(()=>generateHookConfig({source:'codex',bridgePath:'C:\\SourcePet.exe',bridgeArgs:['--bridge'],root:'C:\\'+ 'x'.repeat(3000),platform:'win32'}));
});

test('Windows cmd invocation preserves quoted absolute executable without CreateProcess re-escaping',()=>{
 const command='"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -EncodedCommand QQ==';
 const invocation=windowsCommandInvocation(command,{SystemRoot:'C:\\Windows',ComSpec:'C:\\untrusted\\cmd.exe',PATH:'C:\\untrusted'});
 assert.equal(invocation.command,'C:\\Windows\\System32\\cmd.exe');
 assert.equal(invocation.windowsVerbatimArguments,true);
 assert.deepEqual(invocation.args,['/d','/s','/c',`"${command}"`]);
 assert.equal(invocation.args[3]!.slice(1,-1),command);
 assert.ok(!invocation.args[3]!.includes('\\"'));
 const spaced=windowsCommandInvocation(command,{SystemRoot:'D:\\Windows System'});
 assert.equal(spaced.command,'D:\\Windows System\\System32\\cmd.exe');
 assert.equal(windowsCommandInvocation(command,{}).command,'C:\\Windows\\System32\\cmd.exe');
 for(const commandWindows of ['', 'bad\ncommand','bad\0command'])assert.throws(()=>windowsCommandInvocation(commandWindows,{}));
 for(const SystemRoot of ['relative','C:\\Windows"','C:\\%OTHER%','C:\\Windows&echo','C:\\Windows\n'])assert.throws(()=>windowsCommandInvocation(command,{SystemRoot}));
});
