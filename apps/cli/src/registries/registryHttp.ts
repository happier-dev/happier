import type { RegistryHttpV1,RegistryHttpResultV1,RegistryHttpReadOptionsV1,RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { isCommunityIndexExactReadUrlV1, isGitHubRegistryRepositoryRequestV1, readCommunityIndexCatalogFailureV1, readCommunityIndexHttpRefusalV1, readCommunityIndexUpdatePostRefusalV1, readRegistryGitHubRepositoryV1, readRegistryHttpRateLimitV1, registryTokenHeaderV1 } from '@happier-dev/protocol/registries';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/release-runtime/httpRedirects';
import { createHash } from 'node:crypto';
type Memo=Readonly<{bytes:Uint8Array;etag?:string;lastModified?:string;fetchedAt:number}>;
export type RegistryHttpCredentialV1 = Readonly<{value:string;origin:string}>;
export type RegistryHttpCredentialResolutionV1 = string | RegistryHttpCredentialV1
  | Readonly<{state:'github_account_required'}> | null;
const rateLimitedUntil=new Map<string,number>();
/** Node transport only. Credential selection/materialization belongs to source admission. */
export function createRegistryHttpV1(input:Readonly<{signal?:AbortSignal;fetch?:typeof fetch;
  resolveToken?:(source:RegistrySourceV1)=>Promise<RegistryHttpCredentialResolutionV1>}>={}):RegistryHttpV1 {
  const memo=new Map<string,Memo>();
  const request=async(url:string,opts?:RegistryHttpReadOptionsV1, method='GET', body?:string, contentType?:string):Promise<RegistryHttpResultV1<Uint8Array>>=>{
    const jsonPost = method === 'POST' && contentType === 'application/json';
    const source = opts?.source;
    const requested = new URL(url);
    const sourceOrigin=source?new URL(source.url).origin:null;
    const githubSource=source?readRegistryGitHubRepositoryV1(source):null;
    const repo=githubSource?`/${encodeURIComponent(githubSource.owner)}/${encodeURIComponent(githubSource.repo)}`:null;
    const credential=source?await input.resolveToken?.(source)??null:null;
    const scopedCredential=credential && typeof credential==='object' && 'value' in credential ? credential : null;
    const token=typeof credential==='string'?credential:scopedCredential?.value??null;
    const anonymousStatus=credential && typeof credential==='object' && 'state' in credential ? credential : null;
    if(source?.token&&!token)return {ok:false,status:{state:'auth_failed'}};
    // A GitHub purpose credential stays at the API origin, including pinned file reads.
    const rawPath = method === 'GET' && scopedCredential?.origin === 'https://api.github.com'
      && requested.origin === 'https://raw.githubusercontent.com' && repo && requested.pathname.startsWith(repo + '/')
      ? /^([a-f0-9]{40})\/(.+)$/i.exec(requested.pathname.slice(repo.length + 1)) : null;
    const original = rawPath ? new URL(`https://api.github.com/repos${repo}/contents/${rawPath[2]}`) : requested;
    if (rawPath) original.searchParams.set('ref', rawPath[1]);
    let target = original;
    // Anonymous IP and authenticated-token quotas are independent at GitHub.
    // A rotated or newly admitted credential must not inherit another quota.
    const credentialKey=token?createHash('sha256').update(token).digest('hex'):'anonymous';
    const key=JSON.stringify([method,url,source?.id,credentialKey]);const cached=method==='GET'?memo.get(key):undefined;const seen=new Set<string>();
    while(true){
      input.signal?.throwIfAborted();
      if(seen.has(target.href))return {ok:false,status:{state:'unreachable'}};seen.add(target.href);
      const headers=new Headers();const credentialHeaderNames=new Set<string>();
      if (rawPath && target.href === original.href) headers.set('accept', 'application/vnd.github.raw+json');
      const githubTarget=githubSource && isGitHubRegistryRepositoryRequestV1(target,githubSource);
      const marketplace = source?.format === 'claude-marketplace';
      const sourceTarget = marketplace ? (githubSource ? githubTarget : target.href === new URL(source.url).href)
        : target.origin === sourceOrigin || githubTarget;
      const allowed=sourceTarget && (!scopedCredential || target.origin===scopedCredential.origin);
      const quotaKey=JSON.stringify([target.origin,token&&allowed?credentialKey:'anonymous']);
      const retryAt=rateLimitedUntil.get(quotaKey);if(retryAt&&retryAt>Date.now())return {ok:false,status:{state:'rate_limited',retryAt}};
      if(token&&allowed&&source){try{const header=registryTokenHeaderV1(source,token);headers.set(header.name,header.value);credentialHeaderNames.add(header.name.toLowerCase());}catch{return {ok:false,status:{state:'auth_failed'}};}}
      if(contentType) headers.set('content-type',contentType);
      if(cached&&target.href===original.href){if(cached.etag)headers.set('If-None-Match',cached.etag);if(cached.lastModified)headers.set('If-Modified-Since',cached.lastModified);}
      let response:Response;
      try{
        const init:RequestInit={method,headers,redirect:jsonPost?'error':'manual',signal:input.signal,...(body===undefined?{}:{body})};
        // The catalog binding is narrower than an origin. Resolve each hop here so
        // an origin-level redirect can't carry this credential to another repository.
        response=token&&allowed&&!marketplace
          ?await fetchWithCredentialRedirectRefusal(target.href,init,input.fetch??fetch,credentialHeaderNames)
          :await (input.fetch??fetch)(target,init);
      }
      catch(error){if(input.signal?.aborted||error instanceof CredentialRequestRedirectError)throw error;return {ok:false,status:{state:'unreachable'}};}
      if(response.status>=300&&response.status<400&&response.status!==304){const location=response.headers.get('location');if(jsonPost||!location)return {ok:false,status:{state:'unreachable'}};target=new URL(location,target);if(target.protocol!=='https:'&&(target.protocol!=='http:'||original.protocol==='https:')||target.username||target.password)return {ok:false,status:{state:'invalid_source'}};continue;}
      if(response.status===304&&cached)return {ok:true,value:cached.bytes,fetchedAt:cached.fetchedAt};
      const rateLimit=readRegistryHttpRateLimitV1({status:response.status,headers:response.headers,nowMs:Date.now()});
      if(rateLimit){if(rateLimit.retryAt!==undefined)rateLimitedUntil.set(quotaKey,rateLimit.retryAt);return {ok:false,status:rateLimit};}
      if (jsonPost && !response.ok) {
        const refusal = await readCommunityIndexUpdatePostRefusalV1(target.href, source, response);
        input.signal?.throwIfAborted();
        if (refusal) return refusal;
      } else if (isCommunityIndexExactReadUrlV1(target.href, source)) {
        const refusal = await readCommunityIndexHttpRefusalV1(response);
        input.signal?.throwIfAborted();
        if (refusal) return { ok: false, status: refusal };
      }
      // GitHub also returns 404 for private repositories read anonymously.
      if((anonymousStatus || !token && opts?.marketplaceChild) && githubTarget && target.origin==='https://api.github.com'
        && (response.status===401 || response.status===403 || response.status===404)) {
        return {ok:false,status:anonymousStatus ?? {state:'github_account_required'}};
      }
      const catalogFailure = readCommunityIndexCatalogFailureV1(response.status, target.href, source);
      if (catalogFailure) return { ok: false, status: catalogFailure };
      if(response.status===401||response.status===403)return {ok:false,status:{state:'auth_failed'}};
      if(!response.ok)return {ok:false,status:{state:response.status===404?'invalid_source':'unreachable'}};
      const bytes=new Uint8Array(await response.arrayBuffer());const fetchedAt=Date.now();
      if(method==='GET') memo.set(key,{bytes,fetchedAt,etag:response.headers.get('etag')??undefined,lastModified:response.headers.get('last-modified')??undefined});
      return {ok:true,value:bytes,fetchedAt};
    }
  };
  const textResult=async(url:string,opts:RegistryHttpReadOptionsV1|undefined, method='GET', body?:string, contentType?:string):Promise<RegistryHttpResultV1<string>>=>{
    const r=await request(url,opts,method,body,contentType);
    return r.ok?{...r,value:new TextDecoder().decode(r.value)}:r;
  };
  const jsonResult = async (result: Promise<RegistryHttpResultV1<Uint8Array>>): Promise<RegistryHttpResultV1<unknown>> => {
    const response = await result;
    if (!response.ok) return response;
    try { return { ...response, value: JSON.parse(new TextDecoder().decode(response.value)) as unknown }; }
    catch { return { ok: false, status: { state: 'invalid_source' } }; }
  };
  return {getBytes:(url,opts)=>request(url,opts),getText:(url,opts)=>textResult(url,opts),
    postForm:(url,body,opts)=>textResult(url,opts,'POST',body,'application/x-www-form-urlencoded'),
    getJson:(url, opts) => jsonResult(request(url, opts)),
    postJson:(url, body, opts) => jsonResult(request(url, opts, 'POST', JSON.stringify(body), 'application/json')),
  };
}
