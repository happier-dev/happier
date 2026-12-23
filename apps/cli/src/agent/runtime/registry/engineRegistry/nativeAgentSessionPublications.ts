import {
  createNativeAgentSessionPublications as createPublications,
  type NativeAgentSessionPublications,
} from '@happier-dev/agent-session-host/nativeAgentSessionPublications';

import type { AgentState, Metadata } from '@/api/types';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';

export type { NativeAgentSessionPublications } from '@happier-dev/agent-session-host/nativeAgentSessionPublications';

type PublicationSession = Readonly<{
  updateMetadataAsCurrentPublisher?(updater: (current: Metadata) => Metadata): Promise<void> | void;
  updateAgentState(updater: Parameters<typeof updateAgentStateBestEffort>[1]): Promise<void> | void;
}>;

export function createNativeAgentSessionPublications(params: Readonly<{
  agentId: string;
  session: PublicationSession | null;
  signal: AbortSignal;
  isCurrent(): boolean;
  supportsInFlightSteer: boolean;
}>): NativeAgentSessionPublications {
  const { agentId, session, ...scope } = params;
  return createPublications<Metadata, AgentState>({
    ...scope,
    session: session && {
      updateMetadataAsCurrentPublisher: session.updateMetadataAsCurrentPublisher?.bind(session),
      updateAgentStateBestEffort: (update, reason) => updateAgentStateBestEffort(session, update, `[${agentId}]`, reason),
    },
  });
}
