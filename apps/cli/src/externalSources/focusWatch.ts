import type { SessionState } from './types';

const terminal=(kind:SessionState['kind'])=>kind==='completed'||kind==='failed'||kind==='cancelled';

/** Tracks whether each active run's source app stayed in front from the moment the run was seen
 * until its result arrived. Such a result was watched as it happened, so it needs no unread hint.
 * `focused` returns undefined when focus is unknown (e.g. not sampled yet): it neither breaks a watch
 * nor confirms one; the result itself must arrive while the app is confirmed in front. */
export class FocusWatch {
 private runs=new Map<string,{runId:string;watched:boolean}>();

 /** Returns the sessions whose run just ended while watched the whole time. */
 observe(sessions:readonly SessionState[],focused:(session:SessionState)=>boolean|undefined):SessionState[]{
  const watched:SessionState[]=[],present=new Set<string>();
  for(const session of sessions){
   present.add(session.id);
   const entry=this.runs.get(session.id);
   if(terminal(session.kind)){
    if(entry?.runId===session.runId&&entry.watched&&focused(session)===true)watched.push(session);
    this.runs.delete(session.id);
    continue;
   }
   const inFront=focused(session);
   if(!entry||entry.runId!==session.runId)this.runs.set(session.id,{runId:session.runId,watched:inFront!==false});
   else if(inFront===false)entry.watched=false;
  }
  for(const id of this.runs.keys())if(!present.has(id))this.runs.delete(id);
  return watched;
 }

 /** Whether any run is currently being tracked, so callers can poll focus only when needed. */
 get active():boolean{return this.runs.size>0;}

 /** Focus was lost globally (screen locked, system asleep): no tracked run counts as watched. */
 interrupt():void{for(const entry of this.runs.values())entry.watched=false;}
}
