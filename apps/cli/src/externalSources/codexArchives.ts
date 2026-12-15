import { lstat, readdir, open } from 'node:fs/promises';
import path from 'node:path';
import {constants} from 'node:fs';
import type { DatabaseSync as SQLiteDatabase } from 'node:sqlite';
import { sanitizeTitle } from './title';

/** Codex app-server read receipt: `first_unread_turn` is set when a turn is published and cleared when the thread is read. */
export interface CodexReadReceipt { unread:boolean;published:string|null }
export interface CodexConversationMetadata { archives:Record<string,boolean>;titles:Record<string,string>;receipts?:Record<string,CodexReadReceipt> }

/** Read the source-owned name index, never session transcripts. */
async function indexedTitles(directory:string,ids:Set<string>):Promise<Record<string,string>> {
 let file:Awaited<ReturnType<typeof open>>|undefined;
 try {
  const name=path.join(directory,'session_index.jsonl'),before=await lstat(name);
  if(!before.isFile()||before.isSymbolicLink()||before.size>8*1024*1024)return {};
  file=await open(name,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  const stat=await file.stat();
  if(!stat.isFile()||stat.dev!==before.dev||stat.ino!==before.ino||stat.size>8*1024*1024)return {};
  const buffer=Buffer.alloc(stat.size);await file.read(buffer,0,buffer.length,0);
  const latest=new Map<string,{title:string;updated:number}>();
  for(const line of buffer.toString('utf8').split('\n')) {
   if(line.length>65536)continue;
   try {
    const value=JSON.parse(line);if(!value||typeof value.id!=='string'||!ids.has(value.id))continue;
    const title=sanitizeTitle(value.thread_name),updated=typeof value.updated_at==='string'?Date.parse(value.updated_at):NaN;
    if(!title||!Number.isFinite(updated))continue;
    if(updated>=(latest.get(value.id)?.updated??-Infinity))latest.set(value.id,{title,updated});
   }catch{/* Ignore partial or invalid index records independently. */}
  }
  return Object.fromEntries([...latest].map(([id,{title}])=>[id,title]));
 }catch{return {};}finally{await file?.close();}
}

/** Read explicit Codex-owned display metadata; callers keep this snapshot only in memory. */
export async function readCodexConversationMetadata(home:string,sessionIds:readonly string[]):Promise<CodexConversationMetadata> {
 const ids:string[]=[];
 const seen=new Set<string>();
 for(const id of sessionIds) {
  if(typeof id!=='string'||!id||id.includes('\0')||seen.has(id))continue;
  seen.add(id);ids.push(id);
  if(ids.length===1000)break;
 }
 if(!ids.length)return {archives:{},titles:{}};
 const directory=path.join(home,'.codex');
 const names=await indexedTitles(directory,seen);
 const indexOnly={archives:{},titles:names};
 let candidates:{name:string;version:bigint}[];
 try {
  candidates=(await readdir(directory)).flatMap(name=>{
   const match=/^state_(\d+)\.sqlite$/.exec(name);
   return match?[{name,version:BigInt(match[1]!)}]:[];
  }).sort((a,b)=>a.version===b.version?b.name.localeCompare(a.name):a.version>b.version?-1:1);
 }catch{return indexOnly;}
 if(!candidates.length)return indexOnly;
 // Lazy loading also lets unsupported runtimes fail safely without breaking startup.
 let DatabaseSync:typeof SQLiteDatabase;
 try{({DatabaseSync}=await import('node:sqlite'));}catch{return indexOnly;}
 for(const {name} of candidates) {
  let db:SQLiteDatabase|undefined;
  try {
   const file=path.join(directory,name),before=await lstat(file);
   if(!before.isFile()||before.isSymbolicLink())continue;
   db=new DatabaseSync(file,{readOnly:true,enableForeignKeyConstraints:false,allowExtension:false,timeout:0});
   const after=await lstat(file);
   if(!after.isFile()||after.isSymbolicLink()||before.dev!==after.dev||before.ino!==after.ino)continue;
   // Unknown schemas and views are not an archive source. Only metadata is selected.
   const schema=db.prepare("SELECT type FROM sqlite_schema WHERE name = 'threads'").get();
   if(schema?.type!=='table')continue;
   const hasTitle=!!db.prepare("SELECT name FROM pragma_table_info('threads') WHERE name = 'title'").get();
   const rows=db.prepare(`SELECT id, archived${hasTitle?', title':''} FROM threads WHERE id IN (${ids.map(()=>'?').join(',')})`).all(...ids);
   const entries: [string,boolean][]=[],titles:[string,string][]=[];
   for(const row of rows) {
    if(typeof row.id!=='string'||!seen.has(row.id))continue;
    if(row.archived===0||row.archived===1)entries.push([row.id,row.archived===1]);
    const title=sanitizeTitle(row.title);if(title)titles.push([row.id,title]);
   }
   const receipts:[string,CodexReadReceipt][]=[];
   try{
    const columns=new Set(db.prepare("SELECT name FROM pragma_table_info('thread_read_receipts')").all().map(row=>row.name));
    if(db.prepare("SELECT type FROM sqlite_schema WHERE name = 'thread_read_receipts'").get()?.type==='table'&&columns.has('thread_id')&&columns.has('first_unread_turn')&&columns.has('last_published_turn')){
     for(const row of db.prepare(`SELECT thread_id, first_unread_turn, last_published_turn FROM thread_read_receipts WHERE thread_id IN (${ids.map(()=>'?').join(',')})`).all(...ids)){
      const unread=row.first_unread_turn,published=row.last_published_turn;
      if(typeof row.thread_id!=='string'||!seen.has(row.thread_id)||(unread!==null&&typeof unread!=='string')||(published!==null&&typeof published!=='string')||(published?.length??0)>1024)continue;
      receipts.push([row.thread_id,{unread:unread!==null,published}]);
     }
    }
   }catch{/* Read receipts are optional; their absence never affects archives or titles. */}
   return {archives:Object.fromEntries(entries),titles:{...Object.fromEntries(titles),...names},...receipts.length?{receipts:Object.fromEntries(receipts)}:{}};
  }catch{
   // Missing, busy, unsupported or unreadable databases convey no archive fact.
  }finally{db?.close();}
 }
 return indexOnly;
}

/** Compatibility API for callers that only need source-owned archive flags. */
export async function readCodexArchives(home:string,sessionIds:readonly string[]):Promise<Record<string,boolean>> {
 return (await readCodexConversationMetadata(home,sessionIds)).archives;
}
