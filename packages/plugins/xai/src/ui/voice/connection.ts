import { Platform } from 'react-native';
import {
  createOpenAiRealtimeWebSocketDriver,
  type OpenAiRealtimeWebSocketDriverInput,
} from '@happier-dev/plugin-sdk/voice/client';

export type XaiWebSocketDriverInput = Omit<
  OpenAiRealtimeWebSocketDriverInput,
  'endpoint' | 'platform' | 'diagnosticPrefix'
> & Readonly<{ endpoint?: string }>;

export function createXaiWebSocketDriver(input: XaiWebSocketDriverInput) {
  return createOpenAiRealtimeWebSocketDriver({
    ...input,
    endpoint: input.endpoint ?? 'wss://api.x.ai/v1/realtime',
    platform: Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web',
    diagnosticPrefix: 'xai',
  });
}
