import {constants} from 'node:fs';
import {lstat,open,readdir} from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {makeEvent,type PetEvent} from './eventStore';
import {sanitizeTitle} from './title';

export interface ClaudeDesktopSession {sessionId:string;pid:number;procStart:string;status:'busy'|'waiting'|'idle';statusUpdatedAt:number;title?:string}
export interface ClaudeDesktopSnapshot {available:boolean;sessions:ClaudeDesktopSession[];checkedAt:number}
export interface ClaudeProcessIdentity {startedAt:string;executable:string}
export interface ClaudeMetadataOptions {inspectProcess?:(pid:number)=>Promise<ClaudeProcessIdentity|undefined>}
const execute=promisify(execFile);
const validID=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&Buffer.byteLength(value)<=1024&&!/[\u0000-\u001f\u007f]/.test(value);
async function inspectClaudeProcess(pid:number):Promise<ClaudeProcessIdentity|undefined>{
 if(process.platform==='win32')return undefined; // Windows process-start identity needs a separate verified transport.
 try{
  const result=await execute('/bin/ps',['-ww','-p',String(pid),'-o','lstart=','-o','comm='],{encoding:'utf8',timeout:1000,maxBuffer:8192,env:{...process.env,LC_ALL:'C',TZ:'UTC'},windowsHide:true});
  const line=result.stdout.trim(),match=/^(.{24})\s+(.+)$/.exec(line);
  return match?{startedAt:match[1]!,executable:match[2]!}:undefined;
 }catch{return undefined;}
}
async function record(file:string):Promise<Record<string,unknown>|undefined>{
 const before=await lstat(file);
 if(!before.isFile()||before.isSymbolicLink()||before.size>16384)return undefined;
 const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
 try{
  const stat=await handle.stat();if(!stat.isFile()||stat.size>16384||stat.dev!==before.dev||stat.ino!==before.ino)return undefined;
  const bytes=Buffer.alloc(16385);let length=0;
  while(length<bytes.length){const read=await handle.read(bytes,length,bytes.length-length,length);if(!read.bytesRead)break;length+=read.bytesRead;}
  if(length>16384)return undefined;
  const value:unknown=JSON.parse(bytes.subarray(0,length).toString('utf8'));
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
 }finally{await handle.close();}
}
/** Status-only session registry observed on Claude Desktop Code 2.1.321.
 * Reads numeric PID JSON files only; never opens peer keys, transcripts, logs or credentials.
 */
export async function readClaudeDesktopSessions(home:string,options:ClaudeMetadataOptions={}):Promise<ClaudeDesktopSnapshot>{
 const result:ClaudeDesktopSnapshot={available:false,sessions:[],checkedAt:Date.now()/1000};
 const directory=path.join(home,'.claude','sessions');let names:string[];
 try{names=(await readdir(directory)).filter(name=>/^[1-9]\d*\.json$/.test(name)).sort().slice(0,1000);result.available=true;}catch{return result;}
 const sessions=new Map<string,ClaudeDesktopSession>();
 for(const name of names)try{
  const data=await record(path.join(directory,name));if(!data)continue;
  const pid=Number(name.slice(0,-5));
  if(!Number.isSafeInteger(pid)||pid<=0||data.pid!==pid||!validID(data.sessionId)||data.kind!=='interactive'||data.spare===true||data.parkedJobId!==undefined)continue;
  if(data.entrypoint!=='claude-desktop'&&data.entrypoint!=='claude-desktop-3p')continue;
  if(data.status!=='busy'&&data.status!=='waiting'&&data.status!=='idle')continue;
  if(typeof data.procStart!=='string'||data.procStart.length>128||typeof data.statusUpdatedAt!=='number'||!Number.isFinite(data.statusUpdatedAt)||data.statusUpdatedAt<=0||data.statusUpdatedAt>result.checkedAt*1000+60000)continue;
  const identity=await (options.inspectProcess??inspectClaudeProcess)(pid);
  if(!identity||identity.startedAt!==data.procStart||!/^claude(?:\.exe)?$/i.test(path.basename(identity.executable)))continue;
  const title=sanitizeTitle(data.name),session:ClaudeDesktopSession={sessionId:data.sessionId,pid,procStart:data.procStart,status:data.status,statusUpdatedAt:data.statusUpdatedAt/1000,...title?{title}:{}};
  const old=sessions.get(session.sessionId);if(!old||session.statusUpdatedAt>old.statusUpdatedAt)sessions.set(session.sessionId,session);
 }catch{/* A changing or invalid peer record must not prevent other sessions from reconnecting. */}
 result.sessions=[...sessions.values()];return result;
}

export class ClaudeDesktopLiveState {
 private runs=new Map<string,{runId:string;sequence:number;status:'busy'|'waiting'}>();
 constructor(private sourceId:string){}
 observe(sessions:Omit<ClaudeDesktopSession,'pid'|'procStart'>[],nowSec:number):PetEvent[]{
  const events:PetEvent[]=[],active=new Set(sessions.filter(session=>session.status!=='idle').map(session=>session.sessionId));
  for(const id of this.runs.keys())if(!active.has(id))this.runs.delete(id);
  for(const session of sessions){
   if(session.status==='idle')continue;
   let run=this.runs.get(session.sessionId);
   const emit=(kind:'started'|'waiting'|'resumed')=>events.push(makeEvent({sourceId:this.sourceId,sessionId:session.sessionId,runId:run!.runId,sequence:++run!.sequence,kind,occurredAt:Math.min(session.statusUpdatedAt,nowSec),...session.title?{title:session.title}:{}}));
   if(!run){run={runId:`claude-desktop-${session.statusUpdatedAt}`,sequence:0,status:'busy'};this.runs.set(session.sessionId,run);emit('started');if(session.status==='waiting')emit('waiting');}
   else if(run.status!==session.status)emit(session.status==='waiting'?'waiting':'resumed');
   run.status=session.status;
  }
  return events;
 }
}
export interface ClaudeDesktopHealth {state:'connected'|'unavailable';checkedAt:number;activeSessionIds:string[];waitingSessionIds?:string[]}
export interface ClaudeDesktopLiveOptions extends ClaudeMetadataOptions {
 home:string;sourceId:string;intervalMs?:number;
 onEvents:(events:PetEvent[],baseline?:boolean)=>Promise<void>;
 onHealth:(health:ClaudeDesktopHealth)=>void;
 onTitles?:(titles:Record<string,string>)=>void;
 onSessions?:(sessions:ClaudeDesktopSession[])=>void;
}
/** Poll-only reconnection: never sends a peer command, edits hooks or interrupts the session. */
export class ClaudeDesktopLiveReader {
 private mapper:ClaudeDesktopLiveState;private busy=false;private closed=false;private paused=false;private next=0;private epoch=0;private baseline=true;private outbox:PetEvent[]=[];
 constructor(private options:ClaudeDesktopLiveOptions){this.mapper=new ClaudeDesktopLiveState(options.sourceId);}
 async poll():Promise<void>{
  if(this.closed||this.paused||this.busy||Date.now()<this.next)return;
  this.busy=true;const epoch=this.epoch;
  const current=()=>!this.closed&&!this.paused&&epoch===this.epoch;
  try{
   const snapshot=await readClaudeDesktopSessions(this.options.home,this.options);if(!current())return;
   if(!snapshot.available)throw new Error('Claude Desktop session metadata unavailable');
   this.options.onSessions?.(snapshot.sessions);
   this.options.onTitles?.(Object.fromEntries(snapshot.sessions.filter(session=>session.title).map(session=>[session.sessionId,session.title!])));
   this.outbox.push(...this.mapper.observe(snapshot.sessions,snapshot.checkedAt));
   await this.options.onEvents(this.outbox,this.baseline);if(!current())return;
   this.outbox=[];this.baseline=false;
   this.options.onHealth({state:'connected',checkedAt:snapshot.checkedAt,activeSessionIds:snapshot.sessions.filter(session=>session.status==='busy').map(session=>session.sessionId),waitingSessionIds:snapshot.sessions.filter(session=>session.status==='waiting').map(session=>session.sessionId)});
  }catch{if(current())this.options.onHealth({state:'unavailable',checkedAt:Date.now()/1000,activeSessionIds:[]});}
  finally{this.busy=false;this.next=epoch===this.epoch?Date.now()+(this.options.intervalMs??1500):0;}
 }
 pause(){this.paused=true;this.epoch++;}
 resume(){if(this.paused){this.paused=false;this.next=0;}}
 dispose(){this.closed=true;this.epoch++;}
}
