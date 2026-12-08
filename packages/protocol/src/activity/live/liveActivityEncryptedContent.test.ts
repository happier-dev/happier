import { describe, expect, it } from 'vitest';

import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveDataKeySelfWrappingKeyV1 } from '../../crypto/keyDerivation.js';
import { openLiveActivityContentStateV1, sealLiveActivityContentStateV1 } from './liveActivityEncryptedContent.js';
import {
  HAPPIER_FOCUS_LIVE_ACTIVITY_NAME,
  LiveActivityRemoteUpdateRequestV1Schema,
  projectLiveActivityRemoteUpdateForPreview,
  type LiveActivityRemoteUpdateRequestV1,
} from './remoteUpdates.js';

function counterBytes(seed: number) {
  let next = seed;
  return (length: number) => Uint8Array.from({ length }, () => (next++) & 0xff);
}

const contentRoot = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const accountNoticeKey = () => deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE);
const contentState = {
  version: 1, overflowCount: null, totalAttentionCount: null, allowActionButtons: false,
  generatedAt: 1_000, staleAt: 900_000, sessionId: 's1', title: 'Fix the login bug', subtitle: 'Bash',
  previewText: 'rm -rf build', statusText: 'Permission required', attentionState: 'permission_required',
  defaultTarget: 'happier://session/s1', sessionTarget: 'happier://session/s1',
} as const;
const request = {
  v: 1, requestId: 'la-1', createdAt: 1_000, transportMode: 'background_wake_best_effort', event: 'update',
  activityKey: { serverId: 'srv_a', sessionId: 's1', activityName: HAPPIER_FOCUS_LIVE_ACTIVITY_NAME },
  snapshotFingerprint: 'sha256:x', contentState,
} as const;

/** Golden vector: root bytes 1..32, the request above and counter randomness from 1. */
const GOLDEN_LIVE_ACTIVITY_CONTENT_V1 = {
  v: 1, key: 'account_notice',
  envelope: 'ASEiIyQlJicoKSorLC0uLzAxMjM0NTY3OI8ftMHmZM3BggVkgOh3X04kwe/ojyRHQL5YMi9NgAiKKAbtNRAYszZ//SCoYGzUyg==',
  payload: 'OTo7PD0+P0BBQkNEiX0VsmSR80y8JozZK6aD2sSrEiZtIIxm4q2T1K0GY5fy5KGjm4wutFqOo/ZuChR6gyWBg/vb2rUpPdKFwz+EqXOMkamhgI10yYJ2XubFIJxIEL30mR/x3BG/ZcL+jZ9pUTcz6S7D32vtVqYNVR9XnOgTUyMtJcKs+zl6i1Mm6UkgQ1BCbTD1L51XsiNvNQ+1KiKyrzZpuTCY04BUfHplVgIeVSaKu8Uzvx398lCI1NBPkg1RIZnlNqYxVR+WRwvuouNPdUHbev5UpqDmxpsMDz0Z4RycscCBTSacNuksHZOL/tAp3Wc6fb4SuEK+SAlomLRp6En4VSgUZPpKqU3ys1PdK0h3n45ZY2bjAyVRZVCkyb1zqrTTTaQoBzvuRHKiRm6kJI+JSCQDQaztssAwfksTOGwhG0lGlvdCOe/koDN8/vHNTs/YLcU7Gb4sb/sm7FdJNKmrFC4XBANb78x0vRrGIiy098YM0hWzhzaOZ3S9lAYLRFtNjGBToV36pYWV',
};

describe('encrypted Live Activity content state', () => {
  it('seals the full state for the wake push and opens it only for the same activity and request', async () => {
    const parsedState = LiveActivityRemoteUpdateRequestV1Schema.parse(request).contentState!;
    const sealed = await sealLiveActivityContentStateV1({ request, contentState: parsedState, contentRoot, randomBytes: counterBytes(1) });
    expect(sealed).toEqual(GOLDEN_LIVE_ACTIVITY_CONTENT_V1);
    const carrier = { requestId: request.requestId, activityKey: request.activityKey, encryptedContentStateV1: sealed };
    expect(await openLiveActivityContentStateV1({ ...carrier, selfWrappingKey: accountNoticeKey() })).toEqual(parsedState);
    expect(await openLiveActivityContentStateV1({ ...carrier, requestId: 'la-2', selfWrappingKey: accountNoticeKey() })).toBeNull();
    expect(await openLiveActivityContentStateV1({ ...carrier, activityKey: { ...request.activityKey, sessionId: 's2' }, selfWrappingKey: accountNoticeKey() })).toBeNull();
    expect(await openLiveActivityContentStateV1({ ...carrier, selfWrappingKey: deriveDataKeySelfWrappingKeyV1(contentRoot, 'session') })).toBeNull();
  });

  it('carries the sealed state only to devices whose preview ceiling allows full content', async () => {
    const encryptedContentStateV1 = await sealLiveActivityContentStateV1({ request, contentState, contentRoot, randomBytes: counterBytes(5) });
    const withSealed = LiveActivityRemoteUpdateRequestV1Schema.parse({ ...request, encryptedContentStateV1 }) as LiveActivityRemoteUpdateRequestV1;
    expect(projectLiveActivityRemoteUpdateForPreview(withSealed, 'include_preview')).toHaveProperty('encryptedContentStateV1');
    expect(projectLiveActivityRemoteUpdateForPreview(withSealed, 'title_only')).not.toHaveProperty('encryptedContentStateV1');
    expect(projectLiveActivityRemoteUpdateForPreview(withSealed, 'status_only')).not.toHaveProperty('encryptedContentStateV1');
  });
});
