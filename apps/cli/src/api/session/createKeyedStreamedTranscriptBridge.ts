import {
  createKeyedStreamedTranscriptBridge as createBridge,
  type KeyedStreamArgs,
  type KeyedStreamedTranscriptBridgeParams,
} from '@happier-dev/agent-session-host/streamedTranscriptWriter';

import { createStreamedTranscriptWriter } from './streamedTranscriptWriter';

export function createKeyedStreamedTranscriptBridge<TArgs extends KeyedStreamArgs>(
  params: KeyedStreamedTranscriptBridgeParams<TArgs>,
): ReturnType<typeof createBridge<TArgs>> {
  return createBridge(params, createStreamedTranscriptWriter);
}
