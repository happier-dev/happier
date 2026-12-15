import type { SessionState, SourceConfig } from './types';
import type { MonitoringSettings, SourceConnection } from './monitoring-types';
import {defaultExperience,isConversationUnread,type ExperienceSettings} from './experience';
import { presentation } from './monitoring';

/** A source reported this conversation is blocked on the user (e.g. a permission request).
 * Hook-only waiting reports stay actionable after going stale, because nothing is emitted while the user is away. */
export function needsAttention(session:SessionState,monitoring:MonitoringSettings,nowSec:number,connection?:SourceConnection):boolean{
 const view=presentation(session,monitoring,nowSec,connection);
 return view.kind==='waiting'||(view.kind==='unconfirmed'&&view.reason==='stale'&&view.lastKnownKind==='waiting');
}

/** Current running conversations, independent of local read markers. */
function selectConversations(
 sources:SourceConfig[],sessions:SessionState[],monitoring:MonitoringSettings,nowSec:number,
 connections:Record<string,SourceConnection>={},archives:Record<string,boolean>={},includeCompleted=false,includeWaiting=false,
):SessionState[] {
 const enabled=new Set(sources.filter(source=>source.enabled).map(source=>source.id));
 return sessions.filter(session=>{
  if(!enabled.has(session.sourceId)||(Object.hasOwn(archives,session.id)&&archives[session.id]))return false;
  const connection=Object.hasOwn(connections,session.sourceId)?connections[session.sourceId]:undefined;
  const kind=presentation(session,monitoring,nowSec,connection).kind;
  return kind==='started'||kind==='resumed'||(includeCompleted&&kind==='completed')||(includeWaiting&&needsAttention(session,monitoring,nowSec,connection));
 }).sort((a,b)=>b.updatedAt-a.updatedAt);
}

/** Current running conversations, independent of local read markers. */
export function runningConversations(
 sources:SourceConfig[],sessions:SessionState[],monitoring:MonitoringSettings,nowSec:number,
 connections:Record<string,SourceConnection>={},archives:Record<string,boolean>={},
):SessionState[]{return selectConversations(sources,sessions,monitoring,nowSec,connections,archives);}

/** Unread completed capsules persist until opened, archived or tracking is manually ended.
 * Conversations waiting for user action (permission requests reported by the source) sort first. */
export function capsuleConversations(
 sources:SourceConfig[],sessions:SessionState[],monitoring:MonitoringSettings,nowSec:number,
 connections:Record<string,SourceConnection>={},archives:Record<string,boolean>={},experience:ExperienceSettings=defaultExperience(),
):SessionState[]{
 const waiting=(session:SessionState)=>needsAttention(session,monitoring,nowSec,Object.hasOwn(connections,session.sourceId)?connections[session.sourceId]:undefined)?0:1;
 return selectConversations(sources,sessions,monitoring,nowSec,connections,archives,true,true)
  .filter(session=>session.kind!=='completed'||isConversationUnread(session,experience,monitoring,nowSec,connections[session.sourceId]))
  .sort((a,b)=>waiting(a)-waiting(b));
}
