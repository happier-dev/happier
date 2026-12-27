import type { LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';

export type LiveActivityRemoteUpdateOptions = Readonly<{
  encryptedContentOnly?: boolean;
  allowBackgroundWakeFallback?: boolean;
}>;

export type LiveActivityRemoteUpdateSender = Readonly<{
  serverId: string;
  sendLiveActivityRemoteUpdateAsync: (
    request: LiveActivityRemoteUpdateRequestV1,
    options?: LiveActivityRemoteUpdateOptions,
  ) => Promise<unknown>;
}>;

export async function sendLiveActivityRemoteUpdate(params: Readonly<{
  request: LiveActivityRemoteUpdateRequestV1;
  sender: LiveActivityRemoteUpdateSender;
}> & LiveActivityRemoteUpdateOptions): Promise<void> {
  const { request, sender, ...options } = params;
  await sender.sendLiveActivityRemoteUpdateAsync(request, options);
}
