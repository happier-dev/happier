import { test } from 'vitest';
import assert from 'node:assert/strict';
import { FocusWatch } from './focusWatch';
import { parseBundlePath } from './frontmostApp';
import type { SessionState } from './types';

const session=(kind:SessionState['kind'],runId='r1',id='opencode\0ses_a'):SessionState=>({id,sourceId:'opencode',sessionId:'ses_a',runId,sequence:1,kind,updatedAt:1,retiredRuns:[],eventIds:[]});

test('a run watched in front from start to result is reported once',()=>{
 const watch=new FocusWatch();
 assert.deepEqual(watch.observe([session('started')],()=>true),[]);
 assert.ok(watch.active);
 assert.deepEqual(watch.observe([session('waiting')],()=>true),[]);
 assert.equal(watch.observe([session('completed')],()=>true).length,1);
 assert.equal(watch.active,false);
 assert.deepEqual(watch.observe([session('completed')],()=>true),[]);
});
test('leaving the source app at any point keeps the result unread',()=>{
 const watch=new FocusWatch();
 watch.observe([session('started')],()=>true);
 watch.observe([session('started')],()=>false);
 watch.observe([session('started')],()=>true);
 assert.deepEqual(watch.observe([session('completed')],()=>true),[]);
});
test('a run first seen elsewhere, or ending out of front, is not watched',()=>{
 const a=new FocusWatch();a.observe([session('started')],()=>false);
 assert.deepEqual(a.observe([session('completed')],()=>true),[]);
 const b=new FocusWatch();b.observe([session('started')],()=>true);
 assert.deepEqual(b.observe([session('completed')],()=>false),[]);
});
test('a result never seen running, or from a new run, is not watched',()=>{
 const watch=new FocusWatch();
 assert.deepEqual(watch.observe([session('completed')],()=>true),[]);
 watch.observe([session('started','r1')],()=>true);
 assert.deepEqual(watch.observe([session('completed','r2')],()=>true),[]);
});
test('unknown focus neither breaks nor confirms a watch',()=>{
 const a=new FocusWatch();a.observe([session('started')],()=>undefined);
 assert.equal(a.observe([session('completed')],()=>true).length,1);
 const b=new FocusWatch();b.observe([session('started')],()=>undefined);
 assert.deepEqual(b.observe([session('completed')],()=>undefined),[]);
});
test('screen lock interrupts every tracked run',()=>{
 const watch=new FocusWatch();
 watch.observe([session('started')],()=>true);
 watch.interrupt();
 assert.deepEqual(watch.observe([session('completed')],()=>true),[]);
});
test('lsappinfo bundle path output is parsed',()=>{
 assert.equal(parseBundlePath('"LSBundlePath"="/Applications/OpenCode.app"\n'),'/Applications/OpenCode.app');
 assert.equal(parseBundlePath(''),undefined);
});
