import type{SessionState}from'./types.js';
export interface RuntimeSessionObservation{sessionId:string;pid:number;procStart:string;status:'busy'|'waiting'|'idle';statusUpdatedAt:number;title?:string}
/** UI-only reconnection; never replaces durable hook runs or invents terminal events. */
export function mergeRuntimeSessionViews(stored:readonly SessionState[],sourceId:string,metadata:readonly RuntimeSessionObservation[],runtimeStates:readonly SessionState[]=[]):SessionState[]{
 const rows=new Map(stored.map(session=>[session.id,session]));
 for(const meta of metadata){
  if(meta.status==='idle')continue;const id=sourceId+'\0'+meta.sessionId,existing=rows.get(id);
  if(existing&&(!['completed','failed','cancelled'].includes(existing.kind)||existing.updatedAt>=meta.statusUpdatedAt))continue;
  const runtime=runtimeStates.find(session=>session.id===id&&session.sourceId===sourceId);
  rows.set(id,runtime?{...runtime,...meta.title?{title:meta.title}:{}}:{id,sourceId,sessionId:meta.sessionId,runId:`claude-runtime-${meta.pid}-${Math.floor(meta.statusUpdatedAt*1000)}`,sequence:1,kind:meta.status==='busy'?'started':'waiting',updatedAt:meta.statusUpdatedAt,eventIds:[],retiredRuns:[],...meta.title?{title:meta.title}:{}});
 }
 return[...rows.values()];
}
/** Fresh real hook evidence may resume the same conversation in a CLI after Desktop idles/exits. */
export function claudeDesktopScope(stored:readonly SessionState[],sourceId:string,metadata:readonly RuntimeSessionObservation[],known:ReadonlyMap<string,number>):string[]{
 const current=new Map(metadata.map(item=>[item.sessionId,item]));
 return[...known].filter(([id,lastStatusAt])=>{const hook=stored.find(item=>item.sourceId===sourceId&&item.sessionId===id),native=current.get(id);if(native?.status==='busy'&&hook?.kind!=='waiting')return true;return!hook||hook.updatedAt<=(native?.statusUpdatedAt??lastStatusAt);}).map(([id])=>id);
}
