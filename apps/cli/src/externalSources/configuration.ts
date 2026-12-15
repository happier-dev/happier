import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { validateSources } from './eventStore';
import { validateMonitoring } from './monitoring';
import { validateExperience } from './experience';
import { validateTheme } from './theme';
import { validateAnimationSpeeds } from './animationSettings';
import type { SourceConfig } from './types';
export type ConfigurationFile = 'preferences' | 'sources';
export interface ConfigurationIssue { file: ConfigurationFile; code: 'invalid' | 'future-version' | 'io'; backups: string[] }
export interface ConfigurationBackup { id: string; createdAt: string }
const MAX_BYTES=1024*1024;
const names={preferences:'desktop-preferences.json',sources:'sources.json'};
const backupPattern=/^(preferences|sources)-(\d{13})-([0-9a-f-]{36})-([0-9a-f]{64})\.json$/;
class InvalidConfig extends Error { constructor(public code:'invalid'|'future-version'='invalid'){super('Invalid configuration');} }
function object(input:unknown):Record<string,unknown>{if(!input||typeof input!=='object'||Array.isArray(input)||![Object.prototype,null].includes(Object.getPrototypeOf(input)))throw new InvalidConfig();return input as Record<string,unknown>;}
function text(input:unknown):string{if(typeof input!=='string'||input.length>4096||input.includes('\0'))throw new InvalidConfig();return input;}
function mapping(input:unknown):Record<string,string>{const entries=Object.entries(object(input));if(entries.length>1000)throw new InvalidConfig();return Object.fromEntries(entries.map(([k,v])=>[text(k),text(v)]));}
export function validatePreferences(input:unknown):Record<string,unknown>{
 const raw=object(input),result:Record<string,unknown>={};
 for(const key of ['width','x','y'])if(Object.hasOwn(raw,key)){if(typeof raw[key]!=='number'||!Number.isFinite(raw[key]))throw new InvalidConfig();result[key]=raw[key];}
 if(Object.hasOwn(raw,'capsuleOpacity')){if(typeof raw.capsuleOpacity!=='number'||!Number.isFinite(raw.capsuleOpacity)||raw.capsuleOpacity<0||raw.capsuleOpacity>1)throw new InvalidConfig();result.capsuleOpacity=raw.capsuleOpacity;}
 if(Object.hasOwn(raw,'animationSpeeds'))result.animationSpeeds=validateAnimationSpeeds(raw.animationSpeeds);
 if(Object.hasOwn(raw,'theme'))result.theme=validateTheme(raw.theme);
 if(Object.hasOwn(raw,'petDirectory'))result.petDirectory=text(raw.petDirectory);
 if(Object.hasOwn(raw,'inboxes'))result.inboxes=mapping(raw.inboxes);
 if(Object.hasOwn(raw,'monitoring'))result.monitoring=validateMonitoring(raw.monitoring);
 if(Object.hasOwn(raw,'experience'))result.experience=validateExperience(raw.experience);
 if(Object.hasOwn(raw,'openCodeBridge')){if(typeof raw.openCodeBridge!=='boolean')throw new InvalidConfig();result.openCodeBridge=raw.openCodeBridge;}
 if(Object.hasOwn(raw,'launches')){const entries=Object.entries(object(raw.launches));if(entries.length>1000)throw new InvalidConfig();result.launches=Object.fromEntries(entries.map(([id,value])=>{text(id);const profile=object(value),safe:Record<string,unknown>={};for(const [key,v] of Object.entries(profile)){if(['appPath','appKey','sessionKey'].includes(key))safe[key]=text(v);else if(key==='sessionKeys')safe[key]=mapping(v);else throw new InvalidConfig();}return[id,safe];}));}
 return result;
}
function decode(file:ConfigurationFile,bytes:Buffer):{value:Record<string,unknown>|SourceConfig[];legacy:boolean}{
 try{const raw:unknown=JSON.parse(bytes.toString('utf8'));const record=Array.isArray(raw)?undefined:object(raw);if(record&&Object.hasOwn(record,'configVersion')&&record.configVersion!==1){if(typeof record.configVersion==='number'&&record.configVersion>1)throw new InvalidConfig('future-version');throw new InvalidConfig();}
 const legacy=!record||!Object.hasOwn(record,'configVersion');const value=file==='preferences'?validatePreferences(raw):validateSources(legacy?raw:record!.sources);return{value,legacy};
 }catch(error){if(error instanceof InvalidConfig)throw error;throw new InvalidConfig();}
}
function envelope(file:ConfigurationFile,value:Record<string,unknown>|SourceConfig[]){return file==='preferences'?{...value,configVersion:1}:{configVersion:1,sources:value};}
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
async function readBounded(file:string):Promise<Buffer|undefined>{
 let handle;try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Unsafe configuration file');if(stat.size>MAX_BYTES)throw new InvalidConfig();handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);const actual=await handle.stat();if(!actual.isFile()||actual.size>MAX_BYTES)throw new InvalidConfig();const bytes=Buffer.alloc(MAX_BYTES+1);let length=0;while(length<bytes.length){const part=await handle.read(bytes,length,bytes.length-length,null);if(!part.bytesRead)break;length+=part.bytesRead;}if(length>MAX_BYTES)throw new InvalidConfig();return bytes.subarray(0,length);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}finally{await handle?.close();}
}
/** Local, bounded configuration migration and explicit recovery. No session data is touched. */
export class ConfigRepository {
 private blocked=new Set<ConfigurationFile>();
 private initialized=false;
 private queue:Promise<unknown>=Promise.resolve();
 constructor(public readonly root:string){}
 private serial<T>(work:()=>Promise<T>):Promise<T>{const task=this.queue.then(work);this.queue=task.catch(()=>{});return task;}
 private target(file:ConfigurationFile){if(file!=='preferences'&&file!=='sources')throw new Error('Invalid configuration file');return path.join(this.root,names[file]);}
 private async backupDirectory(create=false){const dir=path.join(this.root,'config-backups');if(create)await fs.mkdir(dir,{recursive:true,mode:0o700});const stat=await fs.lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('Unsafe backup directory');return dir;}
 private async backups(file:ConfigurationFile):Promise<ConfigurationBackup[]>{this.target(file);let dir;try{dir=await this.backupDirectory();}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return[];throw error;}const result:ConfigurationBackup[]=[];const entries=await fs.readdir(dir);if(entries.length>1000)throw new Error('Too many backup entries');for(const id of entries){const match=backupPattern.exec(id);if(match?.[1]!==file)continue;try{const bytes=await readBounded(path.join(dir,id));if(bytes&&digest(bytes)===match[4]){decode(file,bytes);result.push({id,createdAt:new Date(Number(match[2])).toISOString()});}}catch{}}
 return result.sort((a,b)=>b.id.localeCompare(a.id));}
 listBackups(file:ConfigurationFile):Promise<ConfigurationBackup[]>{return this.serial(()=>this.backups(file));}
 private async backup(file:ConfigurationFile,bytes:Buffer){const dir=await this.backupDirectory(true);const id=`${file}-${Date.now()}-${randomUUID()}-${digest(bytes)}.json`;await fs.writeFile(path.join(dir,id),bytes,{flag:'wx',mode:0o600});const all=await this.backups(file);for(const old of all.slice(5))await fs.unlink(path.join(dir,old.id));}
 /** Damaged originals are evidence, never recovery candidates. Copy with constant memory. */
 private async quarantine(file:ConfigurationFile):Promise<void>{
  const dir=await this.backupDirectory(true),id=`quarantine-${file}-${Date.now()}-${randomUUID()}.bin`,destination=path.join(dir,id);
  let source:fs.FileHandle|undefined,output:fs.FileHandle|undefined,complete=false;
  try{
   source=await fs.open(this.target(file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const before=await source.stat();if(!before.isFile())throw new Error('Unsafe configuration original');
   output=await fs.open(destination,'wx',0o600);const chunk=Buffer.alloc(65536);let offset=0;
   while(offset<before.size){const {bytesRead}=await source.read(chunk,0,Math.min(chunk.length,before.size-offset),offset);if(!bytesRead)throw new Error('Original changed during preservation');let written=0;while(written<bytesRead){const part=await output.write(chunk,written,bytesRead-written,offset+written);if(!part.bytesWritten)throw new Error('Unable to preserve original');written+=part.bytesWritten;}offset+=bytesRead;}
   const after=await source.stat(),current=await fs.lstat(this.target(file));
   if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||current.isSymbolicLink()||current.ino!==before.ino||current.dev!==before.dev)throw new Error('Original changed during preservation');
   await output.sync();await output.close();output=undefined;complete=true;
  }finally{await source?.close();await output?.close();if(!complete)await fs.unlink(destination).catch(()=>{});}
  const pattern=new RegExp(`^quarantine-${file}-[0-9]{13}-[0-9a-f-]{36}\\.bin$`);
  const entries=(await fs.readdir(dir)).filter(name=>name!==id&&pattern.test(name)).sort().reverse();
  for(const old of entries.slice(4)){const target=path.join(dir,old),stat=await fs.lstat(target);if(stat.isFile()&&!stat.isSymbolicLink())await fs.unlink(target);}
 }
 private async preserveCurrent(file:ConfigurationFile):Promise<void>{
  let current:Buffer|undefined;
  try{current=await readBounded(this.target(file));}catch(error){if(error instanceof InvalidConfig){await this.quarantine(file);return;}throw error;}
  if(!current)return;
  try{decode(file,current);}catch(error){if(error instanceof InvalidConfig){await this.quarantine(file);return;}throw error;}
  await this.backup(file,current);
 }
 private async atomic(file:ConfigurationFile,value:unknown){const target=this.target(file);await fs.mkdir(this.root,{recursive:true,mode:0o700});const stat=await fs.lstat(target).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});if(stat&&(!stat.isFile()||stat.isSymbolicLink()))throw new Error('Unsafe configuration target');const bytes=Buffer.from(JSON.stringify(value));if(bytes.length>MAX_BYTES)throw new InvalidConfig();const tmp=path.join(this.root,`.configuration-${randomUUID()}.tmp`);try{await fs.writeFile(tmp,bytes,{flag:'wx',mode:0o600});await fs.rename(tmp,target);}finally{await fs.unlink(tmp).catch(()=>{});}}
 initialize(){return this.serial(async()=>{const result:{preferences:Record<string,unknown>;sources:SourceConfig[]|undefined;issues:ConfigurationIssue[]}={preferences:{},sources:undefined,issues:[]};this.blocked.clear();for(const file of ['preferences','sources'] as const){try{const bytes=await readBounded(this.target(file));if(!bytes)continue;const parsed=decode(file,bytes);if(parsed.legacy){await this.backup(file,bytes);await this.atomic(file,envelope(file,parsed.value));}if(file==='preferences')result.preferences=parsed.value as Record<string,unknown>;else result.sources=parsed.value as SourceConfig[];}catch(error){this.blocked.add(file);let backups:string[]=[];try{backups=(await this.backups(file)).map(b=>b.id);}catch{}result.issues.push({file,code:error instanceof InvalidConfig?error.code:'io',backups});}}this.initialized=true;return result;});}
 private save(file:ConfigurationFile,input:unknown){return this.serial(async()=>{if(!this.initialized||this.blocked.has(file))throw new Error('Configuration is read-only');const value=file==='preferences'?validatePreferences(input):validateSources(input);try{const current=await readBounded(this.target(file));if(current){const parsed=decode(file,current);if(parsed.legacy)await this.backup(file,current);}await this.atomic(file,envelope(file,value));}catch(error){this.blocked.add(file);throw error;}});}
 savePreferences(value:unknown):Promise<void>{return this.save('preferences',value);}
 saveSources(value:unknown):Promise<void>{return this.save('sources',value);}
 restore(file:ConfigurationFile,id:string):Promise<void>{return this.serial(async()=>{this.target(file);if(typeof id!=='string'||backupPattern.exec(id)?.[1]!==file)throw new Error('Invalid backup ID');const entry=(await this.backups(file)).find(b=>b.id===id);if(!entry)throw new Error('Unknown backup');const dir=await this.backupDirectory();const bytes=await readBounded(path.join(dir,id));if(!bytes||digest(bytes)!==backupPattern.exec(id)![4])throw new Error('Invalid backup');const parsed=decode(file,bytes);await this.preserveCurrent(file);await this.atomic(file,envelope(file,parsed.value));this.blocked.delete(file);});}
}
