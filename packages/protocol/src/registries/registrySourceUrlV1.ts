import { isCatalogWebUrlV1 } from '../marketplace/catalogWebUrlV1.js';
import { z } from '../zodRuntimePolicy.js';

export function normalizeRegistrySourceUrlV1(raw: string): string {
  const url = new URL(raw.trim());
  if (!isCatalogWebUrlV1(url)) throw new Error('invalid_source');
  url.hash = ''; url.hostname = url.hostname.toLowerCase();
  // A repository or a skills.sh page is the same with or without a final slash; a web catalog may answer only one of the two addresses.
  if (url.hostname === 'github.com' || url.hostname === 'skills.sh' || /\.git\/+$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'github.com') url.pathname = url.pathname.replace(/\.git$/, '');
  return url.pathname === '/' && !url.search ? url.toString().replace(/\/$/, '') : url.toString();
}

export type RegistrySourceUrlErrorCodeV1 = 'registry_url_web_required' | 'registry_url_credentials_forbidden';
export const registryFetchSourceUrlV1=()=>z.string().check(z.url(), z.check<string>(ctx=>{
  if(ctx.issues.length)return;
  const url=new URL(ctx.value);
  const code:RegistrySourceUrlErrorCodeV1|null=url.protocol!=='https:'&&url.protocol!=='http:'?'registry_url_web_required'
    :url.username||url.password?'registry_url_credentials_forbidden':null;
  if(code)ctx.issues.push({code:'custom',input:ctx.value,params:{registrySourceUrlErrorCode:code}});
}));

/** Preserve the URL validator's reason without inferring one from an issue path or message. */
export function readRegistrySourceUrlErrorCodeV1(error:unknown):RegistrySourceUrlErrorCodeV1|null {
  if(!(error instanceof z.core.$ZodError))return null;
  for(const issue of error.issues){
    if(issue.code!=='custom')continue;
    const code=issue.params?.registrySourceUrlErrorCode;
    if(code==='registry_url_web_required'||code==='registry_url_credentials_forbidden')return code;
  }
  return null;
}
