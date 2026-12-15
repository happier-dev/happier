import { test } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {createNoticeDelivery} from './noticeDelivery';
const notice={key:'key',sourceId:'a',sessionId:'same',sessionKey:'a\0same',runId:'r',kind:'completed' as const,sequence:2,sourceName:'Source'};
test('unsupported/failed transport is false, successful delivery navigates exact local source namespace',async()=>{
 let calls=0;const unavailable=createNoticeDelivery({isSupported:()=>false,create:()=>{throw Error('must not create')}},()=>calls++);
 assert.equal(await unavailable.deliver(notice),false);assert.equal(calls,0);
 let created:any;const navigated:any[]=[];
 const transport=createNoticeDelivery({isSupported:()=>true,create:options=>{created=new EventEmitter();created.show=()=>created.emit('show');created.options=options;return created;}},value=>navigated.push(value));
 assert.equal(await transport.deliver(notice),true);assert.ok(!created.options.body.includes('same'));
 created.emit('click');created.emit('click');assert.deepEqual(navigated,[{sessionId:'a\0same',runId:'r'}]);transport.dispose();
});
test('native errors do not escape and timeout/dispose finish pending delivery',async()=>{
 const items:any[]=[];const transport=createNoticeDelivery({isSupported:()=>true,create:()=>{const item:any=new EventEmitter();item.show=()=>{};items.push(item);return item;}},()=>{},20);
 const pending=transport.deliver(notice);items[0].emit('failed',{},'PRIVATE_ERROR');assert.equal(await pending,false);
 assert.equal(await transport.deliver(notice),false);
 const disposed=transport.deliver(notice);transport.dispose();assert.equal(await disposed,false);
});
