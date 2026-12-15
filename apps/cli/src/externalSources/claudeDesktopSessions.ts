import {constants} from 'node:fs';
import {lstat,open,readdir} from 'node:fs/promises';
import path from 'node:path';

const localId=/^local_[A-Za-z0-9-]{1,64}$/;
const MAX_FILE=1024*1024,MAX_FILES=2000;

/** Root of Claude Desktop's Code session index, per platform. */
export function claudeDesktopSessionsRoot(platform:NodeJS.Platform,home:string,env:NodeJS.ProcessEnv=process.env):string|undefined{
 if(platform==='darwin')return path.posix.join(home,'Library','Application Support','Claude','claude-code-sessions');
 if(platform==='win32')return path.win32.join(env.APPDATA??path.win32.join(home,'AppData','Roaming'),'Claude','claude-code-sessions');
 return undefined;
}

/** Deep link handled by Claude Desktop (observed on 1.x with Code 2.1.321): `claude://code/continue?session=local_…`. */
export function claudeSessionURL(desktopSessionId:string):string|undefined{
 return localId.test(desktopSessionId)?`claude://code/continue?session=${desktopSessionId}`:undefined;
}

async function readIndexEntry(file:string):Promise<Record<string,unknown>|undefined>{
 const before=await lstat(file);
 if(!before.isFile()||before.isSymbolicLink()||before.size>MAX_FILE)return undefined;
 const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
  const stat=await handle.stat();if(stat.dev!==before.dev||stat.ino!==before.ino||stat.size>MAX_FILE)return undefined;
  const value:unknown=JSON.parse((await handle.readFile()).toString('utf8'));
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
 }finally{await handle.close();}
}

interface IndexEntry {id:string;cli:string[];archived:boolean}
/** Private, version-pinned layout `<root>/<account>/<org>/local_*.json`; only ID, archive and focus fields are kept. */
async function* indexEntries(root:string):AsyncGenerator<IndexEntry>{
 const files:string[]=[];
 const children=async(directory:string)=>{try{return(await readdir(directory,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&!entry.name.startsWith('.')).map(entry=>path.join(directory,entry.name));}catch{return[];}};
 for(const account of await children(root))for(const org of await children(account)){
  try{for(const name of await readdir(org))if(/^local_[A-Za-z0-9-]{1,64}\.json$/.test(name)&&files.length<MAX_FILES)files.push(path.join(org,name));}catch{}
 }
 for(const file of files){
  let entry:Record<string,unknown>|undefined;
  try{entry=await readIndexEntry(file);}catch{continue;/* A file being rewritten must not block the others. */}
  const id=entry?.sessionId;
  if(!entry||typeof id!=='string'||!localId.test(id)||`${id}.json`!==path.basename(file))continue;
  const cli=[entry.cliSessionId,entry.lastAssistantCliSessionId].filter((value):value is string=>typeof value==='string'&&value.length>0&&value.length<=1024);
  yield{id,cli,archived:entry.isArchived===true};
 }
}

/** Maps a CLI session ID (from hooks or ~/.claude/sessions) to the Desktop `local_…` session that owns it.
 * Returns undefined on any mismatch so callers fall back to opening the application. */
export async function findClaudeDesktopSession(root:string,cliSessionId:string):Promise<string|undefined>{
 if(typeof cliSessionId!=='string'||!cliSessionId||cliSessionId.length>1024)return undefined;
 for await(const entry of indexEntries(root))if(!entry.archived&&entry.cli.includes(cliSessionId))return entry.id;
 return undefined;
}
