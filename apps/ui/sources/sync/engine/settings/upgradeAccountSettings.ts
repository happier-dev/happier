import { applySavedSecretUpgradeDiagnostics } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { listAcpCatalogSavedSecretRefsV1, openAcpCatalogContentV1, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { prepareAcpCatalogTransferV2, readAcpCatalogTransferSourceV2, removeTransferredAcpCatalogSourceV2 } from '@happier-dev/protocol/acp/catalog/transferAcpCatalogV2';
import { type SharedSavedSecretCreateInputV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { AccountSettingsUpgradeInputV1Schema, AccountSettingsUpgradeOutputV1Schema, type AccountSettingsUpgradeInputV1 } from '@happier-dev/protocol/account/settings/accountSettingsUpgradeV1';
import type { AccountSettingsHistorySavedSecretTransferV1 } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { AccountSettingsSavedSecretMutationError, deriveSavedSecretImportResourceIdV1, listLegacyInlineVoiceCredentialsV1,
    promoteProfileEnvironmentVariableSavedSecretReferenceV1, removeLegacyInlineVoiceCredentialV1,
    prepareLegacyVoiceSavedSecretTransferV1, promoteLegacyVoiceSavedSecretReferenceV1, promotePersonalSavedSecretReference,
    readSavedSecretTransferSourceV1, type SavedSecretImportSourceV1, type SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { hasUnconvertedNotificationChannelSourceV1, LEGACY_NOTIFICATION_REPLY_TEXT_CHOICE_V1,
    prepareLegacyNotificationChannelCatalogV1 } from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { openNotificationChannelCatalogContentV1, listNotificationChannelSavedSecretRefsV1,
    sealNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { NotificationsSettingsV1Schema, readAccountAttentionDeliveryPolicy, type SessionRowLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import { readSessionRowLayout, resolveSessionRowLayout } from '@happier-dev/protocol/actions/settings/collectionDisplaySettingBinding';
import { SessionAgentSpawnPolicyV1Schema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { migrateLegacyAgentConnectedAccountPurposeDefaultsForActivation } from '@happier-dev/protocol/account/settings/connectedServicesSettings';
import { removeTransferredConnectedAccountCatalogSourcesV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1, emptyConnectedAccountCatalogRecordV1, readRetainedConnectedAccountCatalogRecordV1,
    openConnectedAccountCatalogContentV1, sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decryptSecretValueForAccount, decryptSecretValueWithKeysV1, type SecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { readRetainedMcpServerCatalogSourceV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import {
    listMcpServerCatalogSavedSecretRefsV1, openMcpServerCatalogContentV1, remapMcpServerCatalogSavedSecretReferencesV1,
    sealMcpServerCatalogContentV1, type McpServerCatalogV1,
} from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { sealProfileRecordContentV1, type ProfileRecordV1, type ProfileRowMutationV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import {
    hasProfileTransferSourceV1, loadAiLaunchProfileArtifacts, prepareLegacyProfileRecordsV1, readEffectiveProfileSecretBindingsV1,
    readLegacyProfileRecordsV1,
    removeTransferredProfileSourcesV1,
} from '@happier-dev/protocol/profiles/read';
import { listLegacyAiLaunchProfileUnpromotedCredentialEnvironmentVariableNamesV1, migrateLegacyAiLaunchProfilesV1 } from '@happier-dev/protocol/providers/migrations/legacyProfilesV1';
import { classifyLegacyProfileMigrationConflictsV1 } from '@happier-dev/protocol/providers/migrations/conflictsV1';
import { buildLegacyProfileMigrationContext } from '@happier-dev/protocol/providers/migrations/buildLegacyProfileMigrationContext';
import { ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import { prepareProviderConnectionImportV1, listProviderConnectionsCatalogSavedSecretRefsV1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { composeProviderSettingsV1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, openProviderConnectionsContentV1,
    sealProviderConnectionsContentV1, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { prepareLegacyVoiceOpenAiChatConnection, readLegacyVoiceOpenAiChatSavedSecretRef,
    resolveLegacyVoiceOpenAiChatImportState, retireLegacyVoiceOpenAiChatConfig } from '@happier-dev/protocol/voice/settings/legacyOpenAiChatProviderMigration';
import { readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { getResolvedAgentCatalogEntries } from '@/agents/backendCatalog/agentCatalogProjection';
import { AGENT_IDS } from '@/agents/catalog/catalog';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { readAcpCatalogRowInContext } from '@/sync/api/account/apiAcpCatalog';
import { readMcpServerCatalogRowInContext } from '@/sync/api/account/apiMcpServerCatalog';
import { readConnectedAccountCatalogRowInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { readNotificationChannelCatalogRowInContext } from '@/sync/api/account/apiNotificationChannelCatalog';
import { readProfileCatalogInContext } from '@/sync/api/account/apiProfileCatalog';
import { readProviderCatalogRowInContext } from '@/sync/api/account/apiProviderCatalog';
import { settingsParse } from '@/sync/domains/settings/settings';
import { readAccountProfileForAdmission } from '@/sync/engine/account/syncAccount';
import { readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { completeLegacyVoiceSettings } from '@/sync/domains/settings/voiceSettingsPersistence';
import { readSavedSecretCatalogMetadataInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { Encryption } from '@/sync/encryption/encryption';
import { captureOwnerSavedSecretResourceSealer } from '@/sync/encryption/savedSecretOwnerEnvelope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { inspectUiDeploymentBrokerProfileCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { prepareAccountSettingsHistoryUpgrade } from './accountSettingsHistoryRestore';
import { createRemoteAlertPolicyWriteback } from './writeback/remoteAlertPolicyWriteback';
import { AccountSettingsUpgradeRefused, AccountSettingsUpgradeUnreachable, publishRetainedAccountSettingsUpgradeItems, readRetainedAccountSettingsUpgradeCapture,
    type RetainedAccountSettingsUpgradeItem } from './accountSettingsUpgradeOpening';

type UpgradeSource = Readonly<{
    scope: AccountSettingsScope;
    version: number;
    raw: Record<string, unknown>;
    mode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    /** Key and write rule as they are now; the opening may hold them from before the Account's key setup. */
    admitWrite: () => Promise<Readonly<{ material: AccountScopedContentCryptoMaterial | null; writePolicy: AdmittedAccountWritePolicy }>>;
    settingsSecretsReadKeys?: readonly (Uint8Array | null | undefined)[];
    encryption: Encryption | null;
    signal?: AbortSignal;
    /** Pull requests go on with the GitHub account 0.2 used by itself; absent while the start-up profile named none. */
    releasedGithubAccountId?: string;
    seal: (raw: Record<string, unknown>) => Promise<Readonly<{ content: AccountSettingsStoredContentEnvelope; sealedRaw: Record<string, unknown> }>>;
}>;

/** The Home, or a proxy before it, is busy or starting: it decided nothing. */
const NO_ANSWER_STATUSES: ReadonlySet<number> = new Set([408, 429, 502, 503, 504]);

function ownRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function containsSource(value: unknown): boolean {
    if (value === undefined) return false;
    if (Array.isArray(value)) return value.length > 0;
    const record = ownRecord(value);
    return !record || Object.keys(record).length > 0;
}

function hasRetainedProfiles(raw: Record<string, unknown>): boolean {
    const candidate = { ...raw };
    for (const key of ['profiles', 'secretBindingsByProfileId'] as const) {
        if (!containsSource(candidate[key])) delete candidate[key];
    }
    const stacks = ownRecord(candidate.promptStacksV1);
    const surfaces = ownRecord(stacks?.surfaces);
    if (stacks && surfaces && !containsSource(surfaces.profilesById)) delete candidate.promptStacksV1;
    return hasProfileTransferSourceV1(candidate);
}

function removeConvertedProfileSources(raw: Record<string, unknown>, converted: ReadonlySet<string>,
    allProfilesConverted: boolean): Record<string, unknown> {
    if (allProfilesConverted) return removeTransferredProfileSourcesV1(raw, [...converted]);
    const next = { ...raw };
    if (Array.isArray(raw.profiles)) next.profiles = raw.profiles.filter(profile => {
        const id = ownRecord(profile)?.id;
        return typeof id !== 'string' || !converted.has(id);
    });
    for (const key of ['profileEnabledById', 'secretBindingsByProfileId'] as const) {
        const map = ownRecord(raw[key]);
        if (map) next[key] = Object.fromEntries(Object.entries(map).filter(([id]) => !converted.has(id)));
    }
    const stacks = ownRecord(raw.promptStacksV1);
    const surfaces = ownRecord(stacks?.surfaces);
    const profiles = ownRecord(surfaces?.profilesById);
    if (stacks && surfaces && profiles) next.promptStacksV1 = { ...stacks,
        surfaces: { ...surfaces, profilesById: Object.fromEntries(Object.entries(profiles).filter(([id]) => !converted.has(id))) } };
    return next;
}

function removeMcpSourceServers(root: Record<string, unknown>, removed: ReadonlySet<string>): Record<string, unknown> {
    return { ...root, servers: (Array.isArray(root.servers) ? root.servers : [])
        .filter(server => !removed.has(String(ownRecord(server)?.id))),
        bindings: (Array.isArray(root.bindings) ? root.bindings : [])
            .filter(binding => !removed.has(String(ownRecord(binding)?.serverId))) };
}

function inferenceMembers(raw: Readonly<Record<string, unknown>>) {
    const credential = readSavedSecretTransferSourceV1({ inferenceOpenAIKey: raw.inferenceOpenAIKey }).inferenceCredential;
    return credential ? [{ id: credential.source.kind, name: credential.displayName }] : [];
}

function readRetainedSourceMembers(raw: Readonly<Record<string, unknown>>, kind: RetainedAccountSettingsUpgradeItem['kind']): readonly unknown[] {
    const members = kind === 'profile' ? raw.profiles
        : kind === 'notification' ? raw.notificationChannelsV1
        : kind === 'acp' ? ownRecord(raw.acpCatalogSettingsV1)?.backends
        : kind === 'inference' ? inferenceMembers(raw)
        : kind === 'voice' ? listLegacyInlineVoiceCredentialsV1(raw).map(({ secretId, displayName }) => ({ id: secretId, name: displayName }))
        : ownRecord(raw.mcpServersSettingsV1)?.servers;
    return Array.isArray(members) ? members : [];
}

/** Null for a part that isn't there or holds something no version wrote: that one stays as it is. */
function readOldNotificationSettings(raw: Record<string, unknown>) {
    const stored = ownRecord(raw.notificationsSettingsV1);
    if (!stored) return null;
    const read = NotificationsSettingsV1Schema.parse(stored);
    return Object.entries(read).every(([key, value]) => !Object.hasOwn(stored, key) || stored[key] === value) ? read : null;
}

const isNewerTerminalHost = (value: unknown) => value === 'herdr_core' || value === 'agent_manager';

/** 0.2.28 kept these two hosts beside its other terminal choices; 0.3 has one place. A choice already made there wins. */
function carryNewerTerminalHosts(raw: Record<string, unknown>): Record<string, unknown> {
    const next = { ...raw };
    if (isNewerTerminalHost(raw.sessionExtendedTerminalHost)) {
        // 0.2 used it only below its other two choices.
        if ((raw.sessionTerminalHost ?? 'legacy') === 'legacy' && raw.sessionUseTmux !== true) next.sessionTerminalHost = raw.sessionExtendedTerminalHost;
        delete next.sessionExtendedTerminalHost;
    }
    const machines = Object.entries(ownRecord(raw.sessionExtendedTerminalHostByMachineId) ?? {});
    if (machines.length && machines.every(([, host]) => isNewerTerminalHost(host))) {
        // A computer set to tmux keeps it: that choice is read before this map in both versions.
        next.sessionTerminalHostByMachineId = { ...Object.fromEntries(machines), ...ownRecord(raw.sessionTerminalHostByMachineId) };
        delete next.sessionExtendedTerminalHostByMachineId;
    }
    return next;
}

/** Computers read speech only from `voiceSettingsV1`, so it holds everything 0.2 kept in `voice`. What 0.3 wrote there stays. */
function completeVoiceSettings(raw: Record<string, unknown>): Record<string, unknown> {
    if (!ownRecord(ownRecord(raw.voice)?.adapters) || Object.hasOwn(ownRecord(raw.voiceSettingsV1) ?? {}, 'providers')) return raw;
    return { ...raw, voiceSettingsV1: completeLegacyVoiceSettings(settingsParse(raw).voice, raw) };
}

function removeNotificationSourceChannels(raw: Record<string, unknown>, removed: ReadonlySet<string>): Record<string, unknown> {
    const next = { ...raw };
    const remaining = readRetainedSourceMembers(raw, 'notification').filter(channel => !removed.has(String(ownRecord(channel)?.id)));
    if (remaining.length) next.notificationChannelsV1 = remaining;
    else delete next.notificationChannelsV1;
    return next;
}

export async function deleteRetainedAccountSettingsUpgradeItem(
    scope: AccountSettingsScope, item: RetainedAccountSettingsUpgradeItem,
): Promise<boolean> {
    const capture = readRetainedAccountSettingsUpgradeCapture(scope);
    if (!capture?.items.includes(item)) return false;
    const result = await getSyncSingleton().mutateAccountSettingsOnce({
        expectedSettingsScope: capture.scope,
        expectedSettingsVersion: null,
        rebaseOnConflict: true,
        mutate: raw => {
            const matches = readRetainedSourceMembers(raw, item.kind).filter(member => ownRecord(member)?.id === item.id);
            if (!matches.length) return { settings: { ...raw }, value: undefined };
            const ids = new Set([item.id]);
            const settings = item.kind === 'profile'
                ? removeConvertedProfileSources({ ...raw }, ids, false)
                : item.kind === 'notification' ? removeNotificationSourceChannels(raw, ids)
                : item.kind === 'acp' ? removeTransferredAcpCatalogSourceV2(raw, ids)
                : item.kind === 'inference' ? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'inferenceOpenAIKey'))
                : item.kind === 'voice' ? { ...removeLegacyInlineVoiceCredentialV1(raw, item.id) }
                : { ...raw, mcpServersSettingsV1: removeMcpSourceServers(ownRecord(raw.mcpServersSettingsV1)!, ids) };
            return { settings, value: undefined };
        },
    });
    if (result.status !== 'applied') return false;
    if (readRetainedAccountSettingsUpgradeCapture(scope) === capture) {
        publishRetainedAccountSettingsUpgradeItems(capture.scope, result.settingsVersion, capture.items.filter(entry => entry !== item));
    }
    return true;
}

const githubPurpose = resolveScmHostingConnectedAccountPurposeV1(
    { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: 'github' }, GITHUB_CONNECTED_ACCOUNT_SERVICE).purpose;

/** One opened source, one Home transaction. A competing App's Settings CAS retires the same bytes. */
export async function upgradeAccountSettings(input: UpgradeSource): Promise<
    | Readonly<{ status: 'applied'; version: number; raw: Record<string, unknown> }>
    | Readonly<{ status: 'unchanged' | 'conflict' }>
> {
    const { scope, mode, material, signal } = input;
    const openSecret = (secret: SecretStringV1) => material
        ? decryptSecretValueForAccount(secret, material) ?? decryptSecretValueWithKeysV1(secret, input.settingsSecretsReadKeys ?? [])
        : decryptSecretValueWithKeysV1(secret, []);
    const { raw, source, openedVoiceCredentials } = prepareLegacyVoiceSavedSecretTransferV1(input.raw, openSecret);
    const collectionDisplay = ownRecord(raw.collectionDisplayPreferencesV1);
    const sessionWorkDisplay = ownRecord(collectionDisplay?.sessionWork);
    const carryAgentCount = raw.sessionListAgentActivityCountEnabled === true && sessionWorkDisplay?.rowLayout === undefined;
    const rawSpawnPolicy = ownRecord(raw.sessionAgentSpawnPolicyV1);
    const releasedReach = rawSpawnPolicy ? SessionAgentSpawnPolicyV1Schema.safeParse(rawSpawnPolicy).data?.machineReach : null;
    const machineDriveReach = releasedReach?.kind === 'own_machine' ? releasedReach : null;
    const hasProfiles = hasRetainedProfiles(raw);
    const providerDeclarations = readAccountProviderDeclarations({ kind: 'account' });
    const providerProfileSources = new Set(providerDeclarations.flatMap(({ definition }) =>
        (definition.legacyProfileMigrations ?? []).map(({ sourceProfileId }) => sourceProfileId)));
    const hasProfilePreferences = (Array.isArray(raw.favoriteProfiles) && raw.favoriteProfiles.some(id => providerProfileSources.has(id)))
        || Object.keys(ownRecord(raw.profileEnabledById) ?? {}).some(id => providerProfileSources.has(id));
    const retainedMcp = Object.hasOwn(raw, 'mcpServersSettingsV1') ? readRetainedMcpServerCatalogSourceV1(raw) : null;
    const hasMcp = retainedMcp?.status === 'opened'
        ? retainedMcp.strictMode || retainedMcp.catalog.servers.length > 0 || retainedMcp.catalog.bindings.length > 0
        : retainedMcp?.status === 'partial' && (retainedMcp.catalog.servers.length > 0
            || retainedMcp.strictMode && raw.mcpServersStrictMode === undefined);
    const retainedAcp = readAcpCatalogTransferSourceV2({ rawSettings: raw, sourceSettingsVersion: input.version });
    const hasAcp = retainedAcp.status === 'partial' || (retainedAcp.status === 'ready' && retainedAcp.definitions.length > 0);
    const retainedPurposes = CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1.purposes.some(root => containsSource(raw[root]))
        ? readRetainedConnectedAccountCatalogRecordV1(raw, 'purposes') : null;
    const preparedPurposes = retainedPurposes?.status === 'ready' && retainedPurposes.record.key === 'purposes'
        ? migrateLegacyAgentConnectedAccountPurposeDefaultsForActivation({ settings: raw, purposeBindings: retainedPurposes.record.value,
            agents: getResolvedAgentCatalogEntries({ enabledAgentIds: AGENT_IDS }) }) : null;
    let purposes = preparedPurposes?.status === 'ready'
        && (preparedPurposes.purposeBindings.bindings.length || preparedPurposes.purposeBindings.teamResourceSelections?.length)
        ? preparedPurposes.purposeBindings : null;
    const hasAgentChoices = purposes !== null;
    // Choices nobody can read yet move first: the row this starts would be the only one read afterwards.
    const releasedGithubAccountId = !retainedPurposes || preparedPurposes?.status === 'ready' ? input.releasedGithubAccountId : undefined;
    const hasChannels = hasUnconvertedNotificationChannelSourceV1(raw);
    const voiceRequiresProvider = resolveLegacyVoiceOpenAiChatImportState(raw, raw)?.reason === 'provider_catalog_import_required';
    const parsedSecrets = new Set<unknown>(source.secrets);
    const unreadable: SavedSecretUnreadableImportV1[] = (Array.isArray(raw.secrets) ? raw.secrets : []).flatMap(value => {
        const row = ownRecord(value);
        if (!row || typeof row.id !== 'string' || parsedSecrets.has(value)
            || typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt)) return [];
        return [{ secretId: row.id, name: typeof row.name === 'string' ? row.name : row.id, updatedAt: row.updatedAt }];
    });
    const missingProfileSecrets = new Set<string>();
    const missingMcpSecrets = new Set<string>();
    const missingNotificationSecrets = new Set<string>();
    const missingAcpSecrets = new Set<string>();
    const publishDiagnostics = (version: number, retained: Record<string, unknown>) => {
        applySavedSecretUpgradeDiagnostics(scope, unreadable);
        const members = (kind: RetainedAccountSettingsUpgradeItem['kind'], missingSecrets: ReadonlySet<string>) =>
            readRetainedSourceMembers(retained, kind).flatMap((member, index, all) => {
                const row = ownRecord(member);
                if (!row || typeof row.id !== 'string' || all.findIndex(other => ownRecord(other)?.id === row.id) !== index) return [];
                return [{ kind, id: row.id, name: typeof row.name === 'string' ? row.name : row.id,
                    reason: missingSecrets.has(row.id) ? 'secret-unavailable' : 'unreadable' } satisfies RetainedAccountSettingsUpgradeItem];
            });
        publishRetainedAccountSettingsUpgradeItems(scope, version,
            [...members('profile', missingProfileSecrets), ...members('mcp', missingMcpSecrets),
                ...members('notification', missingNotificationSecrets), ...members('acp', missingAcpSecrets),
                ...members('inference', new Set(['legacy-inference-openai-key'])),
                ...members('voice', new Set(listLegacyInlineVoiceCredentialsV1(retained).map(({ secretId }) => secretId)))]);
    };
    const keepSecret = (secret: SavedSecretUnreadableImportV1 | (typeof source.secrets)[number]) => unreadable.push({
        secretId: 'id' in secret ? secret.id : secret.secretId, name: secret.name, updatedAt: secret.updatedAt });
    const openedIds = new Set<string>();
    const openedSecrets = source.secrets.flatMap(secret => {
        const value = openSecret(secret.encryptedValue);
        // The first entry with an id that opens is the one 0.2 used; another with the same id stays, and is named.
        if (value !== null && !openedIds.has(secret.id)) { openedIds.add(secret.id); return [{ secret, value }]; }
        keepSecret(secret);
        return [];
    });
    const unchanged = () => {
        signal?.throwIfAborted();
        publishDiagnostics(input.version, raw);
        return { status: 'unchanged' as const };
    };
    if (!carryAgentCount && !openedSecrets.length && !hasProfiles && !hasProfilePreferences && !hasMcp && !hasAcp && !purposes && !releasedGithubAccountId && !hasChannels
        && !voiceRequiresProvider && !openedVoiceCredentials.length && !source.inferenceCredential && !machineDriveReach
        && sameStrictJsonValue(completeVoiceSettings(carryNewerTerminalHosts(raw)), input.raw)) return unchanged();
    const captured = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    let unanswered = false;
    const context = { ...captured, request: async (path: string, init?: RequestInit, options?: Parameters<typeof captured.request>[2]) => {
        try {
            const response = await captured.request(path, init, options);
            if (NO_ANSWER_STATUSES.has(response.status)) unanswered = true;
            return response;
        } catch (error) { unanswered = true; throw error; }
    } };
    try {
        // The row that starts with the choices for Agents is the only one read afterwards, so it asks for this account itself.
        const githubAccountId = releasedGithubAccountId ?? (purposes
            ? (await readAccountProfileForAdmission(context.credentials, context.request, signal, { includeRepairCandidates: true })).releasedGithubAccountId
            : undefined);
        const purposesBefore = purposes ?? emptyConnectedAccountCatalogRecordV1('purposes').value;
        if (githubAccountId && 'bindings' in purposesBefore
            && ![...purposesBefore.bindings, ...purposesBefore.teamResourceSelections ?? []].some(({ purpose }) => sameStrictJsonValue(purpose, githubPurpose))) {
            purposes = { ...purposesBefore, bindings: [...purposesBefore.bindings, { purpose: githubPurpose,
                target: { kind: 'account', account: { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: githubAccountId } } }] };
        }
        const custody = mode === 'plain' ? inspectUiDeploymentBrokerProfileCustody(scope.serverId, captured) : undefined;
        const canCreateSavedSecret = !custody || custody.kind === 'none' || !custody.cloud;
        const usesSecrets = openedSecrets.length > 0 || openedVoiceCredentials.length > 0 || source.inferenceCredential !== undefined
            || hasProfiles || hasProfilePreferences || hasMcp || hasAcp || hasChannels || voiceRequiresProvider;
        const [secretMetadata, profileCatalog, artifacts, mcpRow, purposesRow, channelRow, acpRow, providerRow] = await Promise.all([
            usesSecrets ? readSavedSecretCatalogMetadataInContext(context, signal) : null,
            hasProfiles ? readProfileCatalogInContext(context, signal) : null,
            hasProfiles ? loadAiLaunchProfileArtifacts(raw.profiles, context.workflowArtifacts, signal) : new Map(),
            hasMcp ? readMcpServerCatalogRowInContext(context, signal) : null,
            purposes ? readConnectedAccountCatalogRowInContext(context, 'purposes', signal) : null,
            hasChannels ? readNotificationChannelCatalogRowInContext({ ...context, isCurrent: context.accountLifetime.isCurrent }, signal) : null,
            hasAcp ? readAcpCatalogRowInContext(context, signal) : null,
            voiceRequiresProvider || hasProfiles || hasProfilePreferences ? readProviderCatalogRowInContext(context, signal) : null,
        ]);
        if (unanswered) throw new AccountSettingsUpgradeUnreachable();
        if (profileCatalog && profileCatalog.status !== 'ready') throw new Error('settings-upgrade-profile-catalog-unavailable');
        if (mode === 'e2ee' && !input.encryption) throw new Error('settings-upgrade-encryption-unavailable');
        const { material, writePolicy } = await input.admitWrite();
        const revisions = new Map<string, number>();
        const unusableResourceIds = new Set<string>();
        if (secretMetadata && !secretMetadata.ok) throw new Error('settings-upgrade-saved-secret-catalog-unavailable');
        for (const entry of secretMetadata?.resources ?? []) {
            if ('ref' in entry) {
                const usable = entry.capabilities.use && entry.materialStatus === 'ready' && entry.revision !== null;
                if (usable) revisions.set(entry.ref, entry.revision!);
                // Another person's secret under an id of ours is not our older one: that one stays, and is named.
                if (!usable || entry.relationship !== 'owner') {
                    const parsed = parseSavedSecretRefV1(entry.ref);
                    if (parsed.kind === 'shared_resource') unusableResourceIds.add(parsed.resourceId);
                }
            } else if ('repair' in entry && entry.repair) unusableResourceIds.add(entry.repair.resourceId);
        }
        const canTransferResource = (resourceId: string) => !unusableResourceIds.has(resourceId)
            && (canCreateSavedSecret || revisions.has(formatSharedSavedSecretRefV1(resourceId)));
        const channelSource = hasChannels ? prepareLegacyNotificationChannelCatalogV1({ accountId: scope.accountId, raw,
            settingsSecretsReadKeys: material ? input.settingsSecretsReadKeys ?? [] : [] }) : null;
        if (channelSource?.status === 'partial') {
            for (const diagnostic of channelSource.diagnostics) {
                if (diagnostic.reason === 'secret-unavailable') missingNotificationSecrets.add(diagnostic.channelId);
            }
        }
        if (channelSource && channelSource.status !== 'unavailable') for (const channel of channelSource.record.channels) {
            if (channel.kind !== 'webhook' || !channel.signingSecretRef) continue;
            const signing = parseSavedSecretRefV1(channel.signingSecretRef);
            if (signing.kind === 'shared_resource' && !canTransferResource(signing.resourceId)) missingNotificationSecrets.add(channel.id);
        }
        const existingChannels = channelRow?.status === 'present'
            ? openNotificationChannelCatalogContentV1({ ...input, material, content: channelRow.content }) : null;
        const openedChannels = existingChannels?.status === 'opened' ? existingChannels.record.channels : [];
        // A 0.3 webhook whose own secret can't be used now holds back the older webhooks, and nothing else.
        const channelsReady = channelRow?.status === 'absent' || existingChannels?.status === 'opened'
            && listNotificationChannelSavedSecretRefsV1({ v: 1, channels: openedChannels }).every(ref => revisions.has(ref));
        const acceptedChannels = channelsReady
            ? channelSource?.status === 'ready' || channelSource?.status === 'partial'
                ? channelSource.record.channels.filter(channel => !openedChannels.some(current => current.id === channel.id)
                    && (channelSource.status !== 'partial' || !channelSource.diagnostics.some(problem => problem.channelId === channel.id))
                    && !missingNotificationSecrets.has(channel.id))
                : []
            : [];
        const signingRefs = new Set(listNotificationChannelSavedSecretRefsV1({ v: 1, channels: acceptedChannels }));
        const signingSecrets = channelSource?.status === 'ready' || channelSource?.status === 'partial'
            ? channelSource.signingSecrets.filter(secret => signingRefs.has(formatSharedSavedSecretRefV1(secret.resourceId))) : [];
        let ownerSealer: ReturnType<typeof captureOwnerSavedSecretResourceSealer> | undefined;
        const savedSecrets: SharedSavedSecretCreateInputV1[] = [];
        const retiredSecrets = new Set<unknown>();
        const remap = new Map<string, string>();
        const historyTransfers: AccountSettingsHistorySavedSecretTransferV1[] = [];
        /** A row this person already has in 0.3 is the current one: the older copy only retires. */
        const addResource = async (resourceId: string, name: string, kind: SharedSavedSecretCreateInputV1['kind'], value: string) => {
            const ref = formatSharedSavedSecretRefV1(resourceId);
            if (revisions.has(ref)) return ref;
            const content = { v: 1 as const, name, kind, value };
            const sealForOwner = mode === 'e2ee' && input.encryption
                ? await (ownerSealer ??= captureOwnerSavedSecretResourceSealer(context, input.encryption)) : null;
            const key = sealForOwner ? getRandomBytes(32) : null;
            try {
                const storedContent = key ? sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee',
                    resourceDataKey: key, content, randomBytes: getRandomBytes })
                    : sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content });
                const keyEnvelopes = sealForOwner && key ? [await sealForOwner(key)] : undefined;
                savedSecrets.push({ resourceId, displayName: name, kind, encryptionMode: mode,
                    storedContent, ...(keyEnvelopes ? { keyEnvelopes } : {}) });
            } finally { key?.fill(0); }
            revisions.set(ref, 1);
            return ref;
        };
        let nextVoiceSettings = raw.voiceSettingsV1;
        for (const { secret, value } of openedSecrets) {
            const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
                source: { kind: 'personal-saved-secret', secretId: secret.id } });
            if (!canTransferResource(resourceId)) { keepSecret(secret); continue; }
            if (nextVoiceSettings !== undefined) {
                try {
                    // This is the Settings-owned Voice binding. Profile/MCP/ACP references follow their rows.
                    nextVoiceSettings = promotePersonalSavedSecretReference({ voiceSettingsV1: nextVoiceSettings, secrets: [secret] }, {
                        secretId: secret.id, expectedUpdatedAt: secret.updatedAt, sharedSecretRef: formatSharedSavedSecretRefV1(resourceId),
                    }).settings.voiceSettingsV1;
                } catch (error) {
                    if (error instanceof AccountSettingsSavedSecretMutationError) { keepSecret(secret); continue; }
                    throw error;
                }
            }
            const ref = await addResource(resourceId, secret.name, secret.kind, value);
            remap.set(secret.id, ref);
            retiredSecrets.add(secret);
            historyTransfers.push({ savedSecretId: secret.id, resourceId, expectedRevision: revisions.get(ref)! });
        }
        for (const secret of signingSecrets) {
            // A secret that is already there may have changed since; it proves nothing about an older version.
            const alreadyThere = revisions.has(formatSharedSavedSecretRefV1(secret.resourceId));
            const ref = await addResource(secret.resourceId, secret.displayName, secret.kind, secret.value);
            const channel = acceptedChannels.find(channel => channel.kind === 'webhook' && channel.signingSecretRef === ref);
            if (channel && !alreadyThere) historyTransfers.push({ source: { kind: 'notification-channel-signing-secret', channelId: channel.id },
                resourceId: secret.resourceId, expectedRevision: revisions.get(ref)! });
        }

        const providerContributions = providerDeclarations.map(provider => provider.definition);
        const profileOptions = { artifactsById: artifacts, providerContributions };
        const profiles = hasProfiles ? prepareLegacyProfileRecordsV1(raw, profileOptions) : null;
        const inlineSecrets = new Map<string, readonly { id: string; source: Extract<SavedSecretImportSourceV1, { kind: 'profile-environment-variable' }>;
            name: string; value: string }[]>();
        const inlineProfileIds = new Set(profiles?.diagnostics.flatMap(diagnostic => 'profileId' in diagnostic
            && diagnostic.profileId && diagnostic.reason === 'inline-secret-requires-promotion' ? [diagnostic.profileId] : []));
        const readyInlineProfiles = [];
        if (inlineProfileIds.size && Array.isArray(raw.profiles)) {
            for (const row of readLegacyProfileRecordsV1(raw, profileOptions).records) {
                if (!inlineProfileIds.has(row.id) || row.definition.kind !== 'legacy') continue;
                const { profile } = row.definition;
                const envNames = listLegacyAiLaunchProfileUnpromotedCredentialEnvironmentVariableNamesV1(profile, providerContributions);
                const rawBindings = ownRecord(raw.secretBindingsByProfileId)?.[row.id];
                let selected: Readonly<Record<string, unknown>> = {
                    profiles: raw.profiles.filter(candidate => ownRecord(candidate)?.id === row.id),
                    secretBindingsByProfileId: rawBindings === undefined ? {} : { [row.id]: rawBindings },
                    profileEnabledById: { [row.id]: row.enabled },
                    promptStacksV1: { v: 1, surfaces: { profilesById: { [row.id]: row.promptStack } } },
                };
                const literals = [];
                try {
                    for (const envName of envNames) {
                        const source = { kind: 'profile-environment-variable' as const, profileId: row.id, envName };
                        const id = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source });
                        if (!canTransferResource(id)) { missingProfileSecrets.add(row.id); break; }
                        const converted = promoteProfileEnvironmentVariableSavedSecretReferenceV1(selected, { source,
                            sharedSecretRef: formatSharedSavedSecretRefV1(id) });
                        selected = converted.settings;
                        literals.push({ id, source, name: profile.name, value: converted.value });
                    }
                } catch (error) {
                    if (error instanceof AccountSettingsSavedSecretMutationError) continue;
                    throw error;
                }
                if (missingProfileSecrets.has(row.id)) continue;
                const prepared = prepareLegacyProfileRecordsV1(selected, profileOptions);
                if (prepared.status !== 'complete' || prepared.records.length !== 1) continue;
                readyInlineProfiles.push(prepared.records[0]!);
                inlineSecrets.set(row.id, literals);
            }
        }
        const existingMcp = mcpRow?.status === 'present'
            ? openMcpServerCatalogContentV1({ mode, material, content: mcpRow.content }) : null;
        const mcpSource = retainedMcp && retainedMcp.status !== 'unavailable'
            && (mcpRow?.status === 'absent' || existingMcp?.status === 'opened') ? retainedMcp : null;
        // 0.2 let a person delete a secret something else kept naming. What named it moves with that one requirement
        // unfilled: a start then says which secret is missing.
        const storedSecretIds = new Set([...(Array.isArray(raw.secrets) ? raw.secrets : []).map(secret => ownRecord(secret)?.id),
            ...listLegacyInlineVoiceCredentialsV1(raw).map(({ secretId }) => secretId)]);
        const isDeletedSecret = (ref: string) => {
            const parsed = parseSavedSecretRefV1(ref);
            if (parsed.kind !== 'personal' || storedSecretIds.has(parsed.personalId)) return false;
            const moved = parseSavedSecretRefV1(resourceRefForPersonalSecret(parsed.personalId));
            return moved.kind === 'shared_resource' && !unusableResourceIds.has(moved.resourceId)
                && !revisions.has(formatSharedSavedSecretRefV1(moved.resourceId));
        };
        const withoutDeleted = <T extends string | null>(bindings: Readonly<Record<string, T>>) =>
            Object.fromEntries(Object.entries(bindings).filter(([, ref]) => ref === null || !isDeletedSecret(ref)));
        const readPendingProfile = (stored: ProfileRecordV1) => {
            const record = { ...stored, secretBindings: withoutDeleted(stored.secretBindings) };
            const bindings = readEffectiveProfileSecretBindingsV1(record, { artifactsById: artifacts });
            return { record, bindings: bindings && withoutDeleted(bindings) };
        };
        const pendingProfiles = [...(profiles?.records ?? []), ...readyInlineProfiles].map(readPendingProfile);
        const acpSource = retainedAcp.status === 'ready' || retainedAcp.status === 'partial' ? retainedAcp : null;
        const existingAcp = acpRow?.status === 'present' ? openAcpCatalogContentV1({ mode, material, content: acpRow.content }) : null;
        const providerContent = providerRow?.status === 'present'
            ? openProviderConnectionsContentV1({ mode, material, content: providerRow.content }) : null;
        const providerCatalog = providerRow?.status === 'absent' ? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1
            : providerContent?.status === 'opened' ? providerContent.catalog : null;
        const chatCredential = voiceRequiresProvider ? source.legacyChatCredential : undefined;
        const chatResourceId = chatCredential?.source.kind === 'personal-saved-secret'
            ? deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source: chatCredential.source }) : undefined;
        const chatValue = chatCredential && chatResourceId && canTransferResource(chatResourceId)
            ? openSecret(chatCredential.encryptedValue) : null;
        const chatBinding = voiceRequiresProvider ? readLegacyVoiceOpenAiChatSavedSecretRef(raw) : undefined;
        const chatRef = chatBinding ? resourceRef(chatBinding) : undefined;
        function resourceRefForPersonalSecret(secretId: string): string {
            return formatSharedSavedSecretRefV1(deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
                source: { kind: 'personal-saved-secret', secretId } }));
        }
        function resourceRef(ref: string): string {
            const parsed = parseSavedSecretRefV1(ref);
            return parsed.kind === 'shared_resource' || isDeletedSecret(ref) ? ref : resourceRefForPersonalSecret(parsed.personalId);
        }
        const isUnusable = (ref: string) => {
            const parsed = parseSavedSecretRefV1(ref);
            return parsed.kind === 'shared_resource' && unusableResourceIds.has(parsed.resourceId);
        };
        const referencesReady = (refs: readonly string[]) => refs.every(ref => {
            const moved = resourceRef(ref);
            return revisions.has(moved) && (moved === ref || !isUnusable(moved));
        });
        const capture = (refs: readonly string[]) => {
            const referencedSavedSecretIds = [...new Set(refs.map(ref => resourceRef(ref)))];
            const savedSecretRevisions = referencedSavedSecretIds.flatMap(ref => {
                const parsed = parseSavedSecretRefV1(ref);
                return parsed.kind === 'shared_resource' ? [{ resourceId: parsed.resourceId, expectedRevision: revisions.get(ref)! }] : [];
            });
            return { referencedSavedSecretIds, savedSecretRevisions };
        };

        let next = { ...raw };
        let nextProviderCatalog = providerCatalog;
        const providerProfileIds = new Set<string>();
        const profileIds = new Set([...(profileCatalog?.records.map(({ record }) => record.id) ?? []),
            ...(profileCatalog?.tombstones?.map(row => row.id) ?? [])]);
        const defaults = ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema.safeParse(raw.providerDefaultModelSelectionsByAgentTargetKeyV1 ?? {});
        if (providerCatalog && defaults.success && (hasProfiles || hasProfilePreferences)
            && referencesReady(listProviderConnectionsCatalogSavedSecretRefsV1(providerCatalog).map(reference => reference.secretId))) {
            const settings = composeProviderSettingsV1(providerCatalog, defaults.data);
            const providers = new Map(providerDeclarations.map(provider => [provider.contributionKey, provider]));
            const allocatedConnectionIdsBySourceProfileId = Object.fromEntries(providerDeclarations.flatMap(({ definition }) =>
                (definition.legacyProfileMigrations ?? []).map(({ sourceProfileId }) => [sourceProfileId, `legacy-profile-${sourceProfileId}`])));
            const authoringMemory = { lastUsedProfile: null };
            const classified = buildLegacyProfileMigrationContext({ rawSettings: raw, providerSettings: settings, authoringMemory,
                providersByContributionKey: providers, allocatedConnectionIdsBySourceProfileId, migratedAt: Date.now() });
            const bindingsByProfile = new Map(pendingProfiles.map(({ record, bindings }) => [record.id, bindings]));
            const pendingCustomProfileIds = classified.pendingCustomProfileIds.filter(id => !profileIds.has(id) && bindingsByProfile.has(id));
            const candidates = classified.candidates.flatMap(candidate => {
                if (candidate.kind !== 'connection' || profileIds.has(candidate.sourceProfileId) || inlineProfileIds.has(candidate.sourceProfileId)) return [];
                const bindings = bindingsByProfile.get(candidate.sourceProfileId) ?? {};
                const providerBindings = Object.entries(withoutDeleted(candidate.secretBindings?.account ?? {}));
                if (!referencesReady([...Object.values(bindings), ...providerBindings.map(([, ref]) => ref)])) return [];
                const { secretBindings: _stored, ...connection } = candidate;
                return [{ ...connection, ...(providerBindings.length ? { secretBindings: { account: Object.fromEntries(
                    providerBindings.map(([slot, ref]) => [slot, resourceRef(ref)])) } } : {}) }];
            });
            if (candidates.length || pendingCustomProfileIds.length) {
                const context = classifyLegacyProfileMigrationConflictsV1(settings, { ...classified, candidates, pendingCustomProfileIds });
                const migrated = migrateLegacyAiLaunchProfilesV1(raw, settings, context, authoringMemory);
                if (migrated.ok) {
                    for (const outcome of migrated.outcomes) if (outcome.kind === 'connection') providerProfileIds.add(outcome.sourceProfileId);
                    const destination = splitProviderSettingsV1(migrated.providerSettings);
                    nextProviderCatalog = destination.catalog;
                    next = { ...migrated.settings, providerDefaultModelSelectionsByAgentTargetKeyV1: destination.defaults };
                }
            }
        }
        if (source.inferenceCredential) {
            const credential = source.inferenceCredential;
            const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source: credential.source });
            if (canTransferResource(resourceId)) {
                const ref = await addResource(resourceId, credential.displayName, credential.kind, credential.value);
                historyTransfers.push({ source: credential.source, resourceId, expectedRevision: revisions.get(ref)! });
                delete next.inferenceOpenAIKey;
            }
        }
        for (const { credential, identity, value } of openedVoiceCredentials) {
            const { secretId } = identity;
            const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source: identity });
            if (!canTransferResource(resourceId)) continue;
            const ref = formatSharedSavedSecretRefV1(resourceId);
            const personal = source.secrets.find(secret => secret.id === secretId);
            const voice = { voice: next.voice, voiceSettingsV1: nextVoiceSettings, secrets: personal ? [personal] : [] };
            try {
                const converted = promoteLegacyVoiceSavedSecretReferenceV1(voice, { credential, sharedSecretRef: ref }, { profileRecords: [] });
                next.voice = converted.settings.voice;
                nextVoiceSettings = converted.settings.voiceSettingsV1;
            } catch (error) {
                if (error instanceof AccountSettingsSavedSecretMutationError) continue;
                throw error;
            }
            if (remap.has(secretId)) continue;
            remap.set(secretId, await addResource(resourceId, personal?.name ?? credential.displayName, personal?.kind ?? credential.kind, value));
            historyTransfers.push({ savedSecretId: secretId, resourceId, expectedRevision: revisions.get(ref)! });
        }
        if (Array.isArray(raw.secrets) && retiredSecrets.size) {
            const remaining = raw.secrets.filter(secret => !retiredSecrets.has(secret));
            if (remaining.length) next.secrets = remaining;
            else delete next.secrets;
        }
        if (carryAgentCount) {
            // The row this person sees by the density chosen on 0.2, with the count before the progress.
            const row = resolveSessionRowLayout(readSessionRowLayout(settingsParse(raw).collectionDisplayPreferencesV1));
            const withCount = (parts: typeof row.top) => parts.flatMap(part => part === 'progress' ? ['agents' as const, part] : [part]);
            const rowLayout: SessionRowLayout = { preset: 'custom', custom: {
                ...row, top: withCount(row.top), middle: withCount(row.middle), hidden: row.hidden.filter(part => part !== 'agents'),
            } };
            next.collectionDisplayPreferencesV1 = { ...collectionDisplay, sessionWork: { ...sessionWorkDisplay, rowLayout } };
            delete next.sessionListAgentActivityCountEnabled;
        }
        if (nextVoiceSettings !== raw.voiceSettingsV1) next.voiceSettingsV1 = nextVoiceSettings;
        const mutations: ProfileRowMutationV1[] = [];
        const convertedProfiles = new Set<string>();
        const profileInputs = providerProfileIds.size ? [
            ...pendingProfiles.filter(({ record }) => !providerProfileIds.has(record.id)),
            ...prepareLegacyProfileRecordsV1(next, profileOptions).records.filter(record => providerProfileIds.has(record.id))
                .map(readPendingProfile),
        ] : pendingProfiles;
        const retireTypedKeys = (typed: NonNullable<ReturnType<typeof inlineSecrets.get>>) => {
            for (const { id, source } of typed) {
                const expectedRevision = revisions.get(formatSharedSavedSecretRefV1(id));
                if (expectedRevision !== undefined) historyTransfers.push({ source, resourceId: id, expectedRevision });
            }
        };
        for (const { record, bindings } of profileInputs) {
            const inline = inlineSecrets.get(record.id) ?? [];
            if (profileIds.has(record.id)) { convertedProfiles.add(record.id); retireTypedKeys(inline); continue; }
            const inlineRefs = new Set(inline.map(secret => formatSharedSavedSecretRefV1(secret.id)));
            if (bindings && !referencesReady(Object.values(bindings).filter(ref => !inlineRefs.has(ref)))) {
                missingProfileSecrets.add(record.id);
                continue;
            }
            if (!bindings) continue;
            const converted: ProfileRecordV1 = { ...record,
                secretBindings: { ...record.secretBindings, ...Object.fromEntries(Object.entries(bindings).map(([name, ref]) => [name, resourceRef(ref)])) } };
            const definition = record.definition;
            const artifact = definition.kind === 'artifact' ? artifacts.get(definition.artifactId) : null;
            if (definition.kind === 'artifact' && !artifact?.revision) continue;
            const artifactRevision = definition.kind === 'artifact' && artifact?.revision
                ? { artifactId: definition.artifactId, ...artifact.revision } : null;
            const content = sealProfileRecordContentV1({ mode, material, writePolicy,
                record: converted, providerContributions, randomBytes: getRandomBytes });
            for (const secret of inline) await addResource(secret.id, secret.name, 'apiKey', secret.value);
            retireTypedKeys(inline);
            mutations.push({ id: record.id, expectedRevision: 'absent', operation: 'import', content, artifactRevision, ...capture(Object.values(bindings)) });
            convertedProfiles.add(record.id);
        }
        if (convertedProfiles.size) next = removeConvertedProfileSources(next, convertedProfiles,
            profiles?.status === 'complete' && !profiles.records.some(record =>
                !convertedProfiles.has(record.id) && !providerProfileIds.has(record.id)));
        else if (providerProfileIds.size && profiles?.status === 'complete' && profiles.records.every(record => providerProfileIds.has(record.id))) {
            next = removeConvertedProfileSources(next, providerProfileIds, true);
        }

        let mcpMutation: NonNullable<ReturnType<typeof AccountSettingsUpgradeInputV1Schema.parse>['catalogMutations']>['mcp'];
        if (mcpSource) {
            // The choice holds for every server, so it moves even when none can.
            if (next.mcpServersStrictMode === undefined) next = { ...next, mcpServersStrictMode: mcpSource.strictMode };
            const existing = existingMcp?.status === 'opened' ? existingMcp.catalog : undefined;
            const existingIds = new Set(existing?.servers.map(server => server.id));
            const keptRefs = (refs: readonly string[]) => refs.filter(ref => !isDeletedSecret(ref));
            // A rule nobody can read may limit its server, so that server stays with it.
            const rawRules = ownRecord(raw.mcpServersSettingsV1)?.bindings;
            const unreadableRuleServers = new Set((mcpSource.status === 'partial' ? mcpSource.diagnostics : []).map(({ path }) => {
                const index = /^bindings\[(\d+)\]$/.exec(path)?.[1];
                return index && Array.isArray(rawRules) ? ownRecord(rawRules[Number(index)])?.serverId : undefined;
            }));
            const accepted = mcpSource.catalog.servers.filter(server => {
                if (existingIds.has(server.id) || unreadableRuleServers.has(server.id)) return false;
                const refs = listMcpServerCatalogSavedSecretRefsV1({ v: 1, servers: [server], bindings: [] }).map(reference => reference.secretId);
                if (!referencesReady(keptRefs(refs))) missingMcpSecrets.add(server.id);
                return !missingMcpSecrets.has(server.id);
            });
            const acceptedIds = new Set(accepted.map(server => server.id));
            const retiredIds = new Set([...acceptedIds, ...existingIds]);
            const remainingSource = removeMcpSourceServers(ownRecord(raw.mcpServersSettingsV1) ?? {}, retiredIds);
            const remaining = readRetainedSourceMembers({ mcpServersSettingsV1: remainingSource }, 'mcp');
            if (mcpSource.catalog.servers.some(server => retiredIds.has(server.id)) || !remaining.length) {
                const acceptedCatalog: McpServerCatalogV1 = { v: 1, servers: accepted,
                    bindings: mcpSource.catalog.bindings.filter(binding => acceptedIds.has(binding.serverId)) };
                const references = listMcpServerCatalogSavedSecretRefsV1(acceptedCatalog);
                const transferred = remapMcpServerCatalogSavedSecretReferencesV1(acceptedCatalog,
                    Object.fromEntries(references.map(reference => [reference.secretId, resourceRef(reference.secretId)])));
                const catalog: McpServerCatalogV1 = existing ? { ...existing,
                    servers: [...existing.servers, ...transferred.servers], bindings: [...existing.bindings, ...transferred.bindings] }
                    : transferred;
                const refs = listMcpServerCatalogSavedSecretRefsV1(catalog).map(reference => reference.secretId);
                if (referencesReady(keptRefs(refs))) {
                    if (!remaining.length) delete next.mcpServersSettingsV1;
                    else next.mcpServersSettingsV1 = remainingSource;
                    const expectedRevision = mcpRow?.status === 'present' ? mcpRow.revision : 'absent';
                    if (accepted.length || !existing) mcpMutation = { expectedRevision, ...capture(refs),
                        ...(expectedRevision === 'absent' ? { sourceSettingsVersion: input.version } : {}),
                        content: sealMcpServerCatalogContentV1({ mode, material, writePolicy, catalog, randomBytes: getRandomBytes }) };
                }
            }
        }
        const catalogMutations: NonNullable<AccountSettingsUpgradeInputV1['catalogMutations']> = mcpMutation ? { mcp: mcpMutation } : {};
        if (nextProviderCatalog && voiceRequiresProvider && (!chatRef || (chatValue !== null && !isUnusable(chatRef)) || referencesReady([chatBinding!]))) {
            const voice = prepareLegacyVoiceOpenAiChatConnection(raw, chatRef);
            const prepared = voice && prepareProviderConnectionImportV1(nextProviderCatalog, voice.candidate);
            if (voice && prepared?.status === 'prepared') {
                const refs = listProviderConnectionsCatalogSavedSecretRefsV1(prepared.catalog).map(reference => reference.secretId);
                if (referencesReady(refs.filter(ref => chatValue === null || ref !== chatRef))) {
                    if (chatCredential && chatResourceId && chatValue !== null && chatRef && !revisions.has(chatRef)) {
                        await addResource(chatResourceId, chatCredential.displayName, chatCredential.kind, chatValue);
                    }
                    const expectedRevision = chatRef ? revisions.get(chatRef) : undefined;
                    if (chatCredential?.source.kind === 'personal-saved-secret' && chatRef && expectedRevision !== undefined && !remap.has(chatCredential.source.secretId)) {
                        historyTransfers.push({ savedSecretId: chatCredential.source.secretId, expectedRevision,
                            resourceId: deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source: chatCredential.source }) });
                    }
                    const current = settingsParse(next).voice;
                    const local = readLocalConversationVoiceSettings(current);
                    const updated = writeLocalConversationVoiceSettings(current, { ...local, agent: { ...local.agent, providerChat: voice.providerChat } });
                    next = { ...retireLegacyVoiceOpenAiChatConfig(next), voiceSettingsV1: completeLegacyVoiceSettings(updated, next) };
                    nextProviderCatalog = prepared.catalog;
                }
            }
        }
        if (providerRow && nextProviderCatalog && nextProviderCatalog !== providerCatalog) {
            const expectedRevision = providerRow.status === 'present' ? providerRow.revision : 'absent';
            const refs = listProviderConnectionsCatalogSavedSecretRefsV1(nextProviderCatalog).map(reference => reference.secretId);
            catalogMutations.providerConnections = { expectedRevision,
                ...(expectedRevision === 'absent' ? { sourceSettingsVersion: input.version } : {}),
                content: sealProviderConnectionsContentV1({ ...input, material, writePolicy, randomBytes: getRandomBytes, catalog: nextProviderCatalog }),
                ...capture(refs) };
        }
        if (acpSource && acpRow && (acpRow.status === 'absent' || existingAcp?.status === 'opened')) {
            const current = existingAcp?.status === 'opened' ? existingAcp.record.definitions : [];
            const refs = new Map(listAcpCatalogSavedSecretRefsV1({ v: 1, definitions: [...acpSource.definitions] })
                .filter(({ secretId }) => !isDeletedSecret(secretId) && referencesReady([secretId]))
                .map(({ secretId }) => [secretId, resourceRef(secretId)]));
            const prepared = prepareAcpCatalogTransferV2({ rawSettings: raw, sourceSettingsVersion: input.version, savedSecretRefs: refs });
            const readable = prepared.status === 'ready' || prepared.status === 'partial' ? prepared.record.definitions : [];
            // A different 0.3 Agent already has the name: the older one stays and is named.
            const moved = readable.filter(definition => !current.some(existing => existing.name === definition.name && existing.id !== definition.id));
            const added = moved.filter(definition => !current.some(existing => existing.id === definition.id));
            const record = { v: 1 as const, definitions: [...current, ...added] };
            const references = listAcpCatalogSavedSecretRefsV1(record).map(reference => reference.secretId);
            for (const definition of acpSource.definitions) if (!readable.some(({ id }) => id === definition.id)) missingAcpSecrets.add(definition.id);
            // A 0.3 Agent whose own secret can't be used now holds back the older Agents, and nothing else.
            if (referencesReady(references)) {
                const withoutRetired = removeTransferredAcpCatalogSourceV2(raw, new Set([...moved, ...current].map(definition => definition.id)));
                if (Object.hasOwn(withoutRetired, 'acpCatalogSettingsV1')) next = { ...next, acpCatalogSettingsV1: withoutRetired.acpCatalogSettingsV1 };
                else delete next.acpCatalogSettingsV1;
                // Even with nothing to move the row begins here, so the person can add a custom Agent beside what stayed.
                if (added.length || acpRow.status === 'absent') {
                    catalogMutations.acp = { ...(acpRow.status === 'present' ? { expectedRevision: acpRow.revision } : {
                        expectedRevision: 'absent' as const, source: 'predecessor' as const, sourceSettingsVersion: input.version,
                        settingsCleanup: { expectedSettingsVersion: input.version,
                            nextSettings: (await input.seal(withoutRetired)).content },
                    }), content: sealAcpCatalogContentV1({ ...input, material, writePolicy, randomBytes: getRandomBytes, record }), ...capture(references) };
                }
            }
        }
        if (purposes && (purposesRow?.status === 'absent' || purposesRow?.status === 'present')) {
            const existing = purposesRow.status === 'present'
                ? openConnectedAccountCatalogContentV1({ ...input, material, key: 'purposes', content: purposesRow.content }) : null;
            const merged = existing?.status === 'opened' && existing.record.key === 'purposes'
                ? migrateLegacyAgentConnectedAccountPurposeDefaultsForActivation({ settings: raw,
                    purposeBindings: existing.record.value, agents: getResolvedAgentCatalogEntries({ enabledAgentIds: AGENT_IDS }) }) : null;
            // A row that is already there holds the person's own choices, also a GitHub account taken back.
            const value = purposesRow.status === 'absent' ? purposes : hasAgentChoices && merged?.status === 'ready' ? merged.purposeBindings : null;
            if (value) {
                catalogMutations.connectedPurposes = { expectedRevision: purposesRow.status === 'absent' ? 'absent' : purposesRow.revision,
                    ...(purposesRow.status === 'absent' ? { sourceSettingsVersion: input.version } : {}),
                    content: sealConnectedAccountCatalogContentV1({ ...input, material, writePolicy, record: { key: 'purposes', value }, randomBytes: getRandomBytes }),
                    ...capture([]) };
                if (hasAgentChoices) next = removeTransferredConnectedAccountCatalogSourcesV1(next, ['purposes']);
            }
        }
        let notificationChannelMutation: AccountSettingsUpgradeInputV1['notificationChannelMutation'];
        if (channelsReady && channelRow && (channelRow.status === 'present' || channelRow.status === 'absent')) {
            const current = openedChannels;
            if (acceptedChannels.length) {
                const record = { v: 1 as const, channels: [...current, ...acceptedChannels] };
                const references = [...new Set(listNotificationChannelSavedSecretRefsV1(record))];
                notificationChannelMutation = { expectedRevision: channelRow.status === 'present' ? channelRow.revision : 'absent',
                    ...(channelRow.status === 'absent' ? { sourceSettingsVersion: input.version } : {}),
                    content: sealNotificationChannelCatalogContentV1({ ...input, material, writePolicy, record, randomBytes: getRandomBytes }),
                    savedSecretRevisions: references.map(resourceRef => ({ resourceRef, revision: revisions.get(resourceRef)! })) };
            }
            const oldNotifications = readOldNotificationSettings(raw);
            if (oldNotifications) next.attentionDeliveryPolicyV1 = readAccountAttentionDeliveryPolicy(raw);
            const retiredIds = new Set([...acceptedChannels, ...current].map(channel => channel.id));
            if (channelSource?.status === 'ready' && channelSource.record.channels.every(channel => retiredIds.has(channel.id))) {
                delete next.notificationChannelsV1;
                if (oldNotifications?.readyIncludeMessageText) next.notificationsSettingsV1 = LEGACY_NOTIFICATION_REPLY_TEXT_CHOICE_V1;
                else if (oldNotifications) delete next.notificationsSettingsV1;
            } else if (Array.isArray(raw.notificationChannelsV1)) next = removeNotificationSourceChannels(next, retiredIds);
        }
        next = completeVoiceSettings(carryNewerTerminalHosts(next));
        if (!savedSecrets.length && !mutations.length && !Object.keys(catalogMutations).length
            && !notificationChannelMutation && !machineDriveReach && sameStrictJsonValue(next, input.raw)) return unchanged();

        if (machineDriveReach && rawSpawnPolicy) {
            const policy = { ...rawSpawnPolicy };
            delete policy.machineReach;
            delete policy.allowCrossMachine;
            next.sessionAgentSpawnPolicyV1 = policy;
        }
        const settingsHistory = historyTransfers.length ? await prepareAccountSettingsHistoryUpgrade({
            credentials: context.credentials, encryption: input.encryption, settingsScope: scope, settingsVersion: input.version,
            savedSecretTransfers: historyTransfers, signingSecrets, settingsSecretsReadKeys: material ? input.settingsSecretsReadKeys ?? [] : [],
            ...(notificationChannelMutation ? { notificationChannelsRevision: notificationChannelMutation.expectedRevision === 'absent'
                ? 0 : notificationChannelMutation.expectedRevision + 1 } : {}),
            requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent, signal },
        }) : null;
        const { content, sealedRaw } = await input.seal(next);
        const remotePolicy = await createRemoteAlertPolicyWriteback(captured).prepare(raw, sealedRaw, true);
        context.assertCurrent();
        if (unanswered) throw new AccountSettingsUpgradeUnreachable();
        const body = AccountSettingsUpgradeInputV1Schema.parse({ operation: 'settings-upgrade',
            expectedSettingsVersion: input.version, nextSettings: content, savedSecrets, ...remotePolicy,
            expectedProfileReferenceGuardRevision: profileCatalog?.referenceGuardRevision ?? 'absent', profileMutations: mutations,
            catalogMutations, ...(notificationChannelMutation ? { notificationChannelMutation } : {}),
            ...(machineDriveReach ? { machineDriveReach } : {}), ...(settingsHistory ? { settingsHistory } : {}) });
        const response = await context.request('/v1/account/saved-secrets/resources/promote', {
            method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }, { retry: 'none' });
        context.assertCurrent();
        const receipt: unknown = await response.json();
        const refusal = ownRecord(receipt)?.error;
        if (response.status === 409 && (refusal === 'settings_conflict' || refusal === 'references_conflict')) return { status: 'conflict' };
        if (!response.ok) throw new AccountSettingsUpgradeRefused(refusal);
        const { settingsVersion } = AccountSettingsUpgradeOutputV1Schema.parse(receipt);
        publishDiagnostics(settingsVersion, sealedRaw);
        return { status: 'applied', version: settingsVersion, raw: sealedRaw };
    } catch (error) {
        signal?.throwIfAborted();
        // Without an answer nothing is decided: the next sync tries the same Settings again.
        if (unanswered) throw new AccountSettingsUpgradeUnreachable();
        throw error;
    } finally { captured.dispose(); }
}
