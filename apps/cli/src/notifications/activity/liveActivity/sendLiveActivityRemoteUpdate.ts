import type { LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';

export type LiveActivityRemoteUpdateSender = Readonly<{
  serverId: string;
  sendLiveActivityRemoteUpdateAsync: (
    request: LiveActivityRemoteUpdateRequestV1,
    options?: Readonly<{ encryptedContentOnly?: boolean }>,
  ) => Promise<unknown>;
}>;

export async function sendLiveActivityRemoteUpdate(params: Readonly<{
  request: LiveActivityRemoteUpdateRequestV1;
  sender: LiveActivityRemoteUpdateSender;
  encryptedContentOnly?: boolean;
}>): Promise<void> {
  await params.sender.sendLiveActivityRemoteUpdateAsync(params.request, { encryptedContentOnly: params.encryptedContentOnly === true });
}
