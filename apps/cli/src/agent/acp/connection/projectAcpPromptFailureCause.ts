import type { RequestError } from '@agentclientprotocol/sdk/unstable';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
  projectProviderSessionFailureCause,
  readProviderErrorDiagnosticFacts,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** ACP can carry the upstream HTTP error in data or in a serialized message. */
export function projectAcpPromptFailureCause(error: RequestError) {
  if (readRecord(error.data).reason === 'model_not_found') {
    return { phase: 'turn', failureReason: 'model_selection_invalid',
      code: 'provider_model_not_found', providerErrorCode: 'model_not_found' } as const;
  }
  let facts = readProviderErrorDiagnosticFacts(error.data);
  if (!facts.code && error.message.trimStart().startsWith('{')) {
    try {
      facts = readProviderErrorDiagnosticFacts(JSON.parse(error.message));
    } catch (failure) {
      if (!(failure instanceof SyntaxError)) throw failure;
    }
  }
  if (!facts.code) return undefined;
  return projectProviderSessionFailureCause(error, 'turn', facts);
}
