import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const hash = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';

for (const platform of ['android', 'ios']) {
  test(`local ${platform} if-changed skips the build only for the published profile fingerprint`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-local-fingerprint-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const out = path.join(dir, 'build.json');
    const artifact = path.join(dir, platform === 'android' ? 'app.apk' : 'app.ipa');
    const log = path.join(dir, 'commands.log');
    const executable = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
    for (const manager of ['pnpm', 'yarn']) executable(manager, `console.log(JSON.stringify({ hash:'raw', sources:[] }));`);
    executable('gh', `
const fs = require('node:fs');
fs.appendFileSync(process.env.COMMAND_LOG, process.argv.slice(2).join(' ') + '\\n');
if (process.argv[3].includes('/releases/tags/')) {
  console.log(JSON.stringify({ assets: [{ id: 17, name: 'native-fingerprint-${platform}-publicdev${platform === 'android' ? '-apk' : ''}.json' }] }));
} else {
  console.log(JSON.stringify({ version:1, platform:'${platform}', profile:'publicdev${platform === 'android' ? '-apk' : ''}', fingerprintHash:process.env.BASELINE_HASH, runtimeVersion:process.env.BASELINE_HASH }));
}
`);
    executable('npx', `throw new Error('an unchanged published fingerprint must not build');`);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, COMMAND_LOG: log, BASELINE_HASH: hash, EXPO_TOKEN:'test-token', HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD:'0' };
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts/pipeline/expo/native-build.mjs'), '--platform', platform, '--profile', platform === 'android' ? 'publicdev-apk' : 'publicdev', '--build-mode', 'local', '--artifact-out', artifact, '--out', out, '--fingerprint-mode', 'if-changed', '--interactive', 'false'], { cwd:repoRoot, env, stdio:'pipe' });
    const result = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(result.skipped, true);
    assert.equal(result.fingerprintHash, hash);
    assert.equal(fs.existsSync(artifact), false);
    assert.match(fs.readFileSync(log, 'utf8'), /releases\/tags\/ui-mobile-dev/);
    const pipeline = execFileSync(process.execPath, [path.join(repoRoot,'scripts/pipeline/run.mjs'), 'ui-mobile-release', '--environment','dev','--action','native_submit','--platform',platform,'--profile',platform === 'android' ? 'publicdev-apk' : 'publicdev','--native-build-mode','local','--build-json',out,'--out-dir',dir,'--fingerprint-mode','if-changed','--secrets-source','env'], { cwd:repoRoot,env,encoding:'utf8',stdio:'pipe' });
    assert.match(pipeline, /skipped native build/);
    assert.doesNotMatch(pipeline, /eas submit|apk release:/);
  });
}

import { createNativeFingerprintMetadata, readReleasedNativeFingerprint } from './released-native-fingerprint.mjs';

for (const missing of ['release', 'asset']) test(`local fingerprint baseline bootstraps when ${missing} is absent`, () => {
  const result = readReleasedNativeFingerprint({ environment:'publicdev', platform:'android', profile:'publicdev-apk', capture:() => {
    if (missing === 'release') throw Object.assign(new Error('not found'), { stderr:'gh: Not Found (HTTP 404)' });
    return JSON.stringify({ assets:[] });
  } });
  assert.equal(result, null);
});

test('published fingerprint reader preserves auth/transfer errors and refuses malformed profile metadata', () => {
  const input = { environment:'publicdev', platform:'android', profile:'publicdev-apk' };
  const refused = Object.assign(new Error('forbidden'), { stderr:'gh: Forbidden (HTTP 403)' });
  assert.throws(() => readReleasedNativeFingerprint({ ...input, capture:() => { throw refused; } }), error => error === refused);
  assert.throws(() => readReleasedNativeFingerprint({ ...input, capture:(_command, args) => JSON.stringify(args[1].includes('/tags/')
    ? { assets:[{ id:1, name:'native-fingerprint-android-publicdev-apk.json' }] }
    : { ...createNativeFingerprintMetadata({ platform:'android', profile:'publicdev-apk', fingerprintHash:hash, runtimeVersion:hash }), profile:'preview-apk' }) }), /platform\/profile/);
});

test('APK publisher carries the completed build fingerprint into the released assets', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'published-native-fingerprint-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const buildJson = path.join(dir, 'build.json');
  const metadata = createNativeFingerprintMetadata({ platform:'android', profile:'publicdev-apk', fingerprintHash:hash, runtimeVersion:hash });
  fs.writeFileSync(buildJson, JSON.stringify({ mode:'local', ...metadata }));
  const stdout = execFileSync(process.execPath, [path.join(repoRoot, 'scripts/pipeline/run.mjs'), 'expo-publish-apk-release', '--environment', 'dev', '--apk-path', path.join(dir,'app.apk'), '--build-json',buildJson,'--target-sha','a'.repeat(40),'--dry-run','--secrets-source','env'], { cwd:repoRoot, encoding:'utf8' });
  assert.match(stdout, /native-fingerprint-android-publicdev-apk\.json/);
});

for (const mode of ['changed', 'missing', 'always']) test(`local fingerprint ${mode} performs one build and emits the canonical runtime`, t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-fingerprint-build-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);
  const log=path.join(dir,'commands.log');
  const executable=(name,body)=>fs.writeFileSync(path.join(bin,name),`#!${process.execPath}\nconst fs=require('node:fs');\nfs.appendFileSync(process.env.COMMAND_LOG,'${name} '+process.argv.slice(2).join(' ')+'\\n');\n${body}\n`,{mode:0o700});
  for(const manager of ['yarn','pnpm']) executable(manager,`console.log(JSON.stringify({hash:'raw',sources:[]}));`);
  executable('gh',`console.log(JSON.stringify(process.argv[3].includes('/tags/') ? {assets:${mode === 'missing' ? '[]' : "[{id:1,name:'native-fingerprint-android-publicdev-apk.json'}]"}} : {version:1,platform:'android',profile:'publicdev-apk',fingerprintHash:'a'.repeat(40),runtimeVersion:'a'.repeat(40)}));`);
  executable('npx',`fs.writeFileSync(process.argv[process.argv.indexOf('--output')+1],Buffer.alloc(1_100_000));`);
  const out=path.join(dir,'build.json');
  execFileSync(process.execPath,[path.join(repoRoot,'scripts/pipeline/expo/native-build.mjs'),'--platform','android','--profile','publicdev-apk','--build-mode','local','--artifact-out',path.join(dir,'app.apk'),'--out',out,'--fingerprint-mode',mode === 'always' ? 'always' : 'if-changed','--interactive','false'],{cwd:repoRoot,env:{...process.env,PATH:`${bin}:${process.env.PATH}`,COMMAND_LOG:log,HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD:'0'},stdio:'pipe'});
  const result=JSON.parse(fs.readFileSync(out,'utf8'));
  assert.notEqual(result.skipped,true);
  assert.equal(result.fingerprintHash,hash);
  assert.equal(result.runtimeVersion,hash);
  const commands=fs.readFileSync(log,'utf8').trim().split('\n');
  assert.equal(commands.filter(line=>line.includes('fingerprint:generate')).length,1,'reuse the admitted fingerprint for the build');
  assert.equal(commands.filter(line=>line.startsWith('npx ')).length,1,'perform exactly one native build');
  if(mode === 'always') assert.ok(!commands.some(line=>line.startsWith('gh ')),'always mode does not query published fingerprints');
});

test('local all-platform release consumes each admitted skip result independently', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-fingerprint-mixed-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);
  const executable=(name,body)=>fs.writeFileSync(path.join(bin,name),`#!${process.execPath}\n${body}\n`,{mode:0o700});
  for(const manager of ['pnpm','yarn']) executable(manager,`console.log(JSON.stringify({hash:'raw',sources:[]}));`);
  for(const tool of ['fastlane','pod']) executable(tool,'');
  const metadata=createNativeFingerprintMetadata({platform:'android',profile:'publicdev',fingerprintHash:hash,runtimeVersion:hash});
  executable('gh',`console.log(JSON.stringify(process.argv[3].includes('/tags/') ? {assets:[{id:1,name:'native-fingerprint-android-publicdev.json'}]} : ${JSON.stringify(metadata)}));`);
  executable('npx',`require('node:fs').writeFileSync(process.argv[process.argv.indexOf('--output')+1],Buffer.alloc(1_100_000));`);
  execFileSync(process.execPath,[path.join(repoRoot,'scripts/pipeline/run.mjs'),'ui-mobile-release','--environment','dev','--action','native','--platform','all','--profile','publicdev','--native-build-mode','local','--build-json',path.join(dir,'build.json'),'--out-dir',dir,'--fingerprint-mode','if-changed','--secrets-source','env'],{cwd:repoRoot,env:{...process.env,PATH:`${bin}:${process.env.PATH}`,HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD:'0'},stdio:'pipe'});
  const android=JSON.parse(fs.readFileSync(path.join(dir,'build.android.json'),'utf8'));
  const ios=JSON.parse(fs.readFileSync(path.join(dir,'build.ios.json'),'utf8'));
  assert.equal(android.skipped,true);
  assert.notEqual(ios.skipped,true);
  assert.equal(fs.existsSync(ios.artifactPath),true);
});

test('failed APK publication never advances the published fingerprint baseline', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-fingerprint-publish-failed-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);
  const log=path.join(dir,'gh.log');
  fs.writeFileSync(path.join(bin,'gh'),`#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.COMMAND_LOG,process.argv.slice(2).join(' ')+'\\n');\nconsole.error('publication refused');\nprocess.exit(1);\n`,{mode:0o700});
  const metadata=createNativeFingerprintMetadata({platform:'android',profile:'publicdev-apk',fingerprintHash:hash,runtimeVersion:hash});
  const buildJson=path.join(dir,'build.json');fs.writeFileSync(buildJson,JSON.stringify({mode:'local',...metadata}));
  const apk=path.join(dir,'app.apk');fs.writeFileSync(apk,'apk');
  assert.throws(()=>execFileSync(process.execPath,[path.join(repoRoot,'scripts/pipeline/expo/publish-apk-release.mjs'),'--environment','dev','--apk-path',apk,'--build-json',buildJson,'--target-sha','a'.repeat(40)],{cwd:repoRoot,env:{...process.env,PATH:`${bin}:${process.env.PATH}`,COMMAND_LOG:log,GH_REPO:'happier-dev/happier'},stdio:'pipe'}));
  assert.doesNotMatch(fs.readFileSync(log,'utf8'),/release upload .*native-fingerprint/);
  const assetPath=path.join(dir,'native-fingerprint-android-publicdev-apk.json');
  assert.deepEqual(readReleasedNativeFingerprint({environment:'publicdev',platform:'android',profile:'publicdev-apk',capture:(_command,args)=>args[1].includes('/tags/') ? JSON.stringify({assets:[{id:1,name:path.basename(assetPath)}]}) : fs.readFileSync(assetPath,'utf8')}),metadata);
});

test('published native metadata refuses non-string runtime versions at the release boundary', () => {
  const metadata = createNativeFingerprintMetadata({ platform: 'android', profile: 'publicdev-apk', fingerprintHash: hash, runtimeVersion: hash });
  for (const runtimeVersion of [42, { value: hash }]) {
    assert.throws(() => readReleasedNativeFingerprint({
      environment: 'publicdev', platform: 'android', profile: 'publicdev-apk',
      capture: (_command, args) => JSON.stringify(args[1].includes('/tags/')
        ? { assets: [{ id: 1, name: 'native-fingerprint-android-publicdev-apk.json' }] }
        : { ...metadata, runtimeVersion }),
    }), /Invalid completed native build fingerprint metadata/);
  }
});

test('Dagger build metadata retains the runtime actually built by its child', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-fingerprint-dagger-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const executable = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  for (const manager of ['pnpm', 'yarn']) executable(manager, `console.log(JSON.stringify({ hash: 'raw', sources: [] }));`);
  executable('gh', `console.log(JSON.stringify({ assets: [] }));`);
  executable('git', `if (process.argv[2] !== 'ls-files') throw new Error('unexpected git operation');`);
  const childHash = 'b'.repeat(40);
  const childMetadata = createNativeFingerprintMetadata({ platform: 'android', profile: 'publicdev-apk', fingerprintHash: childHash, runtimeVersion: childHash });
  // Dagger is the OS boundary: return a completed child build whose dependency
  // resolution produced a different canonical fingerprint from host admission.
  executable('dagger', `
const fs = require('node:fs');
const path = require('node:path');
const arg = name => process.argv[process.argv.indexOf(name) + 1];
const output = arg('-o'); fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, arg('--artifact-name')), Buffer.alloc(1_100_000));
fs.writeFileSync(path.join(output, arg('--out-json-name')), JSON.stringify({ mode: 'local', ...${JSON.stringify(childMetadata)}, artifactPath: '/container/app.apk' }));
`);
  const out = path.join(dir, 'build.json');
  const artifact = path.join(dir, 'export', 'app.apk');
  const stdout = execFileSync(process.execPath, [path.join(repoRoot, 'scripts/pipeline/expo/native-build.mjs'), '--platform', 'android', '--profile', 'publicdev-apk', '--build-mode', 'local', '--local-runtime', 'dagger', '--artifact-out', artifact, '--out', out, '--fingerprint-mode', 'if-changed', '--interactive', 'false'], {
    cwd: repoRoot, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, EXPO_TOKEN: 'test-token', HAPPIER_EXPO_ANDROID_DAGGER_CONTAINER_PLATFORM: '' }, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(stdout, new RegExp(`current=${hash}`), 'host admission used its own fingerprint');
  const result = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(result.fingerprintHash, childHash);
  assert.equal(result.runtimeVersion, childHash);
  assert.equal(result.artifactPath, artifact);
});

// A certified candidate can predate the control fix. Its native helper must never run.
test('native orchestration uses trusted control against an older candidate', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-control-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'apps/ui'), { recursive: true });
  for (const file of ['package.json', 'eas.json']) fs.copyFileSync(path.join(repoRoot, 'apps/ui', file), path.join(dir, 'apps/ui', file));
  fs.mkdirSync(path.join(dir, 'scripts/pipeline/expo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts/pipeline/expo/native-build.mjs'), "throw new Error('candidate native helper ran');");
  const stdout = execFileSync(process.execPath, [path.join(repoRoot, 'scripts/pipeline/run.mjs'), 'ui-mobile-release', '--environment', 'dev', '--action', 'native', '--platform', 'ios', '--profile', 'publicdev', '--native-build-mode', 'local', '--dry-run', '--secrets-source', 'env'], {
    cwd: repoRoot, env: { ...process.env, HAPPIER_PIPELINE_REPO_ROOT: dir }, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(stdout, /expo native build/);
});

for (const outcome of ['success', 'failure', 'dry-run', 'no-wait', 'bootstrap']) test(`iOS baseline publication follows confirmed upload: ${outcome}`, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-baseline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'commands.log');
  const executable = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs = require('node:fs'); fs.appendFileSync(process.env.COMMAND_LOG, '${name} ' + process.argv.slice(2).join(' ') + '\\n');\n${body}\n`, { mode: 0o700 });
  executable('npx', `process.exit(${outcome === 'failure' ? 1 : 0});`);
  executable('gh', `if (${outcome === 'bootstrap'} && process.argv[2] === 'api') { console.error('gh: Not Found (HTTP 404)'); process.exit(1); } console.log(JSON.stringify({assets:[]}));`);
  const metadata = createNativeFingerprintMetadata({ platform:'ios', profile:'publicdev', fingerprintHash:hash, runtimeVersion:hash });
  const buildJson = path.join(dir, 'build.json'); fs.writeFileSync(buildJson, JSON.stringify({mode:'local', ...metadata}));
  const args = [path.join(repoRoot, 'scripts/pipeline/expo/submit.mjs'), '--environment','dev','--platform','ios','--id','exact-build','--build-json',buildJson,'--wait',outcome === 'no-wait' ? 'false' : 'true','--interactive','true', ...(outcome === 'dry-run' ? ['--dry-run'] : [])];
  const invoke = () => execFileSync(process.execPath, args, {cwd:repoRoot,env:{...process.env,CI:'',PATH:`${bin}:${process.env.PATH}`,COMMAND_LOG:log},stdio:'pipe'});
  if (outcome === 'failure') assert.throws(invoke); else invoke();
  const commands = fs.existsSync(log) ? fs.readFileSync(log,'utf8') : '';
  if (outcome === 'success' || outcome === 'bootstrap') {
    assert.match(commands,/submit .*--wait/);
    assert.match(commands,/release upload ui-mobile-dev .*native-fingerprint-ios-publicdev.json/);
    assert.ok(commands.indexOf('submit ') < commands.indexOf('release upload'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'native-fingerprint-ios-publicdev.json'), 'utf8')), metadata);
    if (outcome === 'bootstrap') assert.match(commands, /release create ui-mobile-dev/);
  } else assert.doesNotMatch(commands,/release upload/);
});

test('local iOS release publishes its build fingerprint after waited submission through the real pipeline', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-release-baseline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'commands.log');
  const executable = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs = require('node:fs'); fs.appendFileSync(process.env.COMMAND_LOG, '${name} ' + process.argv.slice(2).join(' ') + '\\n');\n${body}\n`, { mode: 0o700 });
  for (const manager of ['pnpm', 'yarn']) executable(manager, `console.log(JSON.stringify({ hash: 'raw', sources: [] }));`);
  for (const tool of ['fastlane', 'pod', 'unzip']) executable(tool, '');
  executable('gh', `console.log(JSON.stringify({ assets: [] }));`);
  executable('npx', `if (process.argv.includes('--output')) fs.writeFileSync(process.argv[process.argv.indexOf('--output') + 1], Buffer.alloc(1_100_000));`);
  const buildJson = path.join(dir, 'build.json');
  execFileSync(process.execPath, [path.join(repoRoot, 'scripts/pipeline/run.mjs'), 'ui-mobile-release', '--environment', 'dev', '--action', 'native_submit', '--platform', 'ios', '--profile', 'publicdev', '--native-build-mode', 'local', '--build-json', buildJson, '--out-dir', dir, '--fingerprint-mode', 'if-changed', '--testflight-distribution-mode', 'deferred', '--secrets-source', 'env'], {
    cwd: repoRoot, env: { ...process.env, CI: '', PIPELINE_INTERACTIVE: 'true', PATH: `${bin}:${process.env.PATH}`, COMMAND_LOG: log, HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '0' }, stdio: 'pipe',
  });
  const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'native-fingerprint-ios-publicdev.json'), 'utf8'));
  assert.equal(metadata.fingerprintHash, hash);
  const commands = fs.readFileSync(log, 'utf8');
  assert.match(commands, /submit .*--path .*--wait/);
  assert.ok(commands.indexOf('submit ') < commands.indexOf('release upload'));
});
