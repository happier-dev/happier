import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import { createEphemeralSendFailure, normalizeEphemeralSendOutcome } from '../client/transcript/ephemeralSendOutcome';
import {
  createStreamedTranscriptWriter as createWriter,
  type CreateStreamedTranscriptWriterInput,
} from '@happier-dev/agent-session-host/streamedTranscriptWriter';

export function createStreamedTranscriptWriter(input: CreateStreamedTranscriptWriterInput) {
  return createWriter(input, {
    createEphemeralSendFailure,
    normalizeEphemeralSendOutcome,
    serializeError: serializeAxiosErrorForLog,
    readEnvironment: (name) => sessionProcessEnvironment()[name],
    logger,
  });
}
