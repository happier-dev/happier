import {createHash, randomBytes} from 'node:crypto';
import type {SourceConfig,SessionState} from './types';
import type {SourceConnection} from './monitoringTypes';

const errorCodes=new Set(['config-invalid','config-future-version','config-io','pet-unavailable','state-unavailable','notification-storage']);
const authCodes=new Set(['missing-binary','invalid-binary','timeout','unrecognized-output','spawn-error']);
const kinds=['started','waiting','resumed','completed','failed','cancelled'] as const;
type Input={version:string;platform:string;arch:string;sources:SourceConfig[];sessions:SessionState[];connections?:Record<string,SourceConnection>;applicationLaunches?:Record<string,{level:string}>;errors?:string[]};
/** Whitelist projection. No file content, paths, titles or free-form errors enter a report. */
export function createDiagnostics(input:Input){
 const salt=randomBytes(32);
 const hash=(value:string)=>createHash('sha256').update(salt).update(value).digest('hex').slice(0,24);
 const sources=input.sources.slice(0,1000).map(source=>{
  const connection=input.connections?.[source.id],auth=connection?.auth,level=input.applicationLaunches?.[source.id]?.level;
  const errors:string[]=[];
  if(connection?.directoryError)errors.push('directory-unavailable');
  if(auth?.state==='error'&&auth.code&&authCodes.has(auth.code))errors.push(`auth-${auth.code}`);
  return{id:hash(JSON.stringify(['source',source.id])),adapter:['codex','claude-code','claude-cowork','opencode'].includes(source.adapter)?source.adapter:'custom',enabled:source.enabled,launch:level==='application'||level==='session'?level:'unsupported',errors};
 });
 const sessions=input.sessions.slice(0,1000).filter(s=>kinds.includes(s.kind)).map(session=>({id:hash(JSON.stringify(['session',session.sourceId,session.sessionId])),source:hash(JSON.stringify(['source',session.sourceId])),state:session.kind}));
 const counts=Object.fromEntries(kinds.map(kind=>[kind,sessions.filter(s=>s.state===kind).length]));
 return{schemaVersion:1,generatedAt:new Date().toISOString(),version:/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(input.version)?input.version:'unknown',platform:['darwin','win32','linux'].includes(input.platform)?input.platform:'unknown',arch:['arm64','x64','ia32','arm'].includes(input.arch)?input.arch:'unknown',sources,sessions,counts,errors:[...new Set((input.errors??[]).filter(code=>errorCodes.has(code)))]};
}
