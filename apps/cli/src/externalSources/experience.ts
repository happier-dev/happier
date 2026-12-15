import type { SessionState } from './types';
import type { MonitoringSettings, SourceConnection } from './monitoringTypes';
import { presentation } from './monitoring';
import { sanitizeTitle } from './title';
import { defaultNotifications, validateNotifications, type NotificationPreferences } from './notificationPreferences';

export type StatusFilter = 'all' | 'running' | 'attention' | 'ended' | 'unread';
export interface ConversationReadMarker { runId: string; sequence: number }
interface ReadMarker { runId: string; kind: 'completed' | 'failed' | 'cancelled' }
export interface ExperienceSettings {
 aliases: Record<string,string>;
 notifications: NotificationPreferences;
 terminalRead: Record<string,ReadMarker>;
 baselineEstablished: boolean;
 conversationRead?: Record<string,ConversationReadMarker>;
}
const terminal=(kind:string):kind is ReadMarker['kind']=>['completed','failed','cancelled'].includes(kind);
const own=(value:object,key:string)=>Object.hasOwn(value,key);
function object(input:unknown):Record<string,unknown>{
 if(!input||typeof input!=='object'||Array.isArray(input)||![Object.prototype,null].includes(Object.getPrototypeOf(input)))throw new Error('Invalid experience settings');
 return input as Record<string,unknown>;
}
function entries(input:unknown){const values=Object.entries(object(input));if(values.length>1000||values.some(([key])=>!key||key.length>4096))throw new Error('Too many or invalid session preferences');return values;}
function sessionPreferenceKey(key:string):void {
 const parts=key.split('\0');
 if(parts.length!==2||parts.some(part=>!part||new TextEncoder().encode(part).byteLength>1024))throw new Error('Invalid session preference namespace');
}
function conversationMarker(raw:unknown):ConversationReadMarker {
 const marker=object(raw);
 if(Object.keys(marker).length!==2||!own(marker,'runId')||!own(marker,'sequence')||typeof marker.runId!=='string'||!marker.runId||new TextEncoder().encode(marker.runId).byteLength>1024||marker.runId.includes('\0')||!Number.isSafeInteger(marker.sequence)||(marker.sequence as number)<1)throw new Error('Invalid conversation read marker');
 return{runId:marker.runId,sequence:marker.sequence as number};
}
export function defaultExperience():ExperienceSettings{return{aliases:{},notifications:defaultNotifications(),terminalRead:{},baselineEstablished:false};}
export function validateExperience(input:unknown):ExperienceSettings{
 const value=object(input);
 const aliases=Object.fromEntries(entries(own(value,'aliases')?value.aliases:{}).map(([key,raw])=>{const title=sanitizeTitle(raw);if(!title)throw new Error('Invalid local title');return[key,title];}));
 const terminalRead=Object.fromEntries(entries(own(value,'terminalRead')?value.terminalRead:{}).map(([key,raw])=>{const marker=object(raw);if(typeof marker.runId!=='string'||!marker.runId||marker.runId.length>1024||marker.runId.includes('\0')||typeof marker.kind!=='string'||!terminal(marker.kind))throw new Error('Invalid read marker');return[key,{runId:marker.runId,kind:marker.kind}];}));
 const baselineEstablished=own(value,'baselineEstablished')?value.baselineEstablished:false;
 if(typeof baselineEstablished!=='boolean')throw new Error('Invalid reminder baseline');
 const conversationRead=own(value,'conversationRead')?Object.fromEntries(entries(value.conversationRead).map(([key,raw])=>{sessionPreferenceKey(key);return[key,conversationMarker(raw)];})):undefined;
 return{aliases,terminalRead,baselineEstablished,notifications:validateNotifications(own(value,'notifications')?value.notifications:{}),...(conversationRead===undefined?{}:{conversationRead})};
}
export function withAlias(settings:ExperienceSettings,id:string,value:string):ExperienceSettings{
 if(typeof value!=='string')throw new Error('Invalid local title');
 const rest=Object.entries(settings.aliases).filter(([key])=>key!==id);
 if(!value.trim())return{...settings,aliases:Object.fromEntries(rest)};
 const title=sanitizeTitle(value);if(!title||rest.length>=1000)throw new Error('标题需为 1–160 字的单行文字。');
 return{...settings,aliases:Object.fromEntries([...rest,[id,title]])};
}
export function displayTitle(session:SessionState,aliases:Record<string,string>):string{
 return(own(aliases,session.id)?sanitizeTitle(aliases[session.id]):undefined)??sanitizeTitle(session.title)??`会话 ${session.sessionId.length>16?session.sessionId.slice(0,16)+'…':session.sessionId}`;
}
export function establishBaseline(settings:ExperienceSettings,sessions:readonly SessionState[]):ExperienceSettings{
 if(settings.baselineEstablished)return settings;
 return{...settings,baselineEstablished:true,terminalRead:Object.fromEntries(sessions.filter(s=>terminal(s.kind)).map(s=>[s.id,{runId:s.runId,kind:s.kind as ReadMarker['kind']}]))};
}
export function withRead(settings:ExperienceSettings,session:SessionState):ExperienceSettings{
 sessionPreferenceKey(session.id);
 const marker=conversationMarker({runId:session.runId,sequence:session.sequence});
 const conversationRead=Object.fromEntries([...Object.entries(settings.conversationRead??{}).filter(([id])=>id!==session.id),[session.id,marker] as [string,ConversationReadMarker]].slice(-1000));
 // Viewing active progress cannot acknowledge a future result, including a resumed run.
 const terminalRead=Object.entries(settings.terminalRead).filter(([id])=>id!==session.id);
 if(terminal(session.kind))terminalRead.push([session.id,{runId:session.runId,kind:session.kind}]);
 return{...settings,conversationRead,terminalRead:Object.fromEntries(terminalRead.slice(-1000))};
}
export function isUnread(session:SessionState,settings:ExperienceSettings,monitoring:MonitoringSettings,nowSec:number,connection?:SourceConnection):boolean{
 if(!settings.baselineEstablished||!terminal(session.kind)||presentation(session,monitoring,nowSec,connection).kind==='tracking-ended')return false;
 const marker=own(settings.terminalRead,session.id)?settings.terminalRead[session.id]:undefined;
 return marker?.runId!==session.runId||marker.kind!==session.kind;
}
/** Conversation badges include active work; terminal notification unread stays in isUnread. */
export function isConversationUnread(session:SessionState,settings:ExperienceSettings,monitoring:MonitoringSettings,nowSec:number,connection?:SourceConnection):boolean{
 if(!settings.baselineEstablished||presentation(session,monitoring,nowSec,connection).kind==='tracking-ended')return false;
 // A progress marker alone never means the terminal result has been read.
 // Keep the sequence check below so a later result in the same run is unread again.
 if(terminal(session.kind)&&isUnread(session,settings,monitoring,nowSec,connection))return true;
 const marker=settings.conversationRead&&own(settings.conversationRead,session.id)?settings.conversationRead[session.id]:undefined;
 if(marker)return marker.runId!==session.runId||session.sequence>marker.sequence;
 return terminal(session.kind)?isUnread(session,settings,monitoring,nowSec,connection):true;
}
export function matchesStatus(session:SessionState,filter:StatusFilter,settings:ExperienceSettings,monitoring:MonitoringSettings,nowSec:number,connection?:SourceConnection):boolean{
 const kind=presentation(session,monitoring,nowSec,connection).kind;
 if(filter==='all')return true;
 if(filter==='running')return kind==='started'||kind==='resumed';
 if(filter==='attention')return['waiting','failed','unconfirmed'].includes(kind);
 if(filter==='ended')return['completed','failed','cancelled','tracking-ended'].includes(kind);
 return isUnread(session,settings,monitoring,nowSec,connection);
}

/** Applies read state reported by the source itself (e.g. viewed in OpenCode) as a local read marker.
 * Only a finished result viewed at or after it finished is acknowledged; a later run becomes unread again. */
export function withSourceViewed(settings:ExperienceSettings,sessions:readonly SessionState[],viewedAt:Record<string,number>,monitoring:MonitoringSettings,nowSec:number,connections:Record<string,SourceConnection>={}):ExperienceSettings{
 let next=settings;
 for(const session of sessions){
  const viewed=own(viewedAt,session.id)?viewedAt[session.id]:undefined;
  if(viewed===undefined||!terminal(session.kind)||viewed+0.001<session.updatedAt)continue;
  if(isConversationUnread(session,next,monitoring,nowSec,own(connections,session.sourceId)?connections[session.sourceId]:undefined))next=withRead(next,session);
 }
 return next;
}

/** Read receipt observed in the source, reduced to whether it is unread and which result it last covered. */
export interface SourceReceipt { unread:boolean;published:string|null }
/** A receipt proves the user read a pet result only after it is seen to change: it went from unread to read,
 * or the source published a newer result that is already read. A read receipt seen first may predate the result. */
export function receiptConfirmsRead(baseline:SourceReceipt,current:SourceReceipt):boolean{
 return !current.unread&&(baseline.unread||baseline.published!==current.published);
}
