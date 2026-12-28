import * as React from 'react';
import { isExternalSessionTakeoverRequiredV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionNativeImportTarget } from '@/agents/backendCatalog/currentAgentCapabilities';
import type { NativeImportMissingCliPresentation } from '@/components/sessions/external/progress/externalSessionOperationActionErrorPresentation';
import type { ExternalSessionTakeoverSourceIdentity } from '@/components/sessions/external/takeover/showExternalSessionTakeoverDialog';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

import { useExternalSessionAgentCapabilities } from '@/components/sessions/model/useExternalSessionAgentCapabilities';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ExternalSessionOperationShellPresentation } from '@/components/sessions/external/progress/externalSessionOperationShellPresentation';
import type { resolveExternalSessionIdentityPresentation } from '@/components/sessions/presentation/externalSessionIdentityPresentation';
import type { resolveExternalSessionRuntimePresentation } from '@/components/sessions/presentation/externalSessionRuntimePresentation';
import { useExternalSessionContinueInNewSession } from '@/components/sessions/model/useExternalSessionContinueInNewSession';
import { useExternalSessionMaterialize } from '@/components/sessions/model/useExternalSessionMaterialize';
import { useSessionReplayForkLauncher } from '@/components/sessions/model/useSessionReplayForkLauncher';
import type { useExternalSessionRuntime } from '@/components/sessions/model/useExternalSessionRuntime';
import type { useExternalSessionTakeover } from '@/components/sessions/model/useExternalSessionTakeover';
import type { readExternalSessionOperationPresentationFromMetadata } from '@/components/sessions/transcript/items/externalSessionOperationMetadata';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSetting } from '@/sync/domains/state/storage';

import {
  resolveSessionViewExternalControlFooter,
  type SessionViewExternalControlFooter,
} from './resolveSessionViewExternalControlFooter';

type ReplayForkLauncherParams = Parameters<
  typeof useSessionReplayForkLauncher
>[0];

/**
 * The external Session's control row: its import, Continue in a new session and takeover owners composed into the
 * one footer state. The composer controller reads it before deciding the Session's notice, so the row and the
 * not-resumable notice never say two different things about the way forward.
 */
export function useSessionViewExternalControlFooter(
  params: Readonly<{
    sessionId: string;
    readContinuationDraftText: () => string;
    session: Session;
    hasWriteAccess: boolean;
    externalSessionRuntime: ReturnType<typeof useExternalSessionRuntime>;
    externalSessionRuntimePresentation: ReturnType<
      typeof resolveExternalSessionRuntimePresentation
    > | null;
    externalSessionIdentityPresentation: ReturnType<
      typeof resolveExternalSessionIdentityPresentation
    >;
    /** The transcript lives only on the source machine and must be imported first. */
    materializeNeeded: boolean;
    /** The imported transcript snapshot is published. */
    importPublished: boolean;
    externalSessionOperationPresentation: ReturnType<
      typeof readExternalSessionOperationPresentationFromMetadata
    >;
    externalSessionOperationShell: ExternalSessionOperationShellPresentation;
    externalSessionTakeover: Pick<
      ReturnType<typeof useExternalSessionTakeover>,
      | 'takeoverInFlight'
      | 'takeoverPreflightInFlight'
      | 'requestTakeoverPreflight'
    >;
    takeoverSourceIdentity?: ExternalSessionTakeoverSourceIdentity;
    isHiddenSystemSessionSession: boolean;
    sessionRouteServerId: string | null | undefined;
    machineId: string | null | undefined;
    sessionAccountLifetime: Parameters<
      typeof useExternalSessionAgentCapabilities
    >[0]['accountLifetime'];
    executionRunsEnabled: boolean;
    router: ReplayForkLauncherParams['router'];
  }>,
): SessionViewExternalControlFooter | null {
  const {
    sessionId,
    session,
    hasWriteAccess,
    externalSessionRuntime,
    externalSessionRuntimePresentation,
    externalSessionIdentityPresentation,
    materializeNeeded,
    externalSessionOperationShell,
    externalSessionTakeover,
    isHiddenSystemSessionSession,
    sessionRouteServerId,
  } = params;
  const externalSessionMaterialize = useExternalSessionMaterialize({
    sessionId,
    hasWriteAccess,
    externalSessionRuntime,
  });
  const requestNativeImport = useEventCallback(async (target: ExternalSessionNativeImportTarget) => {
    const receipt: { refusal?: NativeImportMissingCliPresentation; convertedSessionId?: string } = {};
    await externalSessionMaterialize.requestMaterialize({
      targetAgent: target.agent,
      targetAgentLabel: target.title,
      sourceMachineLabel: params.takeoverSourceIdentity?.machineLabel ?? undefined,
      onAgentCliMissing: refusal => { receipt.refusal = refusal; },
      onConverted: convertedSessionId => { receipt.convertedSessionId = convertedSessionId; },
    });
    return receipt.convertedSessionId ? { sessionId: receipt.convertedSessionId } : receipt.refusal ?? null;
  });
  const openNativeImport = useEventCallback((convertedSessionId: string) => {
    params.router.push(buildScopedSessionRouteHref({
      sessionId: convertedSessionId, serverId: externalSessionRuntime.sessionServerId ?? sessionRouteServerId ?? null,
    }) as never);
  });
  const requestExternalSessionMaterialize = useEventCallback(() =>
    externalSessionMaterialize.requestMaterialize(),
  );
  // The sheet lists Import only when the session offers the existing Import into Happier.
  const requestExternalSessionTakeoverPreflight = useEventCallback(() =>
    externalSessionTakeover.requestTakeoverPreflight(importOnlyOffered
      ? {
        importOnly: requestExternalSessionMaterialize,
        ...(nativeImportTargets.length ? { nativeImport: { targets: nativeImportTargets, execute: requestNativeImport, openSession: openNativeImport } } : {}),
      } : undefined),
  );
  const requestExternalSessionImport = useEventCallback(async () => {
    if (nativeImportTargets.length === 0) return await requestExternalSessionMaterialize();
    await externalSessionTakeover.requestTakeoverPreflight({
      importOnly: requestExternalSessionMaterialize,
      initialChoice: 'import',
      nativeImport: { targets: nativeImportTargets, execute: requestNativeImport, openSession: openNativeImport },
    });
    return null;
  });
  const openExternalSessionReplayFork = useSessionReplayForkLauncher({
    sessionId,
    session,
    serverId:
      externalSessionRuntime.sessionServerId ?? sessionRouteServerId ?? null,
    machineId: params.machineId ?? null,
    enabled: externalSessionRuntime.externalSessionLink !== null,
    executionRunsEnabled: params.executionRunsEnabled,
    readDraftText: params.readContinuationDraftText,
    draftAccountLifetime: params.sessionAccountLifetime,
    router: params.router,
  });
  const sessionReplayEnabled = useSetting('sessionReplayEnabled') === true;
  const externalSessionContinueInNewSession =
    useExternalSessionContinueInNewSession({
      sessionId,
      replayEnabled: sessionReplayEnabled,
      materializeNeeded,
      importPublished: params.importPublished,
      operation: params.externalSessionOperationPresentation,
      sourceIdentity: params.takeoverSourceIdentity,
      requestMaterialize: requestExternalSessionMaterialize,
      openReplayFork: openExternalSessionReplayFork,
    });
  const externalSessionLink = externalSessionRuntime.externalSessionLink;
  const externalServerId = externalSessionRuntime.sessionServerId ?? sessionRouteServerId;
  const [sourcePresence] = useMachinePresenceSummaries(
    externalServerId,
    externalSessionLink && materializeNeeded ? [externalSessionLink.machineId] : [],
    params.sessionAccountLifetime,
  );
  const { materializeAvailable, nativeImportTargets } = useExternalSessionAgentCapabilities({
    link: externalSessionLink,
    serverId: externalServerId,
    sourceMachineOnline: sourcePresence?.reachability === 'reachable',
    accountLifetime: params.sessionAccountLifetime,
  });
  const takeoverRequired = isExternalSessionTakeoverRequiredV1(readSessionOwnerMetadataView(session));
  const importOnlyOffered = materializeNeeded && materializeAvailable && hasWriteAccess;
  return React.useMemo(
    () =>
      resolveSessionViewExternalControlFooter({
        takeoverRequired,
        externalSessionOperationRunning: externalSessionOperationShell.running,
        externalSessionOperationBlocksNewOperation:
          externalSessionOperationShell.blocksNewOperation,
        externalSessionLink: externalSessionRuntime.externalSessionLink
          ? { machineId: externalSessionRuntime.externalSessionLink.machineId }
          : null,
        externalSessionRuntimePresentation: externalSessionRuntimePresentation
          ? {
              externalAgent: {
                state: externalSessionRuntimePresentation.externalAgent.state,
                labelKey:
                  externalSessionRuntimePresentation.externalAgent.labelKey,
              },
            }
          : null,
        externalSessionIdentity: {
          agentLabel: externalSessionIdentityPresentation.agentLabel,
          machineLabel: externalSessionIdentityPresentation.machineLabel,
        },
        materializeNeeded,
        materializeAvailable,
        hasWriteAccess,
        externalSessionRuntime: {
          status: externalSessionRuntime.status
            ? {
                machineOnline: externalSessionRuntime.status.machineOnline,
                // The computer is asked once, when the page opens. Whether our own Agent runs, the Session itself says, live.
                runnerActive: takeoverRequired ? externalSessionRuntime.status.runnerActive : session.active === true,
                activity: externalSessionRuntime.status.activity,
                canTakeOverDirect:
                  externalSessionRuntime.status.canTakeOverDirect,
                canTakeOverPersist:
                  externalSessionRuntime.status.canTakeOverPersist,
                trustedPid: externalSessionRuntime.status.trustedPid,
              }
            : null,
        },
        externalSessionTakeover: {
          takeoverInFlight: externalSessionTakeover.takeoverInFlight,
          takeoverPreflightInFlight:
            externalSessionTakeover.takeoverPreflightInFlight,
          requestTakeoverPreflight: requestExternalSessionTakeoverPreflight,
        },
        externalSessionMaterialize: {
          materializeInFlight: externalSessionMaterialize.materializeInFlight,
          requestMaterialize: requestExternalSessionImport,
        },
        externalSessionContinueInNewSession: {
          available: externalSessionContinueInNewSession.available,
          inFlight: externalSessionContinueInNewSession.inFlight,
          requestContinue: externalSessionContinueInNewSession.requestContinue,
        },
        isHiddenSystemSessionSession,
      }),
    [
      externalSessionIdentityPresentation.agentLabel,
      externalSessionIdentityPresentation.machineLabel,
      externalSessionMaterialize.materializeInFlight,
      materializeAvailable,
      materializeNeeded,
      externalSessionContinueInNewSession.available,
      externalSessionContinueInNewSession.inFlight,
      externalSessionContinueInNewSession.requestContinue,
      externalSessionOperationShell.blocksNewOperation,
      externalSessionOperationShell.running,
      externalSessionRuntime.externalSessionLink?.machineId,
      externalSessionRuntime.status?.activity,
      externalSessionRuntime.status?.canTakeOverDirect,
      externalSessionRuntime.status?.canTakeOverPersist,
      externalSessionRuntime.status?.machineOnline,
      externalSessionRuntime.status?.runnerActive,
      externalSessionRuntime.status?.trustedPid,
      externalSessionRuntimePresentation?.externalAgent.labelKey,
      externalSessionRuntimePresentation?.externalAgent.state,
      externalSessionTakeover.takeoverInFlight,
      externalSessionTakeover.takeoverPreflightInFlight,
      hasWriteAccess,
      isHiddenSystemSessionSession,
      requestExternalSessionImport,
      requestExternalSessionTakeoverPreflight,
      session.active,
      takeoverRequired,
    ],
  );
}
