import { test } from 'vitest';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { buildCoworkPlugin } from './coworkPlugin';
import type { HookConfig } from './hookConfig';
test('Cowork ZIP contains only manifest and host hook configuration',()=>{
 const bytes=buildCoworkPlugin({bridgePath:'/Applications/SourcePet Desktop.app/Contents/MacOS/SourcePet Desktop',bridgeArgs:['--bridge'],root:"/Users/demo/Library/Application Support/SourcePet's state",sourceId:'work-cowork',platform:'darwin'});
 const files=unzipSync(bytes);assert.deepEqual(Object.keys(files).sort(),['.claude-plugin/plugin.json','hooks/hooks.json']);
 const manifest=JSON.parse(strFromU8(files['.claude-plugin/plugin.json']!));assert.equal(manifest.name,'source-pet');assert.equal(manifest.version,'0.3.0');assert.ok(manifest.description);
 const config=JSON.parse(strFromU8(files['hooks/hooks.json']!)) as HookConfig;
 assert.deepEqual(Object.keys(config.hooks).sort(),['PermissionRequest','PostToolUse','PostToolUseFailure','SessionEnd','Stop','StopFailure','UserPromptSubmit']);
 for(const entries of Object.values(config.hooks)){const hook=entries[0]!.hooks[0]!;assert.equal(hook.command,'/Applications/SourcePet Desktop.app/Contents/MacOS/SourcePet Desktop');assert.deepEqual(hook.args,['--bridge','hook','--source','work-cowork','--source-kind','claude-cowork','--root',"/Users/demo/Library/Application Support/SourcePet's state"]);}
});
test('Windows Cowork ZIP preserves Unicode installation paths in the metadata wrapper',()=>{
 const bridgePath="C:\\Program Files\\桌宠's App\\SourcePet Desktop.exe",root="C:\\Users\\中文用户\\AppData\\Roaming\\SourcePet Desktop";
 const files=unzipSync(buildCoworkPlugin({bridgePath,bridgeArgs:['--bridge'],root,sourceId:'cowork-win',platform:'win32'}));
 const config=JSON.parse(strFromU8(files['hooks/hooks.json']!)) as HookConfig,hook=config.hooks.UserPromptSubmit![0]!.hooks[0]!;
 assert.match(hook.command,/\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);const script=Buffer.from(hook.args!.at(-1)!,'base64').toString('utf16le');assert.ok(script.includes(bridgePath.replaceAll("'","''")));assert.ok(script.includes(root));assert.ok(script.includes('--hook-metadata'));assert.equal(hook.commandWindows,undefined);
 assert.deepEqual(Object.keys(files).sort(),['.claude-plugin/plugin.json','hooks/hooks.json']);
});
test('Cowork ZIP generation rejects a relative host executable',()=>{
 assert.throws(()=>buildCoworkPlugin({bridgePath:'source-pet',root:'/tmp/state',sourceId:'cowork',platform:'darwin'}));
});
