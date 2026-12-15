import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { animationKeys, animationSpeed, validateAnimationKey, validateAnimationSpeed, validateAnimationSpeeds } from './animationSettings';
import { ConfigRepository } from './configuration';
const keys=['idle','running-right','running-left','waving','jumping','failed','waiting','running','completed'];
const testRoots: string[] = [];
afterEach(async () => { for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true }); });
test('speed preferences have exactly nine atlas keys, independent defaults and strict finite ranges',()=>{
 assert.deepEqual(animationKeys,keys);
 for(const key of animationKeys){assert.equal(validateAnimationKey(key),key);assert.equal(animationSpeed({},key),1);}
 assert.deepEqual(validateAnimationSpeeds({idle:0.25,running:3}),{idle:0.25,running:3});
 assert.equal(animationSpeed({idle:2,running:0.5},'idle'),2);assert.equal(animationSpeed({idle:2,running:0.5},'running'),0.5);
 for(const raw of [null,[],true,'idle',Object.create({idle:1})])assert.throws(()=>validateAnimationSpeeds(raw));
 for(const key of ['started','resumed','review','cancelled','__proto__','constructor','',undefined,7])assert.throws(()=>validateAnimationKey(key));
 for(const raw of [undefined,null,NaN,Infinity,-Infinity,0,0.249,3.001,'1',true])assert.throws(()=>validateAnimationSpeed(raw));
 for(const raw of [{started:1},{idle:0},{running:NaN},JSON.parse('{"__proto__":1}')])assert.throws(()=>validateAnimationSpeeds(raw));
});
test('animation speeds roundtrip across configuration restart without injecting defaults into older preferences',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'sourcepet-animation-'));testRoots.push(root);
 const repository=new ConfigRepository(root);await repository.initialize();await repository.savePreferences({width:200});
 assert.deepEqual((await new ConfigRepository(root).initialize()).preferences,{width:200});
 const animationSpeeds={idle:0.25,'running-left':3,waiting:1.4};await repository.savePreferences({width:200,animationSpeeds});
 assert.deepEqual((await new ConfigRepository(root).initialize()).preferences,{width:200,animationSpeeds});
 const file=path.join(root,'desktop-preferences.json'),before=await readFile(file,'utf8');
 for(const animationSpeeds of [{running:0},{idle:NaN},{started:1},null,[],{'running-right':3.1}]){
  await assert.rejects(repository.savePreferences({animationSpeeds}));assert.equal(await readFile(file,'utf8'),before);
 }
});
