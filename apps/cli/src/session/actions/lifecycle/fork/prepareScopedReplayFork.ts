import { ACCOUNT_SETTING_ARTIFACTS } from '@happier-dev/protocol/account/settings/accountSettings';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isSessionReplayEnabled, type SessionForkRpcParams } from '@happier-dev/protocol/sessions/fork';
import { projectCopiedSessionStart } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { readSessionRollbackRangesV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';

import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import type { StoredCredentials } from '@/persistence';
import { resolveForkCutoffSeqInclusive } from '@/session/fork/resolveForkCutoffSeqInclusive';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { resolveSessionMachineWorkspacePath } from '@/session/machineControlLocality';
import type { ResolveSessionTransportContextResult } from '@/session/services/resolveSessionTransportContext';
import { openSessionForRead } from '@/session/transport/encryption/sessionEncryptionContext';

type ReplaySettings = Pick<typeof ACCOUNT_SETTING_ARTIFACTS.defaults, 'sessionReplayEnabled' | 'sessionReplayMaxSeedChars'>;

export async function prepareScopedReplayFork(params: Readonly<{
  source: Extract<ResolveSessionTransportContextResult, { mode: 'e2ee' }>;
  credentials: StoredCredentials;
  input: SessionForkRpcParams;
  executionTarget: SessionSpawnNewInputV2['executionTarget'];
  requestId: string;
  settings?: ReplaySettings;
  signal?: AbortSignal;
}>) {
  const { source, credentials, input, executionTarget, requestId, signal } = params;
  const settings = params.settings ?? ACCOUNT_SETTING_ARTIFACTS.defaults;
  const refuse = (errorCode: string, error = errorCode): ActionExecuteFailure => ({
    ok: false, errorCode, error, effectAttempted: false,
  });
  if (!isSessionReplayEnabled(settings.sessionReplayEnabled)) return refuse('action_disabled', 'disabled_by_settings');

  return await withCliReadRecoveryHistory({
    credentials, admittedCurrentness: source.accountEncryptionCurrentness, signal,
  }, async history => {
    const { ownerMetadata, crypto } = await openSessionForRead({
      credentials, rawSession: source.rawSession, accountEncryptionMode: source.accountEncryptionCurrentness.mode, history,
    });
    if (!ownerMetadata || !crypto || crypto.mode !== 'e2ee') return refuse('content_unavailable');
    const directory = resolveSessionMachineWorkspacePath({
      metadata: ownerMetadata, currentMachineId: executionTarget.machineId, candidatePath: ownerMetadata.path,
    });
    if (!directory) return refuse('invalid_parameters', 'Session metadata missing path');

    const { resolveSessionForkBackendTarget } = await import('@/session/fork/backendTarget');
    const backend = await resolveSessionForkBackendTarget({ credentials, parentMetadata: ownerMetadata });
    if (!backend.ok) return refuse('invalid_parameters', backend.errorMessage);
    if (!backend.agentTarget) return refuse('invalid_parameters', 'Session metadata missing Agent');
    const inherited = resolveForkInheritedOverridesFromMetadata(ownerMetadata, backend.backendTargetV2, input.approvalProfileId, {
      acceptedTeamCredentialBinding: source.rawSession.acceptedTeamCredentialBinding, primaryTeamId: source.rawSession.primaryTeamId,
    });
    const cutoff = input.forkPoint.type === 'seq' ? await resolveForkCutoffSeqInclusive({
      credentials, parentSessionId: source.sessionId, parentCrypto: crypto,
      targetSeqInclusive: input.forkPoint.upToSeqInclusive,
    }) : { firstPrompt: undefined, draftPrompt: undefined,
      cutoffSeqInclusive: Number.isFinite(source.rawSession.seq) ? Math.max(0, Math.floor(source.rawSession.seq)) : 0 };
    const { firstPrompt, draftPrompt, cutoffSeqInclusive } = cutoff;
    const copiesSession = projectCopiedSessionStart({
      sessionId: source.sessionId, sourceMetadata: ownerMetadata, upToSeqInclusive: cutoffSeqInclusive, requestId, createdAtMs: Date.now(),
      maxSeedChars: input.replayMaxSeedChars ?? settings.sessionReplayMaxSeedChars,
      sessionRollbackRangesV1: readSessionRollbackRangesV1FromMetadata(ownerMetadata) ?? undefined,
      forkV1: ownerMetadata.forkV1, draft: firstPrompt ?? draftPrompt,
      agentAccountSettings: inherited.spawn.agentAccountSettings,
      ...(firstPrompt ? { firstPrompt: true } : { firstPrompt: false, dataKey: crypto.ctx.encryptionKey }),
    });

    const { approvalProfileId, permissionMode, modelSelection, sessionConfigOptionOverrides,
      connectedServices, teamCredentialBindings, primaryTeamId } = inherited.spawn;
    // The waiting Plan stays with its Session; the copy starts in the Mode that Plan replaced.
    const agentModeId = inherited.metadata.sessionModeOverrideV1?.resumeModeId ?? inherited.spawn.agentModeId;
    const spawn: SessionSpawnNewInputV2 = {
      executionTarget,
      agentTarget: backend.agentTarget,
      directory: readSessionDirectoryKind(ownerMetadata) === 'managed' ? { kind: 'managed' } : { kind: 'path', path: directory },
      ...(inherited.metadata.summary?.text ? { title: inherited.metadata.summary.text } : {}),
      ...(inherited.nativeLaunchProfile ? { profileId: inherited.nativeLaunchProfile.profileId } : {}),
      ...(approvalProfileId !== undefined ? { approvalProfileId } : {}),
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(modelSelection === undefined ? {} : { modelSelection }),
      ...(agentModeId === undefined ? {} : { agentModeId }),
      ...(sessionConfigOptionOverrides ? {
        configuration: {
          model: { value: null, updatedAtMs: 0 },
          mode: { value: agentModeId ?? null, updatedAtMs: inherited.spawn.agentModeUpdatedAt ?? 0 },
          permissionIntent: { value: permissionMode ?? null, updatedAtMs: inherited.spawn.permissionModeUpdatedAt ?? 0 },
          options: Object.fromEntries(Object.entries(sessionConfigOptionOverrides.overrides)
            .map(([id, { value, updatedAt }]) => [id, { value, updatedAtMs: updatedAt }])),
        },
      } : {}),
      ...(connectedServices ? { connectedServices } : {}),
      ...(teamCredentialBindings ? { teamCredentialBindings } : {}),
      ...(primaryTeamId ? { primaryTeamId } : {}),
    };
    return { ok: true as const, spawn, copiesSession };
  });
}
