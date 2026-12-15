import { execFile } from 'node:child_process';

/** Reads the bundle path of the frontmost macOS application through lsappinfo (no Automation permission needed). */
export function frontmostApplicationPath(platform:NodeJS.Platform=process.platform):Promise<string|undefined>{
 if(platform!=='darwin')return Promise.resolve(undefined);
 return new Promise(resolve=>{
  execFile('/usr/bin/lsappinfo',['front'],{timeout:1000},(error,front)=>{
   const asn=front?.trim();
   if(error||!asn||!/^ASN:[0-9a-fx-]+:?$/i.test(asn))return resolve(undefined);
   execFile('/usr/bin/lsappinfo',['info','-only','bundlepath',asn],{timeout:1000},(infoError,info)=>resolve(infoError?undefined:parseBundlePath(info)));
  });
 });
}

/** Parses `"LSBundlePath"="/Applications/App.app"` output. */
export function parseBundlePath(output:string|undefined):string|undefined{
 const match=/"LSBundlePath"\s*=\s*"([^"]+)"/.exec(output??'');
 return match?normalizeAppPath(match[1]!):undefined;
}

export function normalizeAppPath(value:string):string{return value.replace(/\/+$/,'');}
