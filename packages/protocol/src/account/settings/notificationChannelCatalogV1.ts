import { decryptSecretValueWithKeysV1 } from '../../crypto/settingsSecretStringsV1.js';
import { openAccountScopedStoredContentWithHistory, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '../../crypto/accountScopedCipher.js';
import { deriveSavedSecretImportResourceIdV1 } from './savedSecretMutationOwner.js';
import { formatSharedSavedSecretRefV1 } from './savedSecretReferenceV1.js';
import { SavedSecretResourceContentV1Schema } from './savedSecretResourceContentSchemaV1.js';
import { DEFAULT_NOTIFICATIONS_SETTINGS_V1, NotificationsSettingsV1Schema } from './accountSettings.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { deriveExpoPushNotificationChannelFromLegacySettings, hasConfiguredSecretStringValue } from './notificationChannels.js';
import { readLegacyNotificationChannelInventoryV1, openNotificationChannelCatalogContentV1, NOTIFICATION_CHANNELS_CIPHER_KIND_V1,
  type NotificationChannelRecordV1, type NotificationChannelCatalogRecordV1,
  type NotificationChannelCatalogDiagnosticV1, type NotificationChannelCatalogSnapshotV1,
  type NotificationChannelCatalogUnavailableReasonV1,
  type NotificationChannelCatalogReadResponseV1 } from './notificationChannelRecordV1.js';

export type NotificationChannelSigningSecretPreparationV1 = Readonly<{
  resourceId: string; value: string; displayName: string; kind: 'other';
}>;
export type NotificationChannelSourcePreparationV1 = Readonly<{ status: 'ready'; record: NotificationChannelCatalogRecordV1;
  signingSecrets: readonly NotificationChannelSigningSecretPreparationV1[] }>
  | Readonly<{ status: 'partial'; record: NotificationChannelCatalogRecordV1; diagnostics: readonly NotificationChannelCatalogDiagnosticV1[];
    signingSecrets: readonly NotificationChannelSigningSecretPreparationV1[] }>
  | Readonly<{ status: 'unavailable'; reason: 'invalid-stored-content' }>;

/** What stays of the 0.2 notification settings: computers still read there whether a notice may hold an answer's text. */
export const LEGACY_NOTIFICATION_REPLY_TEXT_CHOICE_V1 = { v: 1, readyIncludeMessageText: true };

/** Settings still hold 0.2 notification choices that the App turns into the channel row when it opens. */
export function hasUnconvertedNotificationChannelSourceV1(raw: Readonly<Record<string, unknown>>): boolean {
  if (Object.hasOwn(raw, 'notificationChannelsV1')) {
    const source = raw.notificationChannelsV1;
    if (source === undefined) return false;
    if (Array.isArray(source)) return source.length > 0;
    return source === null || typeof source !== 'object' || Object.keys(source).length > 0;
  }
  return Object.hasOwn(raw, 'notificationsSettingsV1')
    && !sameStrictJsonValue(raw.notificationsSettingsV1, LEGACY_NOTIFICATION_REPLY_TEXT_CHOICE_V1)
    && !sameStrictJsonValue(NotificationsSettingsV1Schema.parse(raw.notificationsSettingsV1), DEFAULT_NOTIFICATIONS_SETTINGS_V1);
}

/** Exact predecessor bytes move once; neither plaintext nor ciphertext becomes a row credential. */
export function prepareLegacyNotificationChannelCatalogV1(input: Readonly<{
  accountId: string; raw: Readonly<Record<string, unknown>>;
  settingsSecretsReadKeys: readonly (Uint8Array | null | undefined)[];
}>): NotificationChannelSourcePreparationV1 {
  return prepareNotificationChannelInventory(readLegacyNotificationChannelInventoryV1(input.raw), input);
}

function prepareNotificationChannelInventory(source: ReturnType<typeof readLegacyNotificationChannelInventoryV1>,
  input: Readonly<{ accountId: string; settingsSecretsReadKeys: readonly (Uint8Array | null | undefined)[] }>): NotificationChannelSourcePreparationV1 {
  if (source.status === 'unavailable') return source;
  const diagnostics: NotificationChannelCatalogDiagnosticV1[] = source.status === 'partial' ? [...source.diagnostics] : [];
  const signingSecrets: NotificationChannelSigningSecretPreparationV1[] = [];
  const channels: NotificationChannelRecordV1[] = source.channels.map(channel => {
    if (channel.kind === 'expo_push') return channel;
    const { signingSecret, ...record } = channel;
    if (!hasConfiguredSecretStringValue(signingSecret)) return { ...record, signingSecretRef: null };
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: input.accountId,
      source: { kind: 'notification-channel-signing-secret', channelId: channel.id } });
    const value = decryptSecretValueWithKeysV1(signingSecret, input.settingsSecretsReadKeys);
    const content = value === null ? null : SavedSecretResourceContentV1Schema.safeParse({
      v: 1, name: 'Webhook signing secret', kind: 'other', value,
    });
    if (value === null || !content?.success) diagnostics.push({ channelId: channel.id, reason: 'secret-unavailable' });
    else signingSecrets.push({ resourceId, value, displayName: content.data.name, kind: 'other' });
    return { ...record, signingSecretRef: formatSharedSavedSecretRefV1(resourceId) };
  });
  const record = { v: 1 as const, channels };
  return diagnostics.length ? { status: 'partial', record, diagnostics, signingSecrets } : { status: 'ready', record, signingSecrets };
}

type LoadInput = Readonly<{
  mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
  signal?: AbortSignal;
  readRow(): Promise<NotificationChannelCatalogReadResponseV1>;
}>;
type ReadCatalog = NotificationChannelCatalogSnapshotV1 | Readonly<{ status: 'absent' }>;
function readFailureReason(error: unknown, signal?: AbortSignal): NotificationChannelCatalogUnavailableReasonV1 {
  if (signal?.aborted) return 'cancelled';
  const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : null;
  switch (code) {
    case 'unauthorized': case 'forbidden': case 'unsupported': case 'scope-retired':
    case 'account-mode-mismatch': case 'encryption-material-unavailable': case 'invalid-stored-content':
      return code;
    default: return 'unreachable';
  }
}
async function readCatalog(input: LoadInput): Promise<ReadCatalog> {
  if (input.mode === 'plain' && input.material !== null) return { status: 'unavailable', reason: 'account-mode-mismatch' };
  if (input.mode === 'e2ee' && input.material === null) return { status: 'unavailable', reason: 'encryption-material-unavailable' };
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const row = await input.readRow();
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  if (row.status === 'absent') return row;
  if (row.status === 'deleted') return { status: 'ready', channels: [], revision: row.revision, diagnostics: [] };
  if (row.status !== 'present') return { status: 'unavailable', reason: row.status };
  const opened = await openAccountScopedStoredContentWithHistory({ ...input, kind: NOTIFICATION_CHANNELS_CIPHER_KIND_V1, content: row.content },
    predecessorHistory => openNotificationChannelCatalogContentV1({ ...input, content: row.content, predecessorHistory }));
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  if (opened.status === 'unavailable') return opened;
  return opened.status === 'partial'
    ? { status: 'partial', channels: opened.record.channels, revision: row.revision, diagnostics: opened.diagnostics }
    : { status: 'ready', channels: opened.record.channels, revision: row.revision, diagnostics: [] };
}

/** Current catalogs admit the built-in channel on empty Accounts without writing a row. */
export async function loadNotificationChannelCatalogV1(input: LoadInput): Promise<NotificationChannelCatalogSnapshotV1> {
  try {
    const row = await readCatalog(input);
    return row.status === 'absent' ? { status: 'ready', revision: 'absent', diagnostics: [],
      channels: [deriveExpoPushNotificationChannelFromLegacySettings(DEFAULT_NOTIFICATIONS_SETTINGS_V1)] } : row;
  } catch (error) {
    return { status: 'unavailable', reason: readFailureReason(error, input.signal) };
  }
}
