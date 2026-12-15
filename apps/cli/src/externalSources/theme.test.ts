import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { validateTheme, resolveTheme } from './theme';
import { ConfigRepository } from './configuration';
import type { ThemeMode } from './theme';
const modes:ThemeMode[]=['system','light','dark'];
const invalid:unknown[]=[undefined,null,true,false,0,1,NaN,{},[],['dark'],'','auto','Dark',' dark','dark ','system\0'];
const testRoots: string[] = [];
afterEach(async () => { for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(_t?: unknown) {
 const root=await mkdtemp(path.join(os.tmpdir(),'sourcepet-theme-'));
 testRoots.push(root);
 const repository=new ConfigRepository(root);await repository.initialize();return{root,repository};
}
test('theme validation accepts only exact supported mode strings',()=>{
 for(const mode of modes)assert.equal(validateTheme(mode),mode);
 for(const mode of invalid)assert.throws(()=>validateTheme(mode));
});
test('system theme follows current appearance while explicit modes stay selected',()=>{
 assert.equal(resolveTheme('system',false),'light');assert.equal(resolveTheme('system',true),'dark');
 for(const mode of ['light','dark'] as const)for(const systemDark of [false,true])assert.equal(resolveTheme(mode,systemDark),mode);
});
test('all theme modes survive saving and a fresh configuration repository',async t=>{
 const {root,repository}=await fixture(t);
 for(const theme of modes) {
  await repository.savePreferences({theme,width:240});
  const restored=await new ConfigRepository(root).initialize();
  assert.deepEqual(restored.issues,[]);assert.deepEqual(restored.preferences,{theme,width:240});
 }
});
test('invalid theme updates cannot overwrite saved preferences',async t=>{
 const {root,repository}=await fixture(t);await repository.savePreferences({theme:'dark'});
 const file=path.join(root,'desktop-preferences.json'),before=await readFile(file,'utf8');
 for(const theme of invalid) {
  await assert.rejects(repository.savePreferences({theme}));
  assert.equal(await readFile(file,'utf8'),before);
 }
 assert.equal((await new ConfigRepository(root).initialize()).preferences.theme,'dark');
});
test('legacy preferences keep theme omitted through migration and restart',async t=>{
 const {root}=await fixture(t),file=path.join(root,'desktop-preferences.json');
 await writeFile(file,JSON.stringify({width:240}));
 assert.deepEqual((await new ConfigRepository(root).initialize()).preferences,{width:240});
 assert.deepEqual((await new ConfigRepository(root).initialize()).preferences,{width:240});
 assert.equal(Object.hasOwn(JSON.parse(await readFile(file,'utf8')),'theme'),false);
});
test('invalid stored theme remains untouched and blocks replacement',async t=>{
 const {root}=await fixture(t),file=path.join(root,'desktop-preferences.json'),raw=JSON.stringify({configVersion:1,theme:'unknown'});
 await writeFile(file,raw);
 const repository=new ConfigRepository(root),restored=await repository.initialize();
 assert.deepEqual(restored.issues.map(issue=>[issue.file,issue.code]),[['preferences','invalid']]);
 await assert.rejects(repository.savePreferences({theme:'light'}));
 assert.equal(await readFile(file,'utf8'),raw);
});
