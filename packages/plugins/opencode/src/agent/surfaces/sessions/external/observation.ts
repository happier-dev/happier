import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  createExternalSessionObservationFailureFacts,
  createExternalSessionObservationKey,
  externalSessionObservationExpiresAt,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
  AgentExternalSessionObservationContribution,
  AgentExternalSessionsResolvedIdentity,
  AgentExternalSessionObservationLinkEvidenceBatchV1,
  AgentExternalSessionObservationReconcileResultV1,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
  type OpenCodeGlobalEvent,
  type OpenCodeGlobalEventDelivery,
  subscribeOpenCodeGlobalEvents,
  subscribeOpenCodeV2InstanceEvents,
} from '../../../runtime/server/openCodeServerClient.js';
import {
  asRecord,
  normalizeString,
  readNonBlankOpaqueIdentifier,
} from '../../../runtime/server/openCodeParsing.js';
import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import {
  createOpenCodeExternalSessionClient,
  type OpenCodeExternalSessionSource,
  validateOpenCodeExternalSessionsSource,
} from './client.js';
import {
  createManagedEndpointFetch,
  MANAGED_ENDPOINT_TRANSPORT_BASE_URL,
} from './managedEndpointFetch.js';
import { resolveOpenCodeExternalSessionsDialect } from './managedServer.js';
import { normalizeOpenCodePaidUsage } from '../../../usage/paidUsage.js';

const RESOURCE_KEY_PREFIX = 'opencode-resource-v2:';
const LINK_KEY_PREFIX = 'opencode-link-v1:';
const MANAGED_ENDPOINT_RESOURCE_MARKER = 'opencode-current-global-managed-endpoint-v1';

type SubscribeOpenCodeGlobalEvents = typeof subscribeOpenCodeGlobalEvents;
type ExternalAgentObservationLeafFact =
  AgentExternalSessionObservationLinkEvidenceBatchV1['items'][number]['facts'][number];
type NormalizedOpenCodeObservationSource =
  | Readonly<{
    mode: 'managed';
    directory: string | null;
  }>
  | Readonly<{
    mode: 'external';
    baseUrl: string;
    directory: string | null;
  }>;
type ResolvedOpenCodeObservationResource =
  | Readonly<{
    mode: 'managed';
    endpointIdentity: string;
  }>
  | Readonly<{
    mode: 'external';
    endpointIdentity: string;
  }>;

function normalizedSourceOrThrow(
  identity: AgentExternalSessionsResolvedIdentity,
  env: Readonly<Record<string, string | undefined>>,
): NormalizedOpenCodeObservationSource {
  if (identity.source.kind !== 'opencodeServer') {
    throw new Error('provider/source mismatch');
  }
  const source: OpenCodeExternalSessionSource = {
    ...identity.source,
    kind: 'opencodeServer',
  };
  const validation = validateOpenCodeExternalSessionsSource({
    source,
    env,
    baseUrlAuthority: 'canonical',
  });
  if (!validation.ok) {
    throw new Error(validation.error);
  }
  const directory = normalizeString(validation.source.directory) || null;
  if (validation.source.managedEndpoint === true) {
    if (normalizeString(validation.source.baseUrl)) {
      throw new Error('OpenCode observation source mode is ambiguous');
    }
    return { mode: 'managed', directory };
  }
  const baseUrl = normalizeString(validation.source.baseUrl);
  if (!baseUrl) {
    throw new Error('OpenCode observation requires an explicit external source baseUrl');
  }
  return { mode: 'external', baseUrl, directory };
}

function buildResourceKey(source: NormalizedOpenCodeObservationSource): string {
  return createExternalSessionObservationKey(
    `${RESOURCE_KEY_PREFIX}${source.mode}:`,
    source.mode === 'managed' ? MANAGED_ENDPOINT_RESOURCE_MARKER : source.baseUrl,
  );
}

/** Source-wide accounting and linked Session observation share the endpoint. */
export function describeOpenCodeAccountingSource(source: AgentExternalSessionsResolvedIdentity['source'],
  env: Readonly<Record<string, string | undefined>>) {
  const normalized = normalizedSourceOrThrow({ source, remoteSessionId: '', linkData: {} }, env);
  const database = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');
  return { resourceKey: buildResourceKey(normalized),
    rootField: 'directory', ...(normalized.directory ? { rootPath: normalized.directory } : {}),
    changeObservation: 'observe_resource' as const,
    // The server Happier starts reports only its own Sessions. Every OpenCode window writes this
    // database: the server keeps the default data folder (see OPENCODE_DATA_ROOT_OVERRIDE_ENV_KEYS).
    ...(normalized.mode === 'managed' ? { watchFileChanges: { files: [database, `${database}-wal`] } } : {}) };
}

function parseResourceKey(resourceKey: string): Readonly<{
  mode: 'managed' | 'external';
  endpointIdentity: string;
}> {
  if (!resourceKey.startsWith(RESOURCE_KEY_PREFIX)) {
    throw new Error('OpenCode observation resource key is invalid');
  }
  const remainder = resourceKey.slice(RESOURCE_KEY_PREFIX.length);
  const separator = remainder.indexOf(':');
  if (separator <= 0 || separator === remainder.length - 1) {
    throw new Error('OpenCode observation resource key is invalid');
  }
  const mode = remainder.slice(0, separator);
  const endpointIdentity = remainder.slice(separator + 1);
  if (
    (mode !== 'managed' && mode !== 'external')
    || !/^[A-Za-z0-9_-]{43}$/u.test(endpointIdentity)
  ) {
    throw new Error('OpenCode observation resource key is invalid');
  }
  return { mode, endpointIdentity };
}

function resolveResource(
  resourceKey: string,
): ResolvedOpenCodeObservationResource {
  const parsed = parseResourceKey(resourceKey);
  if (parsed.mode === 'managed') {
    const managedSource: NormalizedOpenCodeObservationSource = {
      mode: 'managed',
      directory: null,
    };
    if (buildResourceKey(managedSource) !== resourceKey) {
      throw new Error('OpenCode observation resource belongs to an unavailable managed endpoint');
    }
    return {
      mode: 'managed',
      endpointIdentity: parsed.endpointIdentity,
    };
  }
  return {
    mode: 'external',
    endpointIdentity: parsed.endpointIdentity,
  };
}

function resourceMatchesLinkedSource(
  resource: ResolvedOpenCodeObservationResource,
  linkedSource: NormalizedOpenCodeObservationSource,
): boolean {
  if (resource.mode === 'managed') {
    return linkedSource.mode === 'managed'
      && createExternalSessionObservationKey('', MANAGED_ENDPOINT_RESOURCE_MARKER)
      === resource.endpointIdentity;
  }
  if (linkedSource.mode !== 'external') return false;
  return createExternalSessionObservationKey('', linkedSource.baseUrl) === resource.endpointIdentity;
}

/**
 * The link key is the identity of one observed OpenCode session. The directory
 * is Happier-canonicalized, but the session id is bytes OpenCode minted, so it
 * is hashed exactly -- re-minting it collides two distinct provider sessions
 * onto one link.
 */
function buildLinkKey(directory: string | null, remoteSessionId: string): string {
  const admittedSessionId = readNonBlankOpaqueIdentifier(remoteSessionId);
  if (!admittedSessionId) {
    throw new Error('OpenCode observation requires a native session id');
  }
  const identity = JSON.stringify([directory, admittedSessionId]);
  return createExternalSessionObservationKey(LINK_KEY_PREFIX, identity);
}

function turnPhaseFact(
  value: 'working' | 'retrying' | 'idle',
  evidenceClass: 'agent_native' | 'reconciliation',
  observedAtMs: number,
): ExternalAgentObservationLeafFact {
  return {
    kind: 'turn_phase',
    evidenceClass,
    observedAtMs,
    expiresAtMs: externalSessionObservationExpiresAt(observedAtMs),
    value,
  };
}

function mapOpenCodeStatus(type: unknown): 'working' | 'retrying' | 'idle' | null {
  if (type === 'busy') return 'working';
  if (type === 'retry') return 'retrying';
  if (type === 'idle') return 'idle';
  return null;
}

function readEventPayload(event: OpenCodeGlobalEvent): Readonly<{
  type: string;
  properties: Readonly<Record<string, unknown>> | null;
}> {
  const type = normalizeString(event.payload?.type ?? event.type);
  return {
    type,
    properties: asRecord(event.payload?.properties ?? event.properties),
  };
}

function readEventTranscriptChange(event: OpenCodeGlobalEvent, payload: ReturnType<typeof readEventPayload>):
  | Readonly<{
    kind: 'correlated';
    directory: string;
    remoteSessionId: string;
  }>
  | Readonly<{ kind: 'reconcile'; nativeSessionId?: string }>
  | null {
  const directory = normalizeString(event.directory);
  const remoteSessionId = readNonBlankOpaqueIdentifier(payload.properties?.sessionID)
    ?? readNonBlankOpaqueIdentifier(asRecord(payload.properties?.session)?.id)
    ?? readNonBlankOpaqueIdentifier(asRecord(payload.properties?.part)?.sessionID)
    ?? readNonBlankOpaqueIdentifier(asRecord(payload.properties?.info)?.sessionID)
    ?? '';
  if (
    payload.type !== 'session.updated'
    && payload.type !== 'message.updated'
    && payload.type !== 'message.part.updated'
    && payload.type !== 'message.part.created'
    && payload.type !== 'message.part.delta'
  ) {
    return remoteSessionId ? { kind: 'reconcile', nativeSessionId: remoteSessionId } : null;
  }
  return directory && remoteSessionId
    ? { kind: 'correlated', directory, remoteSessionId }
    : { kind: 'reconcile', ...(remoteSessionId ? { nativeSessionId: remoteSessionId } : {}) };
}

const TRANSCRIPT_ONLY = { accounting: false } as const;

type PaidMessageFact = Readonly<{ nativeSessionId: string; inferenceId: string; fingerprint: string }>;

function readPaidMessageFact(
  payload: ReturnType<typeof readEventPayload>,
  dialect: OpenCodeServerDialect,
  eventId?: string,
): PaidMessageFact | null | undefined {
  const { type, properties } = payload;
  let info: Record<string, unknown>;
  let inferenceId: string | null;
  if (dialect === 'v2') {
    if (type !== 'session.next.step.ended' && type !== 'session.next.step.failed') return undefined;
    // The projected assistant receives paid facts from failed steps only when
    // both fields were recorded. Execution and retry signals have neither.
    if (!properties?.tokens || properties.cost === undefined) return null;
    info = properties;
    inferenceId = readNonBlankOpaqueIdentifier(info.assistantMessageID);
  } else {
    if (type !== 'message.updated') return undefined;
    const message = asRecord(properties?.info);
    if (message?.role === 'user') return null;
    if (message?.role !== 'assistant') return undefined;
    info = message;
    inferenceId = readNonBlankOpaqueIdentifier(info.id);
  }
  const usage = normalizeOpenCodePaidUsage(info, dialect);
  if (!usage) return null;
  const nativeSessionId = readNonBlankOpaqueIdentifier(info.sessionID) ?? readNonBlankOpaqueIdentifier(properties?.sessionID);
  if (!nativeSessionId || !inferenceId) return undefined;
  const time = asRecord(info.time);
  return { nativeSessionId, inferenceId, fingerprint: JSON.stringify([
    nativeSessionId, inferenceId, eventId, time?.completed ?? time?.created, info.modelID, usage,
  ]) };
}

function isTranscriptOnlyEvent(type: string, dialect: OpenCodeServerDialect): boolean {
  if (dialect === 'v2' && (type === 'session.next.step.started' || type === 'session.next.step.streamed'
    || type === 'session.next.compaction.started' || type === 'session.next.compaction.delta'
    || type === 'session.next.retried' || type === 'session.idle' || type === 'session.error')) return true;
  return type === 'message.part.delta' || type === 'message.part.updated' || type === 'message.part.created'
    || type === 'session.updated' || type === 'session.status'
    || type.startsWith('session.next.text.') || type.startsWith('session.next.reasoning.')
    || type.startsWith('session.next.tool.');
}

function describeOpenCodeObservationResource(
  request: AgentExternalSessionsResolvedIdentity,
  env: Readonly<Record<string, string | undefined>>,
) {
  const source = normalizedSourceOrThrow(request, env);
  return {
    resourceKey: buildResourceKey(source),
    linkKey: buildLinkKey(source.directory, request.remoteSessionId),
  };
}

export function createOpenCodeExternalSessionObservationContribution(params: Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => number;
  subscribeGlobalEvents?: SubscribeOpenCodeGlobalEvents;
  resolveDialect?: typeof resolveOpenCodeExternalSessionsDialect;
}> = {}): AgentExternalSessionObservationContribution {
  const env = params.env ?? process.env;
  const now = params.now ?? Date.now;
  const subscribeGlobalEvents = params.subscribeGlobalEvents ?? subscribeOpenCodeGlobalEvents;
  const resolveDialect = params.resolveDialect
    ?? (params.subscribeGlobalEvents
      ? async () => 'v1' as const
      : resolveOpenCodeExternalSessionsDialect);

  return Object.freeze({
    describeResource(request) {
      return describeOpenCodeObservationResource(request, env);
    },

    async observeResource(request) {
      const resource = resolveResource(request.resourceKey);
      const controller = new AbortController();
      const abort = () => controller.abort(request.signal.reason);
      if (request.signal.aborted) {
        abort();
      } else {
        request.signal.addEventListener('abort', abort, { once: true });
      }
      let disposed = false;
      let lastPaidMessageFact: string | undefined;
      void resolveDialect({
        source: { kind: 'opencodeServer', managedEndpoint: true },
        managedEndpointRead: request.managedEndpointRead,
        signal: controller.signal,
      }).then((dialect) => (dialect === 'v2' ? subscribeOpenCodeV2InstanceEvents : subscribeGlobalEvents)({
        // Owned or attached, the endpoint lives with the managed service and
        // the host issues the request; observation holds no address and no
        // transport of its own.
        baseUrl: MANAGED_ENDPOINT_TRANSPORT_BASE_URL,
        fetch: createManagedEndpointFetch(request.managedEndpointRead),
        ...(dialect === 'v2' ? { directory: null } : {}),
        signal: controller.signal,
        onUnavailable() {
          if (!controller.signal.aborted) request.requestReconcile();
        },
        onEvent(event, delivery: OpenCodeGlobalEventDelivery) {
          if (controller.signal.aborted) return;
          if (delivery.provenance === 'connection-boundary') {
            lastPaidMessageFact = undefined;
            request.requestReconcile();
            return;
          }
          // The native V1 keepalive is an event frame, not a source change.
          const payload = readEventPayload(event);
          if (payload.type === 'server.heartbeat') return;
          const paidMessageFact = readPaidMessageFact(payload, dialect, delivery.durableEventId);
          const accountingUnchanged = isTranscriptOnlyEvent(payload.type, dialect) || paidMessageFact === null
            || (paidMessageFact !== undefined && paidMessageFact.fingerprint === lastPaidMessageFact);
          if (paidMessageFact) lastPaidMessageFact = paidMessageFact.fingerprint;
          const options = accountingUnchanged ? TRANSCRIPT_ONLY
            : paidMessageFact ? { accountingInferenceId: paidMessageFact.inferenceId } : undefined;
          const transcriptChange = readEventTranscriptChange(event, payload);
          if (transcriptChange?.kind === 'correlated') {
            request.requestTranscriptRefresh(buildLinkKey(
              transcriptChange.directory,
              transcriptChange.remoteSessionId,
            ), paidMessageFact?.nativeSessionId ?? transcriptChange.remoteSessionId, options);
            return;
          }
          if (transcriptChange?.kind === 'reconcile') {
            request.requestReconcile(paidMessageFact?.nativeSessionId ?? transcriptChange.nativeSessionId, options);
            return;
          }
          if (accountingUnchanged) request.requestReconcile(undefined, TRANSCRIPT_ONLY);
          else request.requestReconcile();
        },
      })).then(() => {
        if (!controller.signal.aborted) request.requestReconcile();
      }).catch(() => {
        if (!controller.signal.aborted) request.requestReconcile();
      });

      return Object.freeze({
        dispose() {
          if (disposed) return;
          disposed = true;
          request.signal.removeEventListener('abort', abort);
          controller.abort('OpenCode observation disposed');
        },
      });
    },

    async reconcileResource(request) {
      if (request.links.length === 0) {
        throw new Error('OpenCode observation reconciliation requires at least one current link');
      }
      if (request.purpose === 'resource_descriptors') {
        let resource: ResolvedOpenCodeObservationResource | null;
        try {
          resource = resolveResource(request.resourceKey);
        } catch {
          resource = null;
        }
        const outcomes = request.links.map((link) => {
          if (!resource) {
            return {
              kind: 'unavailable' as const,
              linkKey: link.linkKey,
            };
          }
          try {
            const linkedSource = normalizedSourceOrThrow(link.linkedSource, env);
            const remoteSessionId = readNonBlankOpaqueIdentifier(link.linkedSource.remoteSessionId) ?? '';
            if (
              !resourceMatchesLinkedSource(resource, linkedSource)
              || !remoteSessionId
              || buildLinkKey(linkedSource.directory, remoteSessionId) !== link.linkKey
            ) {
              throw new Error('OpenCode observation link does not belong to its resource');
            }
            return {
              kind: 'described' as const,
              descriptor: {
                resourceKey: request.resourceKey,
                linkKey: link.linkKey,
                changeObservation: 'observe_resource' as const,
              },
            };
          } catch {
            return {
              kind: 'unavailable' as const,
              linkKey: link.linkKey,
            };
          }
        });
        request.signal.throwIfAborted();
        return {
          purpose: 'resource_descriptors',
          outcomes,
        };
      }
      const observedAtMs = now();
      type ReconcileOutcome =
        Extract<
          AgentExternalSessionObservationReconcileResultV1,
          { purpose: 'observation_evidence' }
        >['outcomes'][number];
      const outcomes: ReconcileOutcome[] = request.links.map(({ linkKey }) => ({
        linkKey,
        facts: createExternalSessionObservationFailureFacts(observedAtMs, false),
      }));
      let resource: ResolvedOpenCodeObservationResource;
      try {
        resource = resolveResource(request.resourceKey);
      } catch {
        return {
          purpose: 'observation_evidence',
          outcomes,
        };
      }

      type DirectoryLink = Readonly<{
        index: number;
        linkKey: string;
        remoteSessionId: string;
      }>;
      type DirectoryGroup = Readonly<{
        source: OpenCodeExternalSessionSource;
        links: DirectoryLink[];
      }>;
      const linksByDirectory = new Map<string | null, DirectoryGroup>();
      for (const [index, link] of request.links.entries()) {
        try {
          const linkedSource = normalizedSourceOrThrow(link.linkedSource, env);
          const remoteSessionId = readNonBlankOpaqueIdentifier(link.linkedSource.remoteSessionId) ?? '';
          if (
            !resourceMatchesLinkedSource(resource, linkedSource)
            || !remoteSessionId
            || buildLinkKey(linkedSource.directory, remoteSessionId) !== link.linkKey
          ) {
            continue;
          }
          const directoryGroup = linksByDirectory.get(linkedSource.directory) ?? {
            source: linkedSource.mode === 'managed'
              ? {
                  kind: 'opencodeServer',
                  managedEndpoint: true,
                  ...(linkedSource.directory ? { directory: linkedSource.directory } : {}),
                }
              : {
                  kind: 'opencodeServer',
                  baseUrl: linkedSource.baseUrl,
                  ...(linkedSource.directory ? { directory: linkedSource.directory } : {}),
                },
            links: [],
          };
          directoryGroup.links.push({ index, linkKey: link.linkKey, remoteSessionId });
          linksByDirectory.set(linkedSource.directory, directoryGroup);
        } catch {
          // Invalid link identities remain isolated retrieval failures.
        }
      }

      const groups = [...linksByDirectory.values()];
      if (groups.length === 0) {
        return {
          purpose: 'observation_evidence',
          outcomes,
        };
      }

      const applyStatuses = (
        links: readonly DirectoryLink[],
        statuses: Readonly<Record<string, { type?: string }>>,
      ) => {
        for (const link of links) {
          if (!Object.prototype.hasOwnProperty.call(statuses, link.remoteSessionId)) {
            outcomes[link.index] = {
              linkKey: link.linkKey,
              facts: [{
                kind: 'successful_empty',
                evidenceClass: 'reconciliation',
                observedAtMs,
                expiresAtMs: externalSessionObservationExpiresAt(observedAtMs),
                emptyTurnPhase: 'idle',
              }],
            };
            continue;
          }
          const value = mapOpenCodeStatus(statuses[link.remoteSessionId]?.type);
          outcomes[link.index] = {
            linkKey: link.linkKey,
            facts: value
              ? [turnPhaseFact(value, 'reconciliation', observedAtMs)]
              : createExternalSessionObservationFailureFacts(observedAtMs, false),
          };
        }
      };

      let dialect: OpenCodeServerDialect;
      try {
        dialect = await resolveDialect({
          source: groups[0]!.source,
          managedEndpointRead: request.managedEndpointRead,
          signal: request.signal,
        });
      } catch {
        return {
          purpose: 'observation_evidence',
          outcomes,
        };
      }

      if (dialect === 'v2') {
        try {
          const client = await createOpenCodeExternalSessionClient({
            source: groups[0]!.source,
            dialect,
            env,
            baseUrlAuthority: 'canonical',
            managedEndpointRead: request.managedEndpointRead,
          });
          try {
            const statuses = await client.sessionStatusList({ signal: request.signal });
            for (const directoryGroup of groups) {
              applyStatuses(directoryGroup.links, statuses);
            }
          } finally {
            await client.dispose();
          }
        } catch {
          // Prefilled retrieval_failed outcomes remain for every link in this resource.
        }
      } else {
        await Promise.all(groups.map(async (directoryGroup) => {
          try {
            const client = await createOpenCodeExternalSessionClient({
              source: directoryGroup.source,
              dialect,
              env,
              baseUrlAuthority: 'canonical',
              managedEndpointRead: request.managedEndpointRead,
            });
            try {
              const statuses = await client.sessionStatusList({ signal: request.signal });
              applyStatuses(directoryGroup.links, statuses);
            } finally {
              await client.dispose();
            }
          } catch {
            // This directory's prefilled failures do not poison other directory groups.
          }
        }));
      }

      return {
        purpose: 'observation_evidence',
        outcomes,
      };
    },
  });
}

export const openCodeExternalSessionObservationContribution =
  createOpenCodeExternalSessionObservationContribution();
