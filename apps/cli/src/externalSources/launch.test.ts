import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  codexSessionURL, inspectApplication, launchCapability, verifiedApplication, verifiedSession, resolveInstalledApplication,
  type ApplicationEvidence,
} from './launch';

const session = '12345678-1234-4234-8234-123456789abc';
const otherSession = '87654321-4321-4321-8321-cba987654321';
const native = process.platform === 'darwin' || process.platform === 'win32';
const key = 'a'.repeat(64);
// Pure capability fixtures explicitly describe the platform their paths belong to.
const mac: ApplicationEvidence = { adapter: 'codex', platform: 'darwin', appPath: '/Applications/Codex.app', key };
const win: ApplicationEvidence = { adapter: 'codex', platform: 'win32', appPath: 'C:\\Program Files\\中文 tools\\Codex.exe', key };

const testRoots: string[] = [];
afterEach(async () => { for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(_t: unknown, name = 'Codex') {
  const root = await mkdtemp(path.join(tmpdir(), 'launch 中文 spaces '));
  testRoots.push(root);
  const appPath = path.join(root, process.platform === 'win32' ? `${name}.exe` : `${name}.app`);
  const metadata = process.platform === 'win32' ? appPath : path.join(appPath, 'Contents', 'Info.plist');
  if (process.platform !== 'win32') await mkdir(path.dirname(metadata), { recursive: true });
  await writeFile(metadata, 'fixture application metadata');
  return { root, appPath, metadata };
}

test('inspection rejects missing, relative, control and scheme paths with a fixed safe error', async () => {
  for (const appPath of ['', 'Codex.app', '/missing/Codex.app', 'codex://threads/new', 'file:///Applications/Codex.app', '/tmp/Codex\0.app', '/tmp/Codex\n.app', '/tmp/Codex\u007f.app', '/tmp/Codex\u0085.app']) {
    await assert.rejects(inspectApplication('codex', appPath), { message: 'Application verification failed' });
  }
});

test('inspection fails closed on unsupported platforms and adapter names', async () => {
  await assert.rejects(inspectApplication('codex', '/Applications/Codex.app', 'linux'), { message: 'Application verification failed' });
  await assert.rejects(inspectApplication('unknown', '/Applications/Codex.app', 'darwin'), { message: 'Application verification failed' });
});

test('inspection fingerprints real native applications in paths with spaces and Chinese', { skip: !native }, async t => {
  const { appPath } = await fixture(t);
  const evidence = await inspectApplication('codex', appPath);
  assert.deepEqual(evidence, { adapter: 'codex', platform: process.platform, appPath: await realpath(appPath), key: evidence.key });
  assert.match(evidence.key, /^[0-9a-f]{64}$/);
  assert.deepEqual(await inspectApplication('codex', appPath), evidence);
});

test('inspection accepts only adapter-specific application names', { skip: !native }, async t => {
  for (const [adapter, name] of [['codex', 'ChatGPT'], ['codex', 'Codex'], ['claude-code', 'Claude'], ['cowork', 'Claude'], ['claude-cowork', 'Claude'], ['opencode', 'OpenCode'], ['custom', 'My 中文 app']]) {
    const { appPath } = await fixture(t, name);
    assert.equal((await inspectApplication(adapter, appPath)).adapter, adapter);
    if (adapter !== 'custom') await assert.rejects(inspectApplication(adapter, (await fixture(t, 'Wrong')).appPath));
  }
});

test('inspection rejects a file pretending to be an app and a directory pretending to be an exe', { skip: !native }, async t => {
  const { root } = await fixture(t);
  const fakeApp = path.join(root, 'fake', 'Codex.app');
  await mkdir(path.dirname(fakeApp));
  await writeFile(fakeApp, 'not a bundle');
  await assert.rejects(inspectApplication('codex', fakeApp, 'darwin'));
  const fakeExe = path.join(root, 'fake-exe', 'Codex.exe');
  await mkdir(path.dirname(fakeExe));
  await mkdir(fakeExe);
  await assert.rejects(inspectApplication('codex', fakeExe, 'win32'));
});

test('Darwin requires Info.plist to be a regular file', { skip: process.platform !== 'darwin' }, async t => {
  const { appPath, metadata } = await fixture(t);
  await rm(metadata);
  await assert.rejects(inspectApplication('codex', appPath));
  await mkdir(metadata);
  await assert.rejects(inspectApplication('codex', appPath));
});

test('inspection normalizes symlinks and binds evidence to the real application name', { skip: process.platform !== 'darwin' }, async t => {
  const { root, appPath } = await fixture(t);
  const alias = path.join(root, 'alias.app');
  await symlink(appPath, alias);
  assert.deepEqual(await inspectApplication('codex', alias), await inspectApplication('codex', appPath));
  const wrong = await fixture(t, 'Wrong');
  const disguised = path.join(wrong.root, 'Codex.app');
  await symlink(wrong.appPath, disguised);
  await assert.rejects(inspectApplication('codex', disguised));
});

test('metadata changes invalidate both application and session verification', { skip: !native }, async t => {
  const { appPath, metadata } = await fixture(t);
  const evidence = await inspectApplication('codex', appPath);
  const profile = verifiedSession(verifiedApplication({}, evidence), evidence, session);
  await writeFile(metadata, 'changed metadata with a different length');
  await utimes(metadata, new Date(1000), new Date(2000));
  const changed = await inspectApplication('codex', appPath);
  assert.notEqual(changed.key, evidence.key);
  assert.deepEqual(launchCapability('codex', session, profile, changed), { level: 'unsupported' });
});

test('fingerprints bind adapter and canonical application path', { skip: !native }, async t => {
  const { appPath } = await fixture(t);
  const evidence = await inspectApplication('codex', appPath);
  assert.notEqual((await inspectApplication('custom', appPath)).key, evidence.key);
  const other = await fixture(t);
  assert.notEqual((await inspectApplication('codex', other.appPath)).key, evidence.key);
});

test('Codex URLs accept only complete UUIDs and never accept injected URI components', () => {
  assert.equal(codexSessionURL('codex', session), `codex://threads/${session}`);
  for (const id of ['', 'new', 'session-1', ` ${session}`, `${session}\n`, `${session}/new`, `${session}?q=1`, `${session}#new`, `codex://threads/${session}`, `../${session}`, `${session}%2fnew`]) {
    assert.equal(codexSessionURL('codex', id), undefined, id);
  }
  for (const adapter of ['custom', 'claude-code', 'cowork', 'claude-cowork', 'opencode', 'unknown']) {
    assert.equal(codexSessionURL(adapter, session), undefined);
  }
});

test('unverified, stale or mismatched evidence cannot enable application launch', () => {
  const profile = { appPath: mac.appPath, appKey: key };
  for (const candidate of [{}, { appPath: mac.appPath }, { appKey: key }, { ...profile, appKey: 'b'.repeat(64) }, { ...profile, appPath: '/Applications/Other.app' }]) {
    assert.deepEqual(launchCapability('codex', session, candidate, mac), { level: 'unsupported' });
  }
  assert.deepEqual(launchCapability('codex', session, profile), { level: 'unsupported' });
  assert.deepEqual(launchCapability('claude-code', session, profile, mac), { level: 'unsupported' });
  assert.deepEqual(launchCapability('codex', session, profile, { ...mac, platform: 'linux' }), { level: 'unsupported' });
});

test('application verification clears all old session confirmation and uses canonical evidence', () => {
  assert.deepEqual(verifiedApplication({ appPath: '/old.app', appKey: 'old', sessionKey: 'old', sessionKeys: { [session]: 'old' } }, mac), { appPath: mac.appPath, appKey: key });
  const profile = verifiedApplication({}, mac);
  assert.deepEqual(launchCapability('codex', session, profile, mac), { level: 'application', path: mac.appPath });
});

test('explicit matching session confirmation enables only its verified session', () => {
  const profile = verifiedSession(verifiedApplication({}, mac), mac, session);
  assert.ok(profile.sessionKeys?.[session]);
  assert.deepEqual(launchCapability('codex', session, profile, mac), { level: 'session', path: mac.appPath, url: `codex://threads/${session}` });
  assert.deepEqual(launchCapability('codex', otherSession, profile, mac), { level: 'application', path: mac.appPath });
  assert.deepEqual(launchCapability('codex', 'new', profile, mac), { level: 'application', path: mac.appPath });
});

test('session confirmation requires prior matching application verification and valid Codex UUID', () => {
  for (const profile of [{}, { appPath: mac.appPath }, { appPath: '/different.app', appKey: key }, { appPath: mac.appPath, appKey: 'stale' }]) {
    assert.throws(() => verifiedSession(profile, mac, session));
  }
  assert.throws(() => verifiedSession(verifiedApplication({}, mac), mac, 'new'));
  const custom = { ...mac, adapter: 'custom', appPath: '/Applications/Anything.app' };
  assert.throws(() => verifiedSession(verifiedApplication({}, custom), custom, session));
  assert.deepEqual(launchCapability('custom', session, verifiedApplication({}, custom), custom), { level: 'application', path: custom.appPath });
});

test('Windows capability uses explicit Windows evidence and rejects path/source substitutions', () => {
  const profile = verifiedSession(verifiedApplication({}, win), win, session);
  assert.deepEqual(launchCapability('codex', session, profile, win), { level: 'session', path: win.appPath, url: `codex://threads/${session}` });
  assert.deepEqual(launchCapability('codex', session, { ...profile, appPath: 'C:\\Other\\Codex.exe' }, win), { level: 'unsupported' });
  assert.deepEqual(launchCapability('opencode', session, profile, win), { level: 'unsupported' });
});

test('legacy sessionKey does not grant precision and multiple session confirmations remain independent', () => {
  const application = verifiedApplication({}, mac);
  assert.deepEqual(launchCapability('codex', session, { ...application, sessionKey: key }, mac), { level: 'application', path: mac.appPath });
  const first = verifiedSession(application, mac, session);
  const both = verifiedSession(first, mac, otherSession);
  assert.notEqual(both.sessionKeys?.[session], both.sessionKeys?.[otherSession]);
  for (const id of [session, otherSession]) assert.equal(launchCapability('codex', id, both, mac).level, 'session');
  assert.deepEqual(first.sessionKeys && Object.keys(first.sessionKeys), [session]);
});

test('session confirmation caps retained UUIDs to 1000 and retains the newest', () => {
  let profile = verifiedApplication({}, mac);
  const ids = Array.from({ length: 1001 }, (_, i) => `12345678-1234-4234-8234-${String(i).padStart(12, '0')}`);
  for (const id of ids) profile = verifiedSession(profile, mac, id);
  assert.equal(Object.keys(profile.sessionKeys!).length, 1000);
  assert.equal(launchCapability('codex', ids[0], profile, mac).level, 'application');
  assert.equal(launchCapability('codex', ids[1000], profile, mac).level, 'session');
});

async function officialMacBundle(root:string,name:string,bundleId='com.openai.codex') {
 const appPath=path.join(root,`${name}.app`);await mkdir(path.join(appPath,'Contents'),{recursive:true});
 await writeFile(path.join(appPath,'Contents','Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string><key>CFBundleExecutable</key><string>ChatGPT</string></dict></plist>`);
 return appPath;
}
test('official Codex Desktop branding is verified by bundle identity and retains launch evidence', {skip:process.platform!=='darwin'},async t=>{
 const {root}=await fixture(t);
 const appPath=await officialMacBundle(root,'Codex Desktop');
 const evidence=await inspectApplication('codex',appPath,'darwin');
 assert.equal(evidence.appPath,await realpath(appPath));
 assert.equal(launchCapability('codex',session,verifiedApplication({},evidence),evidence).level,'application');
 await assert.rejects(inspectApplication('opencode',appPath,'darwin'));
 const malformed=await officialMacBundle(root,'Malformed Codex');
 await writeFile(path.join(malformed,'Contents','Info.plist'),'not a plist: <key>CFBundleIdentifier</key><string>com.openai.codex</string>');
 await assert.rejects(inspectApplication('codex',malformed,'darwin'));
 await assert.rejects(inspectApplication('codex',await officialMacBundle(root,'Wrong Desktop','com.example.untrusted'),'darwin'));
 await assert.rejects(inspectApplication('codex',await officialMacBundle(root,'Codex Helper','com.openai.codex.helper'),'darwin'));
});
test('resolver discovers the official ChatGPT-hosted Codex app after an invalid configured path', {skip:process.platform!=='darwin'},async t=>{
 const {root}=await fixture(t),applications=path.join(root,'Applications');await mkdir(applications);
 const appPath=await officialMacBundle(applications,'ChatGPT');
 const result=await resolveInstalledApplication('codex',path.join(root,'Missing.app'),'darwin',root,{applicationDirectories:[applications],runningExecutables:[]});
 assert.equal(result?.appPath,await realpath(appPath));
});
test('resolver retains a valid configured app and otherwise finds a relocated running official host', {skip:process.platform!=='darwin'},async t=>{
 const {root,appPath}=await fixture(t),relocated=await officialMacBundle(path.join(root,'Relocated'),'Team Codex Desktop');
 const executable=path.join(relocated,'Contents','Frameworks','Codex Helper.app','Contents','MacOS','Codex Helper');
 const options={applicationDirectories:[],runningExecutables:[executable]};
 assert.equal((await resolveInstalledApplication('codex',appPath,'darwin',root,options))?.appPath,await realpath(appPath));
 assert.equal((await resolveInstalledApplication('codex',undefined,'darwin',root,options))?.appPath,await realpath(relocated));
});
test('resolver rejects unrelated lookalikes and helper bundle identities instead of opening arbitrary apps', {skip:process.platform!=='darwin'},async t=>{
 const {root}=await fixture(t),applications=path.join(root,'Applications');await mkdir(applications);
 await officialMacBundle(applications,'Codex Desktop','com.example.untrusted');
 await officialMacBundle(applications,'ChatGPT','com.example.untrusted');
 const helper=await officialMacBundle(root,'Codex Helper','com.openai.codex.helper');
 const options={applicationDirectories:[applications],runningExecutables:[path.join(helper,'Contents','MacOS','Codex Helper')]};
 assert.equal(await resolveInstalledApplication('codex',undefined,'darwin',root,options),undefined);
 assert.equal(await resolveInstalledApplication('unknown',undefined,'darwin',root,options),undefined);
 assert.equal(await resolveInstalledApplication('codex',undefined,'linux',root,options),undefined);
});
