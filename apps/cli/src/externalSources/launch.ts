import { createHash } from 'node:crypto';
import { lstat, realpath, stat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

import type {LaunchProfile,ApplicationEvidence as CoreApplicationEvidence} from './launchTypes';
export type {LaunchProfile} from './launchTypes';
export type ApplicationEvidence=CoreApplicationEvidence & {bundleIdentifier?:string};

const controls = /[\u0000-\u001f\u007f-\u009f]/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function applicationPath(adapter: string, appPath: string, platform: string): boolean {
  if (typeof appPath !== 'string' || controls.test(appPath)) return false;
  const paths = platform === 'darwin' ? path.posix : platform === 'win32' ? path.win32 : undefined;
  if (!paths || !paths.isAbsolute(appPath)) return false;
  const extension = platform === 'darwin' ? '.app' : '.exe';
  const basename = paths.basename(appPath).toLowerCase();
  if (!basename.endsWith(extension)) return false;
  const name = basename.slice(0, -extension.length);
  switch (adapter) {
    case 'codex': return name === 'codex' || name === 'chatgpt';
    case 'claude-code':
    case 'cowork':
    case 'claude-cowork': return name === 'claude';
    case 'opencode': return name === 'opencode';
    case 'custom': return name.length > 0;
    default: return false;
  }
}

const execute=promisify(execFile);
const trustedCodexBundle='com.openai.codex';
function bundleMatches(adapter:string,id:unknown):boolean{return adapter==='codex'&&id===trustedCodexBundle;}
async function bundleIdentifier(appPath:string):Promise<string|undefined>{
 try{
  const file=path.join(appPath,'Contents','Info.plist'),metadata=await lstat(file);
  if(!metadata.isFile()||metadata.size>262144)return undefined;
  if(process.platform!=='darwin')return undefined;
  const result=await execute('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',file],{timeout:1500,maxBuffer:4096,windowsHide:true});
  return result.stdout.trim();
 }catch{return undefined;}
}
function identityEvidence(evidence:ApplicationEvidence):boolean{
 return evidence.platform==='darwin'&&typeof evidence.appPath==='string'&&!controls.test(evidence.appPath)&&path.posix.isAbsolute(evidence.appPath)&&evidence.appPath.toLowerCase().endsWith('.app')&&bundleMatches(evidence.adapter,evidence.bundleIdentifier);
}

function validEvidence(evidence: ApplicationEvidence): boolean {
  return typeof evidence.key === 'string' && /^[0-9a-f]{64}$/.test(evidence.key)
    && (applicationPath(evidence.adapter, evidence.appPath, evidence.platform)||identityEvidence(evidence));
}

function matchesApplication(profile: LaunchProfile, evidence: ApplicationEvidence): boolean {
  return validEvidence(evidence) && profile.appKey === evidence.key && profile.appPath === evidence.appPath;
}

function sessionFingerprint(evidence: ApplicationEvidence, sessionId: string): string {
  return createHash('sha256').update(JSON.stringify([evidence.key, evidence.adapter, sessionId])).digest('hex');
}

/** Reads bundle metadata with the system plist parser; never invokes the application. */
export async function inspectApplication(adapter: string, appPath: string, platform: NodeJS.Platform = process.platform): Promise<ApplicationEvidence> {
  try {
    const paths = platform === 'darwin' ? path.posix : platform === 'win32' ? path.win32 : undefined;
    // Validate raw input before handing it to the filesystem. The real target name is checked below.
    if (!paths || typeof appPath !== 'string' || controls.test(appPath) || !paths.isAbsolute(appPath)) throw new Error();
    const canonical = await realpath(appPath);
    const named=applicationPath(adapter,canonical,platform);
    let identifier:string|undefined;
    if(!named){
      if(platform!=='darwin'||!canonical.toLowerCase().endsWith('.app'))throw new Error();
      identifier=await bundleIdentifier(canonical);if(!bundleMatches(adapter,identifier))throw new Error();
    }
    let metadataPath = canonical;
    if (platform === 'darwin') {
      if (!(await stat(canonical)).isDirectory()) throw new Error();
      metadataPath = paths.join(canonical, 'Contents', 'Info.plist');
    }
    const metadata = await lstat(metadataPath, { bigint: true });
    if (!metadata.isFile()) throw new Error();
    const key = createHash('sha256').update(JSON.stringify([
      adapter, platform, canonical,
      metadata.mtimeNs.toString(), metadata.size.toString(), metadata.ino.toString(), metadata.dev.toString(),
    ])).digest('hex');
    return { key, appPath: canonical, adapter, platform,...identifier?{bundleIdentifier:identifier}:{} };
  } catch {
    // Do not expose user paths or OS diagnostics in validation failures.
    throw new Error('Application verification failed');
  }
}

export function codexSessionURL(adapter: string, sessionId: string): string | undefined {
  return adapter === 'codex' && typeof sessionId === 'string' && sessionId.length === 36 && uuid.test(sessionId)
    ? `codex://threads/${sessionId}` : undefined;
}

export function launchCapability(adapter: string, sessionId: string, profile: LaunchProfile, evidence?: ApplicationEvidence): { level: 'unsupported' | 'application' | 'session'; path?: string; url?: string } {
  if (!evidence || adapter !== evidence.adapter || !matchesApplication(profile, evidence)) return { level: 'unsupported' };
  const url = codexSessionURL(adapter, sessionId);
  if (url && profile.sessionKeys?.[sessionId] === sessionFingerprint(evidence, sessionId)) {
    return { level: 'session', path: evidence.appPath, url };
  }
  return { level: 'application', path: evidence.appPath };
}

/** Call only after the OS reports successful application opening. Clears every session confirmation. */
export function verifiedApplication(profile: LaunchProfile, evidence: ApplicationEvidence): LaunchProfile {
  if (!validEvidence(evidence)) throw new Error('Application verification failed');
  return { appPath: evidence.appPath, appKey: evidence.key };
}

/** Call only after the user confirms that this exact session opened in the selected application. */
export function verifiedSession(profile: LaunchProfile, evidence: ApplicationEvidence, sessionId: string): LaunchProfile {
  if (!matchesApplication(profile, evidence) || !codexSessionURL(evidence.adapter, sessionId)) {
    throw new Error('Session verification failed');
  }
  const entries = Object.entries(profile.sessionKeys ?? {})
    .filter(([id, value]) => id !== sessionId && codexSessionURL(evidence.adapter, id) !== undefined
      && value === sessionFingerprint(evidence, id))
    .slice(-999);
  return {
    appPath: evidence.appPath,
    appKey: evidence.key,
    sessionKeys: Object.fromEntries([...entries, [sessionId, sessionFingerprint(evidence, sessionId)]]),
  };
}

export interface ApplicationDiscoveryOptions {
 applicationDirectories?:readonly string[];
 runningExecutables?:readonly string[];
}
/** Discover installed hosts without opening them or reading command arguments/user data. */
export async function resolveInstalledApplication(adapter:string,configuredPath?:string,platform:NodeJS.Platform=process.platform,home=homedir(),options:ApplicationDiscoveryOptions={}):Promise<ApplicationEvidence|undefined>{
 if(configuredPath)try{return await inspectApplication(adapter,configuredPath,platform);}catch{}
 if(platform!=='darwin')return undefined;
 const names=adapter==='codex'?['Codex.app','Codex Desktop.app','ChatGPT.app']:adapter==='opencode'?['OpenCode.app']:['claude-code','cowork','claude-cowork'].includes(adapter)?['Claude.app']:[];
 if(!names.length)return undefined;
 const directories=options.applicationDirectories??['/Applications',path.join(home,'Applications')];
 const candidates:string[]=[];
 for(const directory of directories){
  for(const name of names)candidates.push(path.join(directory,name));
  if(adapter==='codex')try{for(const name of (await readdir(directory)).filter(name=>name.toLowerCase().endsWith('.app')).slice(0,1024))candidates.push(path.join(directory,name));}catch{}
 }
 let running=options.runningExecutables;
 if(adapter==='codex'&&running===undefined&&process.platform==='darwin')try{
  const result=await execute('/bin/ps',['-axo','comm='],{timeout:1500,maxBuffer:2*1024*1024,windowsHide:true});
  running=result.stdout.split('\n');
 }catch{}
 if(adapter==='codex')for(const executable of running??[]){
  // Use the outermost bundle: helper/renderer/CLI bundles are not desktop hosts.
  const app=executable.trim().match(/^(.*?\.app)(?:\/|$)/)?.[1];if(app)candidates.push(app);
 }
 for(const candidate of new Set(candidates))try{
  const canonical=await realpath(candidate);
  if(adapter==='codex'&&!bundleMatches(adapter,await bundleIdentifier(canonical)))continue;
  return await inspectApplication(adapter,canonical,platform);
 }catch{}
 return undefined;
}
