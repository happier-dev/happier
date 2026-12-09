import type { RequestError } from '@agentclientprotocol/sdk/unstable';
import {
  projectProviderSessionFailureCause,
  readProviderErrorDiagnosticFacts,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** ACP can carry the upstream HTTP error in data or in a serialized message. */
export function projectAcpPromptFailureCause(error: RequestError) {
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
