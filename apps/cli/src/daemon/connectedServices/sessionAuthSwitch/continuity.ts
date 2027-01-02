import type { AccountSettings, ConnectedAccountServiceKey, ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1, RuntimeDescriptorV1 } from '@happier-dev/protocol';
import { resolveConnectedServicesProviderStateSharingPolicyV1 } from '@happier-dev/protocol/account/settings/connected-services';
import { verifyResumeReachabilityByAgent } from '@/daemon/connectedServices/verifyResumeReachabilityByAgent';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';
import type { SwitchSessionConnectedServiceAuthInput } from '@/daemon/connectedServices/sessionAuthSwitch/switchSessionConnectedServiceAuth';
import { getConnectedServiceStateSharingDescriptor, resolveConnectedServiceSwitchContinuity } from '@/daemon/connectedServices/catalogHooks';
import type { CatalogAgentId, ConnectedServiceSwitchEffectiveBinding } from '@/agent/catalog/types';
import type { TrackedSession } from "@/daemon/types";
import { resolveExclusiveSessionAccountSwitchContinuity } from './resolveExclusiveSessionAccountSwitchContinuity';
import { resolveSharedStateRequiredSwitchContinuity } from "@/daemon/connectedServices/sessionAuthSwitch/sharedStateContinuity";
import { resolveUnsupportedSwitchContinuityErrorCode } from "@/daemon/connectedServices/sessionAuthSwitch/resolveUnsupportedSwitchContinuityErrorCode";
import { readConnectedServiceBindingsOrEmpty } from "@/daemon/connectedServices/sessionAuthSwitch/credentialApplicationState";
import { readConnectedServiceMaterializationIdentityFromEnvironment, readConnectedServiceMaterializationIdentityFromSpawnOptions } from "@/daemon/connectedServices/materialization/identity";

export function resolveConnectedServiceMaterializationIdentityFromTrackedSession(
  tracked: TrackedSession | null | undefined,
): ConnectedServiceMaterializationIdentityV1 | null {
  return (
    readConnectedServiceMaterializationIdentityFromSpawnOptions(
      tracked?.spawnOptions ?? null,
    ) ??
    readConnectedServiceMaterializationIdentityFromEnvironment(
      tracked?.spawnOptions?.environmentVariables ?? null,
    )
  );
}

export async function resolveSessionConnectedServiceSwitchContinuity(
  input: Readonly<{
    sessionId: string;
    agentId: CatalogAgentId;
    serviceId: ConnectedAccountServiceKey;
    previousBinding: Parameters<SwitchSessionConnectedServiceAuthInput['resolveContinuity']>[0]['previous'];
    nextBinding: ConnectedServiceSwitchEffectiveBinding;
    replacesExclusiveAccount?: true;
    tracked?: TrackedSession | null;
    connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
    vendorResumeId?: string | null;
    fromBindingsRaw: unknown;
    toBindings: ConnectedServiceBindingsV2;
    accountSettings: AccountSettings | null;
    processEnv?: NodeJS.ProcessEnv;
    allowNativeAccountCredentials?: boolean;
    runtimeAuthSelection?: unknown;
    targetMaterializedRoot?: string | null;
    targetMaterializedEnv?: Readonly<Record<string, string>> | null;
    cwd?: string | null;
    runtimeDescriptorV1?: RuntimeDescriptorV1 | null;
    candidatePersistedSessionFile?: string | null;
    failedFirstLaunch?: 'retry_original_transition';
  }>,
): Promise<Awaited<ReturnType<typeof resolveSharedStateRequiredSwitchContinuity>>> {
  const connectedServiceMaterializationIdentityV1 =
    input.connectedServiceMaterializationIdentityV1 ??
    resolveConnectedServiceMaterializationIdentityFromTrackedSession(
      input.tracked ?? null,
    );
  const vendorResumeId = readNonBlankOpaqueIdentifier(
    input.vendorResumeId ?? input.tracked?.vendorResumeId,
  );
  const continuity = await resolveConnectedServiceSwitchContinuity(
    input.agentId,
    {
      sessionId: input.sessionId,
      agentId: input.agentId,
      serviceId: input.serviceId,
      previousBinding: input.previousBinding,
      nextBinding: input.nextBinding,
      fromBindings: readConnectedServiceBindingsOrEmpty(input.fromBindingsRaw),
      toBindings: input.toBindings,
      connectedServiceMaterializationIdentityV1,
      ...(vendorResumeId ? { vendorResumeId } : {}),
      ...(input.targetMaterializedRoot
        ? { targetMaterializedRoot: input.targetMaterializedRoot }
        : {}),
      ...(input.targetMaterializedEnv
        ? { targetMaterializedEnv: input.targetMaterializedEnv }
        : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.candidatePersistedSessionFile
        ? { candidatePersistedSessionFile: input.candidatePersistedSessionFile }
        : {}),
      ...(input.runtimeAuthSelection === undefined
        ? {}
        : { runtimeAuthSelection: input.runtimeAuthSelection }),
    },
  );
  if (input.replacesExclusiveAccount && continuity.mode !== 'unsupported') {
    return await resolveExclusiveSessionAccountSwitchContinuity({
      ...input,
      vendorResumeId: vendorResumeId ?? null,
      materializationIdentity: connectedServiceMaterializationIdentityV1 ?? null,
      declaredMode: continuity.mode,
    });
  }
  if (continuity.mode === 'hot_apply') {
    return { mode: 'hot_apply' as const };
  }
  const selection = input.runtimeAuthSelection;
  const unchangedNativeHome = selection && typeof selection === 'object' && 'unchangedNativeHome' in selection
    && typeof selection.unchangedNativeHome === 'string' ? selection.unchangedNativeHome : null;
  const brokeredToNative = input.allowNativeAccountCredentials === true
    && input.previousBinding?.source === 'team_resource'
    && input.previousBinding.deliveryMode === 'brokered' && input.nextBinding.source === 'native';
  let nativeResumeRoot = unchangedNativeHome;
  if (brokeredToNative) {
    // The broker supplied request auth and left the Agent's native home in place.
    const nativeHome = (await getConnectedServiceStateSharingDescriptor(input.agentId))?.nativeHome;
    if (nativeHome) {
      const { environmentKey, fallbackEnvironmentKeys, defaultRelativePath } = nativeHome;
      try {
        nativeResumeRoot = resolveConfiguredNativeHomePath({ environmentKey, fallbackEnvironmentKeys, defaultRelativePath }, {
          ...(input.processEnv ?? process.env),
          ...input.tracked?.spawnOptions?.environmentVariables,
        });
      } catch {
        nativeResumeRoot = null;
      }
    }
  }
  if ((nativeResumeRoot || brokeredToNative)
    && (continuity.mode === 'restart_same_home' || continuity.mode === 'restart_shared_state_required')) {
    if (!vendorResumeId && (continuity.mode === 'restart_same_home' || input.failedFirstLaunch === 'retry_original_transition')
      && !input.candidatePersistedSessionFile) {
      return { mode: 'restart_rematerialize' };
    }
    const reachability = nativeResumeRoot
      ? await verifyResumeReachabilityByAgent({
          agentId: input.agentId,
          input: {
            targetMaterializedRoot: nativeResumeRoot,
            vendorResumeId,
            runtimeDescriptorV1: input.runtimeDescriptorV1 ?? undefined,
            candidatePersistedSessionFile: input.candidatePersistedSessionFile,
          },
        })
      : { ok: false as const, reason: 'resume_reachability_inputs_missing', proof: undefined };
    if (reachability.ok) return { mode: 'restart_rematerialize' };
    const { stateMode } = resolveConnectedServicesProviderStateSharingPolicyV1(
      input.accountSettings?.connectedServicesProviderStateSharingSettingsV1, input.agentId,
    );
    const reason = reachability.proof === 'conversation_gone' ? 'AGENT_RESUME_PROVIDER_STATE_MISSING' : reachability.reason;
    return {
      mode: 'unsupported',
      errorCode: 'provider_session_state_unavailable_for_resume',
      warnings: [reason],
      diagnostics: {
        materializationIdentityId: connectedServiceMaterializationIdentityV1?.id ?? null,
        targetMaterializedRoot: nativeResumeRoot,
        vendorResumeId,
        cwd: input.cwd ?? null,
        candidatePersistedSessionFile: input.candidatePersistedSessionFile ?? null,
        requestedStateMode: stateMode,
        effectiveStateMode: stateMode,
        reachabilityMissReason: reason,
      },
    };
  }
  if (continuity.mode === 'restart_same_home') {
    return { mode: 'restart_rematerialize' as const };
  }
  if (continuity.mode === 'restart_shared_state_required') {
    return await resolveSharedStateRequiredSwitchContinuity({
      failedFirstLaunch: input.tracked ? undefined : input.failedFirstLaunch,
      agentId: input.agentId,
      accountSettings: input.accountSettings,
      warnings: continuity.reason ? [continuity.reason] : [],
      serviceId: input.serviceId,
      targetMaterializedRoot: input.targetMaterializedRoot ?? null,
      targetMaterializedEnv: input.targetMaterializedEnv ?? null,
      materializationIdentity:
        connectedServiceMaterializationIdentityV1 ?? null,
      vendorResumeId: vendorResumeId || null,
      cwd: input.cwd ?? null,
      runtimeDescriptorV1: input.runtimeDescriptorV1 ?? null,
      candidatePersistedSessionFile:
        input.candidatePersistedSessionFile ?? null,
    });
  }
  return {
    mode: 'unsupported' as const,
    errorCode: resolveUnsupportedSwitchContinuityErrorCode(continuity.reason),
    warnings: continuity.reason ? [continuity.reason] : [],
    ...(continuity.diagnostics ? { diagnostics: continuity.diagnostics } : {}),
  };
}
