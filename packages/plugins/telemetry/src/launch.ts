import { createCanonicalJsonSigningInput, type PluginWorktreeDatabaseMemberV1 } from '@happier-dev/plugin-sdk';
import { parseDatabaseConnectionUrl } from '@happier-dev/databases/connection';
import { startPostgresProxy } from './proxy.js';
import type { CapturePartition, CaptureRuntime } from './runtime.js';
import type { AutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import type { WorktreeFindingSubjects } from './telemetry/databaseFindings.js';

/** Eligibility/spans come from the dialect, private original values from A and ports from B. */
export type CaptureUrlOffer = Readonly<{
 name: string; original: string; upstream: Readonly<{host:string;port:number}>;
 hostSpan: Readonly<{start:number;end:number}>; assignedPort:number;
 databaseMember?: PluginWorktreeDatabaseMemberV1;
}>;
type Proxy = Awaited<ReturnType<typeof startPostgresProxy>>;
type Receiver = Awaited<ReturnType<CaptureRuntime['acquireReceiver']>>;
type ProxySlot = {proxy:Proxy; users:Set<symbol>; recorders:Set<symbol>; attribution:Map<string, Map<string, number>>};
type ReceiverSlot = {receiver:Receiver; users:Map<symbol, WorktreeFindingSubjects | undefined>};
type WorktreeFindingDelivery = (traceIds: readonly string[], subjects: WorktreeFindingSubjects) => void;
// These are actual live socket references, never persisted assignments or a port allocator.
const proxySlots = new WeakMap<CaptureRuntime,Map<string,Promise<ProxySlot>>>();
const receiverSlots = new WeakMap<CaptureRuntime,Map<string,Promise<ReceiverSlot>>>();
function slots<T>(owner:WeakMap<CaptureRuntime,Map<string,T>>,runtime:CaptureRuntime) {
 let result=owner.get(runtime);if(!result){result=new Map();owner.set(runtime,result);}return result;
}
type LocalPartition = Required<Pick<CapturePartition, 'partition' | 'physicalRootIdentity'>>;
async function acquireProxy(runtime:CaptureRuntime,context:LocalPartition,offer:CaptureUrlOffer) {
 const { partition } = context;
 const active=slots(proxySlots,runtime),key=JSON.stringify([partition,offer.assignedPort,offer.upstream]);
 const database = offer.databaseMember && parseDatabaseConnectionUrl(offer.original).database;
 const binding = database && offer.databaseMember
  ? { database, memberKey: createCanonicalJsonSigningInput(offer.databaseMember) }
  : undefined;
 let pending=active.get(key);
 if(!pending){
  const attribution: ProxySlot['attribution'] = new Map();
  pending=startPostgresProxy({listenHost:'127.0.0.1',listenPort:offer.assignedPort,upstream:offer.upstream,
   onObservations: (observations, observedDatabase) => {
    const members = observedDatabase === undefined ? undefined : attribution.get(observedDatabase);
    runtime.observeWire(observations, context, members?.size === 1 ? members.keys().next().value : undefined);
   },
   onCoverage:coverage=>{ if(coverage.reason !== 'cancel') runtime.recordCoverage(partition,coverage.reason,context.physicalRootIdentity); },
  }).then(proxy=>({proxy,users:new Set<symbol>(),recorders:new Set<symbol>(),attribution}));
  active.set(key,pending);
  void pending.catch(()=>{if(active.get(key)===pending)active.delete(key);});
 }
 const slot=await pending,token=Symbol();
 if (binding) {
  const members = slot.attribution.get(binding.database) ?? new Map<string, number>();
  members.set(binding.memberKey, (members.get(binding.memberKey) ?? 0) + 1);
  slot.attribution.set(binding.database, members);
 }
 slot.users.add(token);slot.recorders.add(token);slot.proxy.setRecording(true);
 let released:Promise<void>|undefined;
 const stopRecording=()=>{slot.recorders.delete(token);if(!slot.recorders.size)slot.proxy.setRecording(false);};
 return {port:slot.proxy.port,stopRecording,release(){
  released ??= (async () => {
   stopRecording();
   slot.users.delete(token);
   if (binding) {
    const members = slot.attribution.get(binding.database);
    const count = members?.get(binding.memberKey);
    if (members && count !== undefined) {
     if (count === 1) members.delete(binding.memberKey);
     else members.set(binding.memberKey, count - 1);
     if (members.size === 0) slot.attribution.delete(binding.database);
    }
   }
   if (slot.users.size === 0) {
    if (active.get(key) === pending) active.delete(key);
    await slot.proxy.stop();
   }
  })();
  return released;
 }};
}
async function acquireReceiver(runtime: CaptureRuntime, context: LocalPartition, port: number,
 subjects: WorktreeFindingSubjects | undefined, deliver: WorktreeFindingDelivery | undefined) {
 const active=slots(receiverSlots,runtime),key=JSON.stringify([context.partition,port]);
 let pending=active.get(key);
 if (!pending) {
  const users = new Map<symbol, WorktreeFindingSubjects | undefined>();
  pending = runtime.acquireReceiver({ port, context, ...(deliver && { onTraceBatchCommitted(_context, traceIds) {
   let admitted: Map<string, AutomationDatabaseFindingSubjectV1> | undefined;
   for (const subjects of users.values()) {
    if (!subjects) continue;
    admitted ??= new Map();
    for (const [member, subject] of subjects) admitted.set(member, subject);
   }
   if (admitted) deliver(traceIds, admitted);
  } }) }).then(receiver => ({ receiver, users }));
  active.set(key, pending);
  void pending.catch(() => { if (active.get(key) === pending) active.delete(key); });
 }
 const slot=await pending,token=Symbol();slot.users.set(token, subjects);let released:Promise<void>|undefined;
 return {endpoint:slot.receiver.endpoint,release(){released??=(async()=>{slot.users.delete(token);if(!slot.users.size){if(active.get(key)===pending)active.delete(key);await slot.receiver.release();}})();return released;}};
}
/** A consumes these prepared values; this function never composes an environment. */
export async function bindLocalCapture(input: LocalPartition & {
 enabled: boolean; runtime: CaptureRuntime; urls: readonly CaptureUrlOffer[]; otlpPort?: number; signal: AbortSignal;
 findingSubjects?: WorktreeFindingSubjects;
 onWorktreeTracesCommitted?: WorktreeFindingDelivery;
}) {
 const context = { partition: input.partition, physicalRootIdentity: input.physicalRootIdentity };
 const replacements:Record<string,string>={},proxies:Awaited<ReturnType<typeof acquireProxy>>[]=[];
 let receiver:Awaited<ReturnType<typeof acquireReceiver>>|undefined,released:Promise<void>|undefined;
 const failures:{name:string;code:string}[]=[];
 function release():Promise<void>{
  released??=(async()=>{input.signal.removeEventListener('abort',onAbort);await Promise.allSettled([...proxies.map(proxy=>proxy.release()),...(receiver?[receiver.release()]:[])]);})();return released;
 }
 function onAbort(){void release();}
 const unavailable=(name:string,error:unknown)=>failures.push({name,code:error!==null&&typeof error==='object'&&'code'in error&&typeof error.code==='string'?error.code:'action_failed'});
 if(input.enabled&&!input.signal.aborted){
  const proxySettled=Promise.allSettled(input.urls.map(offer=>acquireProxy(input.runtime,context,offer)));
  const receiverSettled=input.otlpPort!==undefined
   ?Promise.allSettled([acquireReceiver(input.runtime,context,input.otlpPort,input.findingSubjects,input.onWorktreeTracesCommitted)]).then(([outcome])=>outcome)
   :Promise.resolve(undefined);
  const proxyOutcomes=await proxySettled;
  const receiverOutcome=await receiverSettled;
  for(let index=0;index<input.urls.length;index+=1){
   const offer=input.urls[index]!,outcome=proxyOutcomes[index]!;
   if(outcome.status==='fulfilled'){
    proxies.push(outcome.value);
    replacements[offer.name]=offer.original.slice(0,offer.hostSpan.start)+`127.0.0.1:${outcome.value.port}`+offer.original.slice(offer.hostSpan.end);
   }else{unavailable(offer.name,outcome.reason);}
  }
  if(receiverOutcome){
   if(receiverOutcome.status==='fulfilled')receiver=receiverOutcome.value;
   else unavailable('otlp',receiverOutcome.reason);
  }
  input.signal.addEventListener('abort',onAbort,{once:true});if(input.signal.aborted)await release();
 }
 return {replacements:input.signal.aborted?{}:replacements,endpoint:input.signal.aborted?undefined:receiver?.endpoint,failures,
  async stopRecording(){for(const proxy of proxies)proxy.stopRecording();await receiver?.release();receiver=undefined;},release};
}
