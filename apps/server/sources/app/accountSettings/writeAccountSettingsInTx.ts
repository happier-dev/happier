import { resolveAccountRemoteAlertPolicyCurrentness, type AccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { Prisma } from "@prisma/client";

import { beforeAccountChangePublication, enqueueAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import {
    deriveAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountContentKeyAdmission";
import { readAccountScopedWritePolicyRejectionInTx } from '@/app/encryption/accountScopedWritePolicy';
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { auth } from "@/app/auth/auth";
import {
    openPlainAccountSettingsDbValue,
    storePlainAccountSettingsDbValue,
} from "@/app/encryption/accountSettingsStorage";
import {
    buildAccountSettingsChangedUpdate,
    buildUpdateAccountUpdate,
    eventRouter,
} from "@/app/events/eventRouter";
import { afterTx, type Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";

import { recordAccountSettingsSnapshotsForWrite } from "./accountSettingsHistoryRepository";
import { profileTransferDomain, type readProfileTransferControlInTx } from '@/app/account/profiles/profileTransferControl';
import { providerConnectionsRowDomain } from '@/app/account/providers/connectionRows';
import { mcpServerCatalogRowDomain } from '@/app/account/mcp/serverRows';
import { connectedAccountCatalogRowDomain } from '@/app/account/connectedAccounts/configurationRows';
import { configuredAgentCatalogRowDomain } from '@/app/account/agents/configuredAgentRows';
import { PROFILE_TRANSFER_ACCOUNT_KV_KEY } from '@/app/kv/accountScopedKv';
import {
    readReservedAccountScopedKvRowWithModeInTx,
    readReservedAccountScopedKvRowsWithModeInTx,
    type ReservedAccountScopedKvRowDomain,
} from '@/app/kv/reservedAccountScopedKvRow';
import { ACP_CATALOG_ACCOUNT_ROW_KEY_V1, openAcpCatalogContentV1, type StoredAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { buildConnectedAccountCatalogPhysicalKeyV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { reconcileMachineRecoveryNoticeRequestsInTx } from '@/app/activity/remoteAlerts/submitMachineRemoteAlerts';

/** Authoritative rows permit retained bytes or cleanup, never legacy root reseeding. */
function isAccountSettingsSourceRetainedOrRemoved(
    current: Readonly<Record<string, unknown>>, next: Readonly<Record<string, unknown>>, key: string,
): boolean {
    return !Object.hasOwn(next, key)
        || (Object.hasOwn(current, key) && pluginJsonValuesEqual(current[key], next[key]));
}

/** Conversion and repair can remove exact legacy members after the catalog becomes authoritative. */
function isUpgradeSourceSubset(current: unknown, next: unknown, members: readonly string[]): boolean {
    if (!current || typeof current !== 'object' || Array.isArray(current)
        || !next || typeof next !== 'object' || Array.isArray(next)) return false;
    const read = (source: object, key: string): unknown => Reflect.get(source, key) ?? [];
    const withoutMembers = (source: object) => Object.fromEntries(Object.entries(source).filter(([key]) => !members.includes(key)));
    const isSubsequence = (before: unknown, remaining: unknown): boolean => {
        if (!Array.isArray(before) || !Array.isArray(remaining)) return false;
        let index = 0;
        for (const item of before) {
            if (index < remaining.length && pluginJsonValuesEqual(item, remaining[index])) index++;
        }
        return index === remaining.length;
    };
    return pluginJsonValuesEqual(withoutMembers(current), withoutMembers(next))
        && members.every(key => isSubsequence(read(current, key), read(next, key)));
}

export type AccountSettingsWriteInTxResult =
    | Readonly<{ status: "success"; version: number;
        remoteAlertPolicyStatus: ReturnType<typeof resolveAccountRemoteAlertPolicyCurrentness>['status'] }>
    | Readonly<{ status: 'profile_transfer_mismatch'; currentRevision: number | 'absent' }>
    | Readonly<{ status: 'account_scoped_write_policy_changed'; currentness: AccountEncryptionCurrentnessResponse }>
    | Readonly<{
        status: "version_mismatch";
        currentVersion: number;
        currentSettings: string | null;
        currentContent: AccountSettingsStoredContentEnvelope | null;
        remoteAlertPolicyStatus: ReturnType<typeof resolveAccountRemoteAlertPolicyCurrentness>['status'];
    }>
    | Readonly<{
        status:
            | "account_not_found"
            | "authentication_stale"
            | "storage_unavailable"
            | "plain_requires_v2"
            | "invalid_content";
    }>;

export type AccountSettingsWriteInTxInput = Readonly<{
    tx: Tx;
    accountId: string;
    expectedVersion: number;
    authenticatedTokenEpoch?: number;
    expectedProfileTransferRevision?: number | 'absent';
    homeEnv?: NodeJS.ProcessEnv;
    next:
        | Readonly<{ kind: "v1"; settings: string | null }>
        | Readonly<{
            kind: "v2";
            content: AccountSettingsStoredContentEnvelope | null;
            remoteAlertPolicy?: AccountRemoteAlertPolicyV1 | null;
        }>;
}>;

/** A final Settings CAS conflict must roll back every composed domain write. */
export class AccountSettingsPublicationConflict extends Error {
    constructor(readonly result: Exclude<AccountSettingsWriteInTxResult, { status: "success" }>) {
        super("Account Settings changed before terminal publication");
        this.name = "AccountSettingsPublicationConflict";
    }
}

function profileTransferAuthorityRejection(
    control: Awaited<ReturnType<typeof readProfileTransferControlInTx>>,
    expectedRevision: number | 'absent' | undefined,
): Readonly<{ status: 'storage_unavailable' }> | Readonly<{ status: 'profile_transfer_mismatch'; currentRevision: number | 'absent' }> | null {
    if (control.status !== 'present' && control.status !== 'deleted' && control.status !== 'absent') {
        return { status: 'storage_unavailable' };
    }
    const revision = control.status === 'absent' ? 'absent' : control.revision;
    return expectedRevision !== undefined && revision !== expectedRevision
        ? { status: 'profile_transfer_mismatch', currentRevision: revision } : null;
}

async function readAccountSettingsPublicationConflictInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; kind?: "v1" | "v2" }>,
): Promise<Extract<AccountSettingsWriteInTxResult, { status: "version_mismatch" }> | Readonly<{ status: "storage_unavailable" }>> {
    const account = await tx.account.findUnique({
        where: { id: input.accountId },
        select: {
            settings: true, settingsVersion: true, publicKey: true, encryptionMode: true,
            contentPublicKey: true, contentPublicKeySig: true, remoteAlertPolicy: true,
        },
    });
    const currentness = account ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
    if (currentness?.status === "inconsistent") return { status: "storage_unavailable" };
    const currentContent: AccountSettingsStoredContentEnvelope | null = currentness?.currentness.encryptionMode === "plain"
        ? openPlainAccountSettingsDbValue({ accountId: input.accountId, dbValue: account?.settings ?? null })
        : account?.settings ? { t: "encrypted", c: account.settings } : null;
    return {
        status: "version_mismatch", currentVersion: account?.settingsVersion ?? 0,
        currentSettings: input.kind === "v1" ? account?.settings || null : account?.settings ?? null,
        currentContent,
        remoteAlertPolicyStatus: resolveAccountRemoteAlertPolicyCurrentness(account?.remoteAlertPolicy, account?.settingsVersion ?? 0).status,
    };
}

/** Source transfers recheck their captured Settings version after terminal Account locking. */
export function validateAccountSettingsVersionAtPublicationInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; expectedVersion: number }>,
): void {
    beforeAccountChangePublication(tx, [input.accountId], async (publicationTx) => {
        const current = await readAccountSettingsPublicationConflictInTx(publicationTx, input);
        if (current.status !== "version_mismatch" || current.currentVersion !== input.expectedVersion) {
            throw new AccountSettingsPublicationConflict(current);
        }
    });
}

/**
 * Stages one mode-fenced Account Settings CAS for terminal publication after
 * domain resource writes. History is recorded only after that CAS succeeds.
 * The caller's inTx must commit before exposing success; a final version
 * conflict rolls the whole composed transaction back.
 */
export async function writeAccountSettingsInTx(
    input: AccountSettingsWriteInTxInput,
): Promise<AccountSettingsWriteInTxResult> {
    const fence = await acquireAccountEncryptionTransitionFenceInTx(
        input.tx,
        input.accountId,
        "content",
        { includeSettings: true },
    );
    if (fence.status === "account_not_found") {
        return { status: "account_not_found" };
    }
    if (fence.status === "account_inconsistent") {
        return { status: "storage_unavailable" };
    }

    const currentAccount = fence.account;
    // Rotation retires signed authority while preserving the Settings version.
    if (input.authenticatedTokenEpoch !== undefined
        && !auth.isSignedCredentialAccountCurrent(currentAccount, input.authenticatedTokenEpoch)) {
        return { status: "authentication_stale" };
    }
    const mode = currentAccount.currentness.encryptionMode;
    const isPlainV2Candidate = mode === "plain"
        && input.next.kind === "v2"
        && (!input.next.content || input.next.content.t === "plain");
    const canPreloadCatalogReadsWithTransfer = isPlainV2Candidate
        && input.expectedProfileTransferRevision === undefined
        && currentAccount.settingsVersion === input.expectedVersion;

    const configurationsKey = buildConnectedAccountCatalogPhysicalKeyV1('configurations');
    const purposesKey = buildConnectedAccountCatalogPhysicalKeyV1('purposes');

    const computePlainSourceChecks = (
        content: AccountSettingsStoredContentEnvelope | null,
    ) => {
        const currentSettings = content?.t === 'plain' ? content.v : {};
        const nextSettings = input.next.kind === 'v2' && input.next.content?.t === 'plain' ? input.next.content.v : {};
        const profilesOrSecretBindingsChanged = !isAccountSettingsSourceRetainedOrRemoved(currentSettings, nextSettings, 'profiles')
            || !isAccountSettingsSourceRetainedOrRemoved(currentSettings, nextSettings, 'secretBindingsByProfileId');
        const acpSourceChanged = Object.hasOwn(currentSettings, 'acpCatalogSettingsV1') !== Object.hasOwn(nextSettings, 'acpCatalogSettingsV1')
            || (Object.hasOwn(currentSettings, 'acpCatalogSettingsV1')
                && !pluginJsonValuesEqual(currentSettings.acpCatalogSettingsV1, nextSettings.acpCatalogSettingsV1));
        const providerChanged = !isAccountSettingsSourceRetainedOrRemoved(currentSettings, nextSettings, 'providerSettingsV1');
        const mcpChanged = !isAccountSettingsSourceRetainedOrRemoved(currentSettings, nextSettings, 'mcpServersSettingsV1')
            && !isUpgradeSourceSubset(currentSettings.mcpServersSettingsV1, nextSettings.mcpServersSettingsV1, ['servers', 'bindings']);
        const configurationsChanged = !isAccountSettingsSourceRetainedOrRemoved(currentSettings, nextSettings, 'connectedAccountServiceConfigurationsV1');
        const purposesChanged = !isAccountSettingsSourceRetainedOrRemoved(currentSettings, nextSettings, 'connectedAccountPurposeBindingsV1');
        const catalogReads: Array<Readonly<{ physicalKey: string; domain: ReservedAccountScopedKvRowDomain<unknown> }>> = [];
        if (acpSourceChanged) catalogReads.push({ physicalKey: ACP_CATALOG_ACCOUNT_ROW_KEY_V1, domain: configuredAgentCatalogRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
        if (providerChanged) catalogReads.push({ physicalKey: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, domain: providerConnectionsRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
        if (mcpChanged) catalogReads.push({ physicalKey: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, domain: mcpServerCatalogRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
        if (configurationsChanged) catalogReads.push({ physicalKey: configurationsKey, domain: connectedAccountCatalogRowDomain('configurations') as ReservedAccountScopedKvRowDomain<unknown> });
        if (purposesChanged) catalogReads.push({ physicalKey: purposesKey, domain: connectedAccountCatalogRowDomain('purposes') as ReservedAccountScopedKvRowDomain<unknown> });
        return {
            currentSettings,
            nextSettings,
            profilesOrSecretBindingsChanged,
            acpSourceChanged,
            providerChanged,
            mcpChanged,
            configurationsChanged,
            purposesChanged,
            catalogReads,
        };
    };

    const preloadedPlainContent: AccountSettingsStoredContentEnvelope | null | undefined = canPreloadCatalogReadsWithTransfer
        ? openPlainAccountSettingsDbValue({
            accountId: input.accountId,
            dbValue: currentAccount.settings,
        })
        : undefined;
    const preloadedPlainChecks = preloadedPlainContent !== undefined
        ? computePlainSourceChecks(preloadedPlainContent)
        : undefined;

    const entryKvRows = preloadedPlainChecks && preloadedPlainChecks.catalogReads.length > 0
        ? await readReservedAccountScopedKvRowsWithModeInTx(input.tx, {
            accountId: input.accountId,
            mode,
            items: [
                { physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY, domain: profileTransferDomain as ReservedAccountScopedKvRowDomain<unknown> },
                ...preloadedPlainChecks.catalogReads,
            ],
        })
        : undefined;
    const profileTransferControl = (entryKvRows
        ? entryKvRows.get(PROFILE_TRANSFER_ACCOUNT_KV_KEY)!
        : await readReservedAccountScopedKvRowWithModeInTx(input.tx, {
            accountId: input.accountId,
            mode,
            physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY,
            domain: profileTransferDomain,
        })) as Awaited<ReturnType<typeof readProfileTransferControlInTx>>;
    const transferRejection = profileTransferAuthorityRejection(profileTransferControl, input.expectedProfileTransferRevision);
    if (transferRejection) return transferRejection;
    if (input.next.kind === "v1" && mode === "plain") {
        return { status: "plain_requires_v2" };
    }
    if (
        input.next.kind === "v2"
        && input.next.content
        && input.next.content.t !== (mode === "plain" ? "plain" : "encrypted")
    ) {
        return { status: "invalid_content" };
    }

    const encryptedWrite = input.next.kind === "v1" ? input.next.settings
        : input.next.content?.t === 'encrypted' ? input.next.content.c : null;
    if (encryptedWrite !== null) {
        const rejection = await readAccountScopedWritePolicyRejectionInTx(input.tx, input.accountId, fence, {
            kind: 'account_settings', ciphertext: encryptedWrite,
        });
        if (rejection) return rejection;
    }

    const currentContent: AccountSettingsStoredContentEnvelope | null =
        preloadedPlainContent !== undefined
            ? preloadedPlainContent
            : mode === "plain"
                ? openPlainAccountSettingsDbValue({
                    accountId: input.accountId,
                    dbValue: currentAccount.settings,
                })
                : currentAccount.settings
                    ? { t: "encrypted", c: currentAccount.settings }
                    : null;
    if (currentAccount.settingsVersion !== input.expectedVersion) {
        return {
            status: "version_mismatch",
            currentVersion: currentAccount.settingsVersion,
            currentSettings: input.next.kind === "v1" ? currentAccount.settings || null : currentAccount.settings,
            currentContent,
            remoteAlertPolicyStatus: resolveAccountRemoteAlertPolicyCurrentness(
                currentAccount.remoteAlertPolicy,
                currentAccount.settingsVersion,
            ).status,
        };
    }

    const plainChecks = mode === 'plain' && input.next.kind === 'v2'
        ? (preloadedPlainChecks ?? computePlainSourceChecks(currentContent))
        : null;

    const evaluatePlainSourceAuthority = (
        control: Awaited<ReturnType<typeof readProfileTransferControlInTx>>,
        catalogs: ReadonlyMap<string, Awaited<ReturnType<typeof readReservedAccountScopedKvRowWithModeInTx>>> | undefined,
    ): Readonly<{ status: 'invalid_content' | 'storage_unavailable' }> | null => {
        if (!plainChecks) return null;
        if (control.status === 'present' && control.envelope.t === 'plain'
            && control.envelope.v.phase === 'active'
            && plainChecks.profilesOrSecretBindingsChanged) {
            return { status: 'invalid_content' };
        }
        if (plainChecks.catalogReads.length > 0 && catalogs) {
            if (plainChecks.acpSourceChanged) {
                const catalog = catalogs.get(ACP_CATALOG_ACCOUNT_ROW_KEY_V1)!;
                if (catalog.status !== 'present' && catalog.status !== 'deleted' && catalog.status !== 'absent') return { status: 'storage_unavailable' };
                if (catalog.status === 'present') {
                    const content = catalog.envelope as StoredAcpCatalogContentV1;
                    if (content.t === 'plain' && openAcpCatalogContentV1({ mode: 'plain', material: null, content }).status !== 'opened') {
                        return { status: 'invalid_content' };
                    }
                }
                if (catalog.status !== 'absent' && !isAccountSettingsSourceRetainedOrRemoved(plainChecks.currentSettings, plainChecks.nextSettings, 'acpCatalogSettingsV1')
                    && !isUpgradeSourceSubset(plainChecks.currentSettings.acpCatalogSettingsV1, plainChecks.nextSettings.acpCatalogSettingsV1, ['backends'])) {
                    return { status: 'invalid_content' };
                }
            }
            for (const key of [
                ...(plainChecks.providerChanged ? [PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1] : []),
                ...(plainChecks.mcpChanged ? [MCP_SERVER_CATALOG_ACCOUNT_KEY_V1] : []),
                ...(plainChecks.configurationsChanged ? [configurationsKey] : []),
                ...(plainChecks.purposesChanged ? [purposesKey] : []),
            ]) {
                const catalog = catalogs.get(key)!;
                if (catalog.status === 'present' || catalog.status === 'deleted') return { status: 'invalid_content' };
                if (catalog.status !== 'absent') return { status: 'storage_unavailable' };
            }
        }
        return null;
    };

    const entryCatalogs = plainChecks && plainChecks.catalogReads.length > 0
        ? (entryKvRows ?? await readReservedAccountScopedKvRowsWithModeInTx(input.tx, {
            accountId: input.accountId,
            mode,
            items: plainChecks.catalogReads,
        }))
        : undefined;
    const sourceRejection = evaluatePlainSourceAuthority(profileTransferControl, entryCatalogs);
    if (sourceRejection) return sourceRejection;

    // Recheck at terminal publication only when this write actually depends on
    // a mutable profile-transfer revision or a transferred legacy catalog root.
    // Ordinary preference writes already proved profile-transfer storage
    // readability at entry and depend on neither.
    const needsPublicationAuthorityRecheck = input.expectedProfileTransferRevision !== undefined
        || (plainChecks !== null && (plainChecks.profilesOrSecretBindingsChanged || plainChecks.catalogReads.length > 0));
    if (needsPublicationAuthorityRecheck) {
        beforeAccountChangePublication(input.tx, [input.accountId], async (tx) => {
            const items: Array<Readonly<{ physicalKey: string; domain: ReservedAccountScopedKvRowDomain<unknown> }>> = [
                { physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY, domain: profileTransferDomain as ReservedAccountScopedKvRowDomain<unknown> },
                ...(plainChecks?.catalogReads ?? []),
            ];
            const rows = await readReservedAccountScopedKvRowsWithModeInTx(tx, {
                accountId: input.accountId,
                mode,
                items,
            });
            const currentControl = rows.get(PROFILE_TRANSFER_ACCOUNT_KV_KEY)! as Awaited<ReturnType<typeof readProfileTransferControlInTx>>;
            const rejection = profileTransferAuthorityRejection(currentControl, input.expectedProfileTransferRevision)
                ?? evaluatePlainSourceAuthority(currentControl, rows);
            if (rejection) throw new AccountSettingsPublicationConflict(rejection);
        });
    }

    const nextSettingsDbValue =
        input.next.kind === "v1"
            ? input.next.settings
            : mode === "plain"
                ? storePlainAccountSettingsDbValue({
                    accountId: input.accountId,
                    content: input.next.content,
                })
                : input.next.content?.t === "encrypted"
                    ? input.next.content.c
                    : null;
    const nextVersion = input.expectedVersion + 1;
    const previousRemoteAlertPolicy = currentAccount.remoteAlertPolicy;
    const remoteAlertPolicyWrite =
        input.next.kind === "v2"
        && input.next.remoteAlertPolicy !== undefined
            ? {
                remoteAlertPolicy:
                    input.next.remoteAlertPolicy === null
                        ? getActivePrismaRuntime().DbNull
                        : {
                            settingsVersion: nextVersion,
                            policy: input.next.remoteAlertPolicy,
                        } as Prisma.InputJsonValue,
            }
            : {};
    const remoteAlertPolicyStatus = resolveAccountRemoteAlertPolicyCurrentness(
        input.next.kind === 'v2' && input.next.remoteAlertPolicy !== undefined
            ? input.next.remoteAlertPolicy === null ? null : remoteAlertPolicyWrite.remoteAlertPolicy
            : previousRemoteAlertPolicy,
        nextVersion,
    ).status;
    enqueueAccountChangePublication(input.tx, [input.accountId], async (tx) => {
        const updated = await tx.account.updateMany({
            where: {
                id: input.accountId,
                settingsVersion: input.expectedVersion,
            },
            data: {
                settings: nextSettingsDbValue,
                settingsVersion: nextVersion,
                updatedAt: new Date(),
                ...remoteAlertPolicyWrite,
            },
        });
        if (updated.count === 0) {
            throw new AccountSettingsPublicationConflict(await readAccountSettingsPublicationConflictInTx(tx,
                { accountId: input.accountId, kind: input.next.kind }));
        }
        // Only the winning Account CAS may record its candidate N+1 history.
        // Keep history and pruning in this same transaction/publication order.
        await recordAccountSettingsSnapshotsForWrite({
            tx,
            env: input.homeEnv,
            previous: {
                accountId: input.accountId,
                version: input.expectedVersion,
                settingsDbValue: currentAccount.settings,
                encryptionMode: mode,
            },
            next: {
                accountId: input.accountId,
                version: nextVersion,
                settingsDbValue: nextSettingsDbValue,
                encryptionMode: mode,
            },
        });
    });

    if (input.next.kind === 'v2' && input.next.remoteAlertPolicy !== undefined) {
        await reconcileMachineRecoveryNoticeRequestsInTx({ tx: input.tx, accountId: input.accountId,
            previousPolicy: previousRemoteAlertPolicy, nextPolicy: input.next.remoteAlertPolicy });
    }

    // Keep self: predecessor CLI 285ee7c5 apiMachine's changes reader ignores a
    // dedicated Settings key after missed live delivery. Narrow this identity
    // only once every supported reader honors that key during catch-up.
    const cursor = await markAccountChanged(input.tx, {
        accountId: input.accountId,
        kind: "account",
        entityId: "self",
        hint: { settingsVersion: nextVersion },
    });

    afterTx(input.tx, () => {
        const settingsUpdate = input.next.kind === "v1"
            ? { settings: { value: input.next.settings, version: nextVersion } }
            : { settingsV2: { content: input.next.content, version: nextVersion } };
        eventRouter.emitUpdate({
            userId: input.accountId,
            payload: buildUpdateAccountUpdate(
                input.accountId,
                { ...settingsUpdate, remoteAlertPolicyStatus },
                cursor.resolveCursor(),
                randomKeyNaked(12),
            ),
            recipientFilter: { type: "user-scoped-only" },
        });
        eventRouter.emitUpdate({
            userId: input.accountId,
            payload: buildAccountSettingsChangedUpdate(
                nextVersion,
                cursor.resolveCursor(),
                randomKeyNaked(12),
                remoteAlertPolicyStatus,
            ),
            recipientFilter: { type: "user-machine-scoped-only" },
        });
    });

    return { status: "success", version: nextVersion, remoteAlertPolicyStatus };
}
