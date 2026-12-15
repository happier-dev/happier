import os from 'node:os';
import path from 'node:path';

/** Electron writes the chosen remote-debugging port beside the desktop app state. */
export function openCodeDebugPortFile(platform:NodeJS.Platform,home=os.homedir(),env:NodeJS.ProcessEnv=process.env):string|undefined {
 if(platform==='darwin')return path.posix.join(home,'Library','Application Support','ai.opencode.desktop','DevToolsActivePort');
 if(platform==='win32')return path.win32.join(env.APPDATA??path.win32.join(home,'AppData','Roaming'),'ai.opencode.desktop','DevToolsActivePort');
 if(platform==='linux')return path.posix.join(env.XDG_CONFIG_HOME??path.posix.join(home,'.config'),'ai.opencode.desktop','DevToolsActivePort');
 return undefined;
}

export function parseDevToolsPort(value:string|undefined):number|undefined {
 if(typeof value!=='string')return undefined;
 const first=value.split(/\r?\n/,1)[0]!.trim();
 if(!/^\d{1,5}$/.test(first))return undefined;
 const port=Number(first);
 return port>=1&&port<=65535?port:undefined;
}

/** Drive the desktop app's own session search; the result id carries the exact session.
 * Waits react to DOM mutations rather than chained timers: a hidden or occluded OpenCode window
 * throttles setTimeout to ≥1s (≈1min after five minutes hidden), which made polling crawl or time out. */
export function openCodeSearchExpression(sessionID:string,query=sessionID):string {
 const sid=JSON.stringify(sessionID),text=JSON.stringify(query);
 return `(async()=>{
  const sid=${sid},query=${text};
  const waitFor=(find,ms)=>new Promise(resolve=>{
   const hit=find();if(hit)return resolve(hit);
   const deadline=performance.now()+ms;
   const done=value=>{observer.disconnect();clearTimeout(timer);resolve(value)};
   const observer=new MutationObserver(()=>{const node=find();if(node)done(node);else if(performance.now()>deadline)done(null)});
   observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true});
   const timer=setTimeout(()=>done(find()),ms);
  });
  const combo=()=>document.querySelector('[role="combobox"]');
  if(!combo()){
   const button=[...document.querySelectorAll('button')].find(node=>/⇧⌘F|Search sessions|搜索会话/.test(node.textContent||''));
   if(button)button.click();
   else window.dispatchEvent(new KeyboardEvent('keydown',{key:'F',code:'KeyF',metaKey:true,shiftKey:true,bubbles:true}));
  }
  const input=await waitFor(combo,2000);
  if(!input)return false;
  if(query){
   const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
   if(setter)setter.call(input,query);else input.value=query;
   input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  const target=await waitFor(()=>[...document.querySelectorAll('[role="option"]')].find(option=>{
   try{return decodeURIComponent(option.id||'').includes(sid)}catch{return false}
  }),3000);
  if(!target)return false;
  target.click();
  return true;
 })()`;
}

async function debugTargets(port:number):Promise<Array<{type?:string;url?:string;webSocketDebuggerUrl?:string}>> {
 const response=await fetch(`http://127.0.0.1:${port}/json`,{signal:AbortSignal.timeout(1500)});
 if(!response.ok)throw new Error('OpenCode debug endpoint unavailable');
 const body:unknown=await response.json();
 if(!Array.isArray(body))throw new Error('Invalid OpenCode debug target list');
 return body as Array<{type?:string;url?:string;webSocketDebuggerUrl?:string}>;
}

export async function openCodeDebugAvailable(port:number):Promise<boolean> {
 try{return (await debugTargets(port)).some(target=>typeof target.webSocketDebuggerUrl==='string'&&target.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:')&&typeof target.url==='string'&&target.url.startsWith('oc://renderer/'));}catch{return false;}
}

async function evaluate(url:string,expression:string):Promise<unknown> {
 if(typeof WebSocket!=='function')throw new Error('WebSocket unavailable');
 return new Promise((resolve,reject)=>{
  const socket=new WebSocket(url);
  const timer=setTimeout(()=>{socket.close();reject(new Error('OpenCode navigation timed out'));},8000);
  const finish=(action:()=>void)=>{clearTimeout(timer);try{socket.close();}catch{}action();};
  socket.onopen=()=>socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  socket.onerror=()=>finish(()=>reject(new Error('OpenCode debug connection failed')));
  socket.onclose=()=>finish(()=>reject(new Error('OpenCode debug connection closed')));
  socket.onmessage=(event)=>{
   let message:{id?:number;result?:{result?:{value?:unknown}};error?:{message?:string}};
   try{message=JSON.parse(String(event.data));}catch{return;}
   if(message.id!==1)return;
   if(message.error)return finish(()=>reject(new Error(message.error?.message||'OpenCode navigation failed')));
   finish(()=>resolve(message.result?.result?.value));
  };
 });
}

export async function navigateOpenCodeSession(port:number,sessionID:string):Promise<boolean> {
 if(!/^ses_[A-Za-z0-9]+$/.test(sessionID))return false;
 const target=(await debugTargets(port)).find(item=>item.type==='page'&&typeof item.webSocketDebuggerUrl==='string'&&typeof item.url==='string'&&item.url.startsWith('oc://renderer/'));
 if(!target?.webSocketDebuggerUrl)return false;
 return (await evaluate(target.webSocketDebuggerUrl,openCodeSearchExpression(sessionID)))===true;
}

/** A minimized window keeps its debug target but throttles timers, so callers restore it first. */
export async function openCodePageVisible(port:number):Promise<boolean>{
 try{
  const target=(await debugTargets(port)).find(item=>item.type==='page'&&typeof item.webSocketDebuggerUrl==='string'&&typeof item.url==='string'&&item.url.startsWith('oc://renderer/'));
  if(!target?.webSocketDebuggerUrl)return false;
  return (await evaluate(target.webSocketDebuggerUrl,'document.visibilityState'))==='visible';
 }catch{return false;}
}
