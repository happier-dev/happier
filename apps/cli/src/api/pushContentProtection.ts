import { createHash } from 'node:crypto';

import type { AttentionPreviewBehavior, LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';
import { sealLiveActivityContentStateV1 } from '@happier-dev/protocol/activity/live/liveActivityEncryptedContent';
import {
  LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES,
  projectLiveActivityRemoteUpdateForPreview,
} from '@happier-dev/protocol/activity/live/remoteUpdates';
import {
  ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1,
  resolveGenericPushTextV1,
  sealEncryptedPushContentV1,
  splitPushDataForEncryptionV1,
  type EncryptedPushContentPlaintextV1,
  type EncryptedPushContentSealKeyV1,
} from '@happier-dev/protocol/push/encryptedPushContentV1';

import type { Credentials } from '@/persistence';
import { getRandomBytes } from '@/api/encryption';
import { withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { MAX_EXPO_MESSAGE_BYTES } from './boundExpoPushMessage';

/** Key material a push sender may use to encrypt what it shows. */
export type PushContentKeys = Readonly<{
  /** The sender's Account credentials; a Full Machine holds the content root. */
  encryption?: Credentials['encryption'] | null;
  /** A Session host's data key for its own Session, for senders without the content root. */
  readSessionDataKey?: (sessionId: string) => Uint8Array | null;
}>;

/** How the push client presents a protected message; it never derives these from encrypted data. */
export type PushNotificationPresentation = Readonly<{
  categoryId?: string;
  /** `null` drops the clear subtitle (it is part of the encrypted content). */
  subtitle?: null;
  mutableContent?: true;
}>;

type PresentationFacts = (data: Readonly<Record<string, unknown>>) => Readonly<{ categoryId?: string; subtitle?: string }>;

export type ProtectedPushContent = Readonly<{
  title: string;
  body: string;
  data: Record<string, unknown>;
  presentation?: PushNotificationPresentation;
}>;

const PER_TOKEN_ALLOWANCE = { to: `ExponentPushToken[${'x'.repeat(40)}]`, serverUrl: `https://${'x'.repeat(120)}` };

function resolveSealKey(keys: PushContentKeys, sessionId: unknown): EncryptedPushContentSealKeyV1 | null {
  if (keys.encryption) {
    try {
      const contentRoot = withResourceContentRoot(keys.encryption, (root) => new Uint8Array(root));
      return { kind: 'account_notice', contentRoot };
    } catch {
      // A profile without the content root (or a Restricted Machine) uses the Session key below.
    }
  }
  const dataKey = typeof sessionId === 'string' ? keys.readSessionDataKey?.(sessionId) ?? null : null;
  return dataKey ? { kind: 'session', dataKey: new Uint8Array(dataKey) } : null;
}

function measurePushMessage(params: Readonly<{
  title: string; body: string; data: Record<string, unknown>; categoryId?: string; subtitle?: string; mutableContent?: true;
}>): number {
  return Buffer.byteLength(JSON.stringify({
    to: PER_TOKEN_ALLOWANCE.to, ...params, priority: 'normal', channelId: 'x'.repeat(48), sound: 'default',
  }), 'utf8');
}

function measureEncryptedMessage(params: Readonly<{
  title: string; body: string; clear: Record<string, unknown>; content: EncryptedPushContentPlaintextV1;
  envelope: boolean; categoryId?: string;
}>): number {
  const plaintextBytes = Buffer.byteLength(JSON.stringify(params.content), 'utf8');
  const payloadChars = 4 * Math.ceil((12 + plaintextBytes + 16) / 3);
  const placeholder = {
    v: 1, key: params.envelope ? 'account_notice' : 'session',
    ...(params.envelope ? { envelope: 'x'.repeat(100) } : {}),
    payload: '',
  };
  return payloadChars + measurePushMessage({
    title: params.title, body: params.body,
    data: { ...params.clear, accountId: 'x'.repeat(40), serverUrl: PER_TOKEN_ALLOWANCE.serverUrl, [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: placeholder },
    categoryId: params.categoryId, mutableContent: true,
  });
}

function fitPushText(text: string, fits: (text: string) => boolean): string {
  if (fits(text)) return text;
  // Every retained code unit takes at least one byte on either path. Include one
  // extra code unit so an astral character at the edge is counted as a single point.
  const points = Array.from(text.slice(0, MAX_EXPO_MESSAGE_BYTES + 1));
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(points.slice(0, middle).join('') + '…')) low = middle;
    else high = middle - 1;
  }
  return points.slice(0, low).join('') + '…';
}

/** Shrinks only the encrypted presentation: the answer mapping first, then the ends of its texts. `null` when its data alone is too large. */
function fitEncryptedContent(params: Readonly<{
  title: string; body: string; clear: Record<string, unknown>; content: EncryptedPushContentPlaintextV1;
  envelope: boolean; categoryId?: string; userActionCategoryId?: string;
}>): Readonly<{ content: EncryptedPushContentPlaintextV1; categoryId?: string }> | null {
  const fits = (content: EncryptedPushContentPlaintextV1, categoryId?: string) =>
    measureEncryptedMessage({ ...params, content, categoryId }) <= MAX_EXPO_MESSAGE_BYTES;
  let content = params.content;
  let categoryId = params.categoryId;
  if (content.data && 'questionAnswerV1' in content.data && !fits(content, categoryId)) {
    const { questionAnswerV1: _question, ...data } = content.data;
    content = { ...content, data };
    categoryId = params.userActionCategoryId;
  }
  // The order in which `boundExpoPushMessage` shortens a clear message.
  for (const field of ['body', 'subtitle', 'title'] as const) {
    const text = content[field];
    if (text) content = { ...content, [field]: fitPushText(text, fitted => fits({ ...content, [field]: fitted }, categoryId)) };
  }
  return fits(content, categoryId) ? { content, categoryId } : null;
}

/**
 * The one decision about what a push shows outside the device.
 *
 * The content is encrypted whenever the sender holds a key the device can
 * open. Without a key, the Account's encrypted-only setting selects generic
 * text. Clear and encrypted previews both fit the push payload budget.
 */
export async function protectPushContent(params: Readonly<{
  title: string;
  body: string;
  data: Record<string, unknown>;
  topic?: string;
  previewBehavior?: AttentionPreviewBehavior;
  encryptedContentOnly: boolean;
  keys: PushContentKeys;
  /** Category and subtitle the client would show for the caller's original data. */
  originalPresentation: Readonly<{ categoryId?: string; subtitle?: string }>;
  /** The push client's own category and subtitle rules, for the reduced data. */
  presentationFacts: PresentationFacts;
}>): Promise<ProtectedPushContent> {

  const { clear, sealed } = splitPushDataForEncryptionV1(params.data);
  const key = resolveSealKey(params.keys, clear.sessionId);
  const generic = resolveGenericPushTextV1(params.topic);
  const withoutContent = { title: generic.title, body: generic.body, data: clear, presentation: { subtitle: null } } as const;
  if (!key || !clear.homeServerIdentityId || !clear.registrationId || !clear.accountId) {
    if (!key && !params.encryptedContentOnly) {
      const { title, data: originalData, originalPresentation } = params;
      // An encrypted Account's Check period is private even if this sender cannot seal it.
      const { crossing: _privateCrossing, ...withoutCrossing } = originalData;
      const data = params.keys.encryption && originalData.topic === 'notify_me' && originalData.numberCheck
        ? withoutCrossing : originalData;
      const body = fitPushText(params.body, body =>
        measurePushMessage({ title, body, data, ...originalPresentation }) <= MAX_EXPO_MESSAGE_BYTES);
      return { title, body, data };
    }
    if (key?.kind === 'account_notice') key.contentRoot.fill(0);
    else key?.dataKey.fill(0);
    return withoutContent;
  }

  const original = params.originalPresentation;
  const fitted = fitEncryptedContent({
    title: generic.title, body: generic.body, clear, envelope: key.kind === 'account_notice',
    categoryId: original.categoryId,
    userActionCategoryId: params.presentationFacts(clear).categoryId,
    content: {
      title: params.title,
      body: params.body,
      ...(original.subtitle ? { subtitle: original.subtitle } : {}),
      ...(params.previewBehavior ? { previewBehavior: params.previewBehavior } : {}),
      ...(Object.keys(sealed).length > 0 ? { data: sealed } : {}),
    },
  });
  try {
    if (!fitted) return withoutContent;
    const encrypted = await sealEncryptedPushContentV1({ content: fitted.content, routing: clear, key, randomBytes: getRandomBytes });
    return {
      title: generic.title,
      body: generic.body,
      data: { ...clear, [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: encrypted },
      presentation: { subtitle: null, mutableContent: true, ...(fitted.categoryId ? { categoryId: fitted.categoryId } : {}) },
    };
  } finally {
    if (key.kind === 'account_notice') key.contentRoot.fill(0);
    else key.dataKey.fill(0);
  }
}

function fingerprint(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

/**
 * Protect the content after transport selection. For encrypted-only wake updates
 * the visible state is status-only, and the full state is sealed for the app.
 */
export async function protectLiveActivityRequest(params: Readonly<{
  request: LiveActivityRemoteUpdateRequestV1;
  encryptedContentOnly: boolean;
  keys: PushContentKeys;
}>): Promise<LiveActivityRemoteUpdateRequestV1> {
  if (!params.encryptedContentOnly) return params.request;
  const statusOnly = projectLiveActivityRemoteUpdateForPreview(params.request, 'status_only');
  const generic = { ...statusOnly, snapshotFingerprint: fingerprint(statusOnly.contentState ?? null) };
  if (params.request.event !== 'update' || !params.keys.encryption) return generic;

  let contentRoot: Uint8Array;
  try {
    contentRoot = withResourceContentRoot(params.keys.encryption, (root) => new Uint8Array(root));
  } catch {
    return generic;
  }
  try {
    const encryptedContentStateV1 = await sealLiveActivityContentStateV1({
      request: params.request, contentState: params.request.contentState, contentRoot, randomBytes: getRandomBytes,
    });
    const sealed = { ...generic, encryptedContentStateV1, snapshotFingerprint: fingerprint(encryptedContentStateV1.payload) };
    // The wake push carries the whole request within the same budget the Home's wake provider enforces.
    return Buffer.byteLength(JSON.stringify(sealed), 'utf8') <= LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES ? sealed : generic;
  } finally {
    contentRoot.fill(0);
  }
}
