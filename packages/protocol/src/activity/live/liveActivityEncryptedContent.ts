import { openEncryptedPushPayloadV1, sealEncryptedPushPayloadV1, type EncryptedPushContentV1 } from '../../push/encryptedPushContentV1.js';
import {
  HappierFocusLiveActivityContentStateV1Schema,
  type HappierFocusLiveActivityContentStateV1,
  type LiveActivityRemoteUpdateActivityKey,
} from './remoteUpdates.js';

/** The ids a sealed Live Activity state is bound to; the wake payload carries all of them in clear. */
function liveActivityContentRouting(carrier: Readonly<{ requestId: string; activityKey: LiveActivityRemoteUpdateActivityKey }>) {
  return {
    serverId: carrier.activityKey.serverId,
    sessionId: carrier.activityKey.sessionId,
    requestId: carrier.requestId,
    type: 'happier.liveActivityRemoteUpdate.v1',
  };
}

/** Seals a full Live Activity state under a fresh key wrapped SELF under the Account-notice purpose. */
export async function sealLiveActivityContentStateV1(params: Readonly<{
  request: Readonly<{ requestId: string; activityKey: LiveActivityRemoteUpdateActivityKey }>;
  contentState: HappierFocusLiveActivityContentStateV1;
  contentRoot: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<EncryptedPushContentV1> {
  return await sealEncryptedPushPayloadV1({
    domain: 'live-activity-content',
    plaintext: HappierFocusLiveActivityContentStateV1Schema.parse(params.contentState),
    routing: liveActivityContentRouting(params.request),
    key: { kind: 'account_notice', contentRoot: params.contentRoot },
    randomBytes: params.randomBytes,
  });
}

/** Opens a sealed Live Activity state, or returns null so the app keeps the status-only state. */
export async function openLiveActivityContentStateV1(params: Readonly<{
  requestId: string;
  activityKey: LiveActivityRemoteUpdateActivityKey;
  encryptedContentStateV1: unknown;
  selfWrappingKey: Uint8Array;
}>): Promise<HappierFocusLiveActivityContentStateV1 | null> {
  const opened = await openEncryptedPushPayloadV1({
    domain: 'live-activity-content',
    sealed: params.encryptedContentStateV1,
    routing: liveActivityContentRouting(params),
    key: { kind: 'account_notice', selfWrappingKey: params.selfWrappingKey },
  });
  const parsed = HappierFocusLiveActivityContentStateV1Schema.safeParse(opened);
  return parsed.success && parsed.data.sessionId === params.activityKey.sessionId ? parsed.data : null;
}
