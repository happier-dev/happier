import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { prepareLegacyNotificationChannelCatalogV1, type NotificationChannelSigningSecretPreparationV1 }
    from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2HistoryDetailResponseSchema, AccountSettingsV2HistoryListResponseSchema,
    ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH, AccountSettingsV2HistoryMutationBatchRequestSchema,
    AccountSettingsV2HistoryMutationRequestSchema, type AccountSettingsHistorySavedSecretTransferV1,
    type AccountSettingsV2HistoryMutationBatchRequest } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { applyAccountSettingsHistoryRestoreV1, normalizeTransferredAccountSettingsHistoryV1, type AccountSettingsHistoryDestinationAuthorityV1, type AccountSettingsHistoryRestoreInvalidReasonV1 } from '@happier-dev/protocol/account/settings/accountSettingsHistoryRestoreV1';
import { captureAccountSettingsHistoryDestinationAuthorityV1, normalizeAccountSettingsHistoryClientV1,
    areAccountSettingsHistoryRecoveryInputsEqualV1, mutateAccountSettingsHistoryVersionsV1,
    type AccountSettingsHistoryClientPortsV1, type AccountSettingsHistoryCleanupResultV1,
    type AccountSettingsHistoryNormalizationCheckpointV1,
    type AccountSettingsHistorySavedSecretRecoveryV1 } from '@happier-dev/protocol/account/settings/accountSettingsHistoryClientV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { SettingsDeclarationOperationInputV1Schema } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { admitReportedAccountMode, projectAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';
import tweetnacl from 'tweetnacl';
import { z } from 'zod/mini';

import { areCredentialsEqual, isTokenOnlyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import type { Encryption } from '@/sync/encryption/encryption';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { accountSettingsScopeKeySuffix, areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { captureAccountSettingsRequest } from '@/sync/api/account/accountSettingsRequest';
import type { ServerFetch } from '@/sync/http/client';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { getRandomBytes } from '@/platform/cryptoRandom';
import {
    createAccountSettingsStoredContentReader,
    type OpenedAccountSettingsStoredContent,
} from '@/sync/domains/settings/accountSettingsNormalization';

import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { syncSettings } from './syncSettings';
import { readObservedAccountSettingsHeadVersion } from './accountSettingsRawSnapshot';
import { readAccountSettingsWriteMaterial } from './accountSettingsWriteMaterial';
import type { AccountSettingsHistoryRestoreResult } from './accountSettingsHistoryRestoreResult';

const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

/**
 * Client-side classification-aware Account Settings history restore (SET-07).
 *
 * This adapter owns exactly the realm facts the pure Protocol merge cannot:
 * fetching the recorded historical envelope, opening it in its RECORDED mode
 * (a snapshot stored before an encryption-mode transition still opens), and
 * submitting the merged document through the ordinary one-shot whole-document
 * CAS — which reseals to the CURRENT Account mode and applies the ordinary
 * local projection. There is no second restore writer: the retired
 * server-side exact-content restore keeps failing closed with
 * `account_settings_restore_client_update_required`.
 *
 * Restore is one-shot and never replayed: the merged document is computed once
 * against the freshest server baseline inside `syncSettings`' CAS callback, so
 * a version move is a typed conflict rather than a rewritten history.
 */

/** The historical snapshot exists but cannot serve a valid restore. */
export class AccountSettingsHistoryRestoreUnavailableError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.name = 'AccountSettingsHistoryRestoreUnavailableError';
        this.status = status;
    }
}

/**
 * The merged document refused a current classification/bound, so nothing was
 * written. Restore never substitutes a default or rewinds a legacy root.
 */
export class AccountSettingsHistoryRestoreInvalidError extends Error {
    readonly reason: AccountSettingsHistoryRestoreInvalidReasonV1;

    constructor(reason: AccountSettingsHistoryRestoreInvalidReasonV1) {
        super(`Account Settings history restore refused the merged document (${reason})`);
        this.name = 'AccountSettingsHistoryRestoreInvalidError';
        this.reason = reason;
    }
}

function throwStaleRestoreScope(): never {
    throw new AccountSettingsHistoryRestoreUnavailableError(
        0,
        'Account Settings scope changed while restoring history',
    );
}

async function fetchHistorySnapshot(
    request: ServerFetch,
    version: number,
    isCurrent: () => boolean,
) {
    if (!isCurrent()) throwStaleRestoreScope();
    const response = await request(`/v2/account/settings/history/${version}`, {
        headers: {
            'Content-Type': 'application/json',
        },
    });
    if (!isCurrent()) throwStaleRestoreScope();
    if (!response.ok) {
        throw new AccountSettingsHistoryRestoreUnavailableError(
            response.status,
            `Failed to fetch account settings history snapshot (${response.status})`,
        );
    }
    const data: unknown = await response.json();
    if (!isCurrent()) throwStaleRestoreScope();
    const parsed = AccountSettingsV2HistoryDetailResponseSchema.safeParse(data);
    if (!parsed.success) {
        throw new AccountSettingsHistoryRestoreUnavailableError(
            response.status,
            'Account settings history snapshot response is invalid',
        );
    }
    return parsed.data;
}

function resolveHistoryTransferStorage(params: Readonly<{
    request: ServerFetch; credentials: AuthCredentials; encryption: Encryption | null; settingsScope: AccountSettingsScope;
    signal?: AbortSignal;
}>, identity: AccountEncryptionIdentity) {
    return resolveAccountScopedStorageContext(params.credentials, {
        encryption: params.encryption, request: params.request, serverId: params.settingsScope.serverId,
        signal: params.signal, usage: 'identity', readIdentity: async () => identity,
    });
}

function createHistoryCapturePorts(params: Readonly<{
    request: ServerFetch; isCurrent: () => boolean; credentials: AuthCredentials;
    resolveTransferStorage: AccountSettingsHistoryClientPortsV1['resolveTransferStorage'];
}>): Pick<AccountSettingsHistoryClientPortsV1, 'request' | 'readCurrentness' | 'isCurrent' | 'resolveTransferStorage' | 'unavailable'> {
    return {
        request: async (path, input) => {
            const response = await params.request(path, { method: input.method, headers: { 'Content-Type': 'application/json' },
                ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }) }, input.method === 'POST' ? { retry: 'none' } : undefined);
            return { status: response.status, data: await response.json().catch(() => null) };
        },
        readCurrentness: () => fetchAccountEncryptionCurrentness(params.credentials, { request: params.request }),
        isCurrent: params.isCurrent,
        resolveTransferStorage: params.resolveTransferStorage,
        unavailable: (status, message) => { throw new AccountSettingsHistoryRestoreUnavailableError(status, message); },
    };
}

async function resealHistorySnapshot(params: Readonly<{ credentials: AuthCredentials; encryption: Encryption | null;
    settingsScope: AccountSettingsScope; request: ServerFetch; signal?: AbortSignal }>,
...[raw, recorded, currentness]: Parameters<AccountSettingsHistoryClientPortsV1['resealSnapshot']>): Promise<AccountSettingsStoredContentEnvelope> {
    if (recorded.t === 'plain') return { t: 'plain', v: raw };
    const writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
    if (writePolicy.writeRule === 'current') {
        const admitted = await readAccountSettingsWriteMaterial({ ...params, expectedMode: 'e2ee', admittedWriteCurrentness: currentness });
        admitted.assertCurrent();
        if (!admitted.material) throw new AccountSettingsHistoryRestoreUnavailableError(0, 'Account Settings write material unavailable');
        return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings',
            material: admitted.material, writePolicy: admitted.writePolicy, payload: raw, randomBytes: getRandomBytes }) };
    }
    return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy, kind: 'account_settings',
        material: { type: 'dataKey', machineKey: params.encryption!.getContentPrivateKey() },
        payload: raw, randomBytes: getRandomBytes }) };
}

/**
 * Earlier Settings versions still hold the secrets an upgrade converts. Only this App can open them; the Home applies
 * these rewrites in the upgrade's own transaction. The version being converted is always among them, because the
 * upgrade's write keeps it as history. One this App can't open stays as it is.
 */
export async function prepareAccountSettingsHistoryUpgrade(params: Readonly<{
    credentials: AuthCredentials; encryption: Encryption | null; settingsScope: AccountSettingsScope; settingsVersion: number;
    savedSecretTransfers: readonly AccountSettingsHistorySavedSecretTransferV1[];
    /** Signing secrets that move with their webhook. A version that signed with another one keeps that webhook. */
    signingSecrets: readonly Pick<NotificationChannelSigningSecretPreparationV1, 'resourceId' | 'value'>[];
    settingsSecretsReadKeys: readonly (Uint8Array | null | undefined)[];
    /** The revision the upgrade gives the webhook row; without one no webhook leaves an earlier version. */
    notificationChannelsRevision?: number;
    requestContext: Readonly<{ request: ServerFetch; signal?: AbortSignal; isCurrent(): boolean }>;
}>): Promise<AccountSettingsV2HistoryMutationBatchRequest | null> {
    const { request, isCurrent, signal } = params.requestContext;
    const ports = createHistoryCapturePorts({ credentials: params.credentials, request, isCurrent,
        resolveTransferStorage: currentness => resolveHistoryTransferStorage({ ...params, request, signal }, projectAccountEncryptionIdentity(currentness)) });
    const read = async (path: string) => {
        const response = await ports.request(path, { method: 'GET' });
        if (!isCurrent()) throwStaleRestoreScope();
        return response.status >= 200 && response.status < 300 ? response.data : ports.unavailable(response.status, 'Settings history unavailable');
    };
    const [currentness, listed, control] = await Promise.all([ports.readCurrentness(),
        read('/v2/account/settings/history').then(data => AccountSettingsV2HistoryListResponseSchema.parse(data).snapshots.map(row => row.version)),
        read(PROFILE_TRANSFER_ROUTE_V1).then(data => ProfileTransferRowReadResponseV1Schema.parse(data))]);
    const recorded = await Promise.all([...listed.map(async version => ({ version, content: (await fetchHistorySnapshot(request, version, isCurrent)).content })),
        ...(listed.includes(params.settingsVersion) ? [] : [read('/v2/account/settings').then(data => ({ version: params.settingsVersion,
            content: accountSettingsV2Answer.parse(data).content }))])]);
    const roots = params.notificationChannelsRevision === undefined ? [] : ['notificationChannelsV1'];
    const reader = createAccountSettingsStoredContentReader(params.encryption, signal);
    try {
        const mutations = await Promise.all(recorded.map(async ({ version, content }) => {
            if (!content) return [];
            const opened = await reader.open({ content }).catch(() => null);
            if (!isCurrent()) throwStaleRestoreScope();
            if (!opened) return [];
            const channels = params.signingSecrets.length ? prepareLegacyNotificationChannelCatalogV1({ accountId: params.settingsScope.accountId,
                raw: opened.raw, settingsSecretsReadKeys: params.settingsSecretsReadKeys }) : null;
            const signed = channels && channels.status !== 'unavailable' ? channels.signingSecrets : [];
            const savedSecretTransfers = params.savedSecretTransfers.filter(transfer => {
                const moved = params.signingSecrets.find(secret => secret.resourceId === transfer.resourceId);
                return !moved || signed.some(secret => secret.resourceId === moved.resourceId && secret.value === moved.value);
            });
            const normalized = normalizeTransferredAccountSettingsHistoryV1(opened.raw, { activeTransferredRoots: roots, savedSecretTransfers });
            if (normalized.status !== 'applied') return [];
            return [{ version, mutation: { expectedSettingsVersion: params.settingsVersion,
                expectedProfileTransferRevision: control.status === 'present' || control.status === 'deleted' ? control.revision : 'absent' as const,
                expectedEncryptionCurrentness: { mode: currentness.mode, signingKeyFingerprint: currentness.signingKeyFingerprint,
                    contentKeyFingerprint: currentness.contentKeyFingerprint },
                expectedContent: content, operation: { kind: 'normalize' as const, removedRoots: roots,
                    content: await resealHistorySnapshot({ ...params, request, signal }, normalized.raw, content, currentness),
                    savedSecretTransfers,
                    ...(params.notificationChannelsRevision === undefined ? {} : {
                        transferredPrivateCatalogRevisions: { notificationChannels: params.notificationChannelsRevision } }) } } }];
        }));
        const applied = mutations.flat();
        return applied.length ? { mutations: applied } : null;
    } finally { reader.dispose(); }
}

export type AccountSettingsHistoryCleanupResult = AccountSettingsHistoryCleanupResultV1;

type HistoryNormalizationParams = Parameters<typeof normalizeAccountSettingsHistoryAfterTransfer>[0];

// Catalogs share live Account-wide maintenance, one pass per Account at a time. A trigger reuses a pass only when
// that pass covers its inputs (a superset) and starts after the trigger and every trigger already sharing it, so a
// shared pass is never older than what any of its triggers observed (freshness of the transferred-secret purge).
// Completed evidence below can skip history scans only after Protocol freshly recaptures currentness and destination rows.
// A trailing pass that has not started absorbs later triggers whose inputs merge (see `mergeHistoryNormalization`).
type HistoryNormalizationPass = {
    /** Replaced only while the pass is still trailing, by merging a later trigger's inputs. */
    params: HistoryNormalizationParams;
    readonly isCurrent: () => boolean;
    readonly result: Promise<AccountSettingsHistoryCleanupResult>;
    /** Latest trigger sharing this pass; the pass may serve it only by starting after it. */
    latestTrigger: number;
    /** Set when the pass starts; null while it is still a trailing pass. */
    startedAt: number | null;
    /** Catalog roots of every trigger this pass serves; recorded as normalized when it completes. */
    roots: Set<string>;
    /**
     * Snapshot details this pass fetched (by request path), handed only to the pass that waited on it. A
     * retained row changes only through normalize/purge, so the waiting pass judges the same recorded bytes
     * under its own inputs instead of fetching every row again; its mutations still carry the recorded
     * content as CAS, and a row this pass mutated is dropped. Released with the pass.
     */
    readonly fetched: Map<string, Readonly<{ status: number; data: unknown }>>;
};
const historyNormalizationPasses = new Set<HistoryNormalizationPass>();
let historyNormalizationClock = 0;

// One checkpoint per Account, scoped to the same credentials and cipher. Protocol
// re-reads head/transfer/destinations and compares proofs before using it.
const completedHistoryNormalizations = new Map<string, Readonly<{
    params: Parameters<typeof normalizeAccountSettingsHistoryAfterTransfer>[0];
    isCurrent: () => boolean;
    checkpoint: AccountSettingsHistoryNormalizationCheckpointV1;
}>>();

function sameHistoryNormalizationAccount(a: Parameters<typeof normalizeAccountSettingsHistoryAfterTransfer>[0],
    b: Parameters<typeof normalizeAccountSettingsHistoryAfterTransfer>[0]): boolean {
    return areAccountSettingsScopesEqual(a.settingsScope, b.settingsScope)
        && areCredentialsEqual(a.credentials, b.credentials)
        && (a.encryption === b.encryption || (a.encryption !== null && b.encryption !== null
            && tweetnacl.verify(a.encryption.getContentPrivateKey(), b.encryption.getContentPrivateKey())));
}

function includesEvery<T>(pass: readonly T[] | undefined, trigger: readonly T[] | undefined): boolean {
    return (trigger ?? []).every(entry => (pass ?? []).some(candidate => sameStrictJsonValue(candidate, entry)));
}

/**
 * Whether a pass with `pass` inputs does every read and normalization a pass with `trigger` inputs would. Only the
 * caller-supplied transfers feed the pass (Protocol recaptures roots, currentness and catalog rows itself); legacy Role
 * guidance transfers add their history roots when present, so a pass without them never covers a trigger with them.
 */
function coversHistoryNormalization(pass: HistoryNormalizationParams, trigger: HistoryNormalizationParams): boolean {
    return sameHistoryNormalizationAccount(pass, trigger)
        && pass.expectedProfileTransferRevision === trigger.expectedProfileTransferRevision
        && areAccountSettingsHistoryRecoveryInputsEqualV1(pass.savedSecretRecovery, trigger.savedSecretRecovery)
        && includesEvery(pass.destinationAuthority.savedSecretTransfers, trigger.destinationAuthority.savedSecretTransfers)
        && (trigger.destinationAuthority.legacyRoleArtifactTransfers === undefined
            || (pass.destinationAuthority.legacyRoleArtifactTransfers !== undefined
                && includesEvery(pass.destinationAuthority.legacyRoleArtifactTransfers, trigger.destinationAuthority.legacyRoleArtifactTransfers)));
}

/** A pass that serves `params` triggered at `trigger`: covering, current, and not started before that trigger. */
function coveringHistoryNormalization(params: HistoryNormalizationParams, trigger: number, except?: HistoryNormalizationPass) {
    return [...historyNormalizationPasses].find(pass => pass !== except && pass.isCurrent()
        && (pass.startedAt === null || pass.startedAt > trigger) && coversHistoryNormalization(pass.params, params));
}

function unionOf<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] | undefined {
    if (a === undefined && b === undefined) return undefined;
    return [...(a ?? []), ...(b ?? []).filter(entry => !(a ?? []).some(candidate => sameStrictJsonValue(candidate, entry)))];
}

/**
 * The inputs of one pass that serves both, when they differ only in catalog roots (Protocol recaptures those) and
 * legacy Role receipts (the prompt library carries them; other catalogs do not). Receipts only add evidence, so the
 * merged pass does every read and
 * normalization either would. Different transfer proofs, recovery inputs or Saved Secret transfers stay apart.
 */
function mergeHistoryNormalization(pass: HistoryNormalizationParams, trigger: HistoryNormalizationParams): HistoryNormalizationParams | null {
    if (!sameHistoryNormalizationAccount(pass, trigger)
        || pass.expectedProfileTransferRevision !== trigger.expectedProfileTransferRevision
        || !areAccountSettingsHistoryRecoveryInputsEqualV1(pass.savedSecretRecovery, trigger.savedSecretRecovery)
        || !includesEvery(pass.destinationAuthority.savedSecretTransfers, trigger.destinationAuthority.savedSecretTransfers)
        || !includesEvery(trigger.destinationAuthority.savedSecretTransfers, pass.destinationAuthority.savedSecretTransfers)) return null;
    const legacyRoleArtifactTransfers = unionOf(pass.destinationAuthority.legacyRoleArtifactTransfers,
        trigger.destinationAuthority.legacyRoleArtifactTransfers);
    return { ...pass, destinationAuthority: { ...pass.destinationAuthority,
        activeTransferredRoots: unionOf(pass.destinationAuthority.activeTransferredRoots, trigger.destinationAuthority.activeTransferredRoots)!,
        ...(legacyRoleArtifactTransfers === undefined ? {} : { legacyRoleArtifactTransfers }) } };
}

/** A trailing pass of this Account that can absorb `params` (it starts after this trigger by construction). */
function mergeableTrailingPass(params: HistoryNormalizationParams) {
    for (const pass of historyNormalizationPasses) {
        if (pass.startedAt !== null || !pass.isCurrent()) continue;
        const merged = mergeHistoryNormalization(pass.params, params);
        if (merged) return { pass, merged };
    }
    return null;
}

const HISTORY_SNAPSHOT_PATH = /^\/v2\/account\/settings\/history\/(\d+)(\/mutate)?$/;

/** Reads each snapshot once per pass chain: inherited details first, and a mutated row is never served from memory. */
function withHandedSnapshots(ports: ReturnType<typeof createHistoryCapturePorts>, fetched: HistoryNormalizationPass['fetched']) {
    return { ...ports, request: async (path: string, input: Parameters<typeof ports.request>[1]) => {
        if (path === ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH) {
            const batch = AccountSettingsV2HistoryMutationBatchRequestSchema.safeParse(input.body);
            if (batch.success) for (const { version } of batch.data.mutations) {
                fetched.delete(`/v2/account/settings/history/${version}`);
            }
            return ports.request(path, input);
        }
        const snapshot = HISTORY_SNAPSHOT_PATH.exec(path);
        if (!snapshot) return ports.request(path, input);
        const detailPath = `/v2/account/settings/history/${snapshot[1]}`;
        if (snapshot[2] !== undefined || input.method !== 'GET') {
            fetched.delete(detailPath);
            return ports.request(path, input);
        }
        const handed = fetched.get(path);
        if (handed) return handed;
        const response = await ports.request(path, input);
        if (response.status >= 200 && response.status < 300) fetched.set(path, response);
        return response;
    } };
}

function runningAccountPass(params: HistoryNormalizationParams) {
    return [...historyNormalizationPasses].find(pass => pass.startedAt !== null && pass.isCurrent()
        && sameHistoryNormalizationAccount(pass.params, params));
}

/**
 * The newest earlier Settings that `matches`; `null` when there are none, which only holds once every version could be
 * opened. Takes its turn among the passes above and shares their rows, so a device still loads each one once.
 */
export async function readNewestAccountSettingsHistory(params: Readonly<{
    credentials: AuthCredentials; encryption: Encryption | null; settingsScope: AccountSettingsScope;
    request: ServerFetch; signal?: AbortSignal; isCurrent(): boolean; matches(raw: Record<string, unknown>): boolean;
}>): Promise<Record<string, unknown> | null> {
    const account = { credentials: params.credentials, encryption: params.encryption, settingsScope: params.settingsScope,
        destinationAuthority: { activeTransferredRoots: [] } };
    const fetched: HistoryNormalizationPass['fetched'] = new Map();
    for (let running = runningAccountPass(account); running; running = runningAccountPass(account)) {
        await running.result.catch(() => undefined);
        running.fetched.forEach((response, path) => fetched.set(path, response));
    }
    if (!params.isCurrent()) throwStaleRestoreScope();
    const read = async () => {
        const response = await params.request('/v2/account/settings/history');
        if (!response.ok) throw new AccountSettingsHistoryRestoreUnavailableError(response.status, 'Settings history unavailable');
        const versions = AccountSettingsV2HistoryListResponseSchema.parse(await response.json()).snapshots.map(row => row.version).sort((a, b) => b - a);
        const recorded = await Promise.all(versions.map(async version => {
            const path = `/v2/account/settings/history/${version}`;
            const handed = fetched.get(path);
            if (handed) return AccountSettingsV2HistoryDetailResponseSchema.parse(handed.data);
            const data = await fetchHistorySnapshot(params.request, version, params.isCurrent);
            fetched.set(path, { status: 200, data });
            return data;
        }));
        const reader = createAccountSettingsStoredContentReader(params.encryption, params.signal);
        try {
            let unopened = false;
            for (const { content } of recorded) {
                if (!content) continue;
                const opened = await reader.open({ content }).catch(() => null);
                if (!opened) unopened = true;
                else if (params.matches(opened.raw)) return opened.raw;
            }
            if (unopened) throw new AccountSettingsHistoryRestoreUnavailableError(0, 'Earlier Settings could not be opened');
            return null;
        } finally { reader.dispose(); }
    };
    const result = read();
    // Started before every trigger: a pass waits for these rows, but is never served by this read.
    const turn: HistoryNormalizationPass = { params: account, isCurrent: params.isCurrent, latestTrigger: 0, startedAt: 0,
        roots: new Set(), fetched, result: result.then(() => ({ status: 'complete' as const })) };
    turn.result.catch(() => undefined);
    historyNormalizationPasses.add(turn);
    try { return await result; } finally { historyNormalizationPasses.delete(turn); }
}

// A history row is immutable except for normalize/purge, which only remove transferred content,
// so "read and found clean under these verdict inputs" stays true for that version on later app
// starts. Device-local reuse of that verdict spares re-reading every retained row per launch; new
// rows and changed verdict inputs (key fingerprints, transferred roots) are still read.
const VERIFIED_HISTORY_ROWS_STORAGE_PREFIX = 'account-settings-history-verified-v1:';
const VerifiedHistoryRowsSchema = z.record(z.string(), z.array(z.number().check(z.int(), z.nonnegative())));

function readVerifiedHistoryRows(scopeKey: string): Map<string, Set<number>> {
    try {
        const raw = getPersistenceStorage().getString(VERIFIED_HISTORY_ROWS_STORAGE_PREFIX + scopeKey);
        const parsed = raw === undefined ? null : VerifiedHistoryRowsSchema.safeParse(JSON.parse(raw));
        return new Map(parsed?.success ? Object.entries(parsed.data).map(([verdict, rows]) => [verdict, new Set(rows)]) : []);
    } catch (error) {
        console.warn('[settings-history] Verified history rows could not be read; rows will be re-verified.', error);
        return new Map();
    }
}

function writeVerifiedHistoryRows(scopeKey: string, verified: Map<string, Set<number>> | undefined): void {
    const entries = [...(verified ?? [])].filter(([, rows]) => rows.size > 0);
    try {
        const storage = getPersistenceStorage();
        if (entries.length === 0) storage.delete(VERIFIED_HISTORY_ROWS_STORAGE_PREFIX + scopeKey);
        else storage.set(VERIFIED_HISTORY_ROWS_STORAGE_PREFIX + scopeKey,
            JSON.stringify(Object.fromEntries(entries.map(([verdict, rows]) => [verdict, [...rows]]))));
    } catch (error) {
        console.warn('[settings-history] Verified history rows could not be saved; the next launch re-verifies them.', error);
    }
}

// Owner ruling 2026-11-15 ("Settings-history normalization runs only on change"): a catalog load
// normalizes only after a Settings write this client observed (its own or a pushed one, both admitted
// as the head) or when one of its roots is newly active. History rows are created only by Settings
// writes, so an unchanged head with already-normalized roots has nothing new to purge. Device-local:
// a missing or unreadable record, an unverified head, or pass inputs this head has not seen run the pass.
// A transfer that rewrites the source moves the head, so its own CAS always runs the pass again.
const NORMALIZED_HISTORY_STORAGE_PREFIX = 'account-settings-history-normalized-v1:';
const NormalizedHistoryRecordSchema = z.object({
    headVersion: z.number().check(z.int(), z.nonnegative()),
    roots: z.array(z.string()),
    /**
     * The pass inputs a completed pass used at this head beyond its roots: Saved Secret recovery, the Profile
     * transfer revision, Saved Secret transfers and legacy Role receipts (identities and revisions only, no values).
     */
    inputs: z.optional(z.array(z.string())),
    /** History versions the last pass at this head left cleanup-pending; reported again until Settings change. */
    pendingVersions: z.optional(z.array(z.number().check(z.int(), z.nonnegative()))),
});
type NormalizedHistoryRecord = z.infer<typeof NormalizedHistoryRecordSchema>;

function readNormalizedHistoryRecord(scopeKey: string): NormalizedHistoryRecord | null {
    try {
        const raw = getPersistenceStorage().getString(NORMALIZED_HISTORY_STORAGE_PREFIX + scopeKey);
        const parsed = raw === undefined ? null : NormalizedHistoryRecordSchema.safeParse(JSON.parse(raw));
        return parsed?.success ? parsed.data : null;
    } catch (error) {
        console.warn('[settings-history] Normalized-history record could not be read; the next catalog load normalizes.', error);
        return null;
    }
}

function writeNormalizedHistoryRecord(scopeKey: string, record: NormalizedHistoryRecord): void {
    try {
        getPersistenceStorage().set(NORMALIZED_HISTORY_STORAGE_PREFIX + scopeKey, JSON.stringify(record));
    } catch (error) {
        console.warn('[settings-history] Normalized-history record could not be saved; the next catalog load normalizes.', error);
    }
}

const sortedJson = (entries: readonly unknown[] | undefined) => entries?.map(entry => JSON.stringify(entry)).sort();

/**
 * The identity of what a pass decided beyond head and roots: the recovery fields that decide recovery equality
 * (without the source document) and the transfer proofs it carried. The Profile catalog passes its active
 * transfer revision on every load, so it is an input like the others, not a reason to run every time.
 */
function historyPassInputsIdentity(params: HistoryNormalizationParams): string | null {
    const recovery = params.savedSecretRecovery;
    const { savedSecretTransfers, legacyRoleArtifactTransfers } = params.destinationAuthority;
    const identity = {
        ...(recovery ? { recovery: { accountId: recovery.accountId, sourceVersion: recovery.source.version,
            resources: recovery.resources.map(({ resourceId, ownerAccountId, revision, materialStatus }) => ({ resourceId, ownerAccountId, revision, materialStatus })),
            resolver: Boolean(recovery.resolveResourceValue) } } : {}),
        ...(params.expectedProfileTransferRevision === undefined ? {} : { profileTransferRevision: params.expectedProfileTransferRevision }),
        ...(savedSecretTransfers?.length ? { savedSecretTransfers: sortedJson(savedSecretTransfers) } : {}),
        ...(legacyRoleArtifactTransfers === undefined ? {} : { legacyRoleArtifactTransfers: sortedJson(legacyRoleArtifactTransfers) }),
    };
    return Object.keys(identity).length ? JSON.stringify(identity) : null;
}

/** Nothing new since the last recorded pass: same observed head and every root already normalized. Returns that pass's result. */
function readUnchangedHistoryNormalization(params: HistoryNormalizationParams, headVersion: number | null): AccountSettingsHistoryCleanupResult | null {
    if (headVersion === null) return null;
    const record = readNormalizedHistoryRecord(accountSettingsScopeKeySuffix(params.settingsScope));
    if (!record || record.headVersion !== headVersion) return null;
    const inputs = historyPassInputsIdentity(params);
    if (inputs !== null && !(record.inputs ?? []).includes(inputs)) return null;
    const normalized = new Set(record.roots);
    if (!params.destinationAuthority.activeTransferredRoots.every(root => normalized.has(root))) return null;
    return record.pendingVersions?.length ? { status: 'cleanup-pending', versions: record.pendingVersions } : { status: 'complete' };
}

/** Private transport for the incumbent approved, exact-version purge intent. */
export async function purgeAccountSettingsHistoryVersions(params: Readonly<{
    credentials: AuthCredentials; settingsScope: AccountSettingsScope; versions: readonly number[]; signal?: AbortSignal;
    requestContext?: Readonly<{ request: ServerFetch; isCurrent(): boolean; dispose?(): void }>;
}>): Promise<AccountSettingsHistoryCleanupResult> {
    const admitted = SettingsDeclarationOperationInputV1Schema.parse({ kind: 'account_settings_history_purge', versions: params.versions });
    if (admitted.kind !== 'account_settings_history_purge') throw new Error('Invalid history purge intent');
    const captured = params.requestContext ?? await captureAccountSettingsRequest(params);
    if (!captured) throwStaleRestoreScope();
    const pending = new Set<number>();
    try {
        const currentness = await fetchAccountEncryptionCurrentness(params.credentials, { request: captured.request, signal: params.signal });
        if (currentness.settingsVersion === undefined) throw new AccountSettingsHistoryRestoreUnavailableError(0, 'Settings currentness unavailable');
        const controlResponse = await captured.request(PROFILE_TRANSFER_ROUTE_V1, { method: 'GET', signal: params.signal });
        if (!captured.isCurrent()) throwStaleRestoreScope();
        if (!controlResponse.ok) throw new AccountSettingsHistoryRestoreUnavailableError(controlResponse.status, 'Profile transfer currentness unavailable');
        const control = ProfileTransferRowReadResponseV1Schema.parse(await controlResponse.json());
        if (control.status !== 'absent' && control.status !== 'deleted' && control.status !== 'present') {
            throw new AccountSettingsHistoryRestoreUnavailableError(0, 'Profile transfer currentness unavailable');
        }
        const mutation = AccountSettingsV2HistoryMutationRequestSchema.parse({ expectedSettingsVersion: currentness.settingsVersion,
            expectedProfileTransferRevision: control.status === 'absent' ? 'absent' : control.revision,
            expectedEncryptionCurrentness: { mode: currentness.mode, signingKeyFingerprint: currentness.signingKeyFingerprint,
                contentKeyFingerprint: currentness.contentKeyFingerprint }, operation: { kind: 'purge' } });
        const versions = [...new Set(admitted.versions)];
        const results = await mutateAccountSettingsHistoryVersionsV1({
            isCurrent: () => captured.isCurrent() && !params.signal?.aborted,
            request: async (path, { method, body }) => {
                const response = await captured.request(path, {
                    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: params.signal,
                }, { retry: 'none' });
                return { status: response.status, data: await response.json().catch(() => null) };
            },
        }, versions.map(version => ({ version, mutation })));
        for (const version of versions) {
            const status = results.get(version);
            if (status !== 'applied' && status !== 'not_found') pending.add(version);
        }
        return pending.size ? { status: 'cleanup-pending', versions: [...pending] } : { status: 'complete' };
    } finally { captured.dispose?.(); }
}

/** One pass after source cleanup, including the previous document it just retained. */
export async function normalizeAccountSettingsHistoryAfterTransfer(params: Readonly<{
    credentials: AuthCredentials; encryption: Encryption | null; settingsScope: AccountSettingsScope;
    destinationAuthority: AccountSettingsHistoryDestinationAuthorityV1;
    expectedProfileTransferRevision?: number | 'absent';
    savedSecretRecovery?: AccountSettingsHistorySavedSecretRecoveryV1;
    /** An incumbent transfer/Action lifetime; never recapture a different Home. */
    requestContext?: Readonly<{ request: ServerFetch; signal?: AbortSignal; isCurrent(): boolean; dispose?(): void }>;
}>): Promise<AccountSettingsHistoryCleanupResult> {
    const captured = params.requestContext ?? await captureAccountSettingsRequest(params);
    if (!captured) throwStaleRestoreScope();
    try {
        if (!captured.isCurrent()) throwStaleRestoreScope();
        const observedHead = readObservedAccountSettingsHeadVersion(params.settingsScope, { credentials: params.credentials, request: captured.request });
        const unchanged = readUnchangedHistoryNormalization(params, observedHead);
        if (unchanged) return unchanged;
        for (const [key, entry] of completedHistoryNormalizations) {
            if (!entry.isCurrent()) completedHistoryNormalizations.delete(key);
        }
        const trigger = ++historyNormalizationClock;
        const shared = coveringHistoryNormalization(params, trigger);
        if (shared) {
            shared.latestTrigger = Math.max(shared.latestTrigger, trigger);
            params.destinationAuthority.activeTransferredRoots.forEach(root => shared.roots.add(root));
            const result = await shared.result;
            if (!captured.isCurrent()) throwStaleRestoreScope();
            return result;
        }
        const waiting = mergeableTrailingPass(params);
        if (waiting) {
            waiting.pass.params = waiting.merged;
            waiting.pass.latestTrigger = Math.max(waiting.pass.latestTrigger, trigger);
            params.destinationAuthority.activeTransferredRoots.forEach(root => waiting.pass.roots.add(root));
            const result = await waiting.pass.result;
            if (!captured.isCurrent()) throwStaleRestoreScope();
            return result;
        }
        let settle!: { resolve(result: AccountSettingsHistoryCleanupResult): void; reject(error: unknown): void };
        const own: HistoryNormalizationPass = { params, isCurrent: captured.isCurrent, latestTrigger: trigger, startedAt: null,
            roots: new Set(params.destinationAuthority.activeTransferredRoots), fetched: new Map(),
            result: new Promise((resolve, reject) => { settle = { resolve, reject }; }) };
        own.result.catch(() => undefined);
        historyNormalizationPasses.add(own);
        try {
            settle.resolve(await runTrailingHistoryNormalization(own, captured));
        } catch (error) {
            settle.reject(error);
        } finally {
            historyNormalizationPasses.delete(own);
        }
        return await own.result;
    } finally { captured.dispose?.(); }
}

/** Waits for the Account's running pass, then defers to a covering later pass or runs its own. */
async function runTrailingHistoryNormalization(own: HistoryNormalizationPass,
    captured: Readonly<{ request: ServerFetch; signal?: AbortSignal; isCurrent(): boolean }>): Promise<AccountSettingsHistoryCleanupResult> {
    while (true) {
        const running = runningAccountPass(own.params);
        if (running) {
            await running.result.catch(() => undefined);
            if (!captured.isCurrent()) throwStaleRestoreScope();
            running.fetched.forEach((response, path) => own.fetched.set(path, response));
            continue;
        }
        // Another trailing pass that covers this one (and starts after all its triggers) serves them all.
        const covering = coveringHistoryNormalization(own.params, own.latestTrigger, own);
        if (!covering) break;
        historyNormalizationPasses.delete(own);
        covering.latestTrigger = Math.max(covering.latestTrigger, own.latestTrigger);
        own.roots.forEach(root => covering.roots.add(root));
        const result = await covering.result;
        if (!captured.isCurrent()) throwStaleRestoreScope();
        return result;
    }
    own.startedAt = ++historyNormalizationClock;
    const params = own.params;
    const key = accountSettingsScopeKeySuffix(params.settingsScope);
    // The head this pass starts from; a write during the pass is reported pending and records nothing.
    const headAtStart = readObservedAccountSettingsHeadVersion(params.settingsScope, { credentials: params.credentials, request: captured.request });
    const previous = completedHistoryNormalizations.get(key);
    const checkpoint: AccountSettingsHistoryNormalizationCheckpointV1 = previous
        && sameHistoryNormalizationAccount(previous.params, params) ? { ...previous.checkpoint }
        : { verifiedUnchanged: readVerifiedHistoryRows(key) };
    const reader = createAccountSettingsStoredContentReader(params.encryption, captured.signal);
    const completed = await normalizeAccountSettingsHistoryClientV1({ destinationAuthority: params.destinationAuthority, checkpoint,
        ...(params.savedSecretRecovery ? { savedSecretRecovery: params.savedSecretRecovery } : {}),
        ...(params.expectedProfileTransferRevision === undefined ? {} : { expectedProfileTransferRevision: params.expectedProfileTransferRevision }), ports: {
        ...withHandedSnapshots(createHistoryCapturePorts({ ...params, ...captured,
            resolveTransferStorage: currentness => resolveHistoryTransferStorage({ ...params, request: captured.request },
                projectAccountEncryptionIdentity(currentness)),
        }), own.fetched),
        readObservedCurrentness: async () => {
            if (headAtStart === null) return null;
            const binding = readAccountEncryptionObservationBinding(captured.request, params.credentials);
            if (!binding) return null;
            const witness = await binding.readWitness().catch(() => null);
            if (!witness || !captured.isCurrent() || readObservedAccountSettingsHeadVersion(params.settingsScope, {
                credentials: params.credentials, request: captured.request,
            }) !== headAtStart) return null;
            admitReportedAccountMode({ reported: witness.mode, custody: readAccountE2eeCustody(params.credentials) });
            // Settings writes can advance independently of the encryption witness.
            return { ...witness, settingsVersion: headAtStart };
        },
        openSnapshot: async content => {
            const opened = await reader.open({ content });
            if (!captured.isCurrent()) throwStaleRestoreScope();
            return opened.raw;
        },
        resealSnapshot: (raw, recorded, currentness) => resealHistorySnapshot({ ...params, request: captured.request }, raw, recorded, currentness),
    } }).finally(reader.dispose);
    if (!captured.isCurrent()) throwStaleRestoreScope();
    // Verified-unchanged rows are evidence too: a later head move re-reads only new rows.
    if (checkpoint.completed || checkpoint.settledPending || checkpoint.verifiedUnchanged?.size) {
        completedHistoryNormalizations.set(key, { params, isCurrent: captured.isCurrent, checkpoint });
    }
    writeVerifiedHistoryRows(key, checkpoint.verifiedUnchanged);
    // A pending row (one this client cannot open, or a refused normalize) does not change until Settings change:
    // retrying it on every catalog load repeats the same reads (owner ruling 2026-11-15, "runs only on change").
    // The pass is recorded at its head either way; the next Settings write runs it again.
    if ((completed.status === 'complete' || completed.status === 'cleanup-pending') && headAtStart !== null) {
        const previous = readNormalizedHistoryRecord(key);
        const sameHead = previous?.headVersion === headAtStart;
        const roots = new Set(sameHead ? previous.roots : []);
        own.roots.forEach(root => roots.add(root));
        const inputs = new Set(sameHead ? previous.inputs ?? [] : []);
        const identity = historyPassInputsIdentity(params);
        if (identity !== null) inputs.add(identity);
        writeNormalizedHistoryRecord(key, { headVersion: headAtStart, roots: [...roots].sort(),
            ...(inputs.size ? { inputs: [...inputs].sort() } : {}),
            ...(completed.status === 'cleanup-pending' ? { pendingVersions: [...completed.versions] } : {}) });
    }
    return completed;
}

export type RestoreAccountSettingsFromHistorySnapshotParams = Readonly<{
    credentials: AuthCredentials;
    resolveEncryption: (identity: AccountEncryptionIdentity, signal: AbortSignal) => Promise<Encryption | null>;
    /** The historical snapshot version to restore. */
    historyVersion: number;
    /**
     * The current Account Settings version the caller restored from. One-shot:
     * a moved version returns `conflict` with the current version.
     */
    expectedSettingsVersion: number;
    /** Captured destination evidence; source presence is never authority. */
    destinationAuthority?: AccountSettingsHistoryDestinationAuthorityV1;
    /** The rendered Account Settings scope that owns this restore gesture. */
    settingsScope: AccountSettingsScope;
    settingsSecretsKey?: Uint8Array | null;
    settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
    signal?: AbortSignal;
}>;

export async function restoreAccountSettingsFromHistorySnapshot(
    params: RestoreAccountSettingsFromHistorySnapshotParams,
): Promise<AccountSettingsHistoryRestoreResult> {
    const captured = await captureAccountSettingsRequest(params);
    if (!captured) return throwStaleRestoreScope();
    const { request, isCurrent } = captured;
    const opening: {
        encryption: Encryption | null;
        history?: ReturnType<typeof createRecoverySelectedResealHistoryReader>;
    } = { encryption: null };
    let historicalEncryption: Encryption | undefined;
    let reader: ReturnType<typeof createAccountSettingsStoredContentReader> | undefined;

    try {
        const detail = await fetchHistorySnapshot(request, params.historyVersion, isCurrent);
        if (detail.content?.t === 'plain') {
            // A Home-supplied Plain row carries no authenticated evidence of a Plain period.
            admitReportedAccountMode({ reported: 'plain', custody: readAccountE2eeCustody(params.credentials) });
        }
        const destination = await captureAccountSettingsHistoryDestinationAuthorityV1({
            destinationAuthority: params.destinationAuthority,
            ports: createHistoryCapturePorts({ ...params, request, isCurrent,
                resolveTransferStorage: async currentness => {
                    const identity = projectAccountEncryptionIdentity(currentness);
                    opening.encryption = await params.resolveEncryption(identity, captured.signal);
                    const storage = await resolveHistoryTransferStorage({ ...params, ...captured, encryption: opening.encryption }, identity);
                    if (!storage.readPredecessorHistory) return storage;
                    opening.history = createRecoverySelectedResealHistoryReader(storage.readPredecessorHistory);
                    return { ...storage, readPredecessorHistory: { read: opening.history.read } };
                },
            }),
        });
        // Plain Accounts can still hold genuine historical material for an encrypted revision.
        if (destination.currentness.mode === 'plain' && detail.content?.t === 'encrypted'
            && !isTokenOnlyAuthCredentials(params.credentials)) {
            historicalEncryption = await createEncryptionFromAuthCredentials(params.credentials);
        }
        if (!isCurrent()) throwStaleRestoreScope();
        // Open in the recorded mode. The ordinary writer reseals to the current Account mode.
        reader = createAccountSettingsStoredContentReader(historicalEncryption ?? opening.encryption, captured.signal, opening.history);
        let opened: OpenedAccountSettingsStoredContent;
        try {
            opened = await reader.open({ content: detail.content });
        } catch (error) {
            throw new AccountSettingsHistoryRestoreUnavailableError(0,
                error instanceof Error ? error.message : 'Historical snapshot cannot be opened');
        }
        const historicalRaw = opened.raw ?? {};
        if (!isCurrent()) throwStaleRestoreScope();

        const result = await syncSettings({
            credentials: params.credentials,
            encryption: opening.encryption,
            settingsScope: params.settingsScope,
            requestContext: { ...captured, readStoredContent: reader.open, admittedOpeningCurrentness: destination.currentness },
            settingsSecretsKey: params.settingsSecretsKey ?? null,
            settingsSecretsReadKeys: params.settingsSecretsReadKeys,
            // Restore never carries pending deltas: unflushed pending settings make
            // the one-shot path fail closed instead of mixing into history restore.
            pendingSettings: {},
            clearPendingSettings: () => {},
            oneShotServerSettingsMutation: {
                expectedSettingsVersion: params.expectedSettingsVersion,
                expectedProfileTransferRevision: destination.expectedProfileTransferRevision,
                mutate: (latestRaw) => {
                    if (!isCurrent()) throwStaleRestoreScope();
                    const application = applyAccountSettingsHistoryRestoreV1(latestRaw, historicalRaw, destination.authority);
                    if (application.status === 'invalid') {
                        throw new AccountSettingsHistoryRestoreInvalidError(application.reason);
                    }
                    return {
                        settings: application.raw as Record<string, unknown>,
                        value: {
                            restoredFromHistoryVersion: detail.version,
                            mergeStatus: application.status,
                        } as const,
                    };
                },
            },
        });
        // The one-shot mutation path always settles with a typed result.
        if (!result) {
            throw new AccountSettingsHistoryRestoreUnavailableError(0, 'Restore produced no result');
        }

        if (result.status === 'conflict') {
            return Object.freeze({
                status: 'conflict',
                currentSettingsVersion: result.currentSettingsVersion,
            });
        }
        if (result.status === 'outcomeUnknown') {
            return Object.freeze({
                status: 'outcomeUnknown',
                lastKnownSettingsVersion: result.lastKnownSettingsVersion,
            });
        }
        if (result.status === 'invalid') {
            throw new AccountSettingsHistoryRestoreInvalidError('invalidValue');
        }
        // The pure classification merge owns unchanged/applied. The one-shot
        // writer skips the POST for `unchanged`, so it never creates a history
        // entry merely because a server happened to reuse or alter version rules.
        const unchanged = result.value.mergeStatus === 'unchanged';
        return Object.freeze({
            status: unchanged ? 'unchanged' : 'applied',
            settingsVersion: result.settingsVersion,
        });
    } catch (error) {
        if (!isCurrent()) return throwStaleRestoreScope();
        throw error;
    } finally {
        reader?.dispose();
        opening.history?.dispose();
        historicalEncryption?.retireAccountMaterial();
        captured.dispose();
    }
}
