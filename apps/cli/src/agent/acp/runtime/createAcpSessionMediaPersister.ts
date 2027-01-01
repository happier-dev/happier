import { isAgentMediaCapabilitySupported, type AgentId } from '@happier-dev/agents';

import { readSessionTranscriptStorage } from '@/agent/runtime/readSessionTranscriptStorage';
import { createAgentSessionMediaPersister } from '@/session/sessionMedia/createAgentSessionMediaPersister';
import { createSessionMediaAccessPolicy } from '@/session/sessionMedia/createSessionMediaAccessPolicy';

export function createAcpSessionMediaPersister(params: Readonly<{
  agentId: AgentId;
  workingDirectory: string;
  sessionId: string;
  providerMediaRoots?: readonly (string | null | undefined)[];
}>): ReturnType<typeof createAgentSessionMediaPersister> | undefined {
  if (readSessionTranscriptStorage() === 'direct' || !isAgentMediaCapabilitySupported(params.agentId, 'emitsSessionMedia')) {
    return undefined;
  }

  return createAgentSessionMediaPersister({
    workingDirectory: params.workingDirectory,
    sessionId: params.sessionId,
    accessPolicy: createSessionMediaAccessPolicy(params),
  });
}
