import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { EventKind, PetEvent, SessionState, SourceConfig, Snapshot } from './types';
import { sanitizeTitle } from './title';
export type { EventKind, PetEvent, SessionState, SourceConfig, Snapshot } from './types';
const kinds = new Set<EventKind>(['started','waiting','resumed','completed','failed','cancelled']);
export function defaultRoot(platform: NodeJS.Platform = process.platform, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
 if (platform === 'win32') return path.win32.join(env.APPDATA ?? path.win32.join(home,'AppData','Roaming'),'SourcePet Desktop');
 return platform === 'darwin' ? path.posix.join(home,'Library','Application Support','SourcePet Desktop') : path.posix.join(env.XDG_CONFIG_HOME ?? path.posix.join(home,'.config'),'SourcePet Desktop');
}
function identifier(value: unknown): value is string { return typeof value==='string' && value.length>0 && Buffer.byteLength(value)<=1024 && !value.includes('\0'); }
export function timestamp(value: unknown): number {
 const result = typeof value==='number' ? value : typeof value==='string' ? Date.parse(value)/1000 : NaN;
 if (!Number.isFinite(result) || !Number.isFinite(new Date(result * 1000).getTime())) throw new Error('Invalid event timestamp'); return result;
}
export function validateEvent(input: unknown): PetEvent {
 const e = input as PetEvent;
 if (!e || e.protocolVersion!==1 || ![e.eventId,e.sourceId,e.sessionId,e.runId].every(identifier) || !Number.isSafeInteger(e.sequence) || e.sequence<1 || !kinds.has(e.kind)) throw new Error('Invalid event');
 const title=sanitizeTitle(e.title);
 return {protocolVersion:1,eventId:e.eventId,sourceId:e.sourceId,sessionId:e.sessionId,runId:e.runId,sequence:e.sequence,occurredAt:timestamp(e.occurredAt),kind:e.kind,...title!==undefined?{title}:{}};
}
export function makeEvent(e: Omit<PetEvent,'protocolVersion'|'eventId'|'occurredAt'> & Partial<Pick<PetEvent,'protocolVersion'|'eventId'|'occurredAt'>>): PetEvent {
 return validateEvent({protocolVersion:1,eventId:randomUUID(),occurredAt:(performance.timeOrigin+performance.now())/1000,...e});
}
export function validateSources(input: unknown): SourceConfig[] {
 if (!Array.isArray(input)) throw new Error('Invalid sources');
 const ids = new Set<string>();
 return input.map((s: SourceConfig)=>{
  if (!s || !identifier(s.id) || ids.has(s.id) || typeof s.name!=='string' || !s.name.trim() || typeof s.adapter!=='string' || !s.adapter || typeof s.color!=='string' || !/^#[0-9a-f]{6}$/i.test(s.color) || typeof s.enabled!=='boolean') throw new Error('Invalid source configuration');
  ids.add(s.id); return {id:s.id,name:s.name,color:s.color,adapter:s.adapter,enabled:s.enabled};
 });
}
export async function prepare(root: string): Promise<void> { await mkdir(root,{recursive:true,mode:0o700}); }
export async function atomicJSON(file: string, value: unknown): Promise<void> {
 await prepare(path.dirname(file)); const tmp=path.join(path.dirname(file),`.${randomUUID()}.tmp`);
 try { await writeFile(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'}); await rename(tmp,file); }
 finally { await unlink(tmp).catch(()=>{}); }
}
export async function readJSON(file: string): Promise<unknown | undefined> {
 try { return JSON.parse(await readFile(file,'utf8')); } catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') return undefined; throw error; }
}
export async function writeEvent(root: string, event: PetEvent): Promise<void> {
 const safe=validateEvent(event), data=JSON.stringify(safe); if (Buffer.byteLength(data)>65536) throw new Error('Oversized event');
 await atomicJSON(path.join(root,'inbox',`${randomUUID()}.json`),safe);
}
export interface StoredCoreSnapshot {
 sessions: SessionState[];
 pending: PetEvent[];
 notificationTransitions: SessionState[];
}
export function parseStoredCoreSnapshot(raw: unknown, outboxLimit = 1000): StoredCoreSnapshot {
 if(raw===undefined)return {sessions:[],pending:[],notificationTransitions:[]};
 const data=raw as Snapshot;
 if (!Array.isArray(raw) && (!data || data.version!==1)) throw new Error('Unsupported stored snapshot version');
 const sessions=Array.isArray(raw)?raw:data.sessions;
 if (!Array.isArray(sessions)) throw new Error('Invalid stored snapshot');
 const pending=Array.isArray(data.pending)?data.pending.map(validateEvent).slice(-1000):[];
 if(data.notificationTransitions!==undefined&&!Array.isArray(data.notificationTransitions))throw new Error('Invalid notification outbox');
 const notificationTransitions=(data.notificationTransitions??[]).map(loadState);
 if(notificationTransitions.length>outboxLimit||notificationTransitions.some(s=>!terminal(s.kind)))throw new Error('Invalid notification outbox');
 return {sessions:sessions.map(loadState).slice(0,1000),pending,notificationTransitions};
}
/** Read and validate a stored snapshot without mutating the source directory. */
export async function readStoredCoreSnapshot(root: string, outboxLimit = 1000): Promise<StoredCoreSnapshot> {
 return parseStoredCoreSnapshot(await readJSON(path.join(root,'sessions.json')), outboxLimit);
}
const terminal = (kind: EventKind): boolean => ['completed','failed','cancelled'].includes(kind);
function transitionKey(s: SessionState): string { return JSON.stringify([s.sourceId,s.sessionId,s.runId,s.kind]); }
function sessionKey(source: string, session: string): string { return `${source}\0${session}`; }
function loadState(raw: unknown): SessionState {
 const s=raw as SessionState;
 if (!s || !identifier(s.sourceId) || !identifier(s.sessionId) || !identifier(s.runId) || !Number.isSafeInteger(s.sequence) || s.sequence<1 || !kinds.has(s.kind)) throw new Error('Invalid stored session');
 const title=sanitizeTitle(s.title);
 return {id:sessionKey(s.sourceId,s.sessionId),sourceId:s.sourceId,sessionId:s.sessionId,runId:s.runId,sequence:s.sequence,kind:s.kind,updatedAt:timestamp(s.updatedAt),retiredRuns:Array.isArray(s.retiredRuns)?s.retiredRuns.filter(identifier).slice(-128):[],eventIds:Array.isArray(s.eventIds)?s.eventIds.filter(identifier).slice(-128):[],...title!==undefined?{title}:{}};
}
export class CoreStore {
 public sessions: SessionState[] = [];
 public acceptedTransitions: SessionState[] = [];
 public rejectedEvents=0;
 public cleanupErrors=0;
 private pending: PetEvent[]=[];
 private notificationOutbox: SessionState[]=[];
 /** Durable terminal transitions awaiting a successful notification ledger observation. */
 get notificationTransitions(): SessionState[] { return structuredClone(this.notificationOutbox); }
 private loaded=false;
 private queue: Promise<unknown>=Promise.resolve();
 constructor(public readonly root: string=defaultRoot(), private readonly outboxLimit=1000) {
  if(!Number.isSafeInteger(outboxLimit)||outboxLimit<1)throw new Error('Invalid notification outbox limit');
 }
 async loadSources(): Promise<SourceConfig[]> { const data=await readJSON(path.join(this.root,'sources.json')); if(data===undefined)return [];if(Array.isArray(data))return validateSources(data);const envelope=data as {configVersion?:unknown;sources?:unknown};if(!envelope||envelope.configVersion!==1)throw new Error('Unsupported source configuration version');return validateSources(envelope.sources); }
 async saveSources(sources: SourceConfig[]): Promise<void> { await atomicJSON(path.join(this.root,'sources.json'),validateSources(sources)); }
 private async load(): Promise<void> {
  if (this.loaded) return;
  const snapshot=await readStoredCoreSnapshot(this.root,this.outboxLimit);
  this.sessions=snapshot.sessions;
  this.pending=snapshot.pending;
  this.notificationOutbox=snapshot.notificationTransitions;
  this.loaded=true;
 }
 consumeEvents(sources: SourceConfig[]): Promise<SessionState[]> {
  const task=this.queue.then(()=>{this.acceptedTransitions=[];return this.consume(validateSources(sources));}); this.queue=task.catch(()=>{}); return task;
 }
 /** Ack only the observed batch after the ledger persisted its reservations/baseline.
  * Delivery failure is already reserved by the ledger and is safe to acknowledge.
  * A storage error must leave the batch unacknowledged for a later observation.
  */
 acknowledgeNotificationTransitions(transitions: SessionState[]): Promise<void> {
  const keys=new Set(transitions.map(transitionKey));
  const task=this.queue.then(async()=>{
   await this.load();
   const next=this.notificationOutbox.filter(s=>!keys.has(transitionKey(s)));
   if(next.length===this.notificationOutbox.length)return;
   await this.saveSnapshot(next);
   this.notificationOutbox=next;
  });
  this.queue=task.catch(()=>{});return task;
 }
 private saveSnapshot(notificationTransitions=this.notificationOutbox): Promise<void> {
  return atomicJSON(path.join(this.root,'sessions.json'),{version:1,sessions:this.sessions,pending:this.pending,notificationTransitions} satisfies Snapshot);
 }
 private async consume(sources: SourceConfig[]): Promise<SessionState[]> {
  await this.load(); const inbox=path.join(this.root,'inbox'); await prepare(inbox);
  const enabled=new Set(sources.filter(s=>s.enabled).map(s=>s.id));
  const consumed:string[]=[], events:PetEvent[]=[];
  const files=(await readdir(inbox)).filter(name=>name.endsWith('.json')).sort().slice(0,256);
  for (const name of files) {
   const file=path.join(inbox,name); const stat=await lstat(file).catch(error=>{if(error.code==='ENOENT') return undefined; throw error;}); if (!stat) continue;
   if (!stat.isFile() && !stat.isSymbolicLink()) { this.rejectedEvents++; continue; }
   consumed.push(file);
   if (stat.isSymbolicLink() || stat.size>65536) {this.rejectedEvents++;continue;}
   try { const event=validateEvent(JSON.parse(await readFile(file,'utf8'))); if (enabled.has(event.sourceId)) events.push(event); else this.rejectedEvents++; }
   catch {this.rejectedEvents++;}
  }
  const previous=structuredClone(this.sessions), previousPending=this.pending;
  const candidates=[...this.pending,...events].filter(e=>enabled.has(e.sourceId)).sort((a,b)=>timestamp(a.occurredAt)-timestamp(b.occurredAt)||a.sequence-b.sequence);
  this.pending=this.pending.filter(e=>!enabled.has(e.sourceId));
  const transitions:SessionState[]=[];
  for (const event of candidates) {
   const id=sessionKey(event.sourceId,event.sessionId),before=this.sessions.find(session=>session.id===id);
   const version=before?JSON.stringify([before.runId,before.sequence]):undefined;
   if (!this.apply(event)) { if(!this.pending.some(p=>p.eventId===event.eventId))this.pending.push(event);continue; }
   const after=this.sessions.find(session=>session.id===id);
   if(after&&JSON.stringify([after.runId,after.sequence])!==version)transitions.push(structuredClone(after));
  }
  const nextOutbox=new Map(this.notificationOutbox.map(s=>[transitionKey(s),s]));
  for(const state of transitions)if(terminal(state.kind)&&!nextOutbox.has(transitionKey(state)))nextOutbox.set(transitionKey(state),state);
  if (this.pending.length>1000 || nextOutbox.size>this.outboxLimit) {
   this.sessions=previous;this.pending=previousPending;
   throw new Error(nextOutbox.size>this.outboxLimit?'Notification outbox limit exceeded':'Pending event limit exceeded');
  }
  if (consumed.length || JSON.stringify(previousPending)!==JSON.stringify(this.pending)) {
   try { await this.saveSnapshot([...nextOutbox.values()]); }
   catch(error) {this.sessions=previous;this.pending=previousPending;throw error;}
   this.notificationOutbox=[...nextOutbox.values()];
   this.acceptedTransitions=transitions;
   for (const file of consumed) await unlink(file).catch(error=>{if(error.code!=='ENOENT')this.cleanupErrors++;});
  }
  this.acceptedTransitions=transitions;
  return structuredClone(this.sessions);
 }
 private apply(e: PetEvent): boolean {
  const id=sessionKey(e.sourceId,e.sessionId), index=this.sessions.findIndex(s=>s.id===id), time=timestamp(e.occurredAt);
  if (index>=0) {
   const s=this.sessions[index]!;
   if (s.eventIds.includes(e.eventId)) return true;
   if (s.runId===e.runId) {if(e.sequence<=s.sequence)return true;}
   else {
    if(s.retiredRuns.includes(e.runId)||time<=s.updatedAt)return true;
    if(e.kind!=='started')return false;
    s.retiredRuns=[...s.retiredRuns,s.runId].slice(-128);
   }
   Object.assign(s,{runId:e.runId,sequence:e.sequence,kind:e.kind,updatedAt:time,eventIds:[...s.eventIds,e.eventId].slice(-128),...e.title!==undefined?{title:e.title}:{}});
  } else {
   if(e.kind!=='started')return false;
   this.sessions.push({id,sourceId:e.sourceId,sessionId:e.sessionId,runId:e.runId,sequence:e.sequence,kind:e.kind,updatedAt:time,retiredRuns:[],eventIds:[e.eventId],...e.title!==undefined?{title:e.title}:{}});
   if(this.sessions.length>1000)this.sessions=this.sessions.sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,1000);
  }
  return true;
 }
}
