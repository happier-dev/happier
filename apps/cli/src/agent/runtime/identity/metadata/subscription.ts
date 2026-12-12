import { isDeepStrictEqual } from 'node:util';

import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';
import type { RuntimeTurnOperations, RuntimeTurnMessageHandler } from '@/agent/runtime/turns/runtimeTurnOperations';
import type { SessionStateSyncEngine } from '@happier-dev/agents';
import { SessionCapabilityAgentFactsV1Schema, type CapabilityApplyTimingInputV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import type { RuntimeDescriptorV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { logger } from '@/ui/logger';

export function createNativeSessionIdentityPublicationError(message: string): Error {
  const failureCause = {
    code: 'native_agent_identity_publication_unavailable',
    phase: 'client_start',
    failureReason: 'unknown',
  } satisfies NonNullable<SessionRuntimeIssueV1['failureCause']>;
  return Object.assign(new Error(message), { code: failureCause.code, failureCause });
}

function updateRuntimePublicationMetadata(
  metadata: Metadata,
  key: 'agentRuntimeCapabilitiesV1' | 'agentRuntimeFacetsV1',
  value: unknown,
): Metadata {
  if (value === null || value === undefined) {
    const { [key]: _removed, ...rest } = metadata as Metadata & Record<string, unknown>;
    return rest as Metadata;
  }
  return {
    ...metadata,
    [key]: value,
  };
}

export function subscribeSessionRuntimePublicationToMetadata(params: Readonly<{
  session: Pick<ApiSessionClient, 'sessionId' | 'updateMetadata'>;
  sessionState: Pick<SessionStateSyncEngine, 'writeHappierField'>;
  runtime: Pick<RuntimeTurnOperations, 'readSessionIdentity' | 'describeExternalTranscriptSource' | 'subscribeRuntimeIdentityPublication'>;
  providerSessionMetadataKey?: string | null;
  /** Whether the host can open and update the Account-owner tuple. */
  publishOwnerMetadata?: boolean;
  /** The daemon owns publication of this descriptor from the accepted open. */
  admittedOpeningDescriptor?: RuntimeDescriptorV1;
  /** The protected Create attestation owns native identity publication. */
  daemonOwnsProviderSessionId?: boolean;
  capabilitySelection?: CapabilityApplyTimingInputV1['agent'];
  resolveCapabilitySelectionForDescriptor?: (descriptor: RuntimeDescriptorV1) => Promise<CapabilityApplyTimingInputV1['agent']>;
}>): (() => void) & Readonly<{
  observeRuntimeEvent: RuntimeTurnMessageHandler;
  /** null waits for the opening Agent's first identity. A supplied identity must match exactly. */
  waitForProviderSessionIdPublication(providerSessionId: string | null, signal: AbortSignal): Promise<void>;
}> {
  let lastPublishedNativeIdentity: Readonly<{
    providerSessionId: string;
    nativeSessionLogPath: string | null;
    nativeExternalTranscriptSource: ReturnType<NonNullable<RuntimeTurnOperations['describeExternalTranscriptSource']>>;
  }> | null = null;
  let nativeIdentityPublication: Readonly<{
    providerSessionId: string;
    result: ReturnType<SessionStateSyncEngine['writeHappierField']>;
  }> | null = null;
  let initialProviderIdentity: Promise<string> | undefined;
  let resolveInitialProviderIdentity: ((providerSessionId: string) => void) | undefined;
  let openingPublicationLifetime: AbortController | undefined;
  let runtimeEnded = false;
  let lastPublishedDescriptor: unknown = undefined;
  let lastPublishedCapabilities: unknown = undefined;
  let lastPublishedFacets: unknown = undefined;
  let capabilitySelection = params.capabilitySelection;
  let disposed = false;
  type PublicationUpdate = (metadata: Metadata) => Metadata;
  const startupUpdates: PublicationUpdate[] = [];
  let replayingStartup = true;
  const commitPublication = (updater: PublicationUpdate, fact: string): void => {
    void params.session.updateMetadata(updater).catch(() => {
      logger.infoFile('[RuntimePublication] Owner metadata publication unavailable', { fact });
    });
  };
  const publishMetadata = (updater: PublicationUpdate, fact: string): void => {
    if (replayingStartup) startupUpdates.push(updater);
    else commitPublication(updater, fact);
  };
  const publishCapabilitySelection = (): void => {
    if (!capabilitySelection || params.publishOwnerMetadata === false || disposed) return;
    const facts = SessionCapabilityAgentFactsV1Schema.parse(capabilitySelection);
    publishMetadata(metadata => {
      const capabilities = metadata.agentRuntimeCapabilitiesV1;
      return { ...metadata, agentRuntimeCapabilitiesV1: { ...(capabilities ?? {}), capabilitySelection: facts } };
    }, 'capabilitySelection');
  };
  publishCapabilitySelection();

  const publishProviderSessionId = (
    rawProviderSessionId: unknown,
    rawNativeSessionLogPath?: unknown,
  ): void => {
    if (params.daemonOwnsProviderSessionId) return;
    // An Agent with no catalog-declared flat `<vendor>SessionId` slot — every
    // external, manifest-contributed Agent — still publishes its native id
    // through the documented `provider-session-id` channel. Dropping the write
    // for want of a bundled key is what made an external Agent's Session
    // unresumable; the session-state binding owns where the id lands.
    const metadataKey = typeof params.providerSessionMetadataKey === 'string'
      && params.providerSessionMetadataKey.trim().length > 0
      ? params.providerSessionMetadataKey.trim()
      : null;
    // The Agent minted this id; Happier stores it and hands it straight back.
    // Presence is the only judgement made here -- the bytes are identity.
    const providerSessionId = readNonBlankOpaqueIdentifier(rawProviderSessionId);
    if (providerSessionId === null) {
      return;
    }
    const nativeSessionLogPath = (typeof rawNativeSessionLogPath === 'string' && rawNativeSessionLogPath.trim()) || null;
    const previousNativeIdentity = lastPublishedNativeIdentity;
    const observedSource = params.publishOwnerMetadata === false ? undefined
      : params.runtime.describeExternalTranscriptSource?.({ providerSessionId, nativeSessionLogPath });
    const retractsSource = params.publishOwnerMetadata !== false && nativeSessionLogPath === null
      && previousNativeIdentity?.providerSessionId === providerSessionId
      && (previousNativeIdentity.nativeExternalTranscriptSource === null
        || (previousNativeIdentity.nativeSessionLogPath !== null && previousNativeIdentity.nativeExternalTranscriptSource !== undefined));
    const nativeExternalTranscriptSource = observedSource === undefined && retractsSource ? null : observedSource;
    const nativeIdentityKey = { providerSessionId, nativeSessionLogPath, nativeExternalTranscriptSource };
    if (isDeepStrictEqual(lastPublishedNativeIdentity, nativeIdentityKey)) return;
    lastPublishedNativeIdentity = nativeIdentityKey;
    const result = params.sessionState.writeHappierField({
      sessionId: params.session.sessionId,
      fieldId: 'identity.providerSessionId',
      value: {
        metadataKey,
        value: providerSessionId,
        nativeSessionLogPath,
        ...(nativeExternalTranscriptSource === undefined ? {} : { nativeExternalTranscriptSource }),
      },
      reason: 'reconciliation',
      metadataReason: 'runtime-provider-session-id',
      mirrorToProvider: false,
    });
    nativeIdentityPublication = { providerSessionId, result };
    resolveInitialProviderIdentity?.(providerSessionId);
    resolveInitialProviderIdentity = undefined;
    void result.then((result) => {
      if (!result.ok && lastPublishedNativeIdentity === nativeIdentityKey) {
        lastPublishedNativeIdentity = previousNativeIdentity;
      }
    }).catch(() => {
      if (lastPublishedNativeIdentity === nativeIdentityKey) {
        lastPublishedNativeIdentity = previousNativeIdentity;
      }
    });
  };

  // The Session lifecycle feeds this observer from its canonical event watch.
  const observeRuntimeEvent: RuntimeTurnMessageHandler = (message) => {
    if (disposed) return;
    if (message.kind === 'runtime-ended') {
      runtimeEnded = true;
      openingPublicationLifetime?.abort(createNativeSessionIdentityPublicationError('Agent ended before native Session identity publication completed'));
    }
    if (message.kind === 'provider-session-id') {
      publishProviderSessionId(
        message.providerSessionId,
        'nativeSessionLogPath' in message ? message.nativeSessionLogPath : null,
      );
    }
  };

  const unsubscribeIdentityPublication = params.runtime.subscribeRuntimeIdentityPublication?.(
    (publication) => {
      if (publication.fact === 'runtimeDescriptor') {
        const nextDescriptor = publication.value;
        if (isDeepStrictEqual(params.admittedOpeningDescriptor, nextDescriptor)) return;
        if (isDeepStrictEqual(lastPublishedDescriptor, nextDescriptor)) {
          return;
        }
        const previousDescriptor = lastPublishedDescriptor;
        lastPublishedDescriptor = nextDescriptor;
        if (params.resolveCapabilitySelectionForDescriptor) {
          void params.resolveCapabilitySelectionForDescriptor(nextDescriptor).then(facts => {
            if (disposed || !isDeepStrictEqual(lastPublishedDescriptor, nextDescriptor)) return;
            capabilitySelection = SessionCapabilityAgentFactsV1Schema.parse(facts);
            publishCapabilitySelection();
          }).catch(() => {
            if (disposed || !isDeepStrictEqual(lastPublishedDescriptor, nextDescriptor) || !capabilitySelection) return;
            capabilitySelection = { ...capabilitySelection, vendorResume: 'unsupported' };
            publishCapabilitySelection();
          });
        }
        void params.sessionState.writeHappierField({
          sessionId: params.session.sessionId,
          fieldId: 'identity.runtimeDescriptor',
          value: nextDescriptor,
          reason: 'reconciliation',
          metadataReason: 'runtime-identity-publication',
        }).then((result) => {
          if (!result.ok && isDeepStrictEqual(lastPublishedDescriptor, nextDescriptor)) {
            lastPublishedDescriptor = previousDescriptor;
          }
        }).catch(() => {
          if (isDeepStrictEqual(lastPublishedDescriptor, nextDescriptor)) {
            lastPublishedDescriptor = previousDescriptor;
          }
        });
        return;
      }

      if (publication.fact === 'runtimeCapabilities') {
        if (params.publishOwnerMetadata === false) return;
        const nativeCapabilities = publication.value;
        const nextCapabilities = capabilitySelection ? {
          ...(nativeCapabilities !== null && typeof nativeCapabilities === 'object' && !Array.isArray(nativeCapabilities) ? nativeCapabilities : {}),
          capabilitySelection,
        } : nativeCapabilities ?? null;
        if (isDeepStrictEqual(lastPublishedCapabilities, nextCapabilities)) {
          return;
        }
        lastPublishedCapabilities = nextCapabilities;
        publishMetadata(metadata => updateRuntimePublicationMetadata(
          metadata, 'agentRuntimeCapabilitiesV1', nextCapabilities,
        ), 'runtimeCapabilities');
        return;
      }

      const nextFacets = publication.value;
      if (params.publishOwnerMetadata === false) return;
      if (isDeepStrictEqual(lastPublishedFacets, nextFacets)) {
        return;
      }
      lastPublishedFacets = nextFacets;
      publishMetadata(metadata => updateRuntimePublicationMetadata(
        metadata, 'agentRuntimeFacetsV1', nextFacets,
      ), 'runtimeFacets');
    },
  );

  try {
    publishProviderSessionId(params.runtime.readSessionIdentity().sessionId);
  } catch {
    // A later runtime event can still publish identity after cold-read failure.
  }

  // The host hub replays its current capability and facet snapshots synchronously
  // on subscription. Commit those facts together before allowing live updates.
  replayingStartup = false;
  if (startupUpdates.length > 0) {
    commitPublication(metadata => startupUpdates.reduce((next, update) => update(next), metadata), 'startup');
  }

  const unsubscribe = () => {
    disposed = true;
    openingPublicationLifetime?.abort(createNativeSessionIdentityPublicationError('Native Session identity publisher retired'));
    unsubscribeIdentityPublication?.();
  };
  return Object.assign(unsubscribe, {
    observeRuntimeEvent,
    async waitForProviderSessionIdPublication(providerSessionId: string | null, signal: AbortSignal): Promise<void> {
      signal.throwIfAborted();
      const unavailable = () => createNativeSessionIdentityPublicationError('Native Session identity publication is unavailable');
      if (disposed || params.daemonOwnsProviderSessionId) throw unavailable();
      if (providerSessionId === null) {
        if (runtimeEnded) throw unavailable();
        openingPublicationLifetime ??= new AbortController();
        signal = AbortSignal.any([signal, openingPublicationLifetime.signal]);
      }
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      try {
        // Opening events may have been buffered before the lifecycle attached
        // its watch. Use the same event that starts the durable write.
        const publishedId = providerSessionId ?? nativeIdentityPublication?.providerSessionId
          ?? await Promise.race([initialProviderIdentity ??= new Promise<string>(resolve => {
            resolveInitialProviderIdentity = resolve;
          }), aborted]);
        signal.throwIfAborted();
        while (true) {
          const publication = nativeIdentityPublication;
          if (disposed || publication?.providerSessionId !== publishedId) throw unavailable();
          const result = await Promise.race([publication.result, aborted]);
          signal.throwIfAborted();
          if (disposed || nativeIdentityPublication?.providerSessionId !== publishedId) throw unavailable();
          // Learning the transcript path upgrades this same native identity.
          // Its current write, rather than the earlier path-less write, owns admission.
          if (nativeIdentityPublication !== publication) continue;
          if (!result.ok) throw Object.assign(unavailable(), { cause: result });
          return;
        }
      } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
      }
    },
  });
}
