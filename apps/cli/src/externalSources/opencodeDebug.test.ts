import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { openCodeDebugPortFile, openCodeSearchExpression, parseDevToolsPort } from './opencodeDebug';

test('OpenCode debug port files live beside the desktop app state',()=>{
 assert.equal(openCodeDebugPortFile('darwin','/Users/demo'),'/Users/demo/Library/Application Support/ai.opencode.desktop/DevToolsActivePort');
 assert.equal(openCodeDebugPortFile('win32','C:\\Users\\demo',{APPDATA:'C:\\Users\\demo\\AppData\\Roaming'}),'C:\\Users\\demo\\AppData\\Roaming\\ai.opencode.desktop\\DevToolsActivePort');
 assert.equal(openCodeDebugPortFile('linux','/home/demo',{XDG_CONFIG_HOME:'/home/demo/.config'}),'/home/demo/.config/ai.opencode.desktop/DevToolsActivePort');
});
test('DevToolsActivePort parsing accepts only a loopback port number',()=>{
 assert.equal(parseDevToolsPort('9333\n/devtools/browser/abc'),9333);
 assert.equal(parseDevToolsPort(' 1 \n'),1);
 for(const value of ['','abc','0','65536','-1','9333x','80.5'])assert.equal(parseDevToolsPort(value),undefined);
});
test('OpenCode navigation expression targets the exact session option and escapes input',()=>{
 const expression=openCodeSearchExpression('ses_123','Title with "quotes"\nand `ticks`');
 assert.ok(expression.includes('ses_123'));
 assert.ok(expression.includes('decodeURIComponent'));
 assert.ok(expression.includes('role="option"'));
 assert.ok(expression.includes('[role="combobox"]'));
 assert.ok(!expression.includes('Title with "quotes"\nand `ticks`'));
 assert.doesNotThrow(()=>new Function(expression));
});
test('OpenCode navigation searches by the session id by default',()=>{
 const expression=openCodeSearchExpression('ses_abc');
 assert.ok(expression.includes('const sid="ses_abc",query="ses_abc"'));
});
test('OpenCode navigation waits on DOM mutations instead of throttled timer polling',()=>{
 const expression=openCodeSearchExpression('ses_abc');
 assert.ok(expression.includes('MutationObserver'));
 assert.ok(!/sleep\(/.test(expression));
});
