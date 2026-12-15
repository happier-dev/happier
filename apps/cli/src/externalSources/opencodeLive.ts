import{execFile}from'node:child_process';import{promisify}from'node:util';import{isAbsolute,basename}from'node:path';import{stat,readFile}from'node:fs/promises';import path from'node:path';
import{sanitizeTitle}from'./title';
import{makeEvent,type PetEvent}from'./eventStore';
const execute=promisify(execFile),validID=(s:unknown):s is string=>typeof s==='string'&&/^ses_[A-Za-z0-9]+$/.test(s);
export function openCodeReadArgs(sessionId?:string){if(sessionId!==undefined&&!validID(sessionId))throw new Error('Invalid session metadata identifier');return['api','GET',sessionId?`/api/session/${sessionId}`:'/api/session/active'];}
export class OpenCodeLiveState{
 private runs=new Map<string,{busy:number;runId:string;sequence:number}>();private finished=new Map<string,number>();
 constructor(private sourceId:string){}
 pending(){return [...this.runs.keys()];}
 forget(id:string){this.runs.delete(id);}
 observe(active:Set<string>,infos:unknown[],nowSec:number):PetEvent[]{
  const events:PetEvent[]=[];
  for(const raw of infos){const s=raw as {id?:unknown;time?:{busy?:unknown;idle?:unknown};outcome?:unknown};if(!validID(s?.id)||typeof s.time?.busy!=='number'||!Number.isFinite(s.time.busy)||s.time.busy<=0||s.time.busy>nowSec*1000+60000)continue;
   let run=this.runs.get(s.id);
   if(active.has(s.id)){
    if(!run||run.busy!==s.time.busy){run={busy:s.time.busy,runId:`api-busy-${s.time.busy}`,sequence:1};this.runs.delete(s.id);this.runs.set(s.id,run);events.push(makeEvent({sourceId:this.sourceId,sessionId:s.id,runId:run.runId,sequence:1,kind:'started',occurredAt:s.time.busy/1000}));}
   }else if((!run||run.busy<=s.time.busy)&&this.finished.get(s.id)!==s.time.busy&&typeof s.time.idle==='number'&&Number.isFinite(s.time.idle)&&s.time.idle>=s.time.busy&&s.time.idle<=nowSec*1000+60000){
    const kind=({succeeded:'completed',failed:'failed',interrupted:'cancelled'}as const)[s.outcome as 'succeeded'|'failed'|'interrupted'];if(!kind)continue;if(!run||run.busy!==s.time.busy){run={busy:s.time.busy,runId:`api-busy-${s.time.busy}`,sequence:1};events.push(makeEvent({sourceId:this.sourceId,sessionId:s.id,runId:run.runId,sequence:1,kind:'started',occurredAt:s.time.busy/1000}));}
    events.push(makeEvent({sourceId:this.sourceId,sessionId:s.id,runId:run.runId,sequence:++run.sequence,kind,occurredAt:s.time.idle/1000}));this.runs.delete(s.id);this.finished.set(s.id,s.time.busy);
   }
  }
  while(this.finished.size>1000)this.finished.delete(this.finished.keys().next().value!);
  while(this.runs.size>1000)this.runs.delete(this.runs.keys().next().value!);
  return events;
 }
}
export function openCodeArchiveSnapshot(infos:unknown[]):Record<string,boolean>{const entries:[string,boolean][]=[];for(const raw of infos){const info=raw as {id?:unknown;time?:{archived?:unknown}};if(validID(info?.id)&&info.time)entries.push([info.id,typeof info.time.archived==='number'&&info.time.archived>0]);}return Object.fromEntries(entries);}
/** Child sessions are subagent conversations; only their parent session belongs in a capsule. */
export function isSubagentSession(raw:unknown):boolean{const value=raw as {parentID?:unknown};return typeof value?.parentID==='string'&&value.parentID.length>0;}
/** Pending permissions belong to root and child sessions; both are probed so a root prompt keeps its attention mark. */
export function openCodePermissionIds(infos:unknown[]):string[]{
 return [...new Set(infos.map(raw=>(raw as {id?:unknown}).id).filter(validID))].slice(0,50);
}
/** Fold child activity and pending permissions into the root conversation, so a subagent's wait shows on the parent. */
export function openCodeRootState(active:Set<string>,infos:unknown[],pending:Record<string,boolean>):{activeRoots:string[];waitingRoots:string[]}{
 const roots=new Map<string,string>();
 for(const raw of infos){const value=raw as {id?:unknown;parentID?:unknown};if(validID(value?.id))roots.set(value.id,typeof value.parentID==='string'&&value.parentID?value.parentID:value.id);}
 const activeRoots=new Set<string>(),waitingRoots=new Set<string>();
 for(const id of active){const root=roots.get(id);if(root)activeRoots.add(root);}
 for(const[id,root]of roots)if(pending[id])waitingRoots.add(root);
 return {activeRoots:[...activeRoots],waitingRoots:[...waitingRoots]};
}
/** OpenCode 1.19 keeps read state on the server: `time.viewed` is the last time any client viewed the session,
 * and the session is unread while `time.idle > time.viewed`. Returns viewed times in seconds for sessions read through their last run. */
export function openCodeViewedSnapshot(infos:unknown[],nowSec=Date.now()/1000):Record<string,number>{const entries:[string,number][]=[];for(const raw of infos){const info=raw as {id?:unknown;time?:{idle?:unknown;viewed?:unknown}};const idle=info?.time?.idle,viewed=info?.time?.viewed;if(validID(info?.id)&&typeof idle==='number'&&typeof viewed==='number'&&Number.isFinite(idle)&&Number.isFinite(viewed)&&idle>0&&viewed>=idle&&viewed<=nowSec*1000+60000)entries.push([info.id,viewed/1000]);}return Object.fromEntries(entries);}
export interface LiveHealth{state:'connected'|'unavailable';checkedAt:number;activeSessionIds:string[];waitingSessionIds?:string[];observedSessionIds?:string[];recognizedSessions?:number}
type Options={binary:string;sourceId:string;onEvents:(events:PetEvent[],baseline?:boolean)=>Promise<void>;onHealth:(health:LiveHealth)=>void;onTitles?:(titles:Record<string,string>)=>void;getSessionIds?:()=>string[];onArchives?:(archives:Record<string,boolean>)=>void;onViewed?:(viewed:Record<string,number>)=>void};
export function validateLocalService(raw:unknown){const value=raw as {url?:unknown;password?:unknown};if(typeof value?.url!=='string'||typeof value.password!=='string'||!value.password||value.password.length>4096)throw new Error('Invalid local service metadata');const url=new URL(value.url);if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new Error('Service must be loopback-only');return{url:url.origin,password:value.password};}
/** Native loopback requests; the service password is only kept in memory. */
export class OpenCodeLiveReader{
 private mapper:OpenCodeLiveState;private busy=false;private closed=false;private paused=false;private next=0;private controller?:AbortController;private stream?:AbortController;private streamKey='';private hints=new Set<string>();private baseline=true;private outbox:PetEvent[]=[];
 constructor(private options:Options){this.mapper=new OpenCodeLiveState(options.sourceId);}
 private startStream(connection:{url:string;password:string}){
  const key=connection.url+'\0'+connection.password;if(this.streamKey===key&&!this.stream?.signal.aborted)return;this.stream?.abort();this.streamKey=key;this.stream=new AbortController();const signal=this.stream.signal;
  void(async()=>{try{const url=new URL('/api/event',connection.url);for(const type of['session.execution.started','session.execution.succeeded','session.execution.failed','session.execution.interrupted'])url.searchParams.append('types',type);const response=await fetch(url,{headers:{authorization:'Basic '+Buffer.from('opencode:'+connection.password).toString('base64')},redirect:'error',signal});if(!response.ok||!response.body)throw new Error('Event stream unavailable');const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';while(!signal.aborted){const{done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});if(buffer.length>262144)throw new Error('Event frame too large');let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);if(!line.startsWith('data:'))continue;try{const event=JSON.parse(line.slice(5));if(/^session\.execution\.(started|succeeded|failed|interrupted)$/.test(event.type)&&validID(event.data?.sessionID)){this.hints.add(event.data.sessionID);this.next=0;if(!this.busy)this.poll();}}catch{}}}}catch{}finally{if(!signal.aborted){this.streamKey='';this.next=0;}}})();
 }
 poll(){if(this.closed||this.paused||this.busy||Date.now()<this.next)return;this.busy=true;this.controller=new AbortController();const signal=this.controller.signal;let claimedHints:string[]=[];
  void(async()=>{try{
   const file=this.options.binary;if(!isAbsolute(file)||file.includes('\0')||!/^opencode(?:-cli)?(?:\.exe)?$/i.test(basename(file))||!(await stat(file)).isFile())throw new Error('Invalid OpenCode runtime');
   const paths=await execute(file,['debug','paths'],{encoding:'utf8',timeout:8000,maxBuffer:16384,windowsHide:true,signal});const directory=paths.stdout.match(/^state\s+(.+)$/m)?.[1]?.trim();if(!directory||!isAbsolute(directory))throw new Error('State directory unavailable');const stateFile=path.join(directory,'service.json');const meta=await stat(stateFile);if(!meta.isFile()||meta.size>65536)throw new Error('Invalid service metadata');const connection=validateLocalService(JSON.parse(await readFile(stateFile,'utf8')));
   const read=async(route:string)=>{const response=await fetch(new URL(route,connection.url),{headers:{authorization:'Basic '+Buffer.from('opencode:'+connection.password).toString('base64')},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});if(response.status===404&&route.startsWith('/api/session/'))return undefined;if(!response.ok)throw new Error('Metadata request failed');const text=await response.text();if(text.length>524288)throw new Error('Metadata response too large');return JSON.parse(text).data;};
   if(signal.aborted||this.closed||this.paused)return;this.startStream(connection);const data=await read('/api/session/active');if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('Invalid active session metadata');
   const active=new Set(Object.entries(data).filter(([id,v])=>validID(id)&&(v as {type?:unknown})?.type==='running').map(([id])=>id));claimedHints=[...this.hints];for(const id of claimedHints)this.hints.delete(id);const ids=[...new Set([...active,...this.mapper.pending(),...claimedHints,...(this.options.getSessionIds?.()??[]).filter(validID)])];if(ids.length>1000)throw new Error('Too many active sessions');
   const infos:unknown[]=[];if(this.baseline){const recent=await read('/api/session?limit=20&parentID=null&archived=false');if(Array.isArray(recent))infos.push(...recent.slice(0,20));}
   for(let i=0;i<ids.length;i+=4)infos.push(...await Promise.all(ids.slice(i,i+4).map(async id=>{const value=await read('/api/session/'+encodeURIComponent(id));if(value===undefined)this.mapper.forget(id);return value;})));
   if(signal.aborted||this.closed)return;const permissionIds=openCodePermissionIds(infos),pending:Record<string,boolean>={};for(const id of permissionIds){try{const value=await read('/api/session/'+encodeURIComponent(id)+'/permission');pending[id]=Array.isArray(value)&&value.length>0;}catch{/* A transient permission read must not block status. */}}const roots=openCodeRootState(active,infos,pending);const visible=infos.filter(raw=>!isSubagentSession(raw));this.options.onArchives?.(openCodeArchiveSnapshot(visible));this.options.onViewed?.(openCodeViewedSnapshot(visible));const titles:[string,string][]=[];for(const raw of visible){const value=raw as {id?:unknown;title?:unknown},title=sanitizeTitle(value?.title);if(validID(value?.id)&&title)titles.push([value.id,title]);}this.options.onTitles?.(Object.fromEntries(titles));const now=Date.now()/1000;this.outbox.push(...this.mapper.observe(active,visible,now));await this.options.onEvents(this.outbox,this.baseline);this.outbox=[];this.baseline=false;if(!signal.aborted&&!this.closed)this.options.onHealth({state:'connected',checkedAt:now,activeSessionIds:roots.activeRoots,waitingSessionIds:roots.waitingRoots});
  }catch{for(const id of claimedHints)this.hints.add(id);if(!signal.aborted&&!this.closed)this.options.onHealth({state:'unavailable',checkedAt:Date.now()/1000,activeSessionIds:[]});}finally{this.busy=false;this.next=signal.aborted||this.hints.size?0:Date.now()+5000;}})();
 }
 resume(){if(this.paused){this.paused=false;this.next=0;}}
 pause(){this.paused=true;this.controller?.abort();this.stream?.abort();this.next=0;}
 dispose(){this.closed=true;this.controller?.abort();this.stream?.abort();}
}
