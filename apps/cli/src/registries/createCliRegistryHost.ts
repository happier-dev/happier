import { webcrypto } from 'node:crypto';
import { resolveBuildCatalogServiceUrl } from '@happier-dev/cli-common/happierCloud';
import { getOrganizationPolicyPluginCatalog } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';
import type { createRegistryHostV1, RegistryRemoteSourceDescriptorV1, RegistrySourceDescriptorV1, RegistryHostDepsV1, RegistryHttpResultV1, RegistryHttpV1 } from '@happier-dev/protocol/registries';

type RegistriesModule = typeof import('@happier-dev/protocol/registries');
let registriesModulePromise: Promise<RegistriesModule> | undefined;
function loadRegistriesModule(): Promise<RegistriesModule> {
  registriesModulePromise ??= import('@happier-dev/protocol/registries');
  return registriesModulePromise;
}
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readPromptLibraryCatalogRecordV1,updatePromptLibraryRegistrySourcesV1,type PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { StoredCredentials } from '@/persistence';
import type { createRegistryHttpV1 } from './registryHttp';
import type { createRegistryGitProtocolV1 } from './gitProtocol';
import { warmActiveAccountSettingsSnapshotBestEffort } from '@/settings/accountSettings/warmActiveAccountSettingsSnapshot';
import { logger } from '@/ui/logger';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import { readSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { resolveValueRefPlaintext } from '@/settings/valueRefs/resolveValueRefPlaintext';
import { resolveActiveHomeHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { getActiveServerProfile } from '@/server/serverProfiles';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { createCliRegistryPackageContentV1 } from './packageContent';
import { createAppCatalogReadsV1 } from './appCatalogReads';
import { selectScmRequesterCustody } from '@/scm/accountScope';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

/** The Community index the Home itself offers. A Home that doesn't answer has none, and the other sources stay. */
async function readHomeCommunitySource(serverHttpBaseUrl: string, signal?: AbortSignal): Promise<RegistryRemoteSourceDescriptorV1 | null> {
  const home = await fetchServerFeaturesSnapshot({ serverUrl: serverHttpBaseUrl, signal }).catch(() => null);
  if (home?.status !== 'ready' || readServerEnabledBit(home.features, 'communityIndex') !== true) return null;
  const profile = serverHttpBaseUrl === resolveActiveHomeHttpBaseUrl() ? await getActiveServerProfile({ required: false }) : null;
  const indexUrl = profile?.homeConnectionDescriptor?.endpoints.find(endpoint => endpoint.kind === 'https')?.url
    ?? home.features.capabilities.server.canonicalServerUrl ?? serverHttpBaseUrl;
  return (await loadRegistriesModule()).createHomeCommunitySourceV1({ indexUrl, title: profile?.name ?? new URL(indexUrl).host });
}

type OnReadRegistrySources = Parameters<NonNullable<ActionExecutorDeps['registryActionExecute']>>[0]['onReadSources'];

/** One Account snapshot source projection, shared by daemon fetch and later marketplace exact review. */
export async function readCliRegistrySourcesV1(input:Readonly<{credentials?:StoredCredentials;serverHttpBaseUrl?:string;port?:PromptLibraryStackActionPortV1;signal?:AbortSignal;pluginRuntime?:PluginReloadController;onReadSources?:OnReadRegistrySources}>={}):Promise<readonly RegistrySourceDescriptorV1[]> {
  input.signal?.throwIfAborted();
  const [{ createHappierCommunitySourceV1, createPluginRegistrySourceDescriptorV1, listRegistrySourcesV1, RegistryFetchErrorV1 }, snapshot] = await Promise.all([
    loadRegistriesModule(),
    input.port ? input.port.readCatalog(input.signal, 'registry-sources') : Promise.resolve(null),
  ]);
  const active=input.port?null:getActiveAccountSettingsSnapshot();
  const read=readPromptLibraryCatalogRecordV1(snapshot?{...snapshot,key:'registry-sources'}:{catalog:active?.promptLibraryCatalog??{status:'loading'},rawSettings:active?.rawSettings,key:'registry-sources'});
  if(read.status!=='ready'||read.record.key!=='registry-sources')throw new RegistryFetchErrorV1({state:'unreachable'});
  const registry=await resolveMergedContributionRegistry(input.credentials?{accountStorageDependencies:{
    readCredentials:async()=>input.credentials??null,
    resolveBaseUrl:()=>input.serverHttpBaseUrl??resolveServerHttpBaseUrl(),
  }}:undefined);
  input.signal?.throwIfAborted();input.port?.assertCurrent();
  const homeCommunitySource=await readHomeCommunitySource(input.serverHttpBaseUrl??resolveServerHttpBaseUrl(),input.signal);
  input.signal?.throwIfAborted();input.port?.assertCurrent();
  const pluginSources=new Map<string,RegistrySourceDescriptorV1>();
  for(const entry of registry.registrySources??[]) {
    if('packageContent' in entry.definition)continue;
    const source=createPluginRegistrySourceDescriptorV1({pluginId:entry.pluginId,definition:entry.definition,suppliers:[]});
    pluginSources.set(source.id,source);
  }
  const controller=input.pluginRuntime??pluginReloadController;
  let lease=controller.tryAcquireRuntimeRegistry();
  try {
    if(lease&&!controller.isRuntimeRegistryCurrent(lease.registry)) {
      const staleLease=lease;
      lease=null;
      await staleLease.release();
      lease=controller.tryAcquireRuntimeRegistry();
    }
    if(lease&&controller.isRuntimeRegistryCurrent(lease.registry)) {
      for(const entry of lease.registry.contributes.registrySources??[]) {
        const occurrenceId=lease.registry.contributes.occurrenceIdsByPluginId?.[entry.pluginId];
        if((!('packageContent' in entry.definition)&&!entry.definition.kinds.includes('app'))||!entry.pluginVersion||!occurrenceId)continue;
        const source=createPluginRegistrySourceDescriptorV1({pluginId:entry.pluginId,pluginVersion:entry.pluginVersion,occurrenceId,
          definition:entry.definition,suppliers:[]});
        pluginSources.set(source.id,source);
      }
    }
    const sources = listRegistrySourcesV1({ record: read.record.value, pluginSources: [...pluginSources.values()],
      communitySource: createHappierCommunitySourceV1(resolveBuildCatalogServiceUrl(configuration.buildDefaultProfile, configuration.publicReleaseRing)),
      homeCommunitySource,
      organizationCatalog: getOrganizationPolicyPluginCatalog(configuration.organizationPolicy),
    });
    input.onReadSources?.(sources, homeCommunitySource);
    return sources;
  } finally { await lease?.release(); }
}
export function createCliRegistryHostV1(input:Readonly<{credentials?:StoredCredentials;port?:PromptLibraryStackActionPortV1;signal?:AbortSignal;
  onReadSources?: OnReadRegistrySources;
  /** Runner commitments supply their admitted read-only source inventory. */
  readSources?:()=>Promise<readonly RegistrySourceDescriptorV1[]>;
  pluginRuntime?:PluginReloadController;
  secretSources?:TargetSecretSourcesV1;
  operationContext?:SavedSecretOperationContextV1;
  rpcContext?:RpcHandlerContext;
  actionContext?:Pick<ActionExecutorContext,'externalActionExecutionAuthorization'|'externalActionCredential'>;
  updates?: Extract<RegistryHostDepsV1, { host: 'node' }>['updates'];
  /** Coalesce identical source/HTTP reads within a single short-lived host operation. */
  cacheOperationReads?: boolean}>={}) {
  const machineAdmission=input.rpcContext?.machineAdmission;
  const custody=selectScmRequesterCustody({machineAdmission:machineAdmission??input.operationContext?.machineAdmission,
    callerInputAuthorization:input.rpcContext?.callerInputAuthorization??input.actionContext?.externalActionExecutionAuthorization,
    localActionContext:input.rpcContext?.localActionContext},true);
  const requester=readRequesterAccountActionContext(custody.authorization);
  const anotherAccount=custody.kind==='another_account';
  const projected=requester?.savedSecretOperationContext;
  // A raw shared request can use public sources without opening the installed Account.
  const operation=projected??(input.rpcContext&&anotherAccount?undefined:input.operationContext);
  const credentials=operation?.credentials??(anotherAccount?undefined:input.credentials);
  const scopeKey=credentials?(operation?runWithServerHttpBaseUrl(operation.serverHttpBaseUrl,()=>resolveAccountSettingsScopeKey(credentials))
    :resolveAccountSettingsScopeKey(credentials)):null;
  let port=input.port;
  const resolvePort=async()=>{
    if(operation&&(!await operation.isCurrent()||operation.readSnapshot()?.scopeKey!==scopeKey
      ||!projected&&input.credentials&&input.credentials.token!==operation.credentials.token)){
      const { RegistryFetchErrorV1 } = await loadRegistriesModule();
      throw new RegistryFetchErrorV1({state:'auth_failed'});
    }
    if(port||!credentials)return port;
    if(!operation&&getActiveAccountSettingsSnapshot()?.scopeKey!==scopeKey
      &&!await warmActiveAccountSettingsSnapshotBestEffort({credentials,logger,notificationChannels:'skip'})){
      const { RegistryFetchErrorV1 } = await loadRegistriesModule();
      throw new RegistryFetchErrorV1({state:'unreachable'});
    }
    const store=createCliPromptLibraryStore({credentials,signal:input.signal,operationContext:operation});
    port={serverId:'',assertCurrent:store.assertCurrent,readCatalog:store.readCatalog,writeRecord:store.writeRecord};
    return port;
  };
  const readSourcesOnce=input.readSources??(async()=>readCliRegistrySourcesV1({credentials,serverHttpBaseUrl:operation?.serverHttpBaseUrl??resolveServerHttpBaseUrl(),port:await resolvePort(),signal:input.signal,pluginRuntime:input.pluginRuntime,onReadSources:input.onReadSources}));
  let cachedSources: Promise<readonly RegistrySourceDescriptorV1[]> | undefined;
  const readSources = input.cacheOperationReads
    ? () => {
        if (!cachedSources) {
          cachedSources = readSourcesOnce().catch(error => { cachedSources = undefined; throw error; });
        }
        return cachedSources;
      }
    : readSourcesOnce;
  const resolveToken=async(source:import('@happier-dev/protocol/registries').RegistrySourceV1)=>{
    const reference=source.token?.secretRef;
    if(!reference){
      if(credentials)await resolvePort();
      const snapshot=credentials&&!operation?getActiveAccountSettingsSnapshot():null;
      const lifetime=snapshot?getActiveAccountSettingsSnapshotLifetimeToken():null;
      const accountOperation=operation??(credentials&&snapshot?.scopeKey===scopeKey
        ?createInvocationSavedSecretOperationContextV1({credentials,snapshot,serverHttpBaseUrl:resolveServerHttpBaseUrl(),
          isCurrent:async()=>getActiveAccountSettingsSnapshotLifetimeToken()===lifetime
            &&getActiveAccountSettingsSnapshot()?.scopeKey===scopeKey})
        :undefined);
      if(!accountOperation&&!machineAdmission)return null;
      const { readRegistryConnectedAccountTokenV1 } = await import('./connectedAccountToken');
      return readRegistryConnectedAccountTokenV1({source,operationContext:accountOperation,machineAdmission,
        controller:input.pluginRuntime??pluginReloadController,signal:input.signal});
    }
    // A caller without requester custody cannot open an installed Saved Secret.
    if(anotherAccount&&!operation){
      const { RegistryFetchErrorV1 } = await loadRegistriesModule();
      throw new RegistryFetchErrorV1({state:'auth_failed'});
    }
    const snapshot=operation?operation.readSnapshot():getActiveAccountSettingsSnapshot();
    const expectedScopeKey=scopeKey??snapshot?.scopeKey;if(!expectedScopeKey)return null;
    if(credentials)await resolvePort();
    try {
      const read = () => readSavedSecretMaterializerForOperation({ expectedScopeKey,
        references: [{ ref: reference }], signal: input.signal, operationContext: operation, secretSources: input.secretSources });
      const admitted = operation ? await runWithServerHttpBaseUrl(operation.serverHttpBaseUrl, read) : await read();
      const value=resolveValueRefPlaintext({valueRef:{t:'savedSecret',secretId:reference},
        savedSecretMaterializer:admitted.materializer,processEnv:{}});
      return value.status==='ready'?value.value:null;
    } catch(error) { if(error instanceof SavedSecretOperationAdmissionError)return null;throw error; }
  };
  const wrapOperationHttp = (rawHttp: RegistryHttpV1): RegistryHttpV1 => {
    if (!input.cacheOperationReads) return rawHttp;
    const inflightBytes = new Map<string, Promise<RegistryHttpResultV1<Uint8Array>>>();
    const getBytes: RegistryHttpV1['getBytes'] = (url, opts) => {
      const key = JSON.stringify([url, opts?.source?.id ?? null, opts?.marketplaceChild]);
      let pending = inflightBytes.get(key);
      if (!pending) {
        pending = rawHttp.getBytes(url, opts).then(result => {
          if (!result.ok) inflightBytes.delete(key);
          return result;
        }, error => {
          inflightBytes.delete(key);
          throw error;
        });
        inflightBytes.set(key, pending);
      }
      return pending;
    };
    return {
      getBytes,
      getText: async (url, opts) => {
        const result = await getBytes(url, opts);
        return result.ok ? { ...result, value: new TextDecoder().decode(result.value) } : result;
      },
      getJson: async (url, opts) => {
        const result = await getBytes(url, opts);
        if (!result.ok) return result;
        try { return { ...result, value: JSON.parse(new TextDecoder().decode(result.value)) as unknown }; }
        catch { return { ok: false, status: { state: 'invalid_source' } }; }
      },
      ...(rawHttp.postForm ? { postForm: rawHttp.postForm } : {}),
      ...(rawHttp.postJson ? { postJson: rawHttp.postJson } : {}),
    };
  };
  const createLazyHttp = (opts: Parameters<typeof createRegistryHttpV1>[0]): RegistryHttpV1 => {
    let httpPromise: Promise<RegistryHttpV1> | undefined;
    const ensureHttp = () => (httpPromise ??= import('./registryHttp').then(({ createRegistryHttpV1 }) => createRegistryHttpV1(opts)));
    return {
      getBytes: async (...args) => (await ensureHttp()).getBytes(...args),
      getText: async (...args) => (await ensureHttp()).getText(...args),
      getJson: async (...args) => (await ensureHttp()).getJson(...args),
      postForm: async (...args) => {
        const http = await ensureHttp();
        if (!http.postForm) return { ok: false, status: { state: 'unreachable' } };
        return http.postForm(...args);
      },
      postJson: async (...args) => (await ensureHttp()).postJson!(...args),
    };
  };
  const createLazyPackageContent = (): ReturnType<typeof createCliRegistryPackageContentV1> => {
    let contentPromise: Promise<ReturnType<typeof createCliRegistryPackageContentV1>> | undefined;
    const ensureContent = () => (contentPromise ??= import('./packageContent').then(({ createCliRegistryPackageContentV1 }) => createCliRegistryPackageContentV1(input)));
    return {
      read: async (...args) => (await ensureContent()).read(...args),
    };
  };
  const createLazyGit = (resolve: typeof resolveToken): ReturnType<typeof createRegistryGitProtocolV1> => {
    let gitPromise: Promise<ReturnType<typeof createRegistryGitProtocolV1>> | undefined;
    const ensureGit = () => (gitPromise ??= import('./gitProtocol').then(({ createRegistryGitProtocolV1 }) => createRegistryGitProtocolV1({
      signal: input.signal, anotherAccount,
      resolveToken: async source => {
        const credential = await resolve(source);
        return typeof credential === 'string' ? credential : credential && 'value' in credential ? credential.value : null;
      },
    })));
    return {
      withOperation: async consume => {
        const git = await ensureGit();
        return git.withOperation ? git.withOperation(consume) : consume(git);
      },
      withCheckout: async (...args) => (await ensureGit()).withCheckout(...args),
      list: async (...args) => (await ensureGit()).list(...args),
      read: async (...args) => (await ensureGit()).read(...args),
      files: async (...args) => (await ensureGit()).files(...args),
      latest: async (...args) => (await ensureGit()).latest(...args),
    };
  };
  const createFetchContext = (resolve: typeof resolveToken) => ({ signal: input.signal,
    sha256Bytes: async (bytes: Uint8Array) => new Uint8Array(await webcrypto.subtle.digest('SHA-256', new Uint8Array(bytes))),
    withAppCatalog: createAppCatalogReadsV1(scopeKey, {
      http: createLazyHttp({resolveToken:resolve}), signal: input.signal,
    }),
    http: wrapOperationHttp(createLazyHttp({signal:input.signal,resolveToken:resolve})),
    packageContent: createLazyPackageContent(),
    git: createLazyGit(resolve) });
  const baseContext = createFetchContext(resolveToken);
  const admittedSources = new Map<string, ReturnType<NonNullable<RegistryHostDepsV1['admitSource']>>>();
  const admitSourceOnce: NonNullable<RegistryHostDepsV1['admitSource']> = async source => {
    if ('packageContent' in source) return baseContext;
    const value = await resolveToken(source);
    if (value === null && source.token) {
      const { RegistryFetchErrorV1 } = await loadRegistriesModule();
      throw new RegistryFetchErrorV1({state:'auth_failed'});
    }
    return createFetchContext(async selected => selected.url === source.url
      && selected.token?.secretRef === source.token?.secretRef ? value : null);
  };
  const admitSource: NonNullable<RegistryHostDepsV1['admitSource']> = input.cacheOperationReads
    ? source => {
        if ('packageContent' in source) return Promise.resolve(baseContext);
        const key = JSON.stringify([source.id, source.url, source.ref ?? '', source.path ?? '', source.token?.secretRef ?? '']);
        let pending = admittedSources.get(key);
        if (!pending) {
          pending = admitSourceOnce(source).catch(error => { admittedSources.delete(key); throw error; });
          admittedSources.set(key, pending);
        }
        return pending;
      }
    : admitSourceOnce;
  const fetchContext = { ...baseContext, admitSource };
  type RegistryHost = ReturnType<typeof createRegistryHostV1>;
  let hostPromise: Promise<RegistryHost> | undefined;
  const ensureHost = (): Promise<RegistryHost> => {
    hostPromise ??= Promise.all([
      loadRegistriesModule(),
      import('./botTemplates'),
    ]).then(([{ createRegistryHostV1 }, { createCliRegistryBotTemplateReaderV1 }]) => createRegistryHostV1({
      host: 'node',
      ...fetchContext,
      readPluginBotTemplates: createCliRegistryBotTemplateReaderV1({ actionContext: input.actionContext }),
      readSources,
      updates: input.updates,
      ...(input.port || credentials ? {
        mutateSources: async (mutation: Parameters<typeof updatePromptLibraryRegistrySourcesV1>[1]) => {
          const current = await resolvePort();
          if (!current) return { status: 'unavailable' as const, reason: 'account_credentials_unavailable' };
          return updatePromptLibraryRegistrySourcesV1(current, mutation, input.signal);
        },
      } : {}),
    }));
    return hostPromise;
  };
  const host: RegistryHost = {
    execute: async (...args) => (await ensureHost()).execute(...args),
    fetchRequest: async (...args) => (await ensureHost()).fetchRequest(...args),
    readRegistryItem: async (...args) => (await ensureHost()).readRegistryItem(...args),
    readRegistryTheme: async (...args) => (await ensureHost()).readRegistryTheme(...args),
    readRegistrySource: async (...args) => (await ensureHost()).readRegistrySource(...args),
    readRegistryPet: async (...args) => (await ensureHost()).readRegistryPet(...args),
    readBotTemplateContributions: async (...args) => (await ensureHost()).readBotTemplateContributions(...args),
    readBotTemplate: async (...args) => (await ensureHost()).readBotTemplate(...args),
    readBotTemplateUpdate: async (...args) => (await ensureHost()).readBotTemplateUpdate(...args),
    readStoreBotTemplate: async (...args) => (await ensureHost()).readStoreBotTemplate(...args),
    readStoreBotTemplateUpdate: async (...args) => (await ensureHost()).readStoreBotTemplateUpdate(...args),
    withSource: async (...args) => (await ensureHost()).withSource(...args),
    fetchRegistrySkillFiles: async (...args) => (await ensureHost()).fetchRegistrySkillFiles(...args),
    filesForPointer: async (...args) => (await ensureHost()).filesForPointer(...args),
    readLinkSkills: async (...args) => (await ensureHost()).readLinkSkills(...args),
    fetchLinkSkillFiles: async (...args) => (await ensureHost()).fetchLinkSkillFiles(...args),
  };
  return { ...host, readSources, fetchContext };
}
