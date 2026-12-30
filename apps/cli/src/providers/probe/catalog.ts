import { applyProviderCatalogRefreshV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { resolveProviderCatalogProbePathV1 } from '@happier-dev/protocol/providers/catalog/descriptorV1';
import type { TeamCredentialDirectMaterialPayloadV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';

import { createProviderRedactionLease } from '../spawn/redaction';
import { refuseProviderDispatchDestination } from '../spawn/resolve';
import { renderProviderProbeCredential } from '../spawn/runtimeCredential';
import { createProviderCatalogFingerprintV1, createProviderEndpointFingerprintV1, createProviderProbeRequestFingerprintV1, createProviderManagedProbeRequestFingerprintV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createProviderManagedRuntimeBindingEqualityKeyV1 } from '@happier-dev/protocol/providers/contributions';
import { ProviderConnectionIdSchema, ProviderMachineIdSchema } from '@happier-dev/protocol/providers/ids';
import type { ProviderCatalogProbeV1, ProviderCatalogCommandFallbackV1, ProviderErrorV1, ProviderModelDescriptorV1, ProviderObservationAuthorizationFingerprintV1, ProviderRuntimeStateFileV1, ProviderWireProtocol, ResolvedProviderManagedRuntimeDeclarationV1, QualifiedConnectedAccountPurposeBindingsV1, AssessedProviderEndpoint } from '@happier-dev/protocol';

import {
  replaceProviderRuntimeStateRecord,
  serializeProviderRuntimeStateRecordKey,
  type ProviderRuntimeStateStore,
} from '../runtimeState';
import {
  ProviderProbeCredentialResolutionError,
  ProviderProbeDestinationAuthorizationError,
  type ProviderProbeAuthorizationPort,
  type ProviderProbeOperationScope,
  type ProviderProbeAuthorizationRequest,
} from './authorization';
import {
  ProviderProbeClientError,
  ProviderProbeCancelledError,
  type ProviderCatalogGetRequest,
  type ProviderCatalogGetResult,
  type createProviderProbeHttpClient,
} from './client';
import type { ProviderProbeManagedServiceRequest } from './client';
import { providerProbeFailureHealthState, providerProbeSuccessHealthState } from './health';
import { projectManagedProviderModelFacts } from './managedModelFacts';
import type { ProviderLocalCatalogFallbackResult } from './localCommand';
import {
  awaitWithinProviderOperation,
  observeProviderOperationPhase,
  ProviderOperationAbandonedError,
  type ProviderOperationLifetime,
} from '../operationLifetime';
import type { ManagedProviderSourceModelCatalog } from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

async function closeManagedCatalogLaunch(launch: Readonly<{ close(): Promise<void> }>): Promise<void> {
  try {
    await launch.close();
  } catch (error) {
    const { errorClass, errorCode } = readUnexpectedActionErrorDiagnosticV1(error);
    try {
      logger.warnLocalFile('[Provider] Managed catalog cleanup failed', { errorClass, errorCode });
    } catch {
      // Diagnostic output cannot replace the catalog outcome.
    }
  }
}

export type ProviderProbeEndpoint = Readonly<{
  endpointTemplateId: string;
  protocol: ProviderWireProtocol;
  normalizedUrl: string;
  publicHeaders: Readonly<Record<string, string>>;
  credentialPolicy?: 'none' | 'optional' | 'required';
  customEndpoint?: boolean;
}>;

export type ProviderManagedCatalogSource = Readonly<{
  implementationIdentity: Readonly<{ pluginId: string; localId: string }>;
  managedRuntime: ResolvedProviderManagedRuntimeDeclarationV1;
  purposeBindings: QualifiedConnectedAccountPurposeBindingsV1;
  endpointTemplateId: string;
  protocol: ProviderWireProtocol;
  sourceRegistryVersion: string;
  publicHeaders: Readonly<Record<string, string>>;
}>;

export type ProviderManagedCatalogRuntimePort<TTicket> = Readonly<{
  launch(input: Readonly<{
    source: ProviderManagedCatalogSource;
    request: ProviderProbeAuthorizationRequest;
    ticket: TTicket;
    modelCatalogs?: readonly ManagedProviderSourceModelCatalog[];
    operationScope?: ProviderProbeOperationScope;
    /** Exact Provider plugin activation occurrence that authorized the source. */
    expectedActivationOccurrenceId?: string;
    signal?: AbortSignal;
    revalidateBeforeEffect: () => Promise<
      Readonly<{ ok: true }> | Readonly<{ ok: false; error: ProviderErrorV1 }>
    >;
  }>): Promise<
    | Readonly<{
        ok: true;
        /** A realized endpoint remains launch-local and is never fingerprinted. */
        endpointUrl(endpointTemplateId: string): string | null;
        access: Readonly<{ request: ProviderProbeManagedServiceRequest }>;
        isCurrent: () => boolean;
        close: () => Promise<void>;
      }>
    | Readonly<{ ok: false; error: ProviderErrorV1 }>
  >;
}>;

type ProviderProbeClientPort = Readonly<{
  getCatalog: ReturnType<typeof createProviderProbeHttpClient>['getCatalog'];
}>;

/**
 * Implementations of the catalog wire formats the probed Provider's plugin
 * contributes, keyed by format id. Resolved once per refresh by the caller that
 * owns the Provider contribution.
 */
export type ContributedProviderCatalogParsers = NonNullable<
  ProviderCatalogGetRequest['contributedCatalogParsers']
>;

/**
 * Catalog formats acquired from the canonical plugin registry at admission.
 * A finite refresh keeps these implementations until it settles; a plugin
 * replacement changes the next acquisition, not an admitted refresh.
 */
export type ContributedProviderCatalogParserBinding = Readonly<{
  pluginId: string;
  parsersByFormat: ContributedProviderCatalogParsers;
}>;

export type ProviderCatalogRefreshResult =
  | Readonly<{
      status: 'success';
      models: ProviderCatalogGetResult['catalog']['models'];
      loadedInstanceIds?: readonly string[];
      requestFingerprint: ProviderCatalogGetResult['requestFingerprint'];
    }>
  | Readonly<{ status: 'error'; error: ProviderErrorV1 }>
  | Readonly<{ status: 'not_supported' }>;

function projectLoadedInstanceIds(loadStates: ProviderCatalogGetResult['catalog']['loadStates']) {
  const loadedInstanceIds = loadStates.filter((state) => state.loadedInstance).map((state) => state.modelId);
  return loadedInstanceIds.length ? { loadedInstanceIds } : {};
}

function replaceObservedModelLoadStates(
  records: ProviderRuntimeStateFileV1['modelLoadStates'],
  observation: Omit<ProviderRuntimeStateFileV1['modelLoadStates'][number]['key'], 'modelId'> & Readonly<{ observedAt: number }>,
  loadStates: ProviderCatalogGetResult['catalog']['loadStates'],
): ProviderRuntimeStateFileV1['modelLoadStates'] {
  const { machineId, connectionId, catalogObservationId, observedAt } = observation;
  return records
    .filter((row) => !(row.key.machineId === machineId && row.key.connectionId === connectionId))
    .concat(loadStates.map<ProviderRuntimeStateFileV1['modelLoadStates'][number]>(({ modelId, loadState, loadedInstance }) => ({
      key: { machineId, connectionId, catalogObservationId, modelId },
      loadState,
      ...(loadedInstance ? { loadedInstance } : {}),
      observedAt,
      lastAccessedAt: observedAt,
    })));
}

type ResolvedProviderProbeRequest<Endpoint extends ProviderProbeEndpoint = ProviderProbeEndpoint> = Readonly<{
  probe: ProviderCatalogProbeV1;
  endpoint: Endpoint;
  requestFingerprint: ReturnType<typeof createProviderProbeRequestFingerprintV1>;
}>;

function resolveProviderProbeRequests<Endpoint extends ProviderProbeEndpoint>(input: Readonly<{
  endpoints: readonly Endpoint[];
  probes: readonly ProviderCatalogProbeV1[];
  catalogFallback?: ProviderCatalogCommandFallbackV1;
}>): Readonly<{
  requests: readonly ResolvedProviderProbeRequest<Endpoint>[];
  catalogFingerprint: ReturnType<typeof createProviderCatalogFingerprintV1>;
}> {
  const endpointById = new Map(input.endpoints.map((endpoint) => [endpoint.endpointTemplateId, endpoint]));
  const requests = input.probes.map((probe) => {
    const endpoint = endpointById.get(probe.endpointTemplateId);
    if (!endpoint) throw new TypeError('Provider catalog probe references an unresolved endpoint');
    const requestFingerprint = createProviderProbeRequestFingerprintV1({
      method: 'GET',
      endpointUrl: endpoint.normalizedUrl,
      path: probe.path,
      parser: probe.parser,
      publicHeaders: endpoint.publicHeaders,
    });
    return { probe, endpoint, requestFingerprint };
  });
  return {
    requests,
    catalogFingerprint: createProviderCatalogFingerprintV1({
      probeRequestFingerprints: requests.filter(request => !request.probe.supplemental).map(request => request.requestFingerprint),
      supplementalProbeRequestFingerprints: requests.filter(request => request.probe.supplemental).map(request => request.requestFingerprint),
      ...(input.catalogFallback ? {
        catalogFallback: {
          descriptor: input.catalogFallback,
          endpointUrl: (() => {
            const endpoint = endpointById.get(input.catalogFallback.endpointTemplateId);
            if (!endpoint) throw new TypeError('Provider catalog fallback references an unresolved endpoint');
            return endpoint.normalizedUrl;
          })(),
        },
      } : {}),
    }),
  };
}

function supplementalProbes(requests: readonly ResolvedProviderProbeRequest[], primary: ResolvedProviderProbeRequest) {
  return requests.filter(request => request.probe.supplemental && request.endpoint === primary.endpoint);
}

function dispatchCatalogProbe(
  client: Pick<ProviderProbeClientPort, 'getCatalog'>,
  { endpoint, probe }: ResolvedProviderProbeRequest,
  options: Omit<ProviderCatalogGetRequest, 'endpointUrl' | 'path' | 'parser' | 'publicHeaders'>,
  supplements: Parameters<ProviderProbeClientPort['getCatalog']>[1],
  lifetime?: ProviderOperationLifetime,
) {
  return observeProviderOperationPhase(lifetime, 'catalog_dispatch', () => client.getCatalog({
    endpointUrl: endpoint.normalizedUrl, path: probe.path, parser: probe.parser, publicHeaders: endpoint.publicHeaders,
    ...options,
  }, supplements));
}

/** Read the sealed Provider catalog without retaining an observation or admitting a Saved Secret. */
export async function readSealedProviderCatalog(input: Readonly<{
  material: Extract<TeamCredentialDirectMaterialPayloadV1['material'], { kind: 'provider_api_key' }>;
  probes: readonly ProviderCatalogProbeV1[];
  client: Pick<ProviderProbeClientPort, 'getCatalog'>;
  context: Parameters<typeof refuseProviderDispatchDestination>[2];
  resolveParsers: () => Promise<ContributedProviderCatalogParserBinding | null | undefined>;
  lifetime: ProviderOperationLifetime;
}>) {
  const { material, lifetime } = input;
  const empty = { snapshot: null, staleProbeModels: [] };
  const endpoints = material.runtimeBinding.endpoints.filter(endpoint =>
    endpoint.credentialTransport.uses.includes('probe') && endpoint.credentialTransport.protocols.includes(endpoint.protocol)
    && !endpoint.credentialTransport.additionalCredentials?.length);
  const probes = input.probes.flatMap(probe => {
    const endpoint = endpoints.find(endpoint => endpoint.endpointTemplateId === probe.endpointTemplateId);
    const path = endpoint && resolveProviderCatalogProbePathV1(probe, endpoint.normalizedUrl, endpoint.publicHeaders);
    return path ? [{ ...probe, path }] : [];
  });
  const { requests } = resolveProviderProbeRequests({ endpoints, probes });
  const primary = requests.filter(request => !request.probe.supplemental);
  if (!primary.length) return empty;
  const parsers = await awaitWithinProviderOperation(input.resolveParsers(), lifetime);
  for (const request of primary) {
    const { endpoint } = request;
    const authorizeDestination: ProviderCatalogGetRequest['authorizeDestination'] = async destination => {
      const refusal = refuseProviderDispatchDestination(destination, endpoint.normalizedUrl, input.context);
      if (refusal) throw new ProviderProbeDestinationAuthorizationError(refusal);
    };
    try {
      const result = await dispatchCatalogProbe(input.client, request, {
        contributedCatalogParsers: parsers?.parsersByFormat, credentialPolicy: 'required', authorizeDestination,
        signal: lifetime.signal, wallDeadlineAtMs: lifetime.wallDeadlineAtMs,
        resolveCredential: async () => {
          const credential = renderProviderProbeCredential(material.value, endpoint.credentialTransport);
          return { credential, ...createProviderRedactionLease({ values: [material.value, credential.value] }) };
        },
      }, supplementalProbes(requests, request).map(({ probe }) => ({ path: probe.path, parser: probe.parser, authorizeDestination })), lifetime);
      return applyProviderCatalogRefreshV1(empty, { status: 'success', observedAt: Date.now(), models: result.catalog.models });
    } catch (error) {
      lifetime.signal?.throwIfAborted();
      if (!(error instanceof ProviderProbeClientError || error instanceof ProviderProbeDestinationAuthorizationError)) throw error;
    }
  }
  return empty;
}

type ManagedCatalogSourceResolution = Readonly<{
  first: ProviderManagedCatalogSource;
  byEndpointTemplateId: ReadonlyMap<string, ProviderManagedCatalogSource>;
}>;

/**
 * A managed catalog may declare the ordinary ordered probe vocabulary, but all
 * of its endpoint rows must still describe one managed runtime/binding source.
 * This keeps one SVC09 launch while allowing distinct declared service paths.
 */
function resolveManagedCatalogSources(
  sources: readonly ProviderManagedCatalogSource[],
): ManagedCatalogSourceResolution {
  const first = sources[0];
  if (!first) throw new TypeError('Managed Provider catalog requires at least one endpoint source');
  const bindingKey = createProviderManagedRuntimeBindingEqualityKeyV1({
    implementationIdentity: first.implementationIdentity,
    managedRuntime: first.managedRuntime,
    purposeBindings: first.purposeBindings,
  });
  const byEndpointTemplateId = new Map<string, ProviderManagedCatalogSource>();
  for (const source of sources) {
    if (
      source.sourceRegistryVersion !== first.sourceRegistryVersion
      || createProviderManagedRuntimeBindingEqualityKeyV1({
        implementationIdentity: source.implementationIdentity,
        managedRuntime: source.managedRuntime,
        purposeBindings: source.purposeBindings,
      }) !== bindingKey
    ) {
      throw new TypeError('Managed Provider catalog endpoint sources must share one runtime binding');
    }
    if (byEndpointTemplateId.has(source.endpointTemplateId)) {
      throw new TypeError('Managed Provider catalog endpoint sources must be unique');
    }
    byEndpointTemplateId.set(source.endpointTemplateId, source);
  }
  return { first, byEndpointTemplateId };
}

function managedSourceForProbe(
  sources: ManagedCatalogSourceResolution,
  probe: ProviderCatalogProbeV1,
): ProviderManagedCatalogSource {
  const source = sources.byEndpointTemplateId.get(probe.endpointTemplateId);
  if (!source) throw new TypeError('Managed Provider catalog probe references another endpoint template');
  return source;
}

function managedProbeRequestFingerprint(
  source: ProviderManagedCatalogSource,
  probe: ProviderCatalogProbeV1,
) {
  return createProviderManagedProbeRequestFingerprintV1({
    implementationIdentity: source.implementationIdentity,
    managedRuntime: source.managedRuntime,
    purposeBindings: source.purposeBindings,
    endpointTemplateId: source.endpointTemplateId,
    protocol: source.protocol,
    sourceRegistryVersion: source.sourceRegistryVersion,
    method: 'GET',
    path: probe.path,
    parser: probe.parser,
    publicHeaders: source.publicHeaders,
  });
}

function fingerprintManagedCatalog(
  sources: ReturnType<typeof resolveManagedCatalogSources>,
  probeRequestFingerprints: readonly ReturnType<typeof createProviderManagedProbeRequestFingerprintV1>[],
  fallback: ProviderCatalogCommandFallbackV1 | undefined,
) {
  if (fallback && !sources.byEndpointTemplateId.has(fallback.endpointTemplateId)) {
    throw new TypeError('Managed Provider catalog fallback references another endpoint template');
  }
  return createProviderCatalogFingerprintV1({
    probeRequestFingerprints,
    ...(fallback ? { managedCatalogFallback: fallback } : {}),
  });
}

export function createProviderCatalogRefreshFingerprint(input: Readonly<{
  endpoints: readonly ProviderProbeEndpoint[];
  probes: readonly ProviderCatalogProbeV1[];
  catalogFallback?: ProviderCatalogCommandFallbackV1;
  /** One declaration-owned source per managed endpoint used by the catalog. */
  managedSources?: readonly ProviderManagedCatalogSource[];
}>): ReturnType<typeof createProviderCatalogFingerprintV1> {
  if (input.managedSources) {
    const sources = resolveManagedCatalogSources(input.managedSources);
    const probeRequestFingerprints = input.probes.map((probe) =>
      managedProbeRequestFingerprint(managedSourceForProbe(sources, probe), probe));
    return fingerprintManagedCatalog(sources, probeRequestFingerprints, input.catalogFallback);
  }
  return resolveProviderProbeRequests(input).catalogFingerprint;
}

class ProviderProbeCommitAuthorizationError extends Error {
  readonly error: ProviderErrorV1;
  constructor(error: ProviderErrorV1) {
    super(error.code);
    this.name = 'ProviderProbeCommitAuthorizationError';
    this.error = error;
  }
}

function providerErrorFromClient(
  error: ProviderProbeClientError,
  context: Readonly<{ connectionId: string; machineId: string }>,
): ProviderErrorV1 {
  return createProviderErrorV1(error.code, {
    connectionId: context.connectionId,
    machineId: context.machineId,
    ...(error.failureCause ? { failureCause: error.failureCause } : {}),
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
  });
}

export function createProviderCatalogService<TTicket, TCredentialRef>(dependencies: Readonly<{
  client: ProviderProbeClientPort;
  authorization: ProviderProbeAuthorizationPort<TTicket, TCredentialRef>;
  runtimeStore: ProviderRuntimeStateStore;
  now?: () => number;
  createObservationId: () => string;
  managedCatalogRuntime?: ProviderManagedCatalogRuntimePort<TTicket>;
  readManagedModelCatalogs?: (input: Readonly<{
    machineId: string;
    source: ProviderManagedCatalogSource;
    scope?: ProviderProbeOperationScope;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ ok: true; modelCatalogs: readonly ManagedProviderSourceModelCatalog[] }>
    | Readonly<{ ok: false; error: ProviderErrorV1 }>>;
  localCatalogFallback?: Readonly<{
    run(input: Readonly<{
      descriptor: ProviderCatalogCommandFallbackV1;
      endpointUrl: string;
      contributedCatalogParsers?: ContributedProviderCatalogParsers;
      lifetime?: ProviderOperationLifetime;
    }>): Promise<ProviderLocalCatalogFallbackResult>;
  }>;
}>) {
  const now = dependencies.now ?? Date.now;

  async function updateTransientEndpointHealthAuthorized(
    authorizations: readonly Readonly<{ ticket: TTicket; request: ProviderProbeAuthorizationRequest }>[],
    transform: (
      current: readonly ProviderRuntimeStateFileV1['endpointHealth'][number][],
    ) => readonly ProviderRuntimeStateFileV1['endpointHealth'][number][],
    operationScope?: ProviderProbeOperationScope,
    options: Readonly<{ refreshDurable?: boolean }> = {},
  ): Promise<ProviderErrorV1 | null> {
    try {
      await dependencies.runtimeStore.updateTransientEndpointHealth(async (endpointHealth) => {
        for (const authorization of authorizations) {
          const validation = await dependencies.authorization.revalidate?.(
            authorization.ticket,
            authorization.request,
            operationScope,
          );
          if (validation?.ok === false) throw new ProviderProbeCommitAuthorizationError(validation.error);
        }
        return transform([...endpointHealth]);
      }, options);
      return null;
    } catch (error) {
      if (error instanceof ProviderProbeCommitAuthorizationError) return error.error;
      throw error;
    }
  }

  const observationKey = Symbol('committed Provider probe observation');
  const catalogProbe = {
    async refresh(input: Readonly<{
      connectionId: string;
      machineId: string;
      endpoints: readonly ProviderProbeEndpoint[];
      probes: readonly ProviderCatalogProbeV1[];
      catalogFallback?: ProviderCatalogCommandFallbackV1;
      mode?: 'catalog' | 'health';
      signal?: AbortSignal;
      /** Absolute end of the caller's already-started Provider operation budget. */
      wallDeadlineAtMs?: number;
      operationScope?: ProviderProbeOperationScope;
      /** One declaration-owned source per managed endpoint used by the catalog. */
      managedSources?: readonly ProviderManagedCatalogSource[];
      contributedCatalogParsers?: ContributedProviderCatalogParserBinding;
    }>, onCommittedObservation?: (state: ProviderRuntimeStateFileV1) => void): Promise<ProviderCatalogRefreshResult> {
      if (input.probes.length === 0) return { status: 'not_supported' };
      const connectionId = ProviderConnectionIdSchema.parse(input.connectionId);
      const machineId = ProviderMachineIdSchema.parse(input.machineId);
      async function updateAuthorized(
        authorizations: readonly Readonly<{ ticket: TTicket; request: ProviderProbeAuthorizationRequest }>[],
        transform: (state: ProviderRuntimeStateFileV1) => ProviderRuntimeStateFileV1,
        operationScope?: ProviderProbeOperationScope,
      ): Promise<ProviderErrorV1 | null> {
        try {
          const committed = await dependencies.runtimeStore.update(async (state) => {
            for (const authorization of authorizations) {
              const validation = await dependencies.authorization.revalidate?.(
                authorization.ticket,
                authorization.request,
                operationScope,
              );
              if (validation?.ok === false) throw new ProviderProbeCommitAuthorizationError(validation.error);
            }
            return transform(state);
          }, connectionId);
          onCommittedObservation?.(committed);
          return null;
        } catch (error) {
          if (error instanceof ProviderProbeCommitAuthorizationError) return error.error;
          throw error;
        }
      }

      const contributedParsers = input.contributedCatalogParsers;
      const operationScope = input.operationScope;
      const catalogParsers = contributedParsers?.parsersByFormat;
      type FailedCatalogAuthorization = Readonly<{
        ticket: TTicket;
        request: ProviderProbeAuthorizationRequest;
        observationAuthorizationFingerprint: ProviderObservationAuthorizationFingerprintV1;
      }>;
      const markFailedCatalogObservation = (
        catalogFingerprint: ReturnType<typeof createProviderCatalogFingerprintV1>,
        failedAuthorizations: readonly FailedCatalogAuthorization[],
        isRuntimeCurrent?: () => boolean,
      ) => {
        const failedAt = now();
        const attemptedAuthorizationFingerprints = new Set(
          failedAuthorizations.map((authorization) => authorization.observationAuthorizationFingerprint),
        );
        return updateAuthorized(failedAuthorizations, (state) => {
          if (isRuntimeCurrent?.() === false) {
            throw new ProviderProbeCommitAuthorizationError(
              createProviderErrorV1('provider_authorization_changed', { connectionId, machineId }),
            );
          }
          return {
            ...state,
            catalogs: state.catalogs.map((previous) => {
              if (previous.key.machineId !== machineId
                || previous.key.connectionId !== connectionId
                || previous.key.catalogFingerprint !== catalogFingerprint
                || !attemptedAuthorizationFingerprints.has(previous.key.observationAuthorizationFingerprint)
                || !previous.state.snapshot) return previous;
              return {
                ...previous,
                state: {
                  catalogObservationId: previous.state.catalogObservationId,
                  ...applyProviderCatalogRefreshV1(
                    { snapshot: previous.state.snapshot, staleProbeModels: previous.state.staleProbeModels },
                    { status: 'failed', failedAt },
                  ),
                },
                lastAccessedAt: failedAt,
              };
            }),
          };
        }, operationScope);
      };
      if (input.managedSources) {
        if (input.mode === 'health') return { status: 'not_supported' };
        if (!dependencies.managedCatalogRuntime) {
          return {
            status: 'error',
            error: createProviderErrorV1('provider_endpoint_unavailable', {
              connectionId,
              machineId,
            }),
          };
        }
        if (input.endpoints.length !== 0) {
          throw new TypeError('Managed Provider catalog uses no durable endpoints');
        }
        const sources = resolveManagedCatalogSources(input.managedSources);
        const requests = input.probes.map((probe) => {
          const source = managedSourceForProbe(sources, probe);
          const probeRequestFingerprint = managedProbeRequestFingerprint(source, probe);
          const request: Extract<ProviderProbeAuthorizationRequest, { deployment: 'managedLocal' }> = {
            deployment: 'managedLocal',
            connectionId,
            machineId,
            implementationIdentity: source.implementationIdentity,
            managedRuntime: source.managedRuntime,
            purposeBindings: source.purposeBindings,
            endpointTemplateId: source.endpointTemplateId,
            protocol: source.protocol,
            sourceRegistryVersion: source.sourceRegistryVersion,
            path: probe.path,
            parser: probe.parser,
            probeRequestFingerprint,
          };
          return { source, probe, request, probeRequestFingerprint };
        });
        const catalogFingerprint = fingerprintManagedCatalog(sources,
          requests.map(request => request.probeRequestFingerprint), input.catalogFallback);
        const authorizations: Array<Readonly<{
          source: ProviderManagedCatalogSource;
          probe: ProviderCatalogProbeV1;
          request: Extract<ProviderProbeAuthorizationRequest, { deployment: 'managedLocal' }>;
          probeRequestFingerprint: ReturnType<typeof createProviderManagedProbeRequestFingerprintV1>;
          ticket: TTicket;
          observationAuthorizationFingerprint: ProviderObservationAuthorizationFingerprintV1;
        }>> = [];
        for (const request of requests) {
          const authorization = await dependencies.authorization.authorize(request.request, operationScope);
          if (!authorization.ok) return { status: 'error', error: authorization.error };
          if (authorization.credentialRef !== null) {
            throw new TypeError('Managed Provider catalog authorization must be credential-free');
          }
          const initialValidation = await dependencies.authorization.revalidate?.(
            authorization.ticket,
            request.request,
            operationScope,
          );
          if (initialValidation?.ok === false) return { status: 'error', error: initialValidation.error };
          authorizations.push({
            ...request,
            ticket: authorization.ticket,
            observationAuthorizationFingerprint: authorization.observationAuthorizationFingerprint,
          });
        }
        const firstAuthorization = authorizations[0];
        if (!firstAuthorization) {
          return {
            status: 'error',
            error: createProviderErrorV1('provider_probe_response_invalid', {
              connectionId,
              machineId,
            }),
          };
        }
        const revalidateAll = async () => {
          for (const authorization of authorizations) {
            const validation = await dependencies.authorization.revalidate?.(
              authorization.ticket,
              authorization.request,
              operationScope,
            );
            if (validation?.ok === false) return validation;
          }
          return { ok: true as const };
        };
        const expectedActivationOccurrenceId =
          operationScope?.registry?.providerActivationOccurrenceIdsByPluginId?.get(
            sources.first.implementationIdentity.pluginId,
          );
        const launchPromise = observeProviderOperationPhase(operationScope?.lifetime, 'managed_runtime', async () => {
          const observation = await dependencies.readManagedModelCatalogs?.({
            machineId, source: sources.first, scope: operationScope, signal: input.signal,
          });
          if (observation?.ok === false) return observation;
          const modelCatalogs = observation?.modelCatalogs ?? [];
          input.signal?.throwIfAborted();
          const launch = await dependencies.managedCatalogRuntime!.launch({
            source: sources.first,
            request: firstAuthorization.request,
            ticket: firstAuthorization.ticket,
            ...(modelCatalogs.length ? { modelCatalogs } : {}),
            ...(operationScope ? { operationScope } : {}),
            ...(expectedActivationOccurrenceId === undefined
              ? {}
              : { expectedActivationOccurrenceId }),
            ...(input.signal ? { signal: input.signal } : {}),
            revalidateBeforeEffect: revalidateAll,
          });
          return launch.ok ? { ...launch, modelCatalogs } : launch;
        });
        let launched: Awaited<typeof launchPromise>;
        try {
          launched = await awaitWithinProviderOperation(
            launchPromise,
            operationScope?.lifetime ?? {
              ...(input.signal ? { signal: input.signal } : {}),
              wallDeadlineAtMs: input.wallDeadlineAtMs
                ?? Infinity,
            },
            now,
          );
        } catch (error) {
          // A managed start may pass an unabortable process boundary. If it
          // finishes after the admitted operation retires, release the exact
          // launch rather than abandoning SVC09 custody.
          void launchPromise.then(async (late) => {
            if (late.ok) await closeManagedCatalogLaunch(late);
          }, () => {});
          if (error instanceof ProviderOperationAbandonedError) {
            if (error.reason === 'cancelled') throw new ProviderProbeCancelledError();
            return {
              status: 'error',
              // Establishment exhausted the containing catalog budget before
              // any endpoint request. There is no endpoint outage evidence.
              error: createProviderErrorV1('provider_catalog_unavailable', {
                connectionId,
                machineId,
              }),
            };
          }
          throw error;
        }
        if (!launched.ok) return { status: 'error', error: launched.error };
        try {
          const commitManagedCatalog = async (
            authorization: typeof authorizations[number],
            observedModels: ProviderCatalogGetResult['catalog']['models'],
            loadStates: ProviderCatalogGetResult['catalog']['loadStates'],
          ): Promise<ProviderCatalogRefreshResult> => {
            const models = projectManagedProviderModelFacts(authorization.source, observedModels);
            const observedAt = now();
            const catalogObservationId = dependencies.createObservationId();
            const commitError = await updateAuthorized(
              authorizations.map(({ ticket, request }) => ({ ticket, request })),
              (state) => {
                if (!launched.isCurrent()) {
                  throw new ProviderProbeCommitAuthorizationError(
                    createProviderErrorV1('provider_authorization_changed', {
                      connectionId,
                      machineId,
                    }),
                  );
                }
                const catalogKey = {
                  machineId,
                  connectionId,
                  catalogFingerprint,
                  observationAuthorizationFingerprint:
                    authorization.observationAuthorizationFingerprint,
                };
                const serializedCatalogKey = serializeProviderRuntimeStateRecordKey(
                  'catalogs',
                  { key: catalogKey },
                );
                const previous = state.catalogs.find((candidate) =>
                  serializeProviderRuntimeStateRecordKey('catalogs', candidate)
                    === serializedCatalogKey);
                const transition = applyProviderCatalogRefreshV1(
                  previous?.state.snapshot
                    ? {
                        snapshot: previous.state.snapshot,
                        staleProbeModels: previous.state.staleProbeModels,
                      }
                    : { snapshot: null, staleProbeModels: [] },
                  { status: 'success', observedAt, models, managedSourceModelCatalogs: launched.modelCatalogs },
                );
                return {
                  ...state,
                  catalogs: [...replaceProviderRuntimeStateRecord('catalogs', state.catalogs, {
                    key: catalogKey,
                    state: { catalogObservationId, ...transition },
                    lastAccessedAt: observedAt,
                  })],
                  modelLoadStates: replaceObservedModelLoadStates(state.modelLoadStates,
                    { machineId, connectionId, catalogObservationId, observedAt }, loadStates),
                };
              },
              operationScope,
            );
            if (commitError) return { status: 'error', error: commitError };
            return {
              status: 'success',
              models,
              ...projectLoadedInstanceIds(loadStates),
              requestFingerprint: authorization.probeRequestFingerprint,
            };
          };
          let lastError: ProviderErrorV1 | undefined;
          const failedAuthorizations: typeof authorizations = [];
          for (const authorization of authorizations) {
            const dispatchValidation = await revalidateAll();
            if (!dispatchValidation.ok) return { status: 'error', error: dispatchValidation.error };
            if (!launched.isCurrent()) {
              return {
                status: 'error',
                error: createProviderErrorV1('provider_authorization_changed', {
                  connectionId,
                  machineId,
                }),
              };
            }
            const endpointUrl = launched.endpointUrl(authorization.source.endpointTemplateId);
            if (!endpointUrl) {
              return {
                status: 'error',
                error: createProviderErrorV1('provider_endpoint_unavailable', {
                  connectionId,
                  machineId,
                }),
              };
            }
            const exactRuntimeFingerprint = createProviderProbeRequestFingerprintV1({
              method: 'GET',
              endpointUrl,
              path: authorization.probe.path,
              parser: authorization.probe.parser,
              publicHeaders: authorization.source.publicHeaders,
            });
            try {
              const result = await observeProviderOperationPhase(operationScope?.lifetime, 'catalog_dispatch', () => dependencies.client.getCatalog({
                endpointUrl,
                path: authorization.probe.path,
                parser: authorization.probe.parser,
                ...(catalogParsers
                  ? { contributedCatalogParsers: catalogParsers }
                  : {}),
                publicHeaders: authorization.source.publicHeaders,
                credentialPolicy: 'required',
                managedRequest: launched.access.request,
                authorizeDestination: async (destination: AssessedProviderEndpoint) => {
                  const expectedOrigin = new URL(endpointUrl).origin;
                  if (
                    !launched.isCurrent()
                    || destination.origin !== expectedOrigin
                    || destination.locality !== 'loopback'
                  ) {
                    throw new ProviderProbeDestinationAuthorizationError(
                      createProviderErrorV1('provider_authorization_changed', {
                        connectionId,
                        machineId,
                      }),
                    );
                  }
                },
                ...(input.signal ? { signal: input.signal } : {}),
                ...(input.wallDeadlineAtMs !== undefined ? { wallDeadlineAtMs: input.wallDeadlineAtMs } : {}),
              }));
              if (result.requestFingerprint !== exactRuntimeFingerprint) {
                throw new TypeError('Managed Provider probe client returned a mismatched realized request fingerprint');
              }
              return await commitManagedCatalog(
                authorization,
                result.catalog.models,
                result.catalog.loadStates,
              );
            } catch (error) {
              if (error instanceof ProviderProbeCredentialResolutionError
                || error instanceof ProviderProbeDestinationAuthorizationError) {
                return { status: 'error', error: error.error };
              }
              if (error instanceof ProviderProbeCancelledError) throw error;
              if (!(error instanceof ProviderProbeClientError)) throw error;
              lastError = providerErrorFromClient(error, { connectionId, machineId });
              failedAuthorizations.push(authorization);
            }
          }
          const catalogFallback = input.catalogFallback;
          if (catalogFallback && dependencies.localCatalogFallback) {
            const fallbackAuthorization = failedAuthorizations.find((candidate) =>
              candidate.source.endpointTemplateId === catalogFallback?.endpointTemplateId);
            const fallbackEndpointUrl = launched.endpointUrl(
              catalogFallback.endpointTemplateId,
            );
            if (fallbackAuthorization && fallbackEndpointUrl) {
              const fallbackValidation = await revalidateAll();
              if (!fallbackValidation.ok) {
                return { status: 'error', error: fallbackValidation.error };
              }
              const fallback = await observeProviderOperationPhase(operationScope?.lifetime, 'catalog_dispatch', () => dependencies.localCatalogFallback!.run({
                descriptor: catalogFallback,
                endpointUrl: fallbackEndpointUrl,
                lifetime: operationScope?.lifetime ?? {
                  signal: input.signal,
                  wallDeadlineAtMs: input.wallDeadlineAtMs ?? Infinity,
                },
                ...(catalogParsers
                  ? { contributedCatalogParsers: catalogParsers }
                  : {}),
              }));
              if (fallback.status === 'success') {
                return await commitManagedCatalog(fallbackAuthorization, fallback.models, []);
              }
              if (fallback.error) lastError = fallback.error;
            }
          }
          if (lastError) {
            const staleCommitError = await markFailedCatalogObservation(catalogFingerprint, failedAuthorizations, launched.isCurrent);
            if (staleCommitError) return { status: 'error', error: staleCommitError };
          }
          return {
            status: 'error',
            error: lastError ?? createProviderErrorV1('provider_probe_response_invalid', {
              connectionId,
              machineId,
            }),
          };
        } finally {
          await closeManagedCatalogLaunch(launched);
        }
      }
      const { requests, catalogFingerprint } = resolveProviderProbeRequests(input);
      let lastError: ProviderErrorV1 | undefined;
      const failedAuthorizations: FailedCatalogAuthorization[] = [];

      const authorizeRequest = async (request: ResolvedProviderProbeRequest) => {
        const authorizationRequest: ProviderProbeAuthorizationRequest = {
          connectionId,
          machineId,
          endpointTemplateId: request.endpoint.endpointTemplateId,
          endpointUrl: request.endpoint.normalizedUrl,
          protocol: request.endpoint.protocol,
          path: request.probe.path,
          parser: request.probe.parser,
          probeRequestFingerprint: request.requestFingerprint,
        };
        const authorization = await dependencies.authorization.authorize(authorizationRequest, operationScope);
        return { authorizationRequest, authorization };
      };

      for (const request of requests) {
        if (request.probe.supplemental) continue;
        const { authorizationRequest, authorization } = await authorizeRequest(request);
        if (!authorization.ok) return { status: 'error', error: authorization.error };
        const commitAuthorizations = [{ ticket: authorization.ticket, request: authorizationRequest }];
        const supplementReads: NonNullable<Parameters<ProviderProbeClientPort['getCatalog']>[1]>[number][] = [];
        const authorizeDestinationFor = (ticket: TTicket, admittedRequest: ProviderProbeAuthorizationRequest) =>
          async (destination: Parameters<ProviderCatalogGetRequest['authorizeDestination']>[0]) => {
            const result = await dependencies.authorization.authorizeDestination(ticket, admittedRequest, destination, operationScope);
            if (!result.ok) throw new ProviderProbeDestinationAuthorizationError(result.error);
          };
        for (const supplement of supplementalProbes(requests, request)) {
          const admitted = await authorizeRequest(supplement);
          if (!admitted.authorization.ok) return { status: 'error', error: admitted.authorization.error };
          commitAuthorizations.push({ ticket: admitted.authorization.ticket, request: admitted.authorizationRequest });
          supplementReads.push({
            path: supplement.probe.path,
            parser: supplement.probe.parser,
            authorizeDestination: authorizeDestinationFor(admitted.authorization.ticket, admitted.authorizationRequest),
          });
        }
        const secretResolutionValidation = await dependencies.authorization.revalidate?.(
          authorization.ticket,
          authorizationRequest,
          operationScope,
        );
        if (secretResolutionValidation?.ok === false) {
          return { status: 'error', error: secretResolutionValidation.error };
        }
        const endpointFingerprint = createProviderEndpointFingerprintV1({
          endpointTemplateId: request.endpoint.endpointTemplateId,
          protocol: request.endpoint.protocol,
          probeRequestFingerprint: request.requestFingerprint,
        });
        const endpointKey = {
          machineId,
          connectionId,
          endpointTemplateId: request.endpoint.endpointTemplateId,
          endpointFingerprint,
          observationAuthorizationFingerprint: authorization.observationAuthorizationFingerprint,
        };
        const serializedEndpointKey = serializeProviderRuntimeStateRecordKey('endpointHealth', { key: endpointKey });
        const checkingAt = now();
        let createdCheckingRecord = false;
        let checkingCommitError: ProviderErrorV1 | null;
        checkingCommitError = await updateTransientEndpointHealthAuthorized(
          [{ ticket: authorization.ticket, request: authorizationRequest }],
          (endpointHealth) => {
            const previous = endpointHealth.find((candidate) =>
              serializeProviderRuntimeStateRecordKey('endpointHealth', candidate) === serializedEndpointKey);
            createdCheckingRecord = previous === undefined;
            const checkingRecord = {
              key: endpointKey,
              state: previous
                ? { ...previous.state, activity: 'checking' as const }
                : { status: 'not_checked' as const, activity: 'checking' as const },
              lastAccessedAt: checkingAt,
            };
            return [...replaceProviderRuntimeStateRecord('endpointHealth', endpointHealth, checkingRecord)];
          },
          operationScope,
        );
        if (checkingCommitError) {
          return { status: 'error', error: checkingCommitError };
        }

        const clearCheckingActivity = async (): Promise<void> => {
          await dependencies.runtimeStore.updateTransientEndpointHealth((endpointHealth) => {
            const previous = endpointHealth.find((candidate) =>
              serializeProviderRuntimeStateRecordKey('endpointHealth', candidate) === serializedEndpointKey);
            if (!previous) return endpointHealth;
            if (previous.state.activity === 'idle') return endpointHealth;
            // Another process can commit a real observation for this same semantic key
            // while this probe is in flight. The durable file carries no `activity`, so
            // the live overlay makes that newer row look like this process's transient
            // one. Remove the row only while it is still the exact synthetic placeholder
            // this process inserted; otherwise keep the other writer's verdict and only
            // drop the local activity.
            const ownsSyntheticRecord = createdCheckingRecord
              && previous.state.status === 'not_checked'
              && previous.lastAccessedAt === checkingAt;
            if (ownsSyntheticRecord) {
              return endpointHealth.filter((candidate) =>
                serializeProviderRuntimeStateRecordKey('endpointHealth', candidate) !== serializedEndpointKey);
            }
            return [...replaceProviderRuntimeStateRecord('endpointHealth', endpointHealth, {
                ...previous,
                state: { ...previous.state, activity: 'idle' as const },
                lastAccessedAt: now(),
              })];
          }, { refreshDurable: true });
        };
        try {
          const credentialRef = authorization.credentialRef;
          const result = await dispatchCatalogProbe(dependencies.client, request, {
            ...(catalogParsers
              ? { contributedCatalogParsers: catalogParsers }
              : {}),
            credentialPolicy: request.endpoint.credentialPolicy ?? 'optional',
            ...(request.endpoint.customEndpoint ? { customEndpoint: true } : {}),
            authorizeDestination: authorizeDestinationFor(authorization.ticket, authorizationRequest),
            ...(credentialRef === null ? {} : {
              resolveCredential: async () => {
                const resolution = await dependencies.authorization.resolveCredential(credentialRef, operationScope);
                if (!resolution.ok) throw new ProviderProbeCredentialResolutionError(resolution.error);
                return resolution.lease;
              },
            }),
            ...(input.signal ? { signal: input.signal } : {}),
            ...(input.wallDeadlineAtMs !== undefined ? { wallDeadlineAtMs: input.wallDeadlineAtMs } : {}),
          }, supplementReads, operationScope?.lifetime);
          if (result.requestFingerprint !== request.requestFingerprint) {
            throw new TypeError('Provider probe client returned a mismatched request fingerprint');
          }
          const observedAt = now();
          const catalogObservationId = dependencies.createObservationId();
          const commitError = await updateAuthorized(commitAuthorizations, (state) => {
            const catalogKey = {
              machineId,
              connectionId,
              catalogFingerprint,
              observationAuthorizationFingerprint: authorization.observationAuthorizationFingerprint,
            };
            const serializedCatalogKey = serializeProviderRuntimeStateRecordKey('catalogs', { key: catalogKey });
            const previous = state.catalogs.find((candidate) =>
              serializeProviderRuntimeStateRecordKey('catalogs', candidate) === serializedCatalogKey);
            const transition = applyProviderCatalogRefreshV1(
              previous?.state.snapshot
                ? { snapshot: previous.state.snapshot, staleProbeModels: previous.state.staleProbeModels }
                : { snapshot: null, staleProbeModels: [] },
              { status: 'success', observedAt, models: result.catalog.models },
            );
            const endpointRecord = {
              key: endpointKey,
              state: providerProbeSuccessHealthState(observedAt),
              lastAccessedAt: observedAt,
            };
            const catalogRecord = {
              key: catalogKey,
              sourceEndpointUrl: request.endpoint.normalizedUrl,
              state: { catalogObservationId, ...transition },
              lastAccessedAt: observedAt,
            };
            const modelLoadStates = replaceObservedModelLoadStates(state.modelLoadStates,
              { machineId, connectionId, catalogObservationId, observedAt }, result.catalog.loadStates);
            if (input.mode === 'health') {
              return {
                ...state,
                endpointHealth: [...replaceProviderRuntimeStateRecord('endpointHealth', state.endpointHealth, endpointRecord)],
              };
            }
            return {
              ...state,
              endpointHealth: [...replaceProviderRuntimeStateRecord('endpointHealth', state.endpointHealth, endpointRecord)],
              catalogs: [...replaceProviderRuntimeStateRecord('catalogs', state.catalogs, catalogRecord)],
              modelLoadStates: [...modelLoadStates],
            };
          }, operationScope);
          if (commitError) {
            await clearCheckingActivity();
            return { status: 'error', error: commitError };
          }
          return { status: 'success', models: result.catalog.models,
            ...projectLoadedInstanceIds(result.catalog.loadStates), requestFingerprint: result.requestFingerprint };
        } catch (error) {
          if (error instanceof ProviderProbeCredentialResolutionError) {
            await clearCheckingActivity();
            return { status: 'error', error: error.error };
          }
          if (error instanceof ProviderProbeDestinationAuthorizationError) {
            await clearCheckingActivity();
            return { status: 'error', error: error.error };
          }
          if (error instanceof ProviderProbeCancelledError) {
            await clearCheckingActivity();
            throw error;
          }
          if (!(error instanceof ProviderProbeClientError)) {
            await clearCheckingActivity();
            throw error;
          }
          const observedAt = now();
          const failureHealthState = providerProbeFailureHealthState(error, { observedAt });
          const commitError = await updateAuthorized([{ ticket: authorization.ticket, request: authorizationRequest }], (state) => (
            failureHealthState === null ? state : {
              ...state,
              endpointHealth: [...replaceProviderRuntimeStateRecord('endpointHealth', state.endpointHealth, {
                key: {
                  ...endpointKey,
                },
                state: failureHealthState,
                lastAccessedAt: observedAt,
              })],
            }
          ), operationScope);
          if (commitError) {
            await clearCheckingActivity();
            return { status: 'error', error: commitError };
          }
          lastError = providerErrorFromClient(error, {
            connectionId,
            machineId,
          });
          failedAuthorizations.push({
            ticket: authorization.ticket,
            request: authorizationRequest,
            observationAuthorizationFingerprint: authorization.observationAuthorizationFingerprint,
          });
        }
      }

      if (!lastError || failedAuthorizations.length === 0) {
        return {
          status: 'error',
          error: createProviderErrorV1('provider_probe_response_invalid', {
            connectionId,
            machineId,
          }),
        };
      }
      if (input.mode === 'health') return { status: 'error', error: lastError };

      const catalogFallback = input.catalogFallback;
      if (catalogFallback && dependencies.localCatalogFallback) {
        const fallbackAuthorization = failedAuthorizations.find((candidate) =>
          candidate.request.endpointTemplateId === catalogFallback?.endpointTemplateId);
        const fallbackEndpoint = input.endpoints.find((candidate) =>
          candidate.endpointTemplateId === catalogFallback?.endpointTemplateId);
        if (!fallbackAuthorization || !fallbackEndpoint) {
          throw new TypeError('Provider catalog fallback does not match an authorized failed probe endpoint');
        }
        const validation = await dependencies.authorization.revalidate?.(
          fallbackAuthorization.ticket,
          fallbackAuthorization.request,
          operationScope,
        );
        if (validation?.ok === false) return { status: 'error', error: validation.error };
        const fallback = await observeProviderOperationPhase(operationScope?.lifetime, 'catalog_dispatch', () => dependencies.localCatalogFallback!.run({
          descriptor: catalogFallback,
          endpointUrl: fallbackEndpoint.normalizedUrl,
          lifetime: operationScope?.lifetime ?? {
            signal: input.signal,
            wallDeadlineAtMs: input.wallDeadlineAtMs ?? Infinity,
          },
          ...(catalogParsers
            ? { contributedCatalogParsers: catalogParsers }
            : {}),
        }));
        if (fallback.status === 'success') {
          const observedAt = now();
          const catalogObservationId = dependencies.createObservationId();
          const commitError = await updateAuthorized(
            [{ ticket: fallbackAuthorization.ticket, request: fallbackAuthorization.request }],
            (state) => {
              const catalogKey = {
                machineId,
                connectionId,
                catalogFingerprint,
                observationAuthorizationFingerprint: fallbackAuthorization.observationAuthorizationFingerprint,
              };
              const serializedCatalogKey = serializeProviderRuntimeStateRecordKey('catalogs', { key: catalogKey });
              const previous = state.catalogs.find((candidate) =>
                serializeProviderRuntimeStateRecordKey('catalogs', candidate) === serializedCatalogKey);
              const transition = applyProviderCatalogRefreshV1(
                previous?.state.snapshot
                  ? { snapshot: previous.state.snapshot, staleProbeModels: previous.state.staleProbeModels }
                  : { snapshot: null, staleProbeModels: [] },
                { status: 'success', observedAt, models: fallback.models },
              );
              return {
                ...state,
                catalogs: [...replaceProviderRuntimeStateRecord('catalogs', state.catalogs, {
                  key: catalogKey,
                  sourceEndpointUrl: fallbackEndpoint.normalizedUrl,
                  state: { catalogObservationId, ...transition },
                  lastAccessedAt: observedAt,
                })],
                modelLoadStates: state.modelLoadStates.filter((row) =>
                  !(row.key.machineId === machineId && row.key.connectionId === connectionId)),
              };
            },
            operationScope,
          );
          if (commitError) return { status: 'error', error: commitError };
          return {
            status: 'success',
            models: fallback.models,
            requestFingerprint: fallbackAuthorization.request.probeRequestFingerprint,
          };
        }
        if (fallback.error) lastError = fallback.error;
      }

      const staleCommitError = await markFailedCatalogObservation(catalogFingerprint, failedAuthorizations);
      if (staleCommitError) return { status: 'error', error: staleCommitError };
      return { status: 'error', error: lastError };
    },
  };
  return {
    refresh: (input: Parameters<typeof catalogProbe.refresh>[0]) => catalogProbe.refresh(input),
    async refreshWithObservation(input: Parameters<typeof catalogProbe.refresh>[0]): Promise<ProviderCatalogRefreshResult> {
      let committed: ProviderRuntimeStateFileV1 | undefined;
      const result = await catalogProbe.refresh(input, state => { committed = state; });
      // Only current joined waiters need these records. Keep them out of wire
      // responses and the scheduler's retained Retry-After error.
      if (committed) Object.defineProperty(result, observationKey, { value: committed });
      return result;
    },
    readCommittedObservation(result: ProviderCatalogRefreshResult): ProviderRuntimeStateFileV1 | undefined {
      return (result as ProviderCatalogRefreshResult & { [observationKey]?: ProviderRuntimeStateFileV1 })[observationKey];
    },
  };
}
