import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { $ZodError } from 'zod/v4/core';
import { isRetryableAccountEncryptionCurrentnessError } from '@/api/client/accountEncryptionCurrentness';
import axios from '@/api/client/credentialAxios';
import { randomBytes } from 'node:crypto';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import type { NotificationChannelConfigurationPatch } from '@happier-dev/protocol/actions/notificationConfigurationActionFamily';
import { applyNotificationChannelPreferencePatchToRawSettings } from '@happier-dev/protocol/actions/settings/notificationPreferenceMutations';
import { hasUnconvertedNotificationChannelSourceV1, loadNotificationChannelCatalogV1 } from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema,
  NotificationChannelCatalogMutationV1Schema, NotificationChannelCatalogMutationResponseV1Schema,
  listNotificationChannelSavedSecretRefsV1, sealNotificationChannelCatalogContentV1,
  type NotificationChannelCatalogRecordV1, type NotificationChannelCatalogSnapshotV1,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { classifyHomeDomainHttpMutationFailureV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { commitActiveAccountSettingsSnapshot, commitActiveNotificationChannelCatalog, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { prepareAccountSettingsV2Content, readAccountSettingsV2Raw } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { prepareSavedSecretResourceCreateForOperation, promoteSavedSecretResourceForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { captureSavedSecretReferencesForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { logger } from '@/ui/logger';

const notificationChannelCatalogAnswer = answerReader(NotificationChannelCatalogReadResponseV1Schema);

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

/** The existing Account transport and publication lifetime admit this row. */
export function createCliNotificationChannelStore(input: Readonly<{
  credentials: StoredCredentials; signal?: AbortSignal; operationContext?: SavedSecretOperationContextV1;
}>) {
  const operation = input.operationContext;
  const base = (operation?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const scopeKey = runWithServerHttpBaseUrl(base, () => resolveAccountSettingsScopeKey(input.credentials));
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const readSnapshot = () => operation ? operation.readSnapshot() : getActiveAccountSettingsSnapshot();
  const isCurrent = () => readSnapshot()?.scopeKey === scopeKey && (operation
    ? operation.credentials.token === input.credentials.token
    : getActiveAccountSettingsSnapshotLifetimeToken() === lifetimeToken);
  const assertCurrent = async () => {
    input.signal?.throwIfAborted();
    if (!isCurrent() || operation && !await operation.isCurrent(input.signal)) {
      throw Object.assign(new Error('Captured notification Account retired'), { code: 'scope-retired' });
    }
    input.signal?.throwIfAborted();
  };
  const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
    Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json' };
  const requestResponse = async (path: string, body?: unknown): Promise<Readonly<{ status: number; data: unknown }>> => {
    await assertCurrent();
    const options = { headers, signal: input.signal, validateStatus: () => true };
    const response = body === undefined ? await axios.get(`${base}${path}`, options)
      : await axios.post(`${base}${path}`, body, options).catch((error: unknown) => {
        throw Object.assign(new Error('Notification catalog mutation transport failed'), { cause: error,
          code: classifyHomeDomainHttpMutationFailureV1({ error, issued: true, aborted: input.signal?.aborted === true }) });
      });
    if (body === undefined) await assertCurrent();
    return { status: response.status, data: response.data as unknown };
  };
  const request = async (path: string, body?: unknown) => {
    const response = await requestResponse(path, body);
    if (response.status < 200 || response.status >= 300 && response.status !== 409) {
      throw Object.assign(new Error('Notification catalog transport unavailable'), { code: response.status === 401 ? 'unauthorized'
        : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable' });
    }
    return response.data;
  };
  const readRow = async () => notificationChannelCatalogAnswer.parse(await request(NOTIFICATION_CHANNELS_ROUTE_V1));
  const readStorageContext = async (usage: 'identity' | 'fresh-authority' = 'fresh-authority') => {
    await assertCurrent();
    const context = await resolveCliAccountContentStorageContext({ credentials: input.credentials, serverBaseUrl: base, usage,
      signal: input.signal, shouldContinue: isCurrent, authorizationHeaders: headers });
    await assertCurrent();
    return context;
  };
  const publishSource = async (raw: Readonly<Record<string, unknown>>, version: number) => {
    await assertCurrent();
    const incumbent = readSnapshot();
    if (!incumbent || incumbent.settingsVersion > version) return;
    const next: ActiveAccountSettingsSnapshot = { ...incumbent, source: 'network', rawSettings: raw,
      settings: accountSettingsParse(raw), settingsVersion: version, loadedAtMs: Date.now() };
    if (operation) await operation.replaceAccountSettings(next, input.signal);
    else commitActiveAccountSettingsSnapshot(next);
  };
  const writeRecord = async (value: Readonly<{
    expectedRevision: number | 'absent';
    preferences?: NotificationChannelConfigurationPatch;
  }> & (Readonly<{ record: NotificationChannelCatalogRecordV1; signingSecret?: never }>
    | Readonly<{ signingSecret: Readonly<{ attach(ref: string): NotificationChannelCatalogRecordV1;
        value: string; before: NotificationChannelCatalogRecordV1 }> }>)) => {
    const storage = await readStorageContext();
    const source = value.preferences || value.expectedRevision === 'absent' ? await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountEncryptionMode: async () => storage.mode,
      fetchSettings: async () => accountSettingsV2Answer.parse(await request('/v2/account/settings')),
    } }) : undefined;
    // A first row written now would replace the 0.2 choices the App still has to convert.
    if (value.expectedRevision === 'absent' && source && hasUnconvertedNotificationChannelSourceV1(source.raw)) {
      return { status: 'settings_upgrade_pending' as const };
    }
    const raw = source && value.preferences ? applyNotificationChannelPreferencePatchToRawSettings(source.raw, value.preferences) : undefined;
    const signingSecret = value.signingSecret;
    let resource: Awaited<ReturnType<typeof prepareSavedSecretResourceCreateForOperation>> | undefined;
    let record: NotificationChannelCatalogRecordV1;
    let newRef: string | undefined;
    if (value.signingSecret) {
      const accountId = readAccountIdFromToken(input.credentials.token);
      if (!accountId) return { status: 'unauthorized' as const };
      resource = await prepareSavedSecretResourceCreateForOperation({ credentials: input.credentials, accountId,
        accountMode: storage.mode, serverHttpBaseUrl: base, signal: input.signal,
        displayName: 'Webhook signing secret', kind: 'other', value: value.signingSecret.value });
      newRef = formatSharedSavedSecretRefV1(resource.resourceId);
      record = value.signingSecret.attach(newRef);
    } else {
      record = value.record;
    }
    const references = listNotificationChannelSavedSecretRefsV1(record).filter(ref => ref !== newRef);
    const capture = references.length > 0 ? await runWithServerHttpBaseUrl(base, () => captureSavedSecretReferencesForOperation({
      expectedScopeKey: scopeKey, operationContext: operation, references, signal: input.signal,
    })) : undefined;
    const mutation = NotificationChannelCatalogMutationV1Schema.parse({ expectedRevision: value.expectedRevision,
      ...(value.expectedRevision === 'absent' && source ? { sourceSettingsVersion: source.version } : {}),
      content: sealNotificationChannelCatalogContentV1({ ...storage, writePolicy: storage.admittedWritePolicy, record }),
      savedSecretRevisions: [
        ...(capture?.referencedSavedSecretIds.map((resourceRef, index) => ({ resourceRef, revision: capture.savedSecretRevisions[index]!.expectedRevision })) ?? []),
        ...(newRef ? [{ resourceRef: newRef, revision: 1 }] : []),
      ],
      ...(source && raw ? { settingsMutation: { expectedSettingsVersion: source.version,
        content: prepareAccountSettingsV2Content({ credentials: input.credentials, raw, stored: source.raw, envelopeKind: source.envelopeKind,
          writePolicy: storage.admittedWritePolicy }), remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(raw),
      } } : {}),
    });
    let revision: number;
    let settingsVersion: number | undefined;
    if (signingSecret && resource) {
      const packet = SharedSavedSecretPromoteInputV1Schema.parse({ ...resource, nextSettings: null, profileMutations: [],
        referenceCensus: { scope: 'catalogs', accountMode: storage.mode, catalogs: {}, notificationChannels: {
          revision: value.expectedRevision, resourceRefs: value.expectedRevision === 'absent' ? []
            : listNotificationChannelSavedSecretRefsV1(signingSecret.before),
        } }, notificationChannelMutation: mutation });
      await assertCurrent();
      const receipt = await runWithServerHttpBaseUrl(base, () => promoteSavedSecretResourceForOperation({ expectedScopeKey: scopeKey,
        input: packet, operationContext: operation, signal: input.signal }));
      if (receipt.status !== 'applied') return receipt;
      if (receipt.notificationChannelRevision === undefined) return { status: 'outcome_unknown' as const };
      revision = receipt.notificationChannelRevision;
    } else {
      const response = await requestResponse(NOTIFICATION_CHANNELS_ROUTE_V1, mutation);
      const result = NotificationChannelCatalogMutationResponseV1Schema.safeParse(response.data);
      if (!result.success) return { status: response.status === 401 ? 'unauthorized' as const : response.status === 403 ? 'forbidden' as const
        : response.status < 300 ? 'outcome_unknown' as const : 'unreachable' as const };
      if (result.data.status !== 'updated') return result.data;
      revision = result.data.revision;
      settingsVersion = result.data.settingsVersion;
      if (raw && settingsVersion === undefined) return { status: 'outcome_unknown' as const };
    }
    try {
      if (raw && settingsVersion !== undefined) await publishSource(raw, settingsVersion);
      const incumbent = readSnapshot();
      const catalog = { status: 'ready' as const, revision, channels: record.channels, diagnostics: [] };
      if (operation && incumbent) await operation.commitNotificationChannelCatalog({ expectedSettingsVersion: incumbent.settingsVersion,
        catalog, signal: input.signal });
      else if (!operation) commitActiveNotificationChannelCatalog({ scopeKey, lifetimeToken, catalog });
    } catch { logger.warnLocalFile('[Notifications] Saved catalog publication unavailable'); }
    return { status: 'updated' as const };
  };
  const readNotificationChannelCatalog = async (
    onReady?: (catalog: NotificationChannelCatalogSnapshotV1) => Promise<void>,
    _options?: Readonly<{ maintainSource?: false; cleanupActiveSource?: false }>,
  ): Promise<NotificationChannelCatalogSnapshotV1> => {
    try {
      const storage = await readStorageContext('identity');
      const catalog = await loadNotificationChannelCatalogV1({ ...storage, signal: input.signal, readRow });
      const current = await readStorageContext('identity');
      if (current.mode !== storage.mode) return { status: 'unavailable', reason: 'account-mode-mismatch' };
      await onReady?.(catalog);
      return catalog;
    }
    catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      return { status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : !isCurrent() ? 'scope-retired'
        : code === 'unauthorized' || code === 'forbidden' || code === 'unsupported' || code === 'scope-retired'
          || code === 'account-mode-mismatch' ? code
        : isRetryableAccountEncryptionCurrentnessError(error) ? 'unreachable'
        : code === 'account_storage_currentness_unavailable' || code === 'account_encryption_currentness_unavailable'
          ? 'encryption-material-unavailable' : error instanceof $ZodError ? 'invalid-stored-content' : 'unreachable' };
    }
  };
  return { assertCurrent, readRow, readStorageContext, readNotificationChannelCatalog, writeRecord };
}
