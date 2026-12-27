import type { LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';

export type LiveActivityRemoteUpdateOptions = Readonly<{
  encryptedContentOnly?: boolean;
  allowBackgroundWakeFallback?: boolean;
}>;

export type LiveActivityRemoteUpdateSettlement = true | Readonly<{ errorCode: string; retryable: boolean }>;

export type LiveActivityRemoteUpdateSender = Readonly<{
  serverId: string;
  sendLiveActivityRemoteUpdateAsync: (
    request: LiveActivityRemoteUpdateRequestV1,
    options?: LiveActivityRemoteUpdateOptions,
  ) => Promise<LiveActivityRemoteUpdateSettlement>;
}>;
