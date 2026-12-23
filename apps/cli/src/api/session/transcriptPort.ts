import type { ACPProvider } from './sessionMessageTypes';
import type { SendAgentSessionMediaCommittedRequest } from './client/transcript/sessionMediaBridge';
import type { TranscriptSessionPort as StreamTranscriptSessionPort } from '@happier-dev/agent-session-host/transcriptPort';

export {
  assertCommittedTranscriptAdmission,
  CommittedTranscriptAdmissionExpiredError,
  resolveCommittedAcpTranscriptTimestamps,
  resolveCommittedUserTranscriptTimestamps,
  type CommittedTranscriptAdmission,
  type CommittedTranscriptAppend,
  type CommittedTranscriptDeliveryOptions,
  type CommittedTranscriptMessageOptions,
  type CommittedTranscriptOriginal,
  type CommittedTranscriptUserMessageOptions,
} from '@happier-dev/agent-session-host/transcriptPort';

export type TranscriptSessionPort = StreamTranscriptSessionPort & Readonly<{
  sendAgentSessionMediaCommitted?: (
    provider: ACPProvider,
    request: SendAgentSessionMediaCommittedRequest,
  ) => Promise<void>;
}>;
