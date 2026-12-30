import type {
  AgentConnectedAccountResumeReachabilityInputV1,
  AgentConnectedAccountResumeReachabilityResultV1,
} from '@happier-dev/plugin-sdk/agents/runtime';

import {
  codexRuntimeDescriptorDeclaresLegacyMcp,
  readCanonicalCodexAgentRuntimeDescriptorV1,
} from '../../../../../protocol/runtimeDescriptorV1.js';
import { resolveCodexBackendModeForRun } from '../../../../lifecycle/backendMode.js';
import {
  isCodexCandidatePersistedSessionFileForResume,
  readExactCodexVendorResumeId,
} from '../../home/sync/sessionFiles.js';

export async function verifyResumeReachableCodex(
  input: AgentConnectedAccountResumeReachabilityInputV1,
): Promise<AgentConnectedAccountResumeReachabilityResultV1> {
  const vendorResumeId = readExactCodexVendorResumeId(input.vendorResumeId);
  if (!vendorResumeId) {
    return { ok: false, reason: 'codex_session_file_not_found' };
  }

  let archived = false;
  const candidate = await input.sessionFiles.findDeclaredCandidate({
    includeNativeSessionId: false,
    matchesCandidate: ({ fileName, stateEntryPath }) => {
      if (stateEntryPath !== 'sessions' && stateEntryPath !== 'archived_sessions') return false;
      if (!isCodexCandidatePersistedSessionFileForResume({ candidatePath: fileName, vendorResumeId })) return false;
      archived = stateEntryPath === 'archived_sessions';
      return true;
    },
  });
  if (!candidate.found) return { ok: false, reason: 'codex_session_file_not_found', proof: 'conversation_gone' };
  if (archived) {
    const descriptor = readCanonicalCodexAgentRuntimeDescriptorV1(input.runtimeDescriptorV1);
    if (codexRuntimeDescriptorDeclaresLegacyMcp(input.runtimeDescriptorV1)
        || resolveCodexBackendModeForRun({ backendMode: descriptor?.backendMode }) !== 'appServer'
        || descriptor?.appServerTransport === 'cloud') {
      return { ok: false, reason: 'continuity_unsupported' };
    }
  }
  return { ok: true };
}
