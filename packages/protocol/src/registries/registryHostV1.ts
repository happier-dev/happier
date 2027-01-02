import { normalizeActionExecutorThrownError } from '../actions/executor/normalizeActionExecutorThrownError.js';
import { readRecord } from '../inputs/inputRecords.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import type { RegistryThemeAcquisitionV1 } from './registryThemeV1.js';
import { checkRegistryCopyUpdatesV1, checkRegistryUpstreamV1 } from './registryUpdatesV1.js';
import type { RegistryContentRefV1, RegistryProvenanceV1 } from './registryItemsV1.js';
import { decodeBase64,encodeBase64 } from '../crypto/base64.js';
import { REGISTRY_ACTION_INPUT_SCHEMAS_V1,REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,type RegistryActionIdV1 } from './registryActionsV1.js';
import { REGISTRY_FORMAT_ADAPTERS_V1 } from './formats/index.js';
import { githubRegistryAdapterV1,createGitHubRegistryOperationV1,readGitHubRepositoryV1 } from './formats/github.js';
import { detectHappierCatalogV1 } from './formats/happierCatalog.js';
import { detectDesignMdGitHubSourceV1 } from './formats/designMd.js';
import { claudeMarketplaceRegistryAdapterV1, createClaudeMarketplaceRegistryAdapterV1, marketplaceRepositoryAccessV1 } from './formats/claudeMarketplace.js';
import { couldReadWellKnownSkillsV1, readWellKnownSkillsV1 } from './formats/wellKnownSkills.js';
import { composeCatalogRegistryAdapterV1 } from './formats/composeCatalog.js';
import type { RegistryDetectedSourceV1,RegistryFetchContextV1,RegistryHttpV1,RegistryFormatAdapterV1 } from './formats/registryFormatAdapterV1.js';
import { HAPPIER_PICKS_SOURCE_ID,deriveRegistrySourceIdV1,normalizeRegistrySourceUrlV1,isRegistrySourceAtV1,isCommunityIndexCatalogUrlV1,REGISTRY_FORMAT_KINDS_V1,resolveLegacyRegistrySourceRefV1,readBuiltInRegistryAppTemplateHintsV1,registrySourceSupportsKindV1,type RegistrySourceV1,type RegistrySourceDescriptorV1,type RegistryRemoteSourceDescriptorV1 } from './registrySourcesV1.js';
import { DeploymentTemplateV1Schema } from '../plugins/contributions/deploymentTemplates.js';
import { readRegistryPackageCatalogValueV1 } from './registryPackageContentV1.js';
import { listHappierStarterCatalogV1, parseStarterCatalogV1, readHappierStarterCatalogItemV1 } from './formats/happierStarterCatalog.js';
import { HappierAppCatalogV1Schema, listHappierAppCatalogV1, readHappierAppCatalogItemV1 } from './formats/happierAppCatalog.js';
import { isHappierCatalogV1Envelope, listHappierCatalogV1, parseHappierCatalogV1, readInlineHappierCatalogItemV1 } from './happierCatalogV1.js';
import { RegistryFetchErrorV1, RegistrySkillMachineFallbackV1, type RegistryListPageV1, type RegistrySourceStatusV1 } from './registryListV1.js';
import { admitRegistryAdapterItemV1,isReadyRegistryThemeItemV1,type RegistryItemPointerV1,type RegistrySkillSourceV1,type RegistryItemV1,type RegistrySkillItemV1,type RegistrySkillContentRefV1 } from './registryItemsV1.js';
import { deriveMarketplaceSourceId } from '../marketplace/catalogSourceIdentityV1.js';
import { normalizeMarketplaceSourceUrlV1 } from '../marketplace/catalogWebUrlV1.js';
import { isUserGitHubRegistrySourceV1, resolveRegistryFetchPlanV1 } from './registryFetchPlanV1.js';
import { fetchRegistrySkillFilesV1,type RegistrySkillFileBytesV1 } from './registryGitTreeV1.js';
import { RegistryFetchRequestV1Schema,RegistryFetchResponseV1Schema,type RegistryFetchRequestV1,type RegistryFetchResponseV1 } from './registryRpcV1.js';
import type { RegistrySourcesMutationV1,RegistrySourcesMutationResultV1 } from './registrySourcesMutationV1.js';
import type { RegistryUpdateCheckResultV1 } from './registryUpdatesV1.js';
import { selectRegistryBotTemplateUpdatePointerV1 } from './registryBotTemplateUpdatePointerV1.js';
import { readBotTemplateArtifactV1, type ResolvedBotTemplateReleaseV1 } from '../bots/templates/botTemplateV1.js';
import type { PluginBotTemplateContributionV1 } from '../plugins/contributions/botTemplates.js';
import type { RegistryPetAcquisitionV1 } from './registryPetV1.js';
import { getCanonicalPetSpritesheetMediaTypeV1 } from '../pets/assetFormats.js';
import { createAppCatalogIndexReadsV1 } from './formats/registryAppCatalogV1.js';
export { createAppCatalogIndexReadsV1 } from './formats/registryAppCatalogV1.js';
export type RegistryBotTemplateReaderV1 = (input: Readonly<{
  item: RegistryItemV1; source: RegistrySourceDescriptorV1; context: RegistryFetchContextV1;
  contributionId: string;
}>) => Promise<ResolvedBotTemplateReleaseV1>;
type RegistrySourceFetchRequestV1<T = RegistryFetchRequestV1> = T extends { sourceId: string } ? Omit<T, 'sourceId'> : never;
type RegistryHostCommonDepsV1=Readonly<{
  http:RegistryHttpV1;signal?:AbortSignal;git?:RegistryFetchContextV1['git'];
  sha256Bytes?:RegistryFetchContextV1['sha256Bytes'];
  packageContent?:RegistryFetchContextV1['packageContent'];
  withAppCatalog?:RegistryFetchContextV1['withAppCatalog'];
  readSources:()=>Promise<readonly RegistrySourceDescriptorV1[]>;
  /** Bind transport credentials once to the selected source for this finite fetch. */
  admitSource?:(source:RegistrySourceDescriptorV1)=>Promise<RegistryFetchContextV1>;
  readThemeUpdateItems?: () => Promise<readonly Readonly<{ key: string; provenance: RegistryProvenanceV1 }>[]>;
  mutateSources?:(mutation:RegistrySourcesMutationV1)=>Promise<RegistrySourcesMutationResultV1>;
  /** Carry an eligible fallback to the enclosing Skill Action before any write. */
  skillMachineFallback?: 'github' | 'enclosing';
  /** The daemon transport adapter admits its wire response before returning it. */
  daemonFetch?:(request:RegistryFetchRequestV1, source?: RegistrySourceDescriptorV1)=>Promise<RegistryFetchResponseV1>;
  readPluginBotTemplates?: RegistryBotTemplateReaderV1;
  /** Uses the existing Account-scoped template.preview Action carrier. */
  readBotTemplateOnDaemon?:(pointer:RegistryItemPointerV1,contributionId:string)=>Promise<ResolvedBotTemplateReleaseV1>;
  /** Delegates the same approved create Action; never sends credential material to the client. */
  createSourceOnDaemon?:(input:import('zod/mini').infer<typeof REGISTRY_ACTION_INPUT_SCHEMAS_V1['registries.sources.create']>)=>Promise<import('zod/mini').infer<typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.create']>>;
}>;
export type RegistryHostDepsV1 = RegistryHostCommonDepsV1 & (
  | Readonly<{ host: 'node'; updates?: (filter?: import('./registryActionsV1.js').RegistryInstalledUpdateCheckInputV1) => Promise<RegistryUpdateCheckResultV1> }>
  | Readonly<{ host: 'web' | 'native'; updates?: (filter?: import('./registryActionsV1.js').RegistryUpdateCheckInputV1,
      source?: RegistrySourceDescriptorV1) => Promise<RegistryUpdateCheckResultV1> }>
);
/** Only rejected transport calls carry this mark; adapter/parser TypeErrors do not. */
class RegistryTransportFailureV1 extends Error {
  constructor(readonly original: TypeError) {
    super('Registry transport unavailable');
  }
}
function adapterFor(source:Pick<RegistrySourceV1,'format'>):RegistryFormatAdapterV1 {
  const adapter=(REGISTRY_FORMAT_ADAPTERS_V1 as Partial<Record<RegistrySourceV1['format'],RegistryFormatAdapterV1>>)[source.format];
  if(!adapter) throw new RegistryFetchErrorV1({state:'newer_format',found:source.format});
  return adapter;
}
function admitRegistryFetchResponseV1(response: RegistryFetchResponseV1): RegistryFetchResponseV1 {
  if (response.op === 'read' && isReadyRegistryThemeItemV1(response.item)) return response;
  return RegistryFetchResponseV1Schema.parse(response);
}
/** An optional picks kind disappears only after a successful empty answer, never an outage. */
function isConfirmedEmptyPicksPage(page: RegistryListPageV1): boolean {
  return page.sourceId === HAPPIER_PICKS_SOURCE_ID && page.status.state === 'ok' && page.items.length === 0;
}
function applyRegistryAppTemplateHintsV1(item: RegistryItemV1, hints: ReturnType<typeof readBuiltInRegistryAppTemplateHintsV1>): RegistryItemV1 {
  if (item.payload.kind !== 'app' || !hints) return item;
  const { domainHealthChecks: _domainHealthChecks, catalogTemplateLicense, upstreamProjectLicense, ...descriptorHints } = hints;
  const summary = {
    ...item.summary,
    ...(upstreamProjectLicense ? { license: upstreamProjectLicense } : {}),
    appMetadata: { ...item.summary.appMetadata, catalogTemplateLicense },
  };
  if (item.payload.state !== 'ready' || Object.keys(descriptorHints).length === 0) return { ...item, summary };
  const parsed = DeploymentTemplateV1Schema.safeParse({ ...item.payload.app, ...descriptorHints });
  if (parsed.success) return { ...item, summary, payload: { ...item.payload, app: parsed.data } };
  const diagnostics = parsed.error.issues.map(issue => ({ field: issue.path.map(String).join('.') || 'app', reason: issue.code }));
  return { ...item, summary: { ...summary, problem: { code: 'needs_review', diagnostics } },
    payload: { kind: 'app', state: 'needs_review', ref: item.payload.ref, diagnostics } };
}
export async function detectRegistrySourceV1(ctx:RegistryFetchContextV1,url:string,kind?:'skill'|'designSystem'):Promise<RegistryDetectedSourceV1> {
  const normalized=normalizeRegistrySourceUrlV1(url);
  const repo=readGitHubRepositoryV1(normalized);
  if(repo) {
    if (kind === 'designSystem') return detectDesignMdGitHubSourceV1(ctx, normalized, repo);
    // An explicit skill file selects its folder; otherwise detect the format at
    // the selected folder/ref, which may differ from the repository root.
    if (!new URL(normalized).pathname.endsWith('/SKILL.md')) {
      const appCatalog = kind === 'skill' ? null : await composeCatalogRegistryAdapterV1.detect?.(ctx, normalized);
      if (appCatalog) return appCatalog;
      const marketplace = await claudeMarketplaceRegistryAdapterV1.detect(ctx, normalized);
      if (marketplace) return marketplace;
    }
    const response=await ctx.http.getJson(`https://api.github.com/repos/${repo.owner}/${repo.repo}`);
    if (!response.ok && response.status.state === 'rate_limited') throw new RegistryFetchErrorV1(response.status);
    if (!response.ok) return { unsupported: response.status.state === 'auth_failed'
      || response.status.state === 'github_account_required' ? 'needs_token' : 'unreachable' };
    return {format:'git',kinds:['skill'],title:repo.repo};
  }
  if (kind === 'designSystem') return { unsupported: 'unknown_format' };
  if(/^https:\/\/github\.com\/[^/?#]+\/?$/.test(normalized)) return {unsupported:'organisation'};
  if(new URL(normalized).hostname==='skills.sh') return {format:'skills-sh',kinds:['skill'],title:'skills.sh'};
  if(normalized.endsWith('.git')) return {format:'git',kinds:['skill'],title:new URL(normalized).pathname.split('/').at(-1)!.replace(/\.git$/,'')};
  const detectionAdapters: readonly RegistryFormatAdapterV1[] = Object.values(REGISTRY_FORMAT_ADAPTERS_V1);
  let fetchFailure: RegistryFetchErrorV1 | undefined;
  for (const adapter of detectionAdapters) {
    if (!adapter.detect || kind && !adapter.kinds.includes(kind)) continue;
    try {
      const detected = await adapter.detect(ctx, normalized);
      if (detected && (!kind || 'unsupported' in detected || detected.kinds.includes(kind))) return detected;
    } catch (error) {
      if (!(error instanceof RegistryFetchErrorV1)) throw error;
      fetchFailure ??= error;
    }
  }
  if (fetchFailure) throw fetchFailure;
  return {unsupported:'unknown_format'};
}
export function createRegistryHostV1(deps:RegistryHostDepsV1) {
  // Node terminates exact copy reads here; clients use the existing addressed transport.
  const clientUpdates = deps.host === 'node' ? undefined : deps.updates;
  const transport = async <T>(read: () => Promise<T>): Promise<T> => {
    try {
      deps.signal?.throwIfAborted();
      return await read();
    } catch (error) {
      if (error instanceof TypeError && !deps.signal?.aborted) {
        throw new RegistryTransportFailureV1(error);
      }
      throw error;
    }
  };
  const wrapHttp = (source: RegistryHttpV1): RegistryHttpV1 => ({
    getJson: (...args) => transport(() => source.getJson(...args)),
    getText: (...args) => transport(() => source.getText(...args)),
    getBytes: (...args) => transport(() => source.getBytes(...args)),
    ...(source.postForm ? { postForm: (...args: Parameters<NonNullable<RegistryHttpV1['postForm']>>) => transport(() => source.postForm!(...args)) } : {}),
    ...(source.postJson ? { postJson: (...args: Parameters<NonNullable<RegistryHttpV1['postJson']>>) => transport(() => source.postJson!(...args)) } : {}),
  });
  const wrapAppCatalog = (read: RegistryFetchContextV1['withAppCatalog']): RegistryFetchContextV1['withAppCatalog'] => read
    ? (input, consume) => read(input, sharedHttp => consume(wrapHttp(sharedHttp)))
    : undefined;
  const http = wrapHttp(deps.http);
  const withAppCatalog = wrapAppCatalog(deps.withAppCatalog ?? (deps.host === 'node' ? undefined : createAppCatalogIndexReadsV1()));
  const ctx: RegistryFetchContextV1 = { http, signal: deps.signal, sha256Bytes: deps.sha256Bytes, git: deps.git, packageContent: deps.packageContent, withAppCatalog };
  const viaDaemon = async (request: RegistryFetchRequestV1, source?: RegistrySourceDescriptorV1): Promise<RegistryFetchResponseV1> => {
    const fetch = deps.daemonFetch;
    return fetch
      ? transport(() => fetch(request, source))
      : { op: 'error', status: { state: 'needs_machine' } };
  };
  const withFetchPlacement = async <T>(source: RegistrySourceDescriptorV1,
    intent: Pick<Parameters<typeof resolveRegistryFetchPlanV1>[0], 'op' | 'kind' | 'themeContent' | 'hasLocalPackageContent'>,
    read: (placement: 'direct' | 'daemon') => Promise<T>,
    readStatus?: (response: T) => RegistrySourceStatusV1 | null): Promise<T> => {
    const placements = resolveRegistryFetchPlanV1({ host: deps.host, adapter: adapterFor(source), source, ...intent });
    const github = isUserGitHubRegistrySourceV1(source);
    for (const [index, placement] of placements.entries()) {
      const hasFallback = placement === 'direct' && index + 1 < placements.length;
      const canMoveToMachine = (status: RegistrySourceStatusV1): status is Extract<RegistrySourceStatusV1, { state: 'github_account_required' | 'needs_machine' }> =>
        hasFallback && (status.state === 'needs_machine' || github && status.state === 'github_account_required');
      let fallbackStatus: RegistrySkillMachineFallbackV1['status'];
      try {
        const response = await read(placement);
        const status = readStatus?.(response);
        if (!status || !canMoveToMachine(status)) return response;
        fallbackStatus = status;
      } catch (error) {
        if (hasFallback && (deps.host === 'web' || source.format === 'claude-marketplace' || ('token' in source && source.token))
          && error instanceof RegistryTransportFailureV1) {
          fallbackStatus = { state: 'unreachable' };
        } else if (error instanceof RegistryFetchErrorV1 && canMoveToMachine(error.status)) {
          fallbackStatus = error.status;
        } else throw error;
      }
      const useEnclosingAction = source.format === 'claude-marketplace'
        ? readStatus !== undefined && deps.skillMachineFallback === 'enclosing'
        : github && deps.skillMachineFallback !== undefined;
      if (useEnclosingAction) throw new RegistrySkillMachineFallbackV1(fallbackStatus);
    }
    throw new RegistryFetchErrorV1({ state: 'unreachable' });
  };
  const sourceById=async(id:string)=>{
    deps.signal?.throwIfAborted();
    const source=(await deps.readSources()).find(source=>source.id===resolveLegacyRegistrySourceRefV1(id));
    if(!source) throw new RegistryFetchErrorV1({state:'invalid_source'});
    return source;
  };
  const admitSource = async (source: RegistrySourceDescriptorV1, operationCtx: RegistryFetchContextV1) => {
    if (!source.enabled) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    if (!deps.admitSource) return operationCtx;
    const admitted = await deps.admitSource(source);
    return { ...admitted, sha256Bytes: deps.sha256Bytes, http: wrapHttp(admitted.http), withAppCatalog: wrapAppCatalog(admitted.withAppCatalog) };
  };
  const direct=async(request:Extract<RegistryFetchRequestV1,{sourceId:string}>,source:RegistrySourceDescriptorV1, operationCtx: RegistryFetchContextV1):Promise<RegistryFetchResponseV1>=>{
    if ('packageContent' in source) {
      if (request.op === 'files' || !registrySourceSupportsKindV1(source, request.kind)) throw new RegistryFetchErrorV1({state:'invalid_source'});
      const { value, fetchedAt } = await readRegistryPackageCatalogValueV1(operationCtx, source);
      if (isHappierCatalogV1Envelope(value)) {
        const catalog = parseHappierCatalogV1(value);
        const scope = { sourceId: source.id, kind: request.kind, fetchedAt };
        if (request.op === 'list') return { op: 'list', page: listHappierCatalogV1(catalog, { ...scope, query: request.query }) };
        return { op: 'read', item: readInlineHappierCatalogItemV1(catalog, { ...scope, itemId: request.itemId, version: request.version }) };
      }
      if (request.kind === 'starter') {
        const catalog = parseStarterCatalogV1(value);
        if (request.op === 'list') return { op: 'list', page: listHappierStarterCatalogV1({ sourceId: source.id, catalog, fetchedAt, query: request.query }) };
        return { op: 'read', item: readHappierStarterCatalogItemV1({ sourceId: source.id, catalog, fetchedAt, itemId: request.itemId, version: request.version, packageContent: source.packageContent }) };
      }
      const parsed = request.kind === 'app' ? HappierAppCatalogV1Schema.safeParse(value) : undefined;
      if (!parsed?.success) throw new RegistryFetchErrorV1({state:'invalid_source'});
      const catalog = parsed.data;
      if(request.op==='list') return {op:'list',page:listHappierAppCatalogV1({sourceId:source.id,catalog,fetchedAt,query:request.query})};
      return {op:'read',item:readHappierAppCatalogItemV1({sourceId:source.id,catalog,fetchedAt,
        itemId:request.itemId,version:request.version,packageContent:source.packageContent,appMappingCorrection:request.appMappingCorrection})};
    }
    const adapter=adapterFor(source);
    if(!registrySourceSupportsKindV1(source, request.kind)) throw new RegistryFetchErrorV1({state:'invalid_source'});
    if(request.op==='list') return {op:'list',page:await adapter.list(operationCtx,{...request,source})};
    const formatCtx: RegistryFetchContextV1 = { ...operationCtx, readTargetItem: async target => {
      const descriptor: RegistrySourceDescriptorV1 = { ...target.source, origin: { kind: 'built_in' }, removable: false };
      const appTemplateHints = readBuiltInRegistryAppTemplateHintsV1(descriptor, target.itemId);
      const targetAdapter = adapterFor(descriptor);
      const placements = resolveRegistryFetchPlanV1({ host: deps.host, adapter: targetAdapter, source: descriptor, op: 'read',
        ...(target.themeContent ? { themeContent: target.themeContent } : {}) });
      for (const [index, placement] of placements.entries()) {
        try {
          if (placement === 'direct') return applyRegistryAppTemplateHintsV1(
            admitRegistryAdapterItemV1(await targetAdapter.read({ ...operationCtx, appTemplateHints }, target)), appTemplateHints);
          // Only the selected catalog pointer reaches its target's transport.
          const response = admitRegistryFetchResponseV1(await viaDaemon({ op: 'read', sourceId: source.id,
            kind: request.kind, itemId: request.itemId, ...(request.version === undefined ? {} : { version: request.version }),
            ...(request.op === 'read' && request.themeContent ? { themeContent: request.themeContent } : {}),
            ...('appMappingCorrection' in request && request.appMappingCorrection ? { appMappingCorrection: request.appMappingCorrection } : {}) }, source));
          if (response.op !== 'read') throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
            ? response.status : { state: 'invalid_source' });
          return response.item;
        } catch (error) {
          if (error instanceof RegistryTransportFailureV1) {
            if (placement === 'direct' && index + 1 < placements.length) continue;
            // This is the target's failure, not failure of the curated catalog.
            throw new RegistryFetchErrorV1({ state: 'unreachable' });
          }
          throw error;
        }
      }
      throw new RegistryFetchErrorV1({ state: 'unreachable' });
    } };
    const readItem = await adapter.read(formatCtx, { ...request, source });
    // The catalog binds an Asset Pack to its selected identity at the external read boundary.
    const item = source.format === 'happier-catalog' && readItem.payload.kind === 'asset'
      ? readItem : admitRegistryAdapterItemV1(readItem);
    if(request.op==='read') {
      if (request.petContent && item.payload.kind === 'pet') {
        const response = await operationCtx.http.getBytes(item.payload.pet.spritesheetUrl, { source });
        if (!response.ok) throw new RegistryFetchErrorV1(response.status);
        const mediaType = getCanonicalPetSpritesheetMediaTypeV1(item.payload.pet.manifest.spritesheetPath);
        if (!mediaType) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
        return { op: 'read', item: { ...item, payload: { ...item.payload, spritesheet: {
          mediaType, contentBase64: encodeBase64(response.value),
        } } } };
      }
      return {op:'read',item};
    }
    if(item.payload.kind!=='skill') throw new RegistryFetchErrorV1({state:'invalid_source'});
    if(item.summary.problem) throw new RegistryFetchErrorV1({state:'invalid_source'});
    if (item.payload.skill.ref.kind !== 'gitTree') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    if (source.format === 'happier-catalog' && !readGitHubRepositoryV1(item.payload.skill.ref.repo)) {
      const target: RegistrySourceDescriptorV1 = { ...source, format: 'git', kinds: ['skill'], url: item.payload.skill.ref.repo,
        path: item.payload.skill.ref.path, ref: item.payload.skill.ref.commit };
      const placement = resolveRegistryFetchPlanV1({ host: deps.host, adapter: githubRegistryAdapterV1, source: target, op: 'files' });
      if (placement[0] === 'daemon') return RegistryFetchResponseV1Schema.parse(await viaDaemon(request, source));
      const files = await fetchFiles(item.payload.skill, target, operationCtx);
      return { op: 'files', files: files.map(file => ({ path: file.path, unixMode: file.unixMode, contentBase64: encodeBase64(file.bytes) })) };
    }
    const fileSource = source.format === 'claude-marketplace' ? marketplaceRepositoryAccessV1(source, {
      id: source.id, title: source.title, kinds: source.kinds, enabled: source.enabled, addedAt: source.addedAt,
      format: 'git', url: item.payload.skill.ref.repo,
    }) : source;
    const files=await fetchFiles(item.payload.skill,fileSource,operationCtx);
    return {op:'files',files:files.map(file=>({path:file.path,unixMode:file.unixMode,contentBase64:encodeBase64(file.bytes)}))};
  };
  const fetchFiles=async(skill:RegistrySkillSourceV1,source:RegistrySourceV1, operationCtx = ctx):Promise<readonly RegistrySkillFileBytesV1[]>=>{
    if (skill.ref.kind !== 'gitTree') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    if(!readGitHubRepositoryV1(skill.ref.repo) && operationCtx.git) {
      return operationCtx.git.files(skill,source);
    }
    // Source-scoped transport retains token origin rules for every raw-file request.
    const http: RegistryHttpV1 = {
      getJson: (url) => operationCtx.http.getJson(url, { source }),
      getText: (url) => operationCtx.http.getText(url, { source }),
      getBytes: (url) => operationCtx.http.getBytes(url, { source }),
      ...(operationCtx.http.postForm ? { postForm: (url, body) => operationCtx.http.postForm!(url, body, { source }) } : {}),
    };
    return fetchRegistrySkillFilesV1({...operationCtx,http},skill);
  };
  const fetchRequest = async (raw: RegistryFetchRequestV1, admittedSource?: RegistrySourceDescriptorV1): Promise<RegistryFetchResponseV1> => {
    return !('sourceId' in raw) && deps.git?.withOperation
      ? deps.git.withOperation(git => fetchRequestInOperation(raw, admittedSource, { ...ctx, git }))
      : fetchRequestInOperation(raw, admittedSource, ctx);
  };
  const fetchRequestInOperation = async (raw: RegistryFetchRequestV1, admittedSource: RegistrySourceDescriptorV1 | undefined, operationCtx: RegistryFetchContextV1): Promise<RegistryFetchResponseV1> => {
    const request = RegistryFetchRequestV1Schema.parse(raw);
    try {
      deps.signal?.throwIfAborted();
      if (!('sourceId' in request)) return await fetchLinkRequest(request, operationCtx);
      // A list already admitted this exact descriptor from its one Account inventory.
      const source = admittedSource ?? await sourceById(request.sourceId);
      if (request.op === 'list' && request.contributionFamily !== undefined
        && (request.kind !== 'plugin' || 'packageContent' in source || !adapterFor(source).supportsContributionFamily)) {
        throw new RegistryFetchErrorV1({ state: 'newer_format', found: `${source.format}:contributionFamily` });
      }
      if (request.op === 'list' && request.categoryId !== undefined
        && ('packageContent' in source || !adapterFor(source).supportsCategory)) {
        throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      }
      const admittedCtx = await admitSource(source, operationCtx);
      const appTemplateHints = request.op === 'read' && request.kind === 'app' && !('packageContent' in source)
        ? readBuiltInRegistryAppTemplateHintsV1(source, request.itemId) : undefined;
      const fetchSelected = (operationCtx: RegistryFetchContextV1) => withFetchPlacement(source, {
        op: request.op, kind: request.kind, hasLocalPackageContent: operationCtx.packageContent !== undefined,
        ...(request.op === 'read' && request.themeContent ? { themeContent: request.themeContent } : {}),
      }, async placement => {
        const read = placement === 'direct'
          ? direct(request, source, { ...operationCtx, appTemplateHints })
          : viaDaemon(request, source);
        // A Home without its community catalog answers 404: the built-in source is empty, nothing failed.
        const communityList = request.op === 'list' && source.origin.kind === 'built_in' && 'url' in source
          && source.format === 'happier-catalog' && isCommunityIndexCatalogUrlV1(source.url);
        const response = communityList ? await read.catch(error => {
          if (error instanceof RegistryFetchErrorV1 && error.status.state === 'not_found') return { op: 'error' as const, status: error.status };
          throw error;
        }) : await read;
        if (placement === 'direct' && response.op === 'read' && response.item.payload.kind === 'asset') return response;
        const admitted = admitRegistryFetchResponseV1(response);
        const status = admitted.op === 'list' ? admitted.page.status : admitted.op === 'error' ? admitted.status : undefined;
        if (communityList && status?.state === 'not_found') {
          return { op: 'list' as const, page: { sourceId: source.id, status: { state: 'ok' as const, fetchedAt: Date.now() },
            items: [], nextCursor: null, total: 0 } };
        }
        return admitted.op === 'read' ? { ...admitted, item: applyRegistryAppTemplateHintsV1(admitted.item, appTemplateHints) } : admitted;
      }, response => response.op === 'list' ? response.page.status : response.op === 'error' ? response.status : null);
      return await (admittedCtx.git?.withOperation
        ? admittedCtx.git.withOperation(git => fetchSelected({ ...admittedCtx, git }))
        : fetchSelected(admittedCtx));
    } catch (error) {
      if (error instanceof RegistrySkillMachineFallbackV1) throw error;
      if (error instanceof RegistryFetchErrorV1) return { op: 'error', status: error.status };
      if (error instanceof RegistryTransportFailureV1) return { op: 'error', status: { state: 'unreachable' } };
      throw error;
    }
  };
  const readRegistryItem = async (pointer: RegistryItemPointerV1): Promise<RegistrySkillItemV1> => {
    const response = await fetchRequest({ op: 'read', kind: 'skill', ...pointer });
    if (response.op !== 'read') {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    if (response.item.payload.kind !== 'skill') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    return { ...response.item, payload: response.item.payload };
  };
  const readRegistryTheme = async (
    pointer: Omit<RegistryItemPointerV1, 'version'> & Partial<Pick<RegistryItemPointerV1, 'version'>>,
    options?: Readonly<{ creatorProfile?: true; listingDetails?: true }>,
  ): Promise<RegistryThemeAcquisitionV1> => {
    const source = await sourceById(pointer.sourceId);
    const response = await fetchRequest({ op: 'read', kind: 'theme', ...pointer, themeContent: true, ...options }, source);
    if (response.op !== 'read' || response.item.payload.kind !== 'theme' || response.item.payload.state !== 'ready' || 'packageContent' in source) {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok' ? response.status : { state: 'invalid_source' });
    }
    if (response.item.payload.ref.kind === 'packageContent') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    return { source, item: { ...response.item, payload: response.item.payload }, provenance: {
      sourceId: source.id, sourceUrl: source.url, format: source.format, itemId: response.item.summary.itemId,
      ref: response.item.payload.ref, importedAt: response.item.fetchedAt,
    } };
  };
  const filesForPointer = async (pointer: RegistryItemPointerV1): Promise<readonly RegistrySkillFileBytesV1[]> => {
    const response = await fetchRequest({ op: 'files', kind: 'skill', ...pointer });
    if (response.op !== 'files') {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    return response.files.map(file => ({ path: file.path, unixMode: file.unixMode, bytes: decodeBase64(file.contentBase64) }));
  };
  const mutate = async (mutation: RegistrySourcesMutationV1) => {
    if (!deps.mutateSources) throw new Error('registry_sources_write_unavailable');
    const result = await deps.mutateSources(mutation);
    if (result.status !== 'updated') {
      const code = result.status === 'conflict' ? 'registry_revision_conflict' : result.reason;
      throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, details: result });
    }
  };
  /** Detects a link, with the credential of the source it names when that has one. */
  const detectAdmitted = async (url: string, design: boolean, tokenSource?: RegistryRemoteSourceDescriptorV1,
    knownFormat?: 'happier-catalog') => {
    if (!tokenSource) {
      const detection = await fetchRequest({ op: 'detect', url, ...(design ? { kind: 'designSystem' } : {}) });
      if (detection.op === 'detect') return detection.detected;
      throw new RegistryFetchErrorV1(detection.op === 'error' && detection.status.state !== 'ok'
        ? detection.status : { state: 'invalid_source' });
    }
    const admittedCtx = deps.admitSource ? await deps.admitSource(tokenSource) : ctx;
    if (knownFormat === 'happier-catalog') return detectHappierCatalogV1({ ...admittedCtx, http: wrapHttp(admittedCtx.http) }, url, tokenSource);
    const http = admittedCtx === ctx ? ctx.http : wrapHttp(admittedCtx.http);
    return detectRegistrySourceV1({ ...admittedCtx, http: {
      getJson: target => http.getJson(target, { source: tokenSource }), getText: target => http.getText(target, { source: tokenSource }),
      getBytes: target => http.getBytes(target, { source: tokenSource }),
      ...(http.postForm ? { postForm: (target, body) => http.postForm!(target, body, { source: tokenSource }) } : {}),
    } }, url, design ? 'designSystem' : undefined);
  };
  const linkSource = async (url: string): Promise<RegistryRemoteSourceDescriptorV1> => {
    const normalized = normalizeRegistrySourceUrlV1(url);
    const detected = await detectRegistrySourceV1(ctx, normalized, 'skill');
    if ('unsupported' in detected) throw new RegistryFetchErrorV1({ state: detected.unsupported === 'needs_token'
      ? 'auth_failed' : detected.unsupported === 'unreachable' ? 'unreachable' : 'invalid_source' });
    return {
      id: deriveRegistrySourceIdV1(normalized), title: detected.title, format: detected.format,
      kinds: [...detected.kinds], url: normalized, enabled: true, addedAt: Date.now(),
      origin: { kind: 'user' }, removable: true,
    };
  };
  const fetchLinkRequest = async (request: Exclude<RegistryFetchRequestV1, { sourceId: string }>, operationCtx: RegistryFetchContextV1): Promise<RegistryFetchResponseV1> => {
    const normalized = normalizeRegistrySourceUrlV1(request.url);
    // Detection has no admitted format yet. Probe the public HTTPS metadata
    // through its canonical detector before a format-specific fetch plan.
    if (request.op === 'detect') {
      try {
        const scopedCtx = deps.host === 'native' && readGitHubRepositoryV1(normalized)
          ? await admitSource({ id: deriveRegistrySourceIdV1(normalized), title: normalized, url: normalized,
            format: 'git', kinds: ['skill'], enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true }, operationCtx)
          : operationCtx;
        const detected = await detectRegistrySourceV1(scopedCtx, normalized, request.kind);
        return { op: 'detect', detected: 'unsupported' in detected ? detected : { ...detected, kinds: [...detected.kinds] } };
      } catch (error) {
        if (error instanceof RegistryTransportFailureV1 && deps.host === 'web' && deps.daemonFetch) return viaDaemon(request);
        throw error;
      }
    }
    const proposed: RegistrySourceDescriptorV1 = {
      id: deriveRegistrySourceIdV1(normalized), url: normalized, title: normalized,
      format: !couldReadWellKnownSkillsV1(normalized) && new URL(normalized).hostname === 'skills.sh' ? 'skills-sh'
        : normalized.endsWith('/marketplace.json') ? 'claude-marketplace' : 'git',
      kinds: ['skill'], enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
    };
    const placementIntent = { op: request.op === 'link' ? 'list' : 'files', kind: 'skill' } as const;
    const proposedPlacements = resolveRegistryFetchPlanV1({
      host: deps.host, adapter: adapterFor(proposed), source: proposed, ...placementIntent,
    });
    if (proposedPlacements[0] === 'daemon') return viaDaemon(request);
    if (request.ref?.kind === 'wellKnown' || !request.ref && couldReadWellKnownSkillsV1(normalized)) {
      const pin = request.ref?.kind === 'wellKnown' ? request.ref : undefined;
      if (pin && request.op === 'linkFiles' && (request.itemId !== pin.name || request.version !== pin.digest))
        throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const materialized = await readWellKnownSkillsV1(operationCtx, normalized, pin);
      if (materialized !== null) {
        if (request.op === 'link') return RegistryFetchResponseV1Schema.parse({ op: 'link', items: materialized.map(entry => entry.item) });
        const entry = materialized.find(entry => entry.item.summary.itemId === request.itemId);
        if (!entry) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
        return RegistryFetchResponseV1Schema.parse({ op: 'files', files: entry.files.map(file => ({
          path: file.path, unixMode: file.unixMode, contentBase64: encodeBase64(file.bytes),
        })) });
      }
    }
    let detectedSource: RegistryRemoteSourceDescriptorV1;
    try {
      detectedSource = await linkSource(normalized);
    } catch (error) {
      if (error instanceof RegistryTransportFailureV1 && proposedPlacements.includes('daemon')) return viaDaemon(request);
      throw error;
    }
    const source = request.ref?.kind === 'gitTree' ? {
      ...detectedSource, format: 'git' as const, url: request.ref.repo, ref: request.ref.commit, path: request.ref.path,
    } : detectedSource;
    const github = createGitHubRegistryOperationV1();
    const adapter = source.format === 'git' ? github : source.format === 'claude-marketplace'
      ? createClaudeMarketplaceRegistryAdapterV1(github) : adapterFor(source);
    const readLink = async (placement: 'direct' | 'daemon'): Promise<RegistryFetchResponseV1> => {
      if (placement === 'daemon') {
        return RegistryFetchResponseV1Schema.parse(await viaDaemon(request));
      }
      if (request.op === 'link') {
        if (source.format === 'skills-sh' && new URL(normalized).pathname.replace(/\/$/, '') !== '') {
          const item = await adapter.read(operationCtx, {
            source: { ...source, url: new URL(normalized).origin }, kind: 'skill', itemId: new URL(normalized).pathname.slice(1),
          });
          return RegistryFetchResponseV1Schema.parse({ op: 'link', items: [item] });
        }
        const page = await adapter.list(operationCtx, { source, kind: 'skill' });
        if (page.status.state !== 'ok') throw new RegistryFetchErrorV1(page.status);
        const items = await Promise.all(page.items.filter(item => !item.problem).map(item => adapter.read(operationCtx, {
          source, kind: 'skill', itemId: item.itemId, version: item.version,
        })));
        return RegistryFetchResponseV1Schema.parse({ op: 'link', items });
      }
      if (request.ref.kind !== 'gitTree' || request.version !== request.ref.commit) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const item = await adapter.read(operationCtx, { source, kind: 'skill', itemId: '', version: request.version });
      if (item.payload.kind !== 'skill' || item.payload.skill.ref.kind !== 'gitTree') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      if (item.payload.skill.ref.treeSha !== request.ref.treeSha) throw new Error('registry_tree_sha_mismatch');
      if (item.summary.problem) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      return {
        op: 'files', files: (await fetchFiles(item.payload.skill, source, operationCtx)).map(file => ({
          path: file.path, unixMode: file.unixMode, contentBase64: encodeBase64(file.bytes),
        })),
      };
    };
    if (source.format === 'claude-marketplace') return withFetchPlacement(source, placementIntent, readLink);
    const placements = resolveRegistryFetchPlanV1({ host: deps.host, adapter, source, ...placementIntent });
    for (const [index, placement] of placements.entries()) {
      try {
        return await readLink(placement);
      } catch (error) {
        if (error instanceof RegistryTransportFailureV1 && placement === 'direct' && index + 1 < placements.length) {
          continue;
        }
        throw error;
      }
    }
    throw new RegistryFetchErrorV1({ state: 'unreachable' });
  };
  const readLinkSkills = async (url: string, ref?: RegistrySkillContentRefV1): Promise<readonly RegistrySkillItemV1[]> => {
    const response = await fetchRequest({ op: 'link', url, ...(ref ? { ref } : {}) });
    if (response.op !== 'link') {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    return response.items.map(item => {
      if (item.payload.kind !== 'skill') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      return { ...item, payload: item.payload };
    });
  };
  const fetchLinkSkillFiles = async (url: string, item: RegistryItemV1): Promise<readonly RegistrySkillFileBytesV1[]> => {
    if (item.payload.kind !== 'skill') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    const skill = item.payload.skill;
    if (skill.ref.kind === 'wellKnown') {
      const response = await fetchRequest({ op: 'linkFiles', url, itemId: skill.ref.name, version: skill.ref.digest, ref: skill.ref });
      if (response.op !== 'files') throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok' ? response.status : { state: 'invalid_source' });
      return response.files.map(file => ({ path: file.path, unixMode: file.unixMode, bytes: decodeBase64(file.contentBase64) }));
    }
    const request = { op: 'linkFiles' as const, url, itemId: item.summary.itemId, version: skill.ref.commit, ref: skill.ref };
    if (readGitHubRepositoryV1(skill.ref.repo)) {
      if (item.summary.problem) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const source: RegistrySourceDescriptorV1 = {
        id: deriveRegistrySourceIdV1(normalizeRegistrySourceUrlV1(url)), title: url, url: skill.ref.repo,
        format: 'git', kinds: ['skill'], path: skill.ref.path, ref: skill.ref.commit,
        enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
      };
      const placements = resolveRegistryFetchPlanV1({ host: deps.host, adapter: githubRegistryAdapterV1, source, op: 'files' });
      for (const [index, placement] of placements.entries()) {
        try {
          // The canonical reader already pinned and validated this item.
          // Its file verifier checks those exact blob/tree hashes without
          // resolving the same commit/tree again for each previewed skill.
          if (placement === 'direct') return await fetchFiles(skill, source);
          const response = RegistryFetchResponseV1Schema.parse(await viaDaemon(request));
          if (response.op !== 'files') throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
            ? response.status : { state: 'invalid_source' });
          return response.files.map(file => ({ path: file.path, unixMode: file.unixMode, bytes: decodeBase64(file.contentBase64) }));
        } catch (error) {
          if (error instanceof RegistryTransportFailureV1) {
            if (placement === 'direct' && index + 1 < placements.length) continue;
            throw new RegistryFetchErrorV1({ state: 'unreachable' });
          }
          throw error;
        }
      }
    }
    const response = await fetchRequest(request);
    if (response.op !== 'files') {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    return response.files.map(file => ({ path: file.path, unixMode: file.unixMode, bytes: decodeBase64(file.contentBase64) }));
  };
  const execute = async (actionId: RegistryActionIdV1, input: unknown,
    readIntent?: Pick<Extract<RegistryFetchRequestV1, { op: 'read' }>, 'themeContent'>): Promise<unknown> => {
    let output: unknown;
    switch (actionId) {
      case 'registries.sources.list': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const sources = (await deps.readSources()).filter(source => !args.kind || registrySourceSupportsKindV1(source, args.kind));
        const picks = args.kind && args.kind !== 'plugin' ? sources.find(source => source.id === HAPPIER_PICKS_SOURCE_ID) : undefined;
        const page = picks ? await fetchRequest({ op: 'list', sourceId: picks.id, kind: args.kind! }, picks) : undefined;
        output = { sources: page?.op === 'list' && isConfirmedEmptyPicksPage(page.page)
          ? sources.filter(source => source.id !== HAPPIER_PICKS_SOURCE_ID) : sources };
        break;
      }
      case 'registries.sources.detect': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const response = await fetchRequest({ op: 'detect', ...args });
        if (response.op !== 'detect') {
          throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
            ? response.status : { state: 'invalid_source' });
        }
        output = { detected: response.detected };
        break;
      }
      case 'registries.sources.create': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const url = normalizeRegistrySourceUrlV1(args.url);
        const design = args.kinds?.includes('designSystem') === true;
        const sources = await deps.readSources();
        const saved = sources.filter((source): source is RegistryRemoteSourceDescriptorV1 =>
          !('packageContent' in source) && isRegistrySourceAtV1(source, url, design));
        // A source the person can't edit answers for the kinds it has; any other kind becomes a source of their own.
        const existing = saved.find(source => !args.kinds?.some(kind => !registrySourceSupportsKindV1(source, kind)))
          ?? saved.find(source => source.origin.kind === 'user');
        if (existing) {
          output = { source: existing, existing: true };
          const asked = args.kinds?.filter(kind => !registrySourceSupportsKindV1(existing, kind));
          if (existing.origin.kind !== 'user' || asked?.length === 0) break;
          const addKinds = async (kinds: readonly RegistrySourceV1['kinds'][number][]) => {
            if (asked?.some(kind => !kinds.includes(kind))) throw new Error('invalid_source_kind');
            const added = asked ?? kinds.filter(kind => !existing.kinds.includes(kind));
            if (!added.length) return;
            await mutate({ kind: 'update', sourceId: existing.id, addKinds: added });
            output = { source: { ...existing, kinds: [...existing.kinds, ...added] }, existing: true };
          };
          // Only a Happier catalog varies in the kinds it carries.
          if (existing.format !== 'happier-catalog') { await addKinds(REGISTRY_FORMAT_KINDS_V1[existing.format]); break; }
          let detected;
          try {
            const tokenSource = existing.token ? existing : undefined;
            detected = await detectAdmitted(url, design, tokenSource, 'happier-catalog');
          } catch (error) {
            if (error instanceof RegistryTransportFailureV1 && existing.token && deps.createSourceOnDaemon) {
              output = await deps.createSourceOnDaemon({ url, ...(args.kinds ? { kinds: args.kinds } : {}) });
              break;
            }
            // Without a named kind the saved source stays as it is; a named one was not added, so say why.
            if (!asked && (error instanceof RegistryTransportFailureV1
              || (error instanceof RegistryFetchErrorV1 && error.status.state === 'unreachable'))) break;
            if (error instanceof RegistryTransportFailureV1) throw new RegistryFetchErrorV1({ state: 'unreachable' });
            throw error;
          }
          if (detected && !('unsupported' in detected) && detected.format === existing.format) await addKinds(detected.kinds);
          else if (asked) throw new RegistryFetchErrorV1({ state: detected && 'unsupported' in detected && detected.unsupported === 'unreachable'
            ? 'unreachable' : 'invalid_source' });
          break;
        }
        const tokenSource:RegistryRemoteSourceDescriptorV1|undefined=args.token?{origin:{kind:'user'},removable:true,id:deriveRegistrySourceIdV1(url, design ? 'design-md' : 'git'),title:url,
          ...(design ? { format: 'design-md', kinds: ['designSystem'] } : { format: 'git', kinds: ['skill'] }),url,
          enabled:true,addedAt:0,token:args.token}:undefined;
        let detected: Awaited<ReturnType<typeof detectAdmitted>> | undefined;
        const githubPlan = tokenSource && readGitHubRepositoryV1(url)
          ? resolveRegistryFetchPlanV1({ host: deps.host, adapter: adapterFor(tokenSource), source: tokenSource })
          : undefined;
        if (githubPlan?.[0] !== 'daemon') {
          try { detected = await detectAdmitted(url, design, tokenSource); }
          catch (error) {
            if (!args.token || deps.host === 'node' || githubPlan || !(error instanceof RegistryTransportFailureV1)) throw error;
          }
        }
        if (detected === undefined) {
          if (!deps.createSourceOnDaemon) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
          output = await deps.createSourceOnDaemon({ ...args, url });
          break;
        }
        if (!detected) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
        if ('unsupported' in detected) {
          if (githubPlan?.[0] === 'direct' && deps.host === 'native' && detected.unsupported === 'needs_token') {
            throw new RegistryFetchErrorV1({ state: 'auth_failed' });
          }
          throw new Error(detected.unsupported);
        }
        if (args.kinds?.some(kind => !detected.kinds.includes(kind))) throw new Error('invalid_source_kind');
        if(args.npmRegistryProfileId && detected.format!=='happier-catalog')throw new Error('invalid_source_profile');
        const sourceUrl = detected.format === 'happier-catalog' ? normalizeMarketplaceSourceUrlV1(url) : url;
        const source: RegistrySourceV1 = {
          id: detected.format === 'happier-catalog' ? deriveMarketplaceSourceId(sourceUrl) : deriveRegistrySourceIdV1(sourceUrl, detected.format),
          url: sourceUrl, title: args.title ?? detected.title, format: detected.format,
          kinds: args.kinds ?? [...detected.kinds], enabled: true, addedAt: Date.now(),
          ...(args.token?{token:args.token}:{}),...(args.npmRegistryProfileId?{npmRegistryProfileId:args.npmRegistryProfileId}:{}),
        };
        // The built-in or company catalog already holds this identity and doesn't offer the kind.
        if (sources.some(other => other.id === source.id)) throw new Error('invalid_source_kind');
        await mutate({ kind: 'create', source });
        output = { source: { ...source, origin: { kind: 'user' }, removable: true }, existing: false };
        break;
      }
      case 'registries.sources.update': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const source = await sourceById(args.sourceId);
        if (source.origin.kind === 'organization') throw new Error('not_editable');
        if (source.origin.kind !== 'user') {
          if (args.title !== undefined) throw new Error('not_editable');
          if (args.enabled === undefined) throw new Error('invalid_request');
          await mutate({ kind: 'setBuiltInEnabled', sourceId: source.id, enabled: args.enabled });
        } else {
          await mutate({ kind: 'update', ...args, sourceId: source.id });
        }
        output = { source: {
          ...source, ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
        } };
        break;
      }
      case 'registries.sources.token.set': {
        const args=REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const source=await sourceById(args.sourceId);
        if('packageContent' in source || source.origin.kind!=='user')throw new Error('not_editable');
        if(args.npmRegistryProfileId && source.format!=='happier-catalog')throw new Error('invalid_source_profile');
        if(args.token===undefined && args.npmRegistryProfileId===undefined)throw new Error('invalid_request');
        await mutate({kind:'setToken',...args,sourceId:source.id});
        const {token,npmRegistryProfileId,...rest}=source;
        output={source:{...rest,
          ...((args.token===undefined?token:args.token)?{token:(args.token===undefined?token:args.token)!}:{}),
          ...((args.npmRegistryProfileId===undefined?npmRegistryProfileId:args.npmRegistryProfileId)
            ?{npmRegistryProfileId:(args.npmRegistryProfileId===undefined?npmRegistryProfileId:args.npmRegistryProfileId)!}:{}),
        }};
        break;
      }
      case 'registries.sources.delete': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const source = await sourceById(args.sourceId);
        if (!source.removable) throw new Error('not_removable');
        await mutate({ kind: 'delete', sourceId: source.id });
        output = { removed: true };
        break;
      }
      case 'registries.items.list': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const sources = (await deps.readSources()).filter(source => source.enabled && registrySourceSupportsKindV1(source, args.kind)
          && (!args.sourceIds || args.sourceIds.includes(source.id)));
        const pages = await Promise.all(sources.map(async (source): Promise<RegistryListPageV1> => {
          const response = await fetchRequest({ op: 'list', sourceId: source.id, kind: args.kind, contributionFamily: args.contributionFamily, categoryId: args.categoryId, query: args.query, cursor: args.cursor }, source);
          return response.op === 'list' ? response.page : {
            sourceId: source.id, status: response.op === 'error' ? response.status : { state: 'invalid_source' },
            items: [], nextCursor: null,
          };
        }));
        output = { pages: args.kind === 'plugin' ? pages : pages.filter(page => !isConfirmedEmptyPicksPage(page)) };
        break;
      }
      case 'registries.items.read': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        const response = await fetchRequest({ op: 'read', ...args, ...readIntent });
        if (response.op !== 'read') {
          throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
            ? response.status : { state: 'invalid_source' });
        }
        if (response.item.payload.kind === 'asset' || isReadyRegistryThemeItemV1(response.item)) return { item: response.item };
        output = { item: response.item };
        break;
      }
      case 'registries.updates.check': {
        const args = REGISTRY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
        if ('source' in args || 'copies' in args) {
          output = await checkRegistryCopyUpdatesV1(ctx, {
            copies: 'source' in args ? [args] : args.copies, sources: await deps.readSources(),
            ...('source' in args ? { key: () => args.source.itemId } : {}),
            admitSource: source => admitSource(source, ctx),
            read: async (source, copies, readDirect) => {
              try {
                return await withFetchPlacement(source, { op: 'read' }, async placement => {
                  if (placement === 'direct') return readDirect();
                  if (!clientUpdates) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
                  return clientUpdates('source' in args ? args : { copies: [...copies] }, source);
                });
              } catch (error) {
                if (error instanceof RegistryTransportFailureV1) throw new RegistryFetchErrorV1({ state: 'unreachable' });
                throw error;
              }
            },
          });
          break;
        }
        if ((args.kind === undefined || args.kind === 'theme') && deps.readThemeUpdateItems) {
          const readThemeItems = deps.readThemeUpdateItems;
          const checkThemes = async () => {
            const items = (await readThemeItems()).filter(item => !args.keys || args.keys.includes(item.key))
              .map(item => ({ ...item, kind: 'theme' as const }));
            const sources = await deps.readSources();
            const observations = await checkRegistryUpstreamV1(ctx, { sources, items, admitSource: source => admitSource(source, ctx),
              readLatest: async (source, installed, readDirect) => {
                try {
                  return await withFetchPlacement(source, { op: 'read' }, async placement => {
                    if (placement === 'direct') return readDirect();
                    // Resolve only listing metadata on the carrier. Installed face IDs and bodies stay in the Account library.
                    const itemIds = new Set(installed.map(item => item.itemId));
                    return new Map<string, RegistryContentRefV1 | RegistryFetchErrorV1>(await Promise.all([...itemIds].map(async itemId => {
                      const response = await viaDaemon({ op: 'read', sourceId: source.id, kind: 'theme', itemId }, source).catch(error => {
                        deps.signal?.throwIfAborted();
                        if (error instanceof RegistryTransportFailureV1) {
                          return { op: 'error' as const, status: { state: 'unreachable' as const } };
                        }
                        throw error;
                      });
                      if (response.op === 'read' && response.item.payload.kind === 'theme') {
                        return [itemId, { kind: 'version' as const, version: response.item.payload.version }] as const;
                      }
                      return [itemId, new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
                        ? response.status : { state: 'invalid_source' })] as const;
                    })));
                  });
                } catch (error) {
                  deps.signal?.throwIfAborted();
                  if (error instanceof RegistryTransportFailureV1) throw new RegistryFetchErrorV1({ state: 'unreachable' });
                  throw error;
                }
              },
            });
            return { checkedAt: Date.now(), results: items.map(item => {
              const upstream = observations.get(item.key)!;
              if (upstream.state !== 'unchecked') return { kind: 'theme' as const, key: item.key, upstream };
              // Name the source that was not read, as every other kind does, so one failed source stays one message.
              const sourceId = resolveLegacyRegistrySourceRefV1(item.provenance.sourceId);
              const title = sources.find(source => source.id === sourceId)?.title;
              return { kind: 'theme' as const, key: item.key, upstream, sourceId, ...(title ? { sourceTitle: title } : {}) };
            }) };
          };
          if (args.kind === 'theme') output = await checkThemes();
          else {
            if (!deps.updates) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
            const [other, themes] = await Promise.allSettled([deps.updates(args), checkThemes()]);
            const withThemes = (native: RegistryUpdateCheckResultV1, theme: RegistryUpdateCheckResultV1): RegistryUpdateCheckResultV1 => ({
              checkedAt: Math.min(native.checkedAt, theme.checkedAt),
              results: [...native.results.filter(item => item.kind !== 'theme'), ...theme.results],
            });
            if (other.status === 'rejected') {
              deps.signal?.throwIfAborted();
              if (themes.status === 'fulfilled' && themes.value.results.length > 0) {
                const failure = normalizeActionExecutorThrownError(other.reason);
                const details = readRecord(failure.details);
                const native = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].safeParse(details.partialUpdateCheck);
                const partialUpdateCheck = native.success ? withThemes(native.data, themes.value) : themes.value;
                throw createActionExecuteFailureError({ ...failure, ok: false, details: { ...details, partialUpdateCheck } });
              }
              throw other.reason;
            }
            if (themes.status === 'rejected') throw themes.reason;
            output = withThemes(other.value, themes.value);
          }
          break;
        }
        if (!deps.updates) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
        output = await deps.updates(args);
        break;
      }
    }
    return REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(output);
  };
  /** Store Bot releases are direct Community Artifact payloads, unlike plugin contributions. */
  const readStoreBotTemplateResponse = (response: RegistryFetchResponseV1, pointer: RegistryItemPointerV1): ResolvedBotTemplateReleaseV1 => {
    if (response.op !== 'read' || response.item.payload.kind !== 'botTemplate') {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    const artifact = readBotTemplateArtifactV1(response.item.payload);
    if (!artifact || artifact.state !== 'released') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    return { source: { kind: 'registry', registryItem: pointer }, release: artifact.release };
  };
  const readStoreBotTemplate = async (pointer: RegistryItemPointerV1): Promise<ResolvedBotTemplateReleaseV1> =>
    readStoreBotTemplateResponse(await fetchRequest({ op: 'read', kind: 'botTemplate', ...pointer }), pointer);
  const readStoreBotTemplateUpdate = async (pointer: RegistryItemPointerV1): Promise<ResolvedBotTemplateReleaseV1> => {
    const response = await fetchRequest({ op: 'read', kind: 'botTemplate', sourceId: pointer.sourceId, itemId: pointer.itemId });
    if (response.op !== 'read' || typeof response.item.summary.version !== 'string') {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    return readStoreBotTemplateResponse(response, { sourceId: pointer.sourceId, itemId: pointer.itemId, version: response.item.summary.version });
  };
  const requirePluginListing = (response: RegistryFetchResponseV1) => {
    if (response.op !== 'read' || response.item.payload.kind !== 'plugin' || !('listing' in response.item.payload)) {
      throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok'
        ? response.status : { state: 'invalid_source' });
    }
    return { item: response.item, listing: response.item.payload.listing };
  };
  const readNodeBotTemplate = async (
    pointer: RegistryItemPointerV1, contributionId: string, update: boolean,
  ): Promise<ResolvedBotTemplateReleaseV1> => {
    if (!deps.readPluginBotTemplates) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
    const source = await sourceById(pointer.sourceId);
    const context = await admitSource(source, ctx);
    const read = async (version: string | undefined, operationCtx = context) => {
      try {
        return requirePluginListing(await direct({
          op: 'read', kind: 'plugin', sourceId: pointer.sourceId, itemId: pointer.itemId, version,
        }, source, operationCtx));
      } catch (error) {
        if (error instanceof RegistryTransportFailureV1) throw new RegistryFetchErrorV1({ state: 'unreachable' });
        throw error;
      }
    };
    let selected;
    if (update) {
      // Node owns the catalog read and the separate package acquisition.
      const current = await (context.git?.withOperation
        ? context.git.withOperation(git => read(undefined, { ...context, git }))
        : read(undefined));
      const { version } = selectRegistryBotTemplateUpdatePointerV1(pointer, current.listing);
      selected = current.item.summary.version === version ? current : await read(version);
    } else {
      selected = await read(pointer.version);
    }
    const contributions = selected.listing.summary.botTemplates;
    if (!contributions) throw new RegistryFetchErrorV1({ state: 'newer_format', found: 'botTemplates' });
    if (!contributions.some(contribution => contribution.id === contributionId)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    return deps.readPluginBotTemplates({ item: selected.item, source, context, contributionId });
  };
  const host = {
    // The public fetch boundary always resolves Account authority; callers cannot supply a descriptor.
    execute, fetchRequest: (request: RegistryFetchRequestV1) => fetchRequest(request), readRegistryItem, readRegistryTheme, readRegistrySource: sourceById,
    /** Selected registry assets use the same admitted HTTP owner and transport placement. */
    readRegistryPet: async (pointer: Readonly<{ sourceId: string; itemId: string }>): Promise<RegistryPetAcquisitionV1> => {
      const response = await fetchRequest({ op: 'read', ...pointer, kind: 'pet', petContent: true });
      if (response.op !== 'read' || response.item.payload.kind !== 'pet' || !response.item.payload.spritesheet)
        throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok' ? response.status : { state: 'invalid_source' });
      return { manifest: response.item.payload.pet.manifest,
        spritesheetBytes: decodeBase64(response.item.payload.spritesheet.contentBase64), mediaType: response.item.payload.spritesheet.mediaType,
        origin: { kind: 'registry', sourceId: pointer.sourceId, itemId: pointer.itemId } };
    },
    /** Discovery is metadata-only; template bodies are acquired only after a contribution is selected. */
    readBotTemplateContributions: async (pointer: RegistryItemPointerV1): Promise<readonly PluginBotTemplateContributionV1[]> => {
      const response = await fetchRequest({ op: 'read', kind: 'plugin', ...pointer });
      if (response.op !== 'read' || response.item.payload.kind !== 'plugin' || !('listing' in response.item.payload)) {
        throw new RegistryFetchErrorV1(response.op === 'error' && response.status.state !== 'ok' ? response.status : { state: 'invalid_source' });
      }
      const contributions = response.item.payload.listing.summary.botTemplates;
      if (!contributions) throw new RegistryFetchErrorV1({ state: 'newer_format', found: 'botTemplates' });
      return contributions;
    },
    readBotTemplate: async (pointer: RegistryItemPointerV1, contributionId: string): Promise<ResolvedBotTemplateReleaseV1> => {
      if (deps.host === 'node') return readNodeBotTemplate(pointer, contributionId, false);
      if (!deps.readBotTemplateOnDaemon) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
      return deps.readBotTemplateOnDaemon(pointer, contributionId);
    },
    /** Explicit updates use the registry's existing offered-version and eligibility owner. */
    readBotTemplateUpdate: async (pointer: RegistryItemPointerV1, contributionId: string): Promise<ResolvedBotTemplateReleaseV1> => {
      if (deps.host === 'node') return readNodeBotTemplate(pointer, contributionId, true);
      const response = await fetchRequest({ op: 'read', kind: 'plugin', sourceId: pointer.sourceId, itemId: pointer.itemId });
      const { listing } = requirePluginListing(response);
      return host.readBotTemplate(selectRegistryBotTemplateUpdatePointerV1(pointer, listing), contributionId);
    },
    readStoreBotTemplate,
    readStoreBotTemplateUpdate,
    /** One host-local operation consumes its admitted source across discovery and exact reads. */
    withSource: async <T>(sourceId: string, operation: (
      source: RegistrySourceDescriptorV1,
      fetch: (request: RegistrySourceFetchRequestV1) => Promise<RegistryFetchResponseV1>,
    ) => Promise<T>): Promise<T> => {
      const source = await sourceById(sourceId);
      return operation(source, request => fetchRequest({ ...request, sourceId: source.id }, source));
    },
    fetchRegistrySkillFiles: filesForPointer, filesForPointer, readLinkSkills, fetchLinkSkillFiles,
  };
  return host;
}
