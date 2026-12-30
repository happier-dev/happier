import { RegistryAppMappingV1Schema } from './registryAppMappingV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryKindV1Schema,RegistryFormatV1Schema } from './registrySourcesV1.js';
import { RegistryItemV1Schema,RegistrySkillContentRefV1Schema } from './registryItemsV1.js';
import { RegistryListPageV1Schema, RegistrySourceStatusV1Schema, RegistryContributionFamilyV1Schema } from './registryListV1.js';
const identity=()=>z.string().check(z.minLength(1));
export type RegistrySourceUrlErrorCodeV1 = 'registry_url_web_required' | 'registry_url_credentials_forbidden';
const sourceUrl=()=>z.string().check(z.url(), z.check<string>(ctx=>{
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
export const RegistryFetchRequestV1Schema=lazyZodSchema(()=>z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('detect'),url:sourceUrl(),kind:z.optional(z.literal('designSystem'))}),
  z.strictObject({op:z.literal('link'),url:sourceUrl(),ref:z.optional(RegistrySkillContentRefV1Schema)}),
  z.strictObject({op:z.literal('linkFiles'),url:sourceUrl(),itemId:z.string(),version:identity(),ref:RegistrySkillContentRefV1Schema}),
  z.strictObject({op:z.literal('list'),sourceId:identity(),kind:RegistryKindV1Schema,categoryId:z.optional(identity()),contributionFamily:z.optional(RegistryContributionFamilyV1Schema),query:z.optional(z.string()),cursor:z.optional(z.nullable(z.string()))}),
  z.strictObject({op:z.literal('read'),sourceId:identity(),kind:RegistryKindV1Schema,itemId:z.string(),version:z.optional(identity()),themeContent:z.optional(z.literal(true)),petContent:z.optional(z.literal(true)),creatorProfile:z.optional(z.literal(true)),listingDetails:z.optional(z.literal(true)),appMappingCorrection:z.optional(RegistryAppMappingV1Schema)})
    .check(z.refine(request => (request.themeContent === undefined || request.kind === 'theme')
      && (request.petContent === undefined || request.kind === 'pet'), 'Content intent must match the item kind')),
  z.strictObject({op:z.literal('files'),sourceId:identity(),kind:z.literal('skill'),itemId:z.string(),version:identity()}),
]));
export type RegistryFetchRequestV1=z.infer<typeof RegistryFetchRequestV1Schema>;
export const RegistrySkillFilesPayloadV1Schema=lazyZodSchema(()=>z.array(z.strictObject({path:identity(),unixMode:z.union([z.literal(0o644),z.literal(0o755)]),contentBase64:z.string()})));
export const RegistryFetchResponseV1Schema=lazyZodSchema(()=>z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('detect'),detected:z.union([z.strictObject({format:RegistryFormatV1Schema,kinds:z.array(RegistryKindV1Schema),title:identity(),itemCount:z.optional(z.number())}),
    z.strictObject({unsupported:z.enum(['organisation','unknown_format','needs_token','unreachable'])})])}),
  z.strictObject({op:z.literal('link'),items:z.array(RegistryItemV1Schema)}),
  z.strictObject({op:z.literal('list'),page:RegistryListPageV1Schema}),
  z.strictObject({op:z.literal('read'),item:RegistryItemV1Schema}),
  z.strictObject({op:z.literal('files'),files:RegistrySkillFilesPayloadV1Schema}),
  z.strictObject({op:z.literal('error'),status:RegistrySourceStatusV1Schema}),
]));
export type RegistryFetchResponseV1=z.infer<typeof RegistryFetchResponseV1Schema>;
export const RegistryDownloadRequestV1Schema=lazyZodSchema(()=>z.strictObject({sourceId:identity(),kind:z.literal('skill'),itemId:z.string(),version:identity()}));
export type RegistryDownloadRequestV1=z.infer<typeof RegistryDownloadRequestV1Schema>;
