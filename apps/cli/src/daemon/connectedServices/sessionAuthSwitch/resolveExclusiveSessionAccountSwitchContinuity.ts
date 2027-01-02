import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';

import { readCurrentLaunchPurposeContributions } from '@/agent/catalog/snapshot';
import { getConnectedServiceStateSharingDescriptor } from '@/daemon/connectedServices/catalogHooks';
import { resolveConnectedServiceNativeHomePurposeSelection } from '@/daemon/connectedServices/materialize/resolveConnectedServiceNativeHomeTarget';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { verifyResumeReachabilityByAgent } from '@/daemon/connectedServices/verifyResumeReachabilityByAgent';

import type { resolveSessionConnectedServiceSwitchContinuity } from './continuity';
import { resolveSharedStateRequiredSwitchContinuity } from './sharedStateContinuity';

type SwitchInput = Parameters<typeof resolveSessionConnectedServiceSwitchContinuity>[0];

export async function resolveExclusiveSessionAccountSwitchContinuity(input: SwitchInput & Readonly<{
  vendorResumeId: string | null;
  materializationIdentity: Parameters<typeof resolveSharedStateRequiredSwitchContinuity>[0]['materializationIdentity'];
  declaredMode: 'hot_apply' | 'restart_same_home' | 'restart_shared_state_required';
}>): ReturnType<typeof resolveSharedStateRequiredSwitchContinuity> {
  const descriptor = await getConnectedServiceStateSharingDescriptor(input.agentId);
  const nativeHome = descriptor?.nativeHome;
  if (input.failedFirstLaunch === 'retry_original_transition' && !input.vendorResumeId && !input.candidatePersistedSessionFile) {
    return { mode: 'restart_rematerialize' };
  }

  if (nativeHome?.materializedDirectoryName && input.allowNativeAccountCredentials === true) {
    const contributions = readCurrentLaunchPurposeContributions(input.agentId);
    const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId: input.agentId,
      bindings: input.toBindings,
      contributions,
      catalogEntry: contributions.catalogEntriesById[input.agentId],
      purposeDemand: 'agent',
    });
    if (snapshot && resolveConnectedServiceNativeHomePurposeSelection({ nativeHome, snapshot }).purposes.length === 0) {
      // The target credential is delivered without a connected home. Prove the
      // thread can be opened in the computer home where the replacement will run.
      let nativeRoot: string;
      try {
        nativeRoot = resolveConfiguredNativeHomePath(nativeHome, {
          ...(input.processEnv ?? process.env),
          ...input.tracked?.spawnOptions?.environmentVariables,
        });
      } catch {
        return { mode: 'unsupported', errorCode: 'provider_session_state_unavailable_for_resume' };
      }
      const reachability = await verifyResumeReachabilityByAgent({
        agentId: input.agentId,
        input: {
          targetMaterializedRoot: nativeRoot,
          vendorResumeId: input.vendorResumeId,
          candidatePersistedSessionFile: input.candidatePersistedSessionFile,
        },
      });
      return reachability.ok ? { mode: 'restart_rematerialize' } : {
        mode: 'unsupported', errorCode: 'provider_session_state_unavailable_for_resume',
        warnings: [reachability.reason],
      };
    }
  }

  if (nativeHome?.materializedDirectoryName || input.declaredMode === 'restart_shared_state_required') {
    return await resolveSharedStateRequiredSwitchContinuity(input);
  }
  return { mode: 'restart_rematerialize' };
}
