import {createHash} from 'node:crypto';
import type {Notice} from './notifications';
import {sanitizeTitle} from './title';

interface NativeNotice {
 once(event:string,listener:(...args:any[])=>void):unknown;
 show():void;
}
interface Factory {isSupported():boolean;create(options:{id:string;groupId:string;title:string;body:string}):NativeNotice}
const labels={completed:'本轮结束',failed:'执行失败',cancelled:'已取消',waiting:'等待操作',unconfirmed:'状态待确认（来源暂未更新）'};
/** Only local metadata enters the OS. No reply text or external application is opened. */
export function createNoticeDelivery(factory:Factory,navigate:(target:{sessionId:string;runId:string})=>void,timeoutMs=1500){
 const live=new Set<NativeNotice>(),pending=new Set<()=>void>();let disposed=false;
 const deliver=(notice:Notice):Promise<boolean>=>new Promise(resolve=>{
  if(disposed){resolve(false);return;}
  try{
   if(!factory.isSupported()){resolve(false);return;}
   const title=sanitizeTitle(notice.title),source=sanitizeTitle(notice.sourceName)??'对话来源';
   const item=factory.create({id:'sourcepet-'+createHash('sha256').update(notice.key).digest('hex'),groupId:'sourcepet-'+createHash('sha256').update(notice.sourceId).digest('hex'),title:`SourcePet · ${source}`,body:title?`${title}\n${labels[notice.kind]}`:labels[notice.kind]});
   live.add(item);let finished=false;
   const finish=(shown:boolean)=>{if(finished)return;finished=true;clearTimeout(timer);pending.delete(cancel);if(!shown)live.delete(item);resolve(shown);};
   const cancel=()=>finish(false),timer=setTimeout(cancel,timeoutMs);pending.add(cancel);
   item.once('show',()=>finish(true));item.once('failed',()=>{live.delete(item);finish(false);});item.once('close',()=>live.delete(item));
   item.once('click',()=>{if(!disposed)navigate({sessionId:notice.sessionKey,runId:notice.runId});});
   try{item.show();}catch{live.delete(item);finish(false);}
  }catch{resolve(false);}
 });
 return{deliver,dispose:()=>{disposed=true;for(const cancel of pending)cancel();pending.clear();live.clear();}};
}
