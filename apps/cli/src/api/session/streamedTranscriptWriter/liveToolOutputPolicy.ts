import { createLiveToolOutputPolicy, type LiveToolOutputPolicy } from '@happier-dev/agent-session-host/liveToolOutput';

import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { redactLiveTranscriptOutput } from '../client/transport/transcriptSecretRedaction';

/** Running tools show their output in the rhythm and with the masking of this process's live transcript. */
export function readLiveToolOutputPolicy(): LiveToolOutputPolicy {
  return createLiveToolOutputPolicy(name => sessionProcessEnvironment()[name], redactLiveTranscriptOutput);
}
