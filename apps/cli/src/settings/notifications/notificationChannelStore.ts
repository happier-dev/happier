import { $ZodError } from 'zod/v4/core';
import { isRetryableAccountEncryptionCurrentnessError } from '@/api/client/accountEncryptionCurrentness';
import axios from '@/api/client/credentialAxios';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import type { NotificationChannelConfigurationPatch } from '@happier-dev/protocol/actions/notificationConfigurationActionFamily';
import { applyNotificationChannelPreferencePatchToRawSettings } from '@happier-dev/protocol/actions/settings/notificationPreferenceMutations';
import { loadNotificationChannelCatalogV1, type NotificationChannelSourcePreparationV1 } from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema,
  NotificationChannelCatalogMutationV1Schema, NotificationChannelCatalogMutationResponseV1Schema,
  listNotificationChannelSavedSecretRefsV1, sealNotificationChannelCatalogContentV1,
  type NotificationChannelCatalogRecordV1, type NotificationChannelCatalogSnapshotV1,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { normalizeCliAccountSettingsHistoryAfterTransfer } from '@/settings/accountSettings/accountSettingsHistoryNormalization';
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
import { parseSettingsFromContent, prepareAccountSettingsV2Content, readAccountSettingsV2Raw, replaceAccountSettingsV2RawForOwnerCutover } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { captureSavedSecretSourcePreparationForOperation, prepareSavedSecretResourceCreateForOperation, promoteSavedSecretResourceForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { captureSavedSecretReferencesForOperation, readSavedSecretCatalogForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { logger } from '@/ui/logger';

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
  const readRow = async () => NotificationChannelCatalogReadResponseV1Schema.parse(await request(NOTIFICATION_CHANNELS_ROUTE_V1));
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
    record: NotificationChannelCatalogRecordV1;
    expectedRevision: number;
    preferences?: NotificationChannelConfigurationPatch;
    signingSecret?: Readonly<{ resourceId: string; value: string; before: NotificationChannelCatalogRecordV1 }>;
  }>) => {
    const storage = await readStorageContext();
    const source = value.preferences ? await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
      resolveAccountEncryptionMode: async () => storage.mode,
      fetchSettings: async () => AccountSettingsV2GetResponseSchema.parse(await request('/v2/account/settings')),
    } }) : undefined;
    const raw = source && value.preferences ? applyNotificationChannelPreferencePatchToRawSettings(source.raw, value.preferences) : undefined;
    const signingSecret = value.signingSecret;
    const newRef = signingSecret ? formatSharedSavedSecretRefV1(signingSecret.resourceId) : undefined;
    const references = listNotificationChannelSavedSecretRefsV1(value.record).filter(ref => ref !== newRef);
    const capture = references.length > 0 ? await runWithServerHttpBaseUrl(base, () => captureSavedSecretReferencesForOperation({
      expectedScopeKey: scopeKey, operationContext: operation, references, signal: input.signal,
    })) : undefined;
    const mutation = NotificationChannelCatalogMutationV1Schema.parse({ expectedRevision: value.expectedRevision,
      content: sealNotificationChannelCatalogContentV1({ ...storage, writePolicy: storage.admittedWritePolicy, record: value.record }),
      savedSecretRevisions: [
        ...(capture?.referencedSavedSecretIds.map((resourceRef, index) => ({ resourceRef, revision: capture.savedSecretRevisions[index]!.expectedRevision })) ?? []),
        ...(newRef ? [{ resourceRef: newRef, revision: 1 }] : []),
      ],
      ...(source && raw ? { settingsMutation: { expectedSettingsVersion: source.version,
        content: prepareAccountSettingsV2Content({ credentials: input.credentials, raw, envelopeKind: source.envelopeKind,
          writePolicy: storage.admittedWritePolicy }), remoteAlertPolicy: deriveAccountRemoteAlertPolicyV1(raw),
      } } : {}),
    });
    let revision: number;
    let settingsVersion: number | undefined;
    if (signingSecret) {
      const accountId = readAccountIdFromToken(input.credentials.token);
      if (!accountId) return { status: 'unauthorized' as const };
      const resource = await prepareSavedSecretResourceCreateForOperation({ credentials: input.credentials, accountId,
        accountMode: storage.mode, serverHttpBaseUrl: base, signal: input.signal,
        resourceId: signingSecret.resourceId, displayName: 'Webhook signing secret', kind: 'other', value: signingSecret.value });
      const packet = SharedSavedSecretPromoteInputV1Schema.parse({ ...resource, nextSettings: null, profileMutations: [],
        referenceCensus: { scope: 'catalogs', accountMode: storage.mode, catalogs: {}, notificationChannels: {
          revision: value.expectedRevision, resourceRefs: listNotificationChannelSavedSecretRefsV1(signingSecret.before),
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
      if (source && settingsVersion === undefined) return { status: 'outcome_unknown' as const };
    }
    try {
      if (raw && settingsVersion !== undefined) await publishSource(raw, settingsVersion);
      const incumbent = readSnapshot();
      const catalog = { status: 'ready' as const, revision, channels: value.record.channels, diagnostics: [] };
      if (operation && incumbent) await operation.commitNotificationChannelCatalog({ expectedSettingsVersion: incumbent.settingsVersion,
        catalog, signal: input.signal });
      else if (!operation) commitActiveNotificationChannelCatalog({ scopeKey, lifetimeToken, catalog });
    } catch { logger.warnLocalFile('[Notifications] Saved catalog publication unavailable'); }
    return { status: 'updated' as const };
  };
  const readCapturedNotificationChannelCatalog = async (onReady?: (catalog: NotificationChannelCatalogSnapshotV1) => Promise<void>,
    maintainSource = true, cleanupActiveSource?: false) => {
    const context = await readStorageContext('identity');
    const accountId = readAccountIdFromToken(input.credentials.token);
    if (!accountId) throw Object.assign(new Error('Account identity unavailable'), { code: 'unauthorized' });
    const reobserveMode = async () => {
      const current = await readStorageContext();
      if (current.mode !== context.mode) throw Object.assign(new Error('Account mode changed'), { code: 'account-mode-mismatch' });
      return current;
    };
    // Read publication borrows identity even when the independent source maintenance runs.
    const reobserveReadMode = async () => {
      const current = await readStorageContext('identity');
      if (current.mode !== context.mode) throw Object.assign(new Error('Account mode changed'), { code: 'account-mode-mismatch' });
      return current;
    };
    let capturedSource: Awaited<ReturnType<typeof readAccountSettingsV2Raw>> | undefined;
    let modeVerifiedAtReady = false;
    const readSourceSnapshot = async (freshAuthority = false) => {
      try {
        const source = await readAccountSettingsV2Raw({ credentials: input.credentials, signal: input.signal, deps: {
          // A background projection can open the captured envelope. Every
          // source or destination mutation still obtains its own fresh authority.
          resolveAccountEncryptionMode: async () => freshAuthority || operation || !onReady
            ? (await reobserveMode()).mode : context.mode,
          fetchSettings: async () => AccountSettingsV2GetResponseSchema.parse(await request('/v2/account/settings')),
        } });
        await publishSource(source.raw, source.version);
        capturedSource = source;
        return source;
      } catch (error) {
        modeVerifiedAtReady = false;
        throw error;
      }
    };
    const catalog = await loadNotificationChannelCatalogV1({ ...context, signal: input.signal,
      settingsSecretsReadKeys: readSnapshot()?.settingsSecretsReadKeys,
      readRow, ...(cleanupActiveSource === false ? { cleanupActiveSource } : {}),
      ...(onReady ? { onReadyBeforeCleanup: async catalog => {
        await reobserveReadMode();
        await onReady(catalog);
        modeVerifiedAtReady = true;
      } } : {}),
      transfer: maintainSource ? {
        accountId,
        readSourceSnapshot,
        initializeRecord: async value => {
          await reobserveMode();
          if (value.signingSecrets.length) {
            const originalSource = capturedSource;
            if (!originalSource || originalSource.version !== value.sourceSettingsVersion) {
              throw new Error('Notification signing source capture unavailable');
            }
            const preparation = await runWithServerHttpBaseUrl(base, () => captureSavedSecretSourcePreparationForOperation({
              credentials: input.credentials, expectedScopeKey: scopeKey, operationContext: operation, signal: input.signal }));
            await assertCurrent();
            if (preparation.accountId !== accountId || preparation.accountMode !== context.mode
              || preparation.expectedSettingsVersion !== originalSource.version
              || !isDeepStrictEqual(preparation.rawSettings, originalSource.raw)
              || preparation.referenceCensus.notificationChannels?.revision !== 'absent') {
              throw new Error('Notification signing source changed during capture');
            }
            const materializer = createSavedSecretMaterializerFromSnapshotV1(preparation.resources, { operationContext: operation });
            const resources = (await Promise.all(value.signingSecrets.map(async secret => {
              const existing = preparation.resources.savedSecretResources?.find(resource => resource.resourceId === secret.resourceId);
              if (existing) {
                const opened = materializer.resolve(formatSharedSavedSecretRefV1(secret.resourceId));
                if (existing.ownerAccountId !== accountId || existing.relationship !== 'owner'
                  || opened.status !== 'ready' || opened.value !== secret.value) {
                  throw new Error('Notification signing identity is not reusable');
                }
                return [];
              }
              return [await prepareSavedSecretResourceCreateForOperation({ credentials: preparation.credentials,
                accountId, accountMode: preparation.accountMode, serverHttpBaseUrl: base, signal: input.signal, ...secret })];
            }))).flat();
            const mutation = NotificationChannelCatalogMutationV1Schema.parse({ expectedRevision: value.expectedRevision,
              sourceSettingsVersion: value.sourceSettingsVersion,
              content: sealNotificationChannelCatalogContentV1({ ...context, writePolicy: context.admittedWritePolicy, record: value.record }),
              savedSecretRevisions: value.signingSecrets.map(secret => ({ resourceRef: formatSharedSavedSecretRefV1(secret.resourceId),
                revision: preparation.resources.savedSecretResources?.find(resource => resource.resourceId === secret.resourceId)?.revision ?? 1 })) });
            const beforeDispatch = await readSourceSnapshot(true);
            const beforeDispatchStorage = await reobserveMode();
            if (beforeDispatchStorage.mode !== preparation.source.mode
              || !isDeepStrictEqual(beforeDispatchStorage.material, preparation.source.material)
              || beforeDispatch.envelopeKind !== preparation.source.envelopeKind || beforeDispatch.version !== originalSource.version
              || !isDeepStrictEqual(beforeDispatch.raw, originalSource.raw)) {
              throw new Error('Notification signing source changed before dispatch');
            }
            await assertCurrent();
            if (resources.length === 0) {
              return NotificationChannelCatalogMutationResponseV1Schema.parse(await request(NOTIFICATION_CHANNELS_ROUTE_V1, mutation));
            }
            const packet = SharedSavedSecretPromoteInputV1Schema.parse({ ...resources[0], additionalSavedSecretResources: resources.slice(1),
              expectedSettingsVersion: preparation.expectedSettingsVersion, nextSettings: null,
              referenceCensus: preparation.referenceCensus, profileMutations: [], notificationChannelMutation: mutation });
            const result = await runWithServerHttpBaseUrl(base, () => promoteSavedSecretResourceForOperation({ expectedScopeKey: scopeKey,
              input: packet, operationContext: operation, signal: input.signal }));
            if (result.status !== 'applied') throw new Error('Notification signing promotion was not acknowledged');
            return { status: 'applied', settingsVersion: result.settingsVersion };
          }
          const mutation = NotificationChannelCatalogMutationV1Schema.parse({ expectedRevision: value.expectedRevision,
            sourceSettingsVersion: value.sourceSettingsVersion,
            content: sealNotificationChannelCatalogContentV1({ ...context, writePolicy: context.admittedWritePolicy, record: value.record }), savedSecretRevisions: [] });
          return NotificationChannelCatalogMutationResponseV1Schema.parse(await request(NOTIFICATION_CHANNELS_ROUTE_V1, mutation));
        },
        admitSourceCleanup: async (prepared: Extract<NotificationChannelSourcePreparationV1, { status: 'ready' }>) => {
          await reobserveMode();
          await runWithServerHttpBaseUrl(base, () => readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
            refreshCatalog: true, signal: input.signal, operationContext: operation,
            references: prepared.signingSecrets.map(secret => ({ ref: formatSharedSavedSecretRefV1(secret.resourceId) })) }));
          await assertCurrent();
          const snapshot = readSnapshot();
          if (!snapshot) return false;
          const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { isCurrent });
          return prepared.signingSecrets.every(secret => {
            const resource = snapshot.savedSecretResources?.find(resource => resource.resourceId === secret.resourceId);
            const opened = materializer.resolve(formatSharedSavedSecretRefV1(secret.resourceId));
            return resource?.ownerAccountId === accountId && opened.status === 'ready' && opened.value === secret.value;
          });
        },
        replaceSource: async value => {
          modeVerifiedAtReady = false;
          const current = await reobserveMode();
          const result = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials,
            signal: input.signal, raw: value.raw, expectedVersion: value.expectedVersion,
            envelopeKind: context.mode === 'plain' ? 'plain' : 'encrypted', deps: {
              resolveAccountSettingsWriteAuthority: async () => ({
                mode: current.mode,
                writePolicy: current.admittedWritePolicy,
              }),
              updateSettings: async mutation => AccountSettingsV2UpdateResponseSchema.parse(await request('/v2/account/settings', mutation)),
            } });
          if (result.success) await publishSource(value.raw, result.version);
          await assertCurrent();
          return result.success ? { status: 'applied', settingsVersion: result.version }
            : result.error === 'version-mismatch' ? { status: 'conflict', currentSettingsVersion: result.currentVersion } : { status: 'rejected' };
        },
        normalizeHistory: async value => {
          const source = await readSourceSnapshot(true);
          const resources = await runWithServerHttpBaseUrl(base, () => readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
            refreshCatalog: true, signal: input.signal, operationContext: operation })).then(snapshot =>
            (snapshot.savedSecretResources ?? []).filter(resource => resource.ownerAccountId === accountId && resource.materialStatus === 'ready')
              .map(({ resourceId, ownerAccountId, revision, materialStatus }) => ({ resourceId, ownerAccountId, revision, materialStatus })))
            .catch(async () => {
              await assertCurrent();
              // Missing resource admission cannot prove signed history safe to
              // erase, but does not withhold unsigned source normalization.
              return [];
            });
          await reobserveMode();
          return normalizeCliAccountSettingsHistoryAfterTransfer({
            credentials: input.credentials,
            serverBaseUrl: base,
            isCurrent,
            ...(input.signal ? { signal: input.signal } : {}),
            destinationAuthority: value,
            savedSecretRecovery: {
              accountId, source: { raw: source.raw, version: source.version }, resources,
              resolveResourceValue: async resourceId => {
                await reobserveMode();
                const captured = resources.find(resource => resource.resourceId === resourceId);
                if (!captured) return null;
                try {
                  const snapshot = await runWithServerHttpBaseUrl(base, () => readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
                    refreshCatalog: true, signal: input.signal, operationContext: operation,
                    references: [{ ref: formatSharedSavedSecretRefV1(resourceId), revision: captured.revision }] }));
                  await reobserveMode();
                  const resource = snapshot.savedSecretResources?.find(resource => resource.resourceId === resourceId);
                  if (resource?.ownerAccountId !== accountId || resource.materialStatus !== 'ready' || resource.revision !== captured.revision) return null;
                  const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext: operation });
                  const opened = materializer.resolve(formatSharedSavedSecretRefV1(resourceId));
                  await assertCurrent();
                  return opened.status === 'ready' ? opened.value : null;
                } catch {
                  await assertCurrent();
                  return null;
                }
              },
            },
          });
        },
      } : undefined });
    if (!modeVerifiedAtReady || operation || catalog.status !== 'ready') await reobserveReadMode();
    else await assertCurrent();
    return catalog;
  };
  /** `cleanupActiveSource: false` = a channel reader: an already active catalog costs only its row read. */
  const readNotificationChannelCatalog = async (onReady?: (catalog: NotificationChannelCatalogSnapshotV1) => Promise<void>,
    options?: Readonly<{ maintainSource?: false; cleanupActiveSource?: false }>): Promise<NotificationChannelCatalogSnapshotV1> => {
    try { return await readCapturedNotificationChannelCatalog(onReady, options?.maintainSource !== false, options?.cleanupActiveSource); }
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
