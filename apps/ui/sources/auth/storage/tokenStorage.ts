import type { AccountE2eeAuthCredentials, AuthCredentials, TokenOnlyAuthCredentials, LegacyAuthCredentials, DataKeyAuthCredentials, RotatedContentAuthCredentials } from './authCredentials';
export type { AccountE2eeAuthCredentials, AuthCredentials, TokenOnlyAuthCredentials, LegacyAuthCredentials, DataKeyAuthCredentials, RotatedContentAuthCredentials, AccountE2eeMaterialCustody } from './authCredentials';
import { isSameAuthBearerSignIn, resolveAuthCredentialsScopeKey } from './resolveAuthCredentialsScopeKey';
import { Platform } from 'react-native';
import { log } from '@/log';
import tweetnacl from 'tweetnacl';
import { parseToken } from '@/utils/auth/parseToken';
import { z } from 'zod/mini';
import * as zMini from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';
import { RotatedAccountContentCredentialV1Schema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountEncryptionMigrateRequestBindingDigestV1Schema } from '@happier-dev/protocol/account/encryptionMigrateBindingDigestV1';
import { AuthEntryProviderPresentationV1Schema } from '@happier-dev/protocol/auth/providerPresentationV1';
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams/invitation';
import type { AuthEntryProviderPresentationV1} from '@happier-dev/protocol/auth/providerPresentationV1';
import type { TeamInvitationPostAuthContinuationV1 } from '@happier-dev/protocol/teams/invitation';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import { TeamSignInDraftIntentSchema } from '@/components/sessions/access/teamSignInDraftIntent';
import { matchesTeamSignInDraftIntent } from '@/components/teams/entry/teamSignInPath';
import { admitOpaqueInternalReturnPath, normalizeInternalReturnPath } from '@/utils/path/routeUtils';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage, usesVolatileBrowserStorage } from '@/sync/domains/state/persistenceStorage';
import { completeDesktopAccountCredentialReplacement, publishDesktopAccountCredentialMutation, retireDesktopAccountWindowsBeforeCredentialChange } from '@/desktop/window/accountWindowAuthBoundary';
import {
    areServerProfileIdentifiersEquivalent,
    getActiveServerId,
    getActiveServerUrl,
    getServerProfileById,
    isOtherIdentifiedHomeAtLoopbackUrl,
    listServerProfiles,
} from '@/sync/domains/server/serverProfiles';
import { HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import { retireIrohHomeTransportDiagnostics } from '@/sync/runtime/irohHomeTransportDiagnostics';
import { withHomeMutationAuthority, type HomeMutationAuthority } from '@/sync/domains/server/homeMutationLock';
import { digest } from '@/platform/digest';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { PublicShareReviewEncryptedEmailV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { admitReportedAccountMode, type AccountE2eeCustody } from '@happier-dev/sync-client/account/accountModeAdmission';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { updateAndroidPreviewCredential } from '../../../modules/happier-activity-notifications/androidPreviewCredential';
import {
    readDeviceLocalStorageString,
    removeDeviceLocalStorageString,
    writeDeviceLocalStorageString,
} from './deviceLocalStorage';
import {
    readNativeSecureStoreString,
    removeNativeSecureStoreString,
    writeNativeSecureStoreString,
} from './nativeSecureStoreWithDevFallback';

const AUTH_KEY = 'auth_credentials';
const PENDING_EXTERNAL_AUTH_KEY = 'pending_external_auth';
const PENDING_EXTERNAL_AUTH_GLOBAL_KEY = 'pending_external_auth__global';
const PENDING_EXTERNAL_CONNECT_KEY = 'pending_external_connect';
const PENDING_EXTERNAL_CONNECT_GLOBAL_KEY = 'pending_external_connect__global';
const HOME_DELIBERATE_SIGN_OUT_KEY = 'home_deliberate_sign_out';
const RECOVERY_KEY_REMINDER_DISMISSED_KEY = 'recovery_key_reminder_dismissed';
const ACCOUNT_SERVICE_RECOVERY_KEY_REMINDER_DISMISSED_KEY = 'account_service_recovery_key_reminder_dismissed';
const PENDING_PERSONAL_HOME_BOOTSTRAP_SEED_KEY = 'pending_personal_home_bootstrap_seed';

/**
 * Account Service credentials are deliberately kept outside the Home credential
 * scope.  These names are persisted contracts: do not fold them into
 * `auth_credentials` or `pending_external_auth`, since older Home readers may
 * consume that data.
 */
export const ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY =
    'account_directory_auth_credentials';
export const PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY =
    'pending_account_directory_auth';
export const ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS =
    10 * 60 * 1000;
const ACCOUNT_DIRECTORY_STORAGE_MUTATION_LOCK_PREFIX =
    'happier:account-directory-storage-mutation';

function textToUtf8Bytes(value: string): Uint8Array {
    return new TextEncoder().encode(value);
}

type ScopedStorageKeys = Readonly<{
    primary: string;
    legacy: readonly string[];
}>;

type PendingPersonalHomeBootstrapSeedRecord = Readonly<{
    v: 1;
    seedBase64Url: string;
}>;

export type ServerCredentialLookupOptions = Readonly<{
    serverId?: string | null;
    /** Only write when the currently stored credential still owns this scope. */
    expectedCredentials?: AuthCredentials;
    /** Ordinary authentication refresh retains genuine keys for the same Account. Exact replacement remains the default. */
    preserveHistoricalEncryption?: boolean;
    /**
     * The Home reports this Account as Plain and the person accepted it at an explicit sign-in. Genuine
     * same-Account keys this device holds as active then become history; an implicit refresh never sets this.
     */
    verifiedPlainAccount?: boolean;
}>;

type ServerCredentialRemovalOptions = ServerCredentialLookupOptions & Readonly<{
    /** A focused sign-out also withdraws a renewed bearer in the same sign-in and key custody. */
    acceptRenewedSignIn?: true;
    confirmedErasureAccountId?: string;
    deliberateSignOut?: true;
    onDeliberateSignOutPersistenceFailure?: () => void;
    /**
     * Forgets the Home itself, once its sign-in is gone and before that is announced: a reader told that the
     * sign-in was withdrawn must find no Home left to ask again.
     */
    commitProfileRemoval?: (authority: HomeMutationAuthority) => Promise<void>;
}>;

function nativeErasureKey(credentialKey: string): string {
    return `pending_account_erasure:${credentialKey}`;
}

function readNativeErasureAccountId(credentialKey: string): string | undefined {
    return Platform.OS === 'web' ? undefined : getPersistenceStorage().getString(nativeErasureKey(credentialKey));
}

function credentialBelongsToAccount(credential: AuthCredentials, accountId: string): boolean {
    try {
        return parseToken(credential.token) === accountId;
    } catch {
        return false;
    }
}

type ReviewedHomeCredentialWriteOptions = ServerCredentialLookupOptions & Readonly<{
    /** The shared Home record the new sign-in was reviewed against. Null records reviewed absence. */
    reviewedCredentials?: AuthCredentials | null;
}>;

export class HomeCredentialReviewChangedError extends Error {
    constructor() {
        super('Stored sign-in changed during review');
        this.name = 'HomeCredentialReviewChangedError';
    }
}

type HomeCredentialWriteOptions = ReviewedHomeCredentialWriteOptions & Readonly<{
    /** A key challenge proved renewal of the exact bearer in expectedCredentials. */
    keyChallengeRenewal?: true;
}>;

/**
 * How a credential read reports a device secure-storage read failure.
 * `absent` (default) keeps the tolerant contract boot, request and migration
 * paths rely on: an unreadable store reads as no credential. `surface` rethrows
 * the storage error so a caller that can present "unavailable" never turns a
 * transient keychain/storage failure into a sign-out claim.
 */
export type ServerCredentialReadOptions = ServerCredentialLookupOptions & Readonly<{
    storageReadFailure?: 'absent' | 'surface';
    /** For observers that report departures: unreadable data cannot prove absence. */
    requireConfirmedAbsence?: true;
}>;

/**
 * Exact-scope rollback handle returned by
 * `TokenStorage.setCredentialsForServerUrlWithRollback`. Composition owners
 * that write Home credentials before a final profile adoption must call
 * `rollback()` when that adoption fails. `serverId` is the canonical identity
 * the write was keyed by (null for a legacy URL-scope write).
 * Rollback reports false if a successor owns primary before restoration; a
 * successfully completed rollback remains an idempotent true without writes.
 */
export type HomeCredentialWriteRollback = Readonly<{
    serverUrl: string;
    serverId: string | null;
    /** What the writer stored, with any key it kept for the same Account. */
    credentials: AuthCredentials;
    /** Captured by the canonical writer before this replacement. */
    previousToken?: string;
    complete?(committedServerUrl: string): Promise<void>;
    rollback(): Promise<boolean>;
}>;

export type HomeCredentialMutationEvent = Readonly<{
    kind: 'credentials_set' | 'credentials_removed';
    serverId: string;
    serverUrl: string;
    credentials?: AuthCredentials;
    /** The credential a `credentials_set` replaced, as read under the writer's scope lock. */
    previousCredentials?: AuthCredentials | null;
    /** Account identified by the credential withdrawn in a scoped sign-out. Local only. */
    removedAccountId?: string;
    /** Local proof that the exact previous credential was renewed by a key challenge. */
    keyChallengeRenewal?: true;
}>;

/** The existing desktop notice carries routing facts, never credentials or keys. */
export type HomeCredentialMutationNotice = Pick<HomeCredentialMutationEvent, 'kind' | 'serverId' | 'serverUrl'>;

/** A missing credential permits a full shell's existing Connect recovery, never authenticated content. */
export type HomeCredentialContext = Readonly<{ serverId: string; accountId: string | null }>;

/** Routing facts only. Bearers and encryption material remain with this credential owner. */
export function homeAccountCredentialScope(serverId: string | null, token: string | undefined): ServerAccountScope | null {
    if (!serverId || !token) return null;
    try { return { serverId, accountId: parseToken(token) }; }
    catch { return null; } // Malformed stored credentials cannot identify an eligible Account context.
}

type AndroidPreviewWithdrawal = Readonly<{ serverId: string; accountId: string | null }>;

function clearAndroidPreviewCredential(scope: AndroidPreviewWithdrawal | null): boolean {
    return !scope || Platform.OS !== 'android' || updateAndroidPreviewCredential(scope.serverId, scope.accountId, null);
}

function writeAndroidPreviewCredential(scope: ServerAccountScope | null, token: string): void {
    if (scope && Platform.OS === 'android' && !updateAndroidPreviewCredential(scope.serverId, scope.accountId, token)) {
        // The app write is already committed. Retire the older copy so native
        // enrichment can recover through normal enrollment with the current record.
        clearAndroidPreviewCredential(scope);
    }
}

/** Adoption calls this only after its credential write and profile commit have succeeded. */
export async function completeHomeCredentialReplacement(serverUrl: string, serverId: string | null, previousToken: string | undefined, nextToken: string): Promise<void> {
    const previous = homeAccountCredentialScope(serverId, previousToken);
    if (!previous || previous.accountId === homeAccountCredentialScope(serverId, nextToken)?.accountId) return;
    const { forgetStoredAccountConsultations, forgetStoredLists, reportSavedListsRemovalFailure, storedHomeIds } =
        await import('@/sync/domains/state/forgetStoredAccounts');
    const stored = { homeIds: storedHomeIds(previous.serverId), accountId: previous.accountId };
    if (Platform.OS === 'web') void forgetStoredLists(stored).catch(reportSavedListsRemovalFailure);
    else {
        try { forgetStoredAccountConsultations(stored); }
        catch { void reportSavedListsRemovalFailure(); }
    }
    if (desktopHostKind() === 'tauri') {
        await completeDesktopAccountCredentialReplacement([previous], { kind: 'credentials_set', serverId: previous.serverId, serverUrl: normalizeUrl(serverUrl) });
    }
}

type HomeCredentialMutationListener = (event: HomeCredentialMutationEvent) => void;

const homeCredentialMutationListeners = new Set<HomeCredentialMutationListener>();
let stopBrowserHomeCredentialObserver: (() => void) | undefined;

export function subscribeHomeCredentialMutations(
    listener: HomeCredentialMutationListener,
): () => void {
    homeCredentialMutationListeners.add(listener);
    stopBrowserHomeCredentialObserver ??= observeBrowserHomeCredentials();
    return () => {
        homeCredentialMutationListeners.delete(listener);
        if (homeCredentialMutationListeners.size === 0) {
            stopBrowserHomeCredentialObserver?.();
            stopBrowserHomeCredentialObserver = undefined;
        }
    };
}

/**
 * The keyless sign-ins this browser tab has read, by storage key. When another tab adds the Account's first key, this
 * tab keeps reading its keyless sign-in until the observer below has asked about unsaved text: any reader that met the
 * key first would replace the workspace without a question.
 */
const keylessTabSignIns = new Map<string, AuthCredentials>();
const heldTabSignIns = new WeakSet<AuthCredentials>();

function readTabSignIn(key: string, stored: AuthCredentials): AuthCredentials {
    if (!stopBrowserHomeCredentialObserver) return stored;
    if (!holdsAccountE2eeMaterial(stored)) {
        keylessTabSignIns.set(key, stored);
        return stored;
    }
    const opened = keylessTabSignIns.get(key);
    if (!opened || homeAccountCredentialScope(key, opened.token)?.accountId !== homeAccountCredentialScope(key, stored.token)?.accountId) return stored;
    // The other tab still renews this sign-in; only its key waits.
    const held: AuthCredentials = isSameAuthBearerSignIn(opened.token, stored.token)
        ? { token: stored.token, ...(stored.refreshCredential ? { refreshCredential: stored.refreshCredential } : {}) }
        : opened;
    heldTabSignIns.add(held);
    return held;
}

/** This tab has not taken over its Account's new key yet, so the tab that holds the key renews the sign-in. */
export function isSignInHeldForNewKey(credentials: AuthCredentials): boolean {
    return heldTabSignIns.has(credentials);
}

/** Another tab removed a Home's sign-in, or gave the same Account's sign-in its first key. */
function observeBrowserHomeCredentials(): (() => void) | undefined {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || desktopHostKind() !== null || usesVolatileBrowserStorage()) return;
    const target = window;
    const onStorage = ({ key, oldValue, newValue, storageArea }: StorageEvent) => {
        if (!key?.startsWith(`${AUTH_KEY}__srv_`) || !storageArea || storageArea !== target.localStorage) return;
        if (newValue === null) keylessTabSignIns.delete(key);
        const previous = newValue === null ? null : parseCredentialsRaw(oldValue);
        if (newValue !== null && (!previous || holdsAccountE2eeMaterial(previous))) return;
        const readGainedKey = async (authority: HomeMutationAuthority, serverUrl: string, serverId: string | null | undefined) => {
            const current = previous && await getHomeCredentialsUnderMutationAuthority(authority, serverUrl, { serverId });
            return current && holdsAccountE2eeMaterial(current) && homeAccountCredentialScope(serverId ?? null, current.token)?.accountId
                === homeAccountCredentialScope(serverId ?? null, previous.token)?.accountId ? current : null;
        };
        // Another tab's write may be followed by a rollback before it releases the Home lock.
        fireAndForget((async () => {
            const focusedGain = await withHomeMutationAuthority(undefined, async (authority) => {
                let gainedAtFocus: Readonly<{ serverUrl: string; serverId?: string | null }> | null = null;
                for (const { serverUrl, serverId } of listKnownServerCleanupTargets()) {
                    const lookup = { serverId };
                    const keys = await getAuthKeys(serverUrl, lookup);
                    if (!keys || (key !== keys.primary && !keys.legacy.includes(key))) continue;
                    if (previous) {
                        const current = await readGainedKey(authority, serverUrl, serverId);
                        if (current && serverId && areServerProfileIdentifiersEquivalent(serverId, getActiveServerId())) gainedAtFocus = { serverUrl, serverId };
                        else if (current) {
                            keylessTabSignIns.delete(key);
                            emitHomeCredentialMutation('credentials_set', serverUrl, lookup, current, previous);
                        }
                        continue;
                    }
                    if ([keys.primary, ...keys.legacy].every((slot) => storageArea.getItem(slot) === null)) {
                        emitHomeCredentialMutation('credentials_removed', serverUrl, lookup, undefined, parseCredentialsRaw(oldValue) ?? undefined);
                    }
                }
                return gainedAtFocus;
            });
            // The key reopens this tab's workspace, so its unsaved editors are asked first, outside the Home lock.
            // Keep editing leaves the tab on the sign-in it opened with until it reloads.
            if (!focusedGain || !await (await import('@/utils/navigation/runGuardedNavigation')).prepareMountedWindowPresentationTransfer()) return;
            await withHomeMutationAuthority(undefined, async (authority) => {
                const { serverUrl, serverId } = focusedGain;
                const current = await readGainedKey(authority, serverUrl, serverId);
                if (!current || !previous) return;
                keylessTabSignIns.delete(key);
                emitHomeCredentialMutation('credentials_set', serverUrl, { serverId }, current, previous);
            });
        })(), { tag: 'TokenStorage.browserHomeCredentialChange', logError: false });
    };
    target.addEventListener('storage', onStorage);
    return () => target.removeEventListener('storage', onStorage);
}

const accountDirectoryCredentialMutationListeners = new Set<() => void>();

/**
 * Observe writes to the stored Account Service sign-ins (sign-in, sign-out, replacement), so
 * surfaces that state "signed in" re-read instead of keeping a stale answer.
 */
export function subscribeAccountDirectoryCredentialMutations(listener: () => void): () => void {
    accountDirectoryCredentialMutationListeners.add(listener);
    return () => {
        accountDirectoryCredentialMutationListeners.delete(listener);
    };
}

function emitAccountDirectoryCredentialMutation(): void {
    for (const listener of [...accountDirectoryCredentialMutationListeners]) {
        try {
            listener();
        } catch {
            // Persistence success is authoritative; an observer cannot fail the write.
        }
    }
}

/** Explicit Account Service endpoint/identity key. */
export type AccountDirectoryCredentialTarget = Readonly<{
    endpoint: string;
    /** Account Service/server identity returned by the OAuth audience. */
    serverIdentityId: string;
}>;

export type AccountDirectoryOAuthReturnCustody = Readonly<{
    endpoint: string;
    serverIdentityId: string;
    canonicalServerUrl: string;
    entryIntent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    /** Display identity of the provider used by this exact Account Service exchange. */
    signInProviderId?: string;
    /** Non-secret binding to the exact restricted credential committed for this return. */
    credentialTokenDigest: string;
    keyAuthSecret?: Uint8Array;
    authenticatedHome?: Readonly<{ homeServerIdentityId: string; credentials: AuthCredentials }>;
    homeAuthenticationFailure?: Readonly<{ homeServerIdentityId: string; code: 'restore_required' }>;
}>;

export type AccountHomeAuthenticationContinuation = Readonly<Pick<AccountDirectoryOAuthReturnCustody,
    'endpoint' | 'serverIdentityId' | 'canonicalServerUrl' | 'entryIntent' | 'returnTo' | 'accountEntryReturnTo'
    | 'credentialTokenDigest'
> & { homeServerIdentityId: string }>;

const ContinuationIdentitySchema = z.string().check(z.trim(), z.minLength(1));
const AccountContinuationIntentSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('refresh') }),
    z.strictObject({ kind: z.literal('link'), homeServerIdentityId: ContinuationIdentitySchema }),
    z.strictObject({ kind: z.literal('enroll'), homeServerIdentityId: ContinuationIdentitySchema }),
    z.strictObject({ kind: z.literal('enter'), target: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('automatic') }),
        z.strictObject({ kind: z.literal('explicit'), homeServerIdentityId: ContinuationIdentitySchema }),
    ]) }),
]);
const ContinuationEndpointSchema = z.pipe(z.string(), z.transform((value, context) => {
    const endpoint = normalizeAccountDirectoryEndpoint(value);
    if (endpoint) return endpoint;
    context.issues.push({ code: 'custom', message: 'Invalid Account-service endpoint', input: context.value });
    return z.NEVER;
}));
const ContinuationReturnPathSchema = z.pipe(z.string(), z.transform((value, context) => {
    const path = normalizeInternalReturnPath(value);
    if (path) return path;
    context.issues.push({ code: 'custom', message: 'Invalid internal return path', input: context.value });
    return z.NEVER;
}));
// Where the person started: its query can name a Home address and the link they opened, so it stays as written.
const ContinuationEntryReturnSchema = z.string().check(z.refine((value) => admitOpaqueInternalReturnPath(value) === value));
const AccountHomeAuthenticationContinuationSchema = z.strictObject({
    endpoint: ContinuationEndpointSchema,
    canonicalServerUrl: ContinuationEndpointSchema,
    serverIdentityId: ContinuationIdentitySchema,
    homeServerIdentityId: ContinuationIdentitySchema,
    entryIntent: AccountContinuationIntentSchema,
    returnTo: ContinuationReturnPathSchema,
    accountEntryReturnTo: z.optional(ContinuationEntryReturnSchema),
    credentialTokenDigest: z.string().apply((base) => base.check(z.refine<z.output<typeof base>>(isAccountDirectoryCredentialTokenDigest)) as typeof base & z.ZodMiniType<string, z.input<typeof base>>),
}).check(z.superRefine((row, context) => {
    const intentTarget = row.entryIntent.kind === 'enter'
        ? row.entryIntent.target.kind === 'explicit' ? row.entryIntent.target.homeServerIdentityId : null
        : row.entryIntent.kind === 'refresh' ? null : row.entryIntent.homeServerIdentityId;
    if (intentTarget && intentTarget !== row.homeServerIdentityId) {
        context.addIssue({ code: 'custom', path: ['entryIntent'], message: 'Home continuation target mismatch' });
    }
}));

export function parseAccountHomeAuthenticationContinuation(value: unknown): AccountHomeAuthenticationContinuation | null {
    const parsed = AccountHomeAuthenticationContinuationSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

let accountDirectoryOAuthReturnCustody: AccountDirectoryOAuthReturnCustody | null = null;

function clearAccountDirectoryOAuthReturnCustody(): void {
    accountDirectoryOAuthReturnCustody?.keyAuthSecret?.fill(0);
    accountDirectoryOAuthReturnCustody = null;
}

export type AccountDirectoryStorageReadResult<T> =
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'valid'; value: T }>
    | Readonly<{ kind: 'corrupt' }>
    | Readonly<{ kind: 'unavailable' }>;

export class AccountDirectoryStorageReadError extends Error {
    constructor(readonly reason: 'corrupt' | 'unavailable') {
        super(`Account Directory secure storage is ${reason}`);
        this.name = 'AccountDirectoryStorageReadError';
    }
}

type PendingExternalServerContext = Readonly<{
    serverId?: string;
    serverUrl?: string;
}>;

function normalizeUrlLegacy(raw: string): string {
    return String(raw ?? '').trim().replace(/\/+$/, '');
}

function normalizeUrl(raw: string): string {
    const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';

    try {
        const parsed = new URL(trimmed);
        const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
        if (
            hostname === '127.0.0.1'
            || hostname === '::1'
            || hostname === '[::1]'
            || hostname === 'localhost'
            || hostname.endsWith('.localhost')
        ) {
            parsed.hostname = 'localhost';
        } else {
            parsed.hostname = hostname;
        }

        const normalizedPath = parsed.pathname.replace(/\/+$/, '');
        const path = normalizedPath && normalizedPath !== '/' ? normalizedPath : '';
        const port = parsed.port ? `:${parsed.port}` : '';
        const auth = parsed.username
            ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
            : '';

        return `${parsed.protocol}//${auth}${parsed.hostname}${port}${path}${parsed.search}${parsed.hash}`.replace(/\/+$/, '');
    } catch {
        return trimmed;
    }
}

function sanitizeScopeToken(raw: string): string {
    const token = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_').replace(/_+/g, '_');
    return token || 'default';
}

function normalizeServerId(raw: string | null | undefined): string | null {
    const serverId = String(raw ?? '').trim();
    return serverId.length > 0 ? serverId : null;
}

/** Compare verified Home targets using the address normalization used by pending credential custody. */
export function matchesPendingExternalAuthHomeTarget(
    stored: Readonly<{ serverId: string; serverUrl: string }>,
    captured: Readonly<{ serverId: string; serverUrl: string }>,
): boolean {
    const serverId = normalizeServerId(captured.serverId);
    const serverUrl = normalizeUrl(captured.serverUrl);
    return serverId !== null && serverUrl !== ''
        && normalizeServerId(stored.serverId) === serverId
        && normalizeUrl(stored.serverUrl) === serverUrl;
}

function uniqueStrings(values: readonly (string | null | undefined)[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values) {
        const normalized = String(value ?? '').trim();
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        out.push(normalized);
    }
    return out;
}

async function getServerHashScopeForNormalizedUrl(normalizedUrl: string): Promise<string> {
    const normalized = String(normalizedUrl ?? '').trim();
    if (!normalized) return 'default';
    const hash = await digest('SHA-256', textToUtf8Bytes(normalized));
    return encodeBase64(hash, 'base64url');
}

function isAccountDirectoryCredentialTokenDigest(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
}

export async function digestAccountDirectoryCredentialToken(
    token: string,
): Promise<string> {
    const hash =
        await digest(
            'SHA-256',
            textToUtf8Bytes(token),
        );
    return encodeBase64(hash, 'base64url');
}

async function getServerHashScopeForServerUrl(serverUrl: string): Promise<string> {
    return await getServerHashScopeForNormalizedUrl(normalizeUrl(serverUrl));
}

function makeScopedKey(baseKey: string, scopeToken: string): string {
    const scope = readStorageScopeFromEnv();
    return scopedStorageId(`${baseKey}__srv_${scopeToken}`, scope);
}

async function getPendingPersonalHomeBootstrapSeedStorageKey(
    serverUrl: string,
    options: ServerCredentialLookupOptions,
): Promise<string | null> {
    const normalizedServerUrl = normalizeUrl(serverUrl);
    if (!normalizedServerUrl) return null;
    const serverId = normalizeServerId(options.serverId);
    const scopeHash = await getServerHashScopeForNormalizedUrl(
        `${normalizedServerUrl}\u0000${serverId ?? ''}`,
    );
    return makeScopedKey(PENDING_PERSONAL_HOME_BOOTSTRAP_SEED_KEY, scopeHash);
}

function parsePendingPersonalHomeBootstrapSeedRecord(
    value: unknown,
): PendingPersonalHomeBootstrapSeedRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (keys.length !== 2 || keys[0] !== 'seedBase64Url' || keys[1] !== 'v') return null;
    if (record.v !== 1 || typeof record.seedBase64Url !== 'string') return null;
    if (!/^[A-Za-z0-9_-]{43}$/u.test(record.seedBase64Url)) return null;
    try {
        const seed = decodeBase64(record.seedBase64Url, 'base64url');
        if (seed.length !== 32 || encodeBase64(seed, 'base64url') !== record.seedBase64Url) return null;
    } catch {
        return null;
    }
    return { v: 1, seedBase64Url: record.seedBase64Url };
}

function resolveServerIdForUrl(serverUrl: string, preferredServerId?: string | null): string | null {
    const normalized = normalizeUrl(serverUrl);
    if (!normalized) return null;
    const profiles = listServerProfiles();
    const preferredId = normalizeServerId(preferredServerId);
    if (preferredId) {
        const preferredProfile = profiles.find((profile) =>
            normalizeServerId(profile.id) === preferredId
            || normalizeServerId(profile.serverIdentityId ?? null) === preferredId
            || (profile.legacyServerIds ?? []).some((legacyId) => normalizeServerId(legacyId) === preferredId),
        ) ?? null;
        if (!preferredProfile) return null;
        return normalizeUrl(preferredProfile.serverUrl) === normalized
            ? normalizeServerId(preferredProfile.serverIdentityId ?? null) ?? preferredProfile.id
            : null;
    }
    // More than one Home can reach the same URL (a moved Home retaining its old
    // alias, or a legacy/manual duplicate). Picking one by registry order would
    // attribute that URL's credentials to an arbitrary identity, so ambiguity
    // resolves to no identity and callers fall back to the anonymous URL scope.
    const matches = profiles.filter((profile) => normalizeUrl(profile.serverUrl) === normalized);
    const match = matches.length === 1 ? matches[0]! : null;
    return match ? (normalizeServerId(match.serverIdentityId ?? null) ?? match.id) : null;
}

/**
 * Profiles that can currently derive the anonymous URL-hash scope for this URL,
 * through either their canonical routing URL or a retained legacy/manual alias.
 */
function listProfilesClaimingUrl(normalizedUrls: readonly string[], serverIdentityId?: string) {
    const addresses = normalizedUrls.filter(Boolean);
    if (addresses.length === 0) return [];
    return listServerProfiles().filter((profile) => {
        const routing = normalizeUrl(profile.serverUrl);
        const canonical = normalizeUrl(profile.canonicalServerUrl ?? '');
        return addresses.some((address) => (address === routing || address === canonical)
            && !isOtherIdentifiedHomeAtLoopbackUrl(address, serverIdentityId, profile));
    });
}

function findServerProfileForIdentifier(serverId: string | null | undefined) {
    const normalized = normalizeServerId(serverId);
    if (!normalized) return null;
    return listServerProfiles().find((profile) =>
        normalizeServerId(profile.id) === normalized
        || normalizeServerId(profile.serverIdentityId ?? null) === normalized
        || (profile.legacyServerIds ?? []).some((legacyId) => normalizeServerId(legacyId) === normalized),
    ) ?? null;
}

type HomeCredentialIdentityResolution = Readonly<{
    /** Canonical stable identity that owns the credential scope; null when none resolves. */
    serverId: string | null;
    /** Explicit identity without a profile yet: a strict pre-adoption scope. */
    preProfile: boolean;
    /**
     * The explicitly supplied identity belongs to a profile at a different URL.
     * Callers must fail closed instead of deriving a URL-hash scope.
     */
    conflict: boolean;
}>;

/**
 * Single canonical resolution of the stable Home identity behind an explicit
 * credential target. Storage key derivation and mutation-event targeting must
 * both consume this helper so the announced target can never diverge from the
 * scope that actually receives the write.
 *
 * - Explicit identity without a profile: enrollment/adoption may persist
 *   credentials before the profile exists while no conflicting profile claims
 *   the URL. Other identified Homes at a loopback URL have independent scopes,
 *   so the validated stable identity is the primary scope directly.
 *   URL-hash scopes are excluded from this strict pre-adoption scope: anonymous
 *   URL data belongs to no identity and must never be migrated into one (or
 *   read as one). Profile-backed reads remain the only URL-hash migration input.
 * - Explicit identity with a profile at the same URL: the profile's canonical
 *   identity wins.
 * - Explicit identity whose profile lives at a different URL: conflict; fail
 *   closed rather than attributing credentials to the wrong identity.
 * - No explicit identity: legacy/manual URL-only resolution is preserved.
 */
function resolveHomeCredentialIdentity(
    normalizedServerUrl: string,
    requestedServerId: string | null,
): HomeCredentialIdentityResolution {
    if (!requestedServerId) {
        return { serverId: resolveServerIdForUrl(normalizedServerUrl), preProfile: false, conflict: false };
    }
    const requestedProfile = findServerProfileForIdentifier(requestedServerId);
    if (!requestedProfile) {
        const profileAtUrl = listServerProfiles().find(
            (profile) => normalizeUrl(profile.serverUrl) === normalizedServerUrl
                && !isOtherIdentifiedHomeAtLoopbackUrl(normalizedServerUrl, requestedServerId, profile),
        );
        if (profileAtUrl) {
            return { serverId: null, preProfile: false, conflict: true };
        }
        return { serverId: requestedServerId, preProfile: true, conflict: false };
    }
    if (normalizeUrl(requestedProfile.serverUrl) === normalizedServerUrl) {
        return {
            serverId: normalizeServerId(requestedProfile.serverIdentityId) ?? requestedProfile.id,
            preProfile: false,
            conflict: false,
        };
    }
    return { serverId: null, preProfile: false, conflict: true };
}

function resolveHomeCredentialMutationTarget(
    serverUrl: string,
    options: ServerCredentialLookupOptions,
): Readonly<{ serverId: string; serverUrl: string }> | null {
    const normalizedServerUrl = normalizeUrl(serverUrl);
    if (!normalizedServerUrl) return null;

    const resolution = resolveHomeCredentialIdentity(normalizedServerUrl, normalizeServerId(options.serverId));
    if (resolution.conflict || !resolution.serverId) return null;
    return { serverId: resolution.serverId, serverUrl: normalizedServerUrl };
}

function emitHomeCredentialMutation(
    kind: HomeCredentialMutationEvent['kind'],
    serverUrl: string,
    options: HomeCredentialWriteOptions,
    credentials?: AuthCredentials,
    previousCredentials?: AuthCredentials | null,
    target = resolveHomeCredentialMutationTarget(serverUrl, options),
): HomeCredentialMutationEvent | null {
    if (!target) return null;
    const event = { kind, ...target } as HomeCredentialMutationEvent;
    // Keep the existing observable event shape stable for subscribers that
    // compare the routing tuple, while allowing the captured Account-settings
    // owner to identify its own conditional adoption write.
    if (credentials) {
        Object.defineProperty(event, 'credentials', {
            value: credentials,
            enumerable: false,
        });
        Object.defineProperty(event, 'previousCredentials', {
            value: previousCredentials ?? null,
            enumerable: false,
        });
        if (options.keyChallengeRenewal && options.expectedCredentials && previousCredentials) {
            Object.defineProperty(event, 'keyChallengeRenewal', { value: true, enumerable: false });
        }
    } else if (kind === 'credentials_removed' && previousCredentials) {
        const scope = homeAccountCredentialScope(target.serverId, previousCredentials.token);
        if (scope) Object.defineProperty(event, 'removedAccountId', { value: scope.accountId, enumerable: false });
    }
    replayHomeCredentialMutation(event);
    return event;
}

/** Another app realm consumes the credential owner's already-decided routing facts. */
export function replayHomeCredentialMutation(event: HomeCredentialMutationNotice): void {
    for (const listener of [...homeCredentialMutationListeners]) {
        try {
            listener(event);
        } catch {
            // Persistence success is authoritative; one observer cannot turn it
            // into a failed credential operation or prevent other observers.
        }
    }
}

function listServerProfileCredentialScopeIds(serverId: string): string[] {
    const profile = findServerProfileForIdentifier(serverId);
    if (!profile) return [serverId];
    return uniqueStrings([
        profile.serverIdentityId ?? null,
        profile.id,
        ...(profile.legacyServerIds ?? []),
    ]);
}

function resolveServerCredentialKeyScope(
    serverUrlOverride?: string,
    options: ServerCredentialLookupOptions = {},
) {
    const rawUrl = serverUrlOverride ?? getActiveServerUrl();
    const normalizedUrl = normalizeUrl(rawUrl);
    const activeServerId = serverUrlOverride ? null : getActiveServerId();
    const requestedServerId = normalizeServerId(options.serverId);
    let serverId: string | null;
    let preAdoptionIdentityScope = false;
    if (requestedServerId) {
        // Explicit identity targets resolve through the canonical identity owner:
        // the validated stable identity is the primary scope even before the
        // profile exists, and a conflict with an existing profile fails closed.
        const resolution = resolveHomeCredentialIdentity(normalizedUrl, requestedServerId);
        if (resolution.conflict) return null;
        serverId = resolution.serverId;
        preAdoptionIdentityScope = resolution.preProfile;
    } else {
        const preferredServerId = normalizeServerId(activeServerId);
        const resolvedServerId = resolveServerIdForUrl(normalizedUrl, preferredServerId);
        const activeServerProfile = activeServerId ? findServerProfileForIdentifier(activeServerId) : null;
        const activeServerUrl = activeServerProfile
            ? normalizeUrl(activeServerProfile.serverUrl)
            : '';

        // If the active server URL is coming from env/same-origin fallback but the persisted active server id
        // still points at a different profile, do NOT use the id scope. Fall back to a URL hash scope so
        // credentials are never read from the wrong server.
        serverId = resolvedServerId ?? (activeServerUrl && activeServerUrl === normalizedUrl ? activeServerId : null);
    }

    return { rawUrl, normalizedUrl, serverId, preAdoptionIdentityScope };
}

/**
 * Resolves the storage scope layout for a server target. Returns null only when
 * an explicitly supplied identity conflicts with the profile registry; such
 * callers must fail closed instead of deriving a URL-hash scope.
 */
async function getServerScopedKeys(
    baseKey: string,
    serverUrlOverride?: string,
    options: ServerCredentialLookupOptions = {},
    includeLegacy = true,
): Promise<ScopedStorageKeys | null> {
    const scope = resolveServerCredentialKeyScope(serverUrlOverride, options);
    if (!scope) return null;
    const { rawUrl, normalizedUrl, serverId, preAdoptionIdentityScope } = scope;
    if (!includeLegacy) {
        return {
            primary: makeScopedKey(baseKey, serverId
                ? sanitizeScopeToken(serverId)
                : await getServerHashScopeForNormalizedUrl(normalizedUrl)),
            legacy: [],
        };
    }
    const legacyCandidates = new Set<string>();
    const legacyNormalizedUrl = normalizeUrlLegacy(rawUrl);
    if (legacyNormalizedUrl) legacyCandidates.add(legacyNormalizedUrl);

    // Backwards-compat: older versions treated 127.0.0.1 and localhost as distinct scopes.
    try {
        const parsed = new URL(normalizedUrl);
        if (parsed.hostname.toLowerCase() === 'localhost') {
            parsed.hostname = '127.0.0.1';
            legacyCandidates.add(normalizeUrlLegacy(parsed.toString()));
        }
    } catch {
        // ignore
    }
    const legacyNormalizedUrlForHash =
        [...legacyCandidates].find((candidate) => candidate && candidate !== normalizedUrl) ?? '';

    if (!serverId) {
        // Independent digests: the boot gate awaits this, so they run together rather than chained.
        const [hashScope, legacyHashScope] = await Promise.all([
            getServerHashScopeForNormalizedUrl(normalizedUrl),
            legacyNormalizedUrlForHash
                ? getServerHashScopeForNormalizedUrl(legacyNormalizedUrlForHash)
                : Promise.resolve(null),
        ]);
        return {
            primary: makeScopedKey(baseKey, hashScope),
            legacy: legacyHashScope && legacyHashScope !== hashScope ? [makeScopedKey(baseKey, legacyHashScope)] : [],
        };
    }

    const idScope = sanitizeScopeToken(serverId);
    const profileIdScopes = listServerProfileCredentialScopeIds(serverId)
        .map((id) => sanitizeScopeToken(id))
        .filter((scope) => scope !== idScope);
    // URL-hash data belongs to no identity, so it is a migration input only while
    // exactly this Home can reach that URL. When another profile also claims it,
    // reading or migrating it here would hand one Home another Home's credential.
    const resolvedProfileId = findServerProfileForIdentifier(serverId)?.id ?? null;
    const urlHashScopeIsShared = [normalizedUrl, legacyNormalizedUrlForHash]
        .filter((candidate) => Boolean(candidate))
        .some((candidate) => listProfilesClaimingUrl([candidate])
            .some((profile) => profile.id !== resolvedProfileId));
    // A strict pre-adoption identity scope is identity-keyed only. URL-hash data
    // belongs to no identity; it must never migrate into (or be readable as) one.
    const [canonicalUrlScope, legacyUrlScope] = preAdoptionIdentityScope || urlHashScopeIsShared
        ? [null, null] as const
        : await Promise.all([
            getServerHashScopeForNormalizedUrl(normalizedUrl),
            legacyNormalizedUrlForHash
                ? getServerHashScopeForNormalizedUrl(legacyNormalizedUrlForHash)
                : Promise.resolve(null),
        ]);
    return {
        primary: makeScopedKey(baseKey, idScope),
        legacy: preAdoptionIdentityScope
            ? []
            : uniqueStrings([
                ...profileIdScopes.map((scope) => makeScopedKey(baseKey, scope)),
                !canonicalUrlScope || canonicalUrlScope === idScope
                    ? null
                    : makeScopedKey(baseKey, canonicalUrlScope),
                !legacyUrlScope || legacyUrlScope === idScope || legacyUrlScope === canonicalUrlScope
                    ? null
                    : makeScopedKey(baseKey, legacyUrlScope),
            ]),
    };
}

async function getAuthKeys(
    serverUrlOverride?: string,
    options: ServerCredentialLookupOptions = {},
): Promise<ScopedStorageKeys | null> {
    return await getServerScopedKeys(AUTH_KEY, serverUrlOverride, options);
}

async function readHomeCredentials(
    serverUrl?: string,
    options: ServerCredentialReadOptions = {},
): Promise<AuthCredentials | null> {
    const { storageReadFailure, requireConfirmedAbsence, ...lookup } = options;
    const readFailure = requireConfirmedAbsence ? 'surface' : storageReadFailure;
    // Browser Web Locks coordinate mutation across tabs; primary reads only
    // need the atomic storage read. Keep native and Desktop secure-store
    // migration on their existing mutation path.
    if (Platform.OS === 'web' && desktopHostKind() === null) {
        const capturedScope = resolveServerCredentialKeyScope(serverUrl, lookup);
        const storageScope = readStorageScopeFromEnv();
        const keys = await getServerScopedKeys(AUTH_KEY, serverUrl, lookup, false);
        const primary = keys ? parseCredentialsRaw(await readCredentialRawByKey(keys.primary, readFailure)) : null;
        const currentScope = resolveServerCredentialKeyScope(serverUrl, lookup);
        if (primary && capturedScope && currentScope
            && currentScope.serverId === capturedScope.serverId
            && currentScope.normalizedUrl === capturedScope.normalizedUrl
            && storageScope === readStorageScopeFromEnv()) return keys ? readTabSignIn(keys.primary, primary) : primary;
    }

    // Only legacy migration mutates credential layouts. Re-resolve and re-read
    // under the writer's authority, preserving migration ordering and currentness.
    return await withHomeMutationAuthority(undefined, async (authority) => {
        const currentKeys = await getAuthKeys(serverUrl, lookup);
        if (currentKeys) return await readCredentialsForScopedKeys(currentKeys, authority, readFailure, requireConfirmedAbsence);
        if (requireConfirmedAbsence) throw new Error('Cannot read credentials for an unresolved Home');
        return null;
    }, JSON.stringify([
        AUTH_KEY, readStorageScopeFromEnv(), serverUrl ?? getActiveServerUrl(),
        lookup.serverId ?? getActiveServerId(), storageReadFailure ?? 'absent', requireConfirmedAbsence ?? false,
    ]));
}

/**
 * Active-server derivation never carries an explicit identity option, so it
 * cannot produce an identity/URL conflict; the fallback only satisfies types
 * for that structurally unreachable branch.
 */
async function getActiveServerScopedKeys(baseKey: string): Promise<ScopedStorageKeys> {
    return (await getServerScopedKeys(baseKey)) ?? { primary: makeScopedKey(baseKey, 'default'), legacy: [] };
}

async function getPendingExternalAuthKeys(): Promise<ScopedStorageKeys> {
    return await getActiveServerScopedKeys(PENDING_EXTERNAL_AUTH_KEY);
}

function getPendingExternalAuthGlobalKey(): string {
    const scope = Platform.OS === 'web' ? null : readStorageScopeFromEnv();
    return scopedStorageId(PENDING_EXTERNAL_AUTH_GLOBAL_KEY, scope);
}

async function getPendingExternalConnectKey(): Promise<string> {
    return (await getActiveServerScopedKeys(PENDING_EXTERNAL_CONNECT_KEY)).primary;
}

async function resolvePendingExternalScopedKeysForClear(
    baseKey: string,
    globalKey: string,
    validator: (value: unknown) => value is PendingExternalServerContext,
): Promise<ReadonlyArray<string>> {
    const scopedKeys = new Set<string>();
    const activeKeys = await getActiveServerScopedKeys(baseKey);
    scopedKeys.add(activeKeys.primary);
    for (const legacyKey of activeKeys.legacy) {
        scopedKeys.add(legacyKey);
    }

    const globalValue = await readStoredJson(globalKey, baseKey, validator);
    if (!globalValue) {
        return [...scopedKeys];
    }

    const originalKeys = await getServerScopedKeys(baseKey, globalValue.serverUrl, {
        serverId: globalValue.serverId,
    });
    if (originalKeys) {
        scopedKeys.add(originalKeys.primary);
        for (const legacyKey of originalKeys.legacy) {
            scopedKeys.add(legacyKey);
        }
    }

    return [...scopedKeys];
}

function getPendingExternalConnectGlobalKey(): string {
    const scope = Platform.OS === 'web' ? null : readStorageScopeFromEnv();
    return scopedStorageId(PENDING_EXTERNAL_CONNECT_GLOBAL_KEY, scope);
}

type HomeSignOutIntentTarget = Readonly<{ serverUrl: string; serverId?: string | null }>;
type DeliberateSignOutTarget = HomeSignOutIntentTarget | Readonly<{ endpoint: string; serverIdentityId: string }>;

// Retain the explicit intent in this runtime when its durable write is refused.
const unsavedHomeSignOutIntents = new Set<string>();

async function getDeliberateSignOutKey(target: DeliberateSignOutTarget): Promise<string | null> {
    if ('endpoint' in target) {
        const normalized = normalizeAccountDirectoryTarget(target);
        if (!normalized?.serverIdentityId) return null;
        const key = await getServerHashScopeForNormalizedUrl(JSON.stringify([normalized.endpoint, normalized.serverIdentityId]));
        return getAccountDirectoryStorageKey(`${HOME_DELIBERATE_SIGN_OUT_KEY}-directory-${key}`);
    }
    const keys = await getServerScopedKeys(HOME_DELIBERATE_SIGN_OUT_KEY, target.serverUrl, { serverId: target.serverId }, false);
    return keys?.primary ?? null;
}

async function persistDeliberateSignOut(target: DeliberateSignOutTarget): Promise<boolean> {
    try {
        const key = await getDeliberateSignOutKey(target);
        if (!key) return false;
        unsavedHomeSignOutIntents.add(key);
        await writeDeviceLocalStorageString(key, 'true');
        unsavedHomeSignOutIntents.delete(key);
        return true;
    } catch {
        return false;
    }
}

/**
 * Whose recovery key a reminder is about: a Home Account (by the Home it lives on) or an Account
 * on an account service (by the service's identity). The two never share a key, so a dual-role
 * server's account-service reminder cannot overwrite, or duplicate, that server's Home reminder.
 */
export type RecoveryKeyReminderTarget =
    | Readonly<{ kind?: 'home'; serverUrl: string; serverId?: string }>
    | Readonly<{ kind: 'account_service'; serverIdentityId: string }>;

async function getRecoveryKeyReminderDismissedKey(
    target?: RecoveryKeyReminderTarget,
): Promise<string | null> {
    if (target?.kind === 'account_service') {
        const identity = target.serverIdentityId.trim();
        if (!identity) return null;
        return scopedStorageId(
            `${ACCOUNT_SERVICE_RECOVERY_KEY_REMINDER_DISMISSED_KEY}__svc_${sanitizeScopeToken(identity)}`,
            readStorageScopeFromEnv(),
        );
    }
    const keys = target
        ? await getServerScopedKeys(
            RECOVERY_KEY_REMINDER_DISMISSED_KEY,
            target.serverUrl,
            target.serverId ? { serverId: target.serverId } : {},
        )
        : await getActiveServerScopedKeys(RECOVERY_KEY_REMINDER_DISMISSED_KEY);
    return keys?.primary ?? null;
}

function getRecoveryKeyReminderDismissedKeySync(): string | null {
    const normalizedUrl = normalizeUrl(getActiveServerUrl());
    if (!normalizedUrl) return null;

    const activeServerId = normalizeServerId(getActiveServerId());
    const resolvedServerId = resolveServerIdForUrl(normalizedUrl, activeServerId);
    const profiles = listServerProfiles();
    const activeServerUrl = activeServerId
        ? normalizeUrl(profiles.find((profile) => areServerProfileIdentifiersEquivalent(profile.id, activeServerId))?.serverUrl ?? '')
        : '';
    const serverId = resolvedServerId ?? (activeServerUrl && activeServerUrl === normalizedUrl ? activeServerId : null);
    if (!serverId) return null;

    return makeScopedKey(RECOVERY_KEY_REMINDER_DISMISSED_KEY, sanitizeScopeToken(serverId));
}

// Cache for synchronous access
const credentialsCacheByKey = new Map<string, string>();
const recoveryKeyReminderDismissedCacheByKey = new Map<string, string>();

/**
 * The Account content openers retained by Account Directory custody.
 * It is distinct from both the Directory bearer and the Home credential shape:
 * Directory transport remains token-only and Account mode remains server-owned.
 */
export type AccountDirectoryRetainedContentKey = Readonly<{
    publicKey: string;
    machineKey: string;
    /** Current Account root for the Directory private-label opener. */
    contentRoot?: string;
    /** Explicit predecessor material may follow the canonical historical-mode rule. */
    custody?: 'historical';
}>;

export type AccountDirectoryCredentialRetention = Readonly<{
    retainedContentKey?: AccountDirectoryRetainedContentKey;
}>;

const CredentialStringSchema = z.string().check(z.minLength(1), z.refine((value) => value.trim() === value));
const AuthCredentialsSchema = z.pipe(z.strictObject({
    token: CredentialStringSchema,
    refreshCredential: z.optional(CredentialStringSchema),
    secret: z.optional(CredentialStringSchema),
    recoveryLocator: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/))),
    legacyContentKey: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/))),
    encryption: z.optional(z.strictObject({
        publicKey: CredentialStringSchema,
        machineKey: CredentialStringSchema,
        contentRoot: z.optional(z.string().check(z.refine((value) => readCanonicalPaddedBase64DecodedLength(value) === 32))),
    })),
    rotatedContent: z.optional(RotatedAccountContentCredentialV1Schema),
    custody: z.optional(z.literal('historical')),
    encryptionOffAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
}).check(z.superRefine((record, context) => {
    // Known material fields select the credential shape; dropping additive
    // fields must never reinterpret E2EE or conflicting material as keyless.
    if ((Object.hasOwn(record, 'secret') && record.secret === undefined)
        || (Object.hasOwn(record, 'encryption') && record.encryption === undefined)
        || (Object.hasOwn(record, 'secret') && Object.hasOwn(record, 'encryption'))
        || (Object.hasOwn(record, 'rotatedContent') && (record.rotatedContent === undefined
            || Object.hasOwn(record, 'secret') || Object.hasOwn(record, 'encryption')))
        || (Object.hasOwn(record, 'recoveryLocator') && (!record.secret || record.recoveryLocator === undefined))
        || (Object.hasOwn(record, 'legacyContentKey') && (!record.recoveryLocator || record.legacyContentKey === undefined))
        || (Object.hasOwn(record, 'custody') && (record.custody === undefined
            || (record.secret === undefined && record.encryption === undefined && record.rotatedContent === undefined)))) {
        context.addIssue({ code: 'custom', message: 'Invalid credential material shape' });
    }
})), z.transform((record): AuthCredentials => {
    const custody = { ...(record.custody ? { custody: record.custody } : {}),
        ...(record.encryptionOffAtMs !== undefined ? { encryptionOffAtMs: record.encryptionOffAtMs } : {}) };
    const refresh = record.refreshCredential ? { refreshCredential: record.refreshCredential } : {};
    return record.secret !== undefined
        ? { token: record.token, secret: record.secret, ...refresh, ...custody,
            ...(record.recoveryLocator ? { recoveryLocator: record.recoveryLocator } : {}),
            ...(record.legacyContentKey ? { legacyContentKey: record.legacyContentKey } : {}) }
        : record.encryption !== undefined ? { token: record.token, encryption: record.encryption, ...refresh, ...custody }
        : record.rotatedContent !== undefined ? { token: record.token, rotatedContent: record.rotatedContent, ...refresh, ...custody }
            : { token: record.token, ...refresh };
}));
const StoredAuthCredentialsSchema = createStoredReadSchema(AuthCredentialsSchema);

/** Strict credential admission; stored reads derive their projection from this same schema. */
export function parseAuthCredentials(value: unknown): AuthCredentials | null {
    const parsed = AuthCredentialsSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/**
 * Short-lived Account Service OAuth continuation.  This type intentionally
 * lives beside the dedicated storage owner rather than extending
 * `PendingExternalAuth`; keeping the namespaces disjoint is part of the
 * persistence compatibility contract.
 */
export type PendingAccountDirectoryAuth = Readonly<{
    /** Normalized endpoint; always present on values returned by storage. */
    endpoint: string;
    serverIdentityId: string;
    /** Canonical callback spelling retained for the plan/API boundary. */
    credentialTarget: 'account_directory';
    certificateUrl?: string;
    entryIntent: AccountContinuationIntent;
    canonicalServerUrl: string;
    provider: string;
    purpose: 'account_directory';
    /** Display fields from the advertised method, retained for a cold browser return. */
    presentation?: AuthEntryProviderPresentationV1;
    /** Server-generated post-provider handle; absent before the provider redirect completes. */
    pending?: string;
    desktopAttemptId?: string;
    createdAt: number;
    expiresAt: number;
    mode?: 'keyed' | 'keyless';
    proof?: string;
    secret?: string;
    returnTo?: string;
    accountEntryReturnTo?: string;
    /**
     * Optional stable identity of the Home that was authenticated when this login started.
     * Identity intent only — never Home credentials or a descriptor. Records without it are
     * accepted and behave like fresh-device discovery.
     */
    linkHomeServerIdentityId?: string;
    explicitHomeServerIdentityId?: string;
    /** Provider/state metadata is opaque to storage but retained for callback dispatch. */
    state?: string;
    nonce?: string;
}>;

export type PendingAccountDirectoryAuthInput = Readonly<{
    endpoint: string;
    serverIdentityId: string;
    credentialTarget: 'account_directory';
    certificateUrl?: string;
    entryIntent: AccountContinuationIntent;
    canonicalServerUrl: string;
    provider: string;
    purpose: 'account_directory';
    presentation?: AuthEntryProviderPresentationV1;
    pending?: string;
    desktopAttemptId?: string;
    createdAt: number;
    expiresAt: number;
    mode?: 'keyed' | 'keyless';
    proof?: string;
    secret?: string;
    returnTo?: string;
    accountEntryReturnTo?: string;
    linkHomeServerIdentityId?: string;
    explicitHomeServerIdentityId?: string;
    state?: string;
    nonce?: string;
}>;

type NormalizedPendingAccountDirectoryAuth = Readonly<{
    endpoint: string;
    serverIdentityId: string;
    credentialTarget: 'account_directory';
    certificateUrl?: string;
    entryIntent: AccountContinuationIntent;
    canonicalServerUrl: string;
    provider: string;
    purpose: 'account_directory';
    presentation?: AuthEntryProviderPresentationV1;
    pending?: string;
    desktopAttemptId?: string;
    createdAt: number;
    expiresAt: number;
    mode?: 'keyed' | 'keyless';
    proof?: string;
    secret?: string;
    returnTo?: string;
    accountEntryReturnTo?: string;
    linkHomeServerIdentityId?: string;
    explicitHomeServerIdentityId?: string;
    state?: string;
    nonce?: string;
}>;

export type PendingAccountDirectoryAuthTarget = Readonly<{
    endpoint: string;
    serverIdentityId: string;
}>;

export type PendingAccountDirectoryAuthCustodyResolution =
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'matched'; pending: PendingAccountDirectoryAuth }>
    | Readonly<{ kind: 'ambiguous' }>
    | Readonly<{ kind: 'corrupt' }>
    | Readonly<{ kind: 'unavailable' }>;

export type AccountDirectoryOAuthCredentialCommitResult =
    | Readonly<{ kind: 'committed' }>
    | Readonly<{ kind: 'custody_lost' }>
    | Readonly<{
        kind: 'storage_failed';
        /** True only when replacement succeeded and restoration of the prior credential failed. */
        accountCredentialCommitted: boolean;
    }>;

export function parseAccountContinuationIntent(value: unknown): AccountContinuationIntent | null {
    const parsed = AccountContinuationIntentSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export function isLegacyAuthCredentials(credentials: AuthCredentials): credentials is LegacyAuthCredentials {
    return 'secret' in credentials
        && typeof credentials.secret === 'string'
        && credentials.secret.trim().length > 0;
}

export function isDataKeyAuthCredentials(
    credentials: AuthCredentials,
): credentials is DataKeyAuthCredentials {
    const encryption = (credentials as { encryption?: unknown }).encryption;
    if (!encryption || typeof encryption !== 'object') return false;
    const record = encryption as Record<string, unknown>;
    return isNonEmptyString(record.publicKey) && isNonEmptyString(record.machineKey);
}

export function isTokenOnlyAuthCredentials(
    credentials: AuthCredentials,
): credentials is TokenOnlyAuthCredentials {
    return !holdsAccountE2eeMaterial(credentials);
}

export function isRotatedContentAuthCredentials(
    credentials: AuthCredentials,
): credentials is RotatedContentAuthCredentials {
    const material = (credentials as { rotatedContent?: unknown }).rotatedContent;
    if (!material || typeof material !== 'object') return false;
    const record = material as Record<string, unknown>;
    return isNonEmptyString(record.contentRoot) && isNonEmptyString(record.recoveryLocator);
}

/** The one classification of Account E2EE material; anything else is keyless. */
export function holdsAccountE2eeMaterial(credentials: AuthCredentials): credentials is AccountE2eeAuthCredentials {
    return isLegacyAuthCredentials(credentials) || isDataKeyAuthCredentials(credentials)
        || isRotatedContentAuthCredentials(credentials);
}

/** The custody input to the shared Account mode admission decision. */
export function readAccountE2eeCustody(credentials: AuthCredentials): AccountE2eeCustody {
    if (!holdsAccountE2eeMaterial(credentials)) return 'absent';
    return credentials.custody === 'historical' ? 'historical' : 'active';
}

export function needsPairingContentRelink(credentials: AuthCredentials | null): credentials is DataKeyAuthCredentials {
    return credentials !== null && isDataKeyAuthCredentials(credentials)
        && readAccountE2eeCustody(credentials) === 'active' && credentials.encryption.contentRoot === undefined;
}

/** Same material, reclassified by this device; never changes the key bytes. */
export function withAccountE2eeCustody(
    credentials: AccountE2eeAuthCredentials,
    custody: 'active' | 'historical',
    encryptionOffAtMs?: number,
): AccountE2eeAuthCredentials {
    const { custody: _previous, ...material } = credentials;
    return { ...material, ...(custody === 'historical' ? { custody } : {}), ...(encryptionOffAtMs !== undefined ? { encryptionOffAtMs } : {}) };
}

export function deriveRecoveryContentKey(secret: string | Uint8Array): DataKeyAuthCredentials['encryption'] {
    const recoverySecret = typeof secret === 'string' ? decodeBase64(secret, 'base64url') : secret;
    let machineKey: Uint8Array | undefined;
    try {
        machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        return {
            publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey),
            machineKey: encodeBase64(machineKey),
        };
    } finally {
        if (typeof secret === 'string') recoverySecret.fill(0);
        machineKey?.fill(0);
    }
}

export interface PendingExternalAuth {
    provider: string;
    desktopAttemptId?: string;
    /**
     * The Home's projected presentation of `provider` at start (teams-lane-03/01
     * §10.2), so the return route names a dynamic provider as its Home does.
     * Optional: continuations written before it existed still read.
     */
    presentation?: AuthEntryProviderPresentationV1;
    proof?: string;
    secret?: string;
    intent?: 'signup' | 'reset';
    serverId?: string;
    serverUrl?: string;
    returnTo?: string;
    accountContinuation?: AccountHomeAuthenticationContinuation;
    teamContinuation?: Readonly<z.infer<typeof TeamAuthContinuationSchema>>;
    /** Server-held invitation authority returned after authentication; never a raw bearer copy. */
    postAuthInvitation?: TeamInvitationPostAuthContinuationV1;
    accountEncryptionFirstKey?: Readonly<{
        accountId: string;
        requestDigest: string;
        requestJson: string;
        selectedFinishedRunCount?: number;
        sharedReadersAwaitingEncryption?: true;
        createdAt: number;
        expiresAt: number;
        pending?: string;
        migrationSubmissionAttempted?: true;
        rejectedCredentialTokenDigest?: string;
    }>;
}

export type PendingExternalAuthFirstKeyRejectedCredentialMarkResult =
    | Readonly<{
        kind: 'recorded';
        pending: PendingExternalAuth;
    }>
    | Readonly<{ kind: 'not_current' }>
    | Readonly<{ kind: 'write_failed' }>;

export type PendingExternalAuthFirstKeyRejectedCredentialClassification =
    | Readonly<{
        kind: 'rejected';
        pending: PendingExternalAuth;
    }>
    | Readonly<{ kind: 'allowed' }>;

export type PendingExternalAuthClearOptions = Readonly<{
    removeFirstKeyMigrationAttempted?: PendingExternalAuth;
    /** Remove only this exact pending ceremony; a newer flow must survive stale callbacks. */
    removeExact?: PendingExternalAuth;
    serverUrl?: string;
    serverId?: string;
}>;

function matchesPendingExternalAuthExact(current: PendingExternalAuth, expected: PendingExternalAuth): boolean {
    return current.provider === expected.provider && current.proof === expected.proof
        && current.desktopAttemptId === expected.desktopAttemptId
        && current.secret === expected.secret && current.intent === expected.intent
        && current.serverId === expected.serverId && current.serverUrl === expected.serverUrl
        && current.returnTo === expected.returnTo
        && JSON.stringify(current.teamContinuation) === JSON.stringify(expected.teamContinuation)
        && JSON.stringify(current.postAuthInvitation) === JSON.stringify(expected.postAuthInvitation)
        && JSON.stringify(current.accountContinuation) === JSON.stringify(expected.accountContinuation);
}

export interface PendingExternalConnect {
    provider: string;
    /** As on `PendingExternalAuth`: the start-time Home presentation, when one was projected. */
    presentation?: AuthEntryProviderPresentationV1;
    returnTo: string;
    serverId?: string;
    /** The Account that asked, when only it may finish the return. */
    accountId?: string;
    serverUrl?: string;
}

export type PendingExternalReadState<T> = Readonly<{
    value: T | null;
    serverMismatch: boolean;
}>;

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isInternalReturnTo(value: unknown): value is string {
    return normalizeInternalReturnPath(value) !== null;
}

export { normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';

function normalizeAccountDirectoryIdentity(value: unknown): string | null {
    const identity = String(value ?? '').trim();
    return identity.length > 0 ? identity : null;
}

function normalizeAccountDirectoryTarget(
    target: AccountDirectoryCredentialTarget,
): Readonly<{ endpoint: string; serverIdentityId: string }> | null {
    const endpoint = normalizeAccountDirectoryEndpoint(target.endpoint);
    const serverIdentityId = normalizeAccountDirectoryIdentity(target.serverIdentityId);
    if (!endpoint || !serverIdentityId) return null;
    return {
        endpoint,
        serverIdentityId,
    };
}

type StoredAccountDirectoryCredentialRecord = Readonly<{
    endpoint: string;
    serverIdentityId: string;
    credentials: TokenOnlyAuthCredentials;
    retainedContentKey?: AccountDirectoryRetainedContentKey;
    updatedAt: number;
}>;

function parseAccountDirectoryRetainedContentKey(value: unknown): AccountDirectoryRetainedContentKey | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (!isNonEmptyString(record.publicKey) || !isNonEmptyString(record.machineKey)) return null;
    if (record.custody !== undefined && record.custody !== 'historical') return null;
    const { contentRoot } = record;
    if (contentRoot !== undefined && (typeof contentRoot !== 'string'
        || readCanonicalPaddedBase64DecodedLength(contentRoot) !== 32)) return null;
    try {
        const publicKey = decodeBase64(record.publicKey, 'base64');
        const machineKey = decodeBase64(record.machineKey, 'base64');
        if (publicKey.length !== 32 || machineKey.length !== 32) return null;
        const derivedPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        if (!derivedPublicKey.every((value, index) => value === publicKey[index])) return null;
        return {
            publicKey: record.publicKey,
            machineKey: record.machineKey,
            ...(typeof contentRoot === 'string' ? { contentRoot } : {}),
            ...(record.custody === 'historical' ? { custody: 'historical' as const } : {}),
        };
    } catch {
        return null;
    }
}

function parseAccountDirectoryCredentialRetention(value: unknown): AccountDirectoryCredentialRetention | null {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (!Object.hasOwn(record, 'retainedContentKey')) return {};
    const retainedContentKey = parseAccountDirectoryRetainedContentKey(record.retainedContentKey);
    return retainedContentKey ? { retainedContentKey } : null;
}

function isStoredAccountDirectoryCredentialRecord(
    value: unknown,
): value is StoredAccountDirectoryCredentialRecord {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    const endpoint = typeof row.endpoint === 'string'
        ? normalizeAccountDirectoryEndpoint(row.endpoint)
        : null;
    const identity = row.serverIdentityId;
    const credentials = row.credentials;
    const updatedAt = row.updatedAt;
    if (!endpoint || !isNonEmptyString((credentials as Record<string, unknown> | null)?.token)) {
        return false;
    }
    if (!isNonEmptyString(identity)) return false;
    if (
        typeof updatedAt !== 'number'
        || !Number.isFinite(updatedAt)
        || !Number.isSafeInteger(updatedAt)
    ) return false;
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) return false;
    // Unknown stored fields are projected away below. Home material is a known
    // conflicting credential shape, not an additive Account-service field.
    return !Object.hasOwn(credentials, 'secret')
        && !Object.hasOwn(credentials, 'encryption')
        && (!Object.hasOwn(row, 'retainedContentKey')
            || parseAccountDirectoryRetainedContentKey(row.retainedContentKey) !== null);
}

function parseStoredAccountDirectoryCredentialRecords(value: unknown): StoredAccountDirectoryCredentialRecord[] | null {
    if (!Array.isArray(value)) return null;
    const records: StoredAccountDirectoryCredentialRecord[] = [];
    for (const candidate of value) {
        if (!isStoredAccountDirectoryCredentialRecord(candidate)) return null;
        const row = candidate as Record<string, unknown>;
        const endpoint = normalizeAccountDirectoryEndpoint(String(row.endpoint));
        const identity = normalizeAccountDirectoryIdentity(row.serverIdentityId);
        const credentials = row.credentials as Record<string, unknown>;
        if (!endpoint || !identity || !isNonEmptyString(credentials.token)) return null;
        const retainedContentKey = Object.hasOwn(row, 'retainedContentKey')
            ? parseAccountDirectoryRetainedContentKey(row.retainedContentKey)
            : undefined;
        if (Object.hasOwn(row, 'retainedContentKey') && !retainedContentKey) return null;
        records.push({
            endpoint,
            serverIdentityId: identity,
            credentials: { token: credentials.token },
            ...(retainedContentKey ? { retainedContentKey } : {}),
            updatedAt: Number(row.updatedAt),
        });
    }
    return records;
}

function accountDirectoryCredentialRecordMatchesTarget(
    record: StoredAccountDirectoryCredentialRecord,
    target: Readonly<{ endpoint: string; serverIdentityId: string }>,
): boolean {
    return record.endpoint === target.endpoint
        && record.serverIdentityId === target.serverIdentityId;
}

function areAccountDirectoryCredentialCustodyRecordsEqual(
    left: StoredAccountDirectoryCredentialRecord | undefined | null,
    right: StoredAccountDirectoryCredentialRecord | undefined | null,
): boolean {
    if (!left || !right) return left === right;
    return left.credentials.token === right.credentials.token
        && left.retainedContentKey?.publicKey === right.retainedContentKey?.publicKey
        && left.retainedContentKey?.machineKey === right.retainedContentKey?.machineKey
        && left.retainedContentKey?.contentRoot === right.retainedContentKey?.contentRoot
        && left.retainedContentKey?.custody === right.retainedContentKey?.custody;
}

function readAccountDirectoryE2eeCustody(
    record: StoredAccountDirectoryCredentialRecord | null,
): AccountE2eeCustody {
    if (!record?.retainedContentKey) return 'absent';
    return record.retainedContentKey.custody === 'historical' ? 'historical' : 'active';
}

type PendingAccountDirectoryAuthStoredRecord = NormalizedPendingAccountDirectoryAuth;

function isPendingAccountDirectoryAuthFieldsValid(
    value: unknown,
): value is PendingAccountDirectoryAuthStoredRecord {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    const endpointRaw = row.endpoint;
    const endpoint = typeof endpointRaw === 'string'
        ? normalizeAccountDirectoryEndpoint(endpointRaw)
        : null;
    const identity = row.serverIdentityId;
    const intent = parseAccountContinuationIntent(row.entryIntent);
    if (
        !endpoint
        || !isNonEmptyString(row.provider)
        || !normalizeAccountDirectoryEndpoint(typeof row.canonicalServerUrl === 'string' ? row.canonicalServerUrl : '')
        || row.purpose !== 'account_directory'
        || row.credentialTarget !== 'account_directory'
        || !intent
        || (row.pending !== undefined && !isNonEmptyString(row.pending))
        || !Number.isSafeInteger(row.createdAt)
        || !Number.isSafeInteger(row.expiresAt)
        || Number(row.createdAt) < 0
        || Number(row.expiresAt) <= Number(row.createdAt)
        || (row.mode !== undefined && row.mode !== 'keyed' && row.mode !== 'keyless')
        || !isNonEmptyString(row.serverIdentityId)
        || (row.proof !== undefined && !isNonEmptyString(row.proof))
        || (row.secret !== undefined && !isNonEmptyString(row.secret))
        || (row.mode === 'keyless' && row.secret !== undefined)
        || (row.returnTo !== undefined && !isInternalReturnTo(row.returnTo))
        || (row.accountEntryReturnTo !== undefined && admitOpaqueInternalReturnPath(row.accountEntryReturnTo) === null)
        || (row.linkHomeServerIdentityId !== undefined && (intent?.kind !== 'link' || row.linkHomeServerIdentityId !== intent.homeServerIdentityId))
        || (row.explicitHomeServerIdentityId !== undefined && (intent?.kind !== 'enter' || intent.target.kind !== 'explicit'
            || row.explicitHomeServerIdentityId !== intent.target.homeServerIdentityId))
        || (row.state !== undefined && !isNonEmptyString(row.state))
        || (row.nonce !== undefined && !isNonEmptyString(row.nonce))
    ) {
        return false;
    }

    // New pre-redirect records have no server pending handle yet. They must
    // carry the explicit Directory target marker and endpoint identity, plus
    // exactly one supported mode-dependent local binding: keyless uses the
    // proof, while keyed binds the local signing secret and carries no proof.
    if (
        row.pending === undefined
        && (
            !isNonEmptyString(identity)
            || (
                row.mode === 'keyless'
                    ? !isNonEmptyString(row.proof)
                    : row.mode === 'keyed'
                        ? !isNonEmptyString(row.secret) || row.proof !== undefined
                        : true
            )
        )
    ) {
        return false;
    }

    return isNonEmptyString(identity);
}

const PendingAccountDirectoryAuthSchema = z.strictObject({
    endpoint: z.string(), serverIdentityId: z.string(), canonicalServerUrl: z.string(),
    credentialTarget: z.literal('account_directory'), purpose: z.literal('account_directory'),
    certificateUrl: z.optional(z.string()),
    entryIntent: AccountContinuationIntentSchema, provider: z.string(), pending: z.optional(z.string()),
    presentation: z.optional(AuthEntryProviderPresentationV1Schema),
    desktopAttemptId: z.optional(z.string().check(z.minLength(1))),
    createdAt: z.number(), expiresAt: z.number(), mode: z.optional(z.enum(['keyed', 'keyless'])),
    proof: z.optional(z.string()), secret: z.optional(z.string()), returnTo: z.optional(z.string()),
    accountEntryReturnTo: z.optional(z.string()), linkHomeServerIdentityId: z.optional(z.string()),
    explicitHomeServerIdentityId: z.optional(z.string()), state: z.optional(z.string()), nonce: z.optional(z.string()),
}).apply((base) => base.check(z.refine<z.output<typeof base>>(isPendingAccountDirectoryAuthFieldsValid)) as typeof base & z.ZodMiniType<PendingAccountDirectoryAuthStoredRecord, z.input<typeof base>>);
const StoredPendingAccountDirectoryAuthSchema = createStoredReadSchema(PendingAccountDirectoryAuthSchema);

function normalizePendingAccountDirectoryAuth(
    value: PendingAccountDirectoryAuthInput | PendingAccountDirectoryAuth,
    options: Readonly<{ includeExpired?: boolean }> = {},
): NormalizedPendingAccountDirectoryAuth | null {
    const parsed = PendingAccountDirectoryAuthSchema.safeParse(value);
    if (!parsed.success) return null;
    value = parsed.data;
    const raw = value as Record<string, unknown>;
    const endpoint = normalizeAccountDirectoryEndpoint(String(raw.endpoint ?? ''));
    const identity = normalizeAccountDirectoryIdentity(raw.serverIdentityId);
    if (
        !endpoint
        || !identity
        || (options.includeExpired !== true && Date.now() >= value.expiresAt)
    ) return null;
    const canonicalServerUrl = normalizeAccountDirectoryEndpoint(String(raw.canonicalServerUrl ?? ''));
    if (!canonicalServerUrl) return null;
    const certificateUrl = value.certificateUrl;
    if (certificateUrl !== undefined && (
        value.provider !== 'mtls' || !certificateUrl.startsWith('https://')
        || !HomeApplicationOriginV1Schema.safeParse(certificateUrl).success
        || normalizeAccountDirectoryEndpoint(certificateUrl) !== certificateUrl || certificateUrl === endpoint
    )) return null;
    return {
        endpoint,
        serverIdentityId: identity,
        credentialTarget: 'account_directory',
        ...(certificateUrl !== undefined ? { certificateUrl } : {}),
        entryIntent: parseAccountContinuationIntent(value.entryIntent)!,
        canonicalServerUrl,
        provider: value.provider.trim(),
        purpose: 'account_directory',
        ...(value.presentation ? { presentation: value.presentation } : {}),
        ...(value.pending ? { pending: value.pending.trim() } : {}),
        ...(value.desktopAttemptId ? { desktopAttemptId: value.desktopAttemptId } : {}),
        createdAt: value.createdAt,
        expiresAt: value.expiresAt,
        ...(value.mode ? { mode: value.mode } : {}),
        ...(value.proof ? { proof: value.proof.trim() } : {}),
        ...(value.secret ? { secret: value.secret.trim() } : {}),
        ...(value.returnTo ? { returnTo: normalizeInternalReturnPath(value.returnTo)! } : {}),
        ...(value.accountEntryReturnTo ? { accountEntryReturnTo: admitOpaqueInternalReturnPath(value.accountEntryReturnTo)! } : {}),
        ...(value.linkHomeServerIdentityId ? { linkHomeServerIdentityId: value.linkHomeServerIdentityId.trim() } : {}),
        ...(value.explicitHomeServerIdentityId ? { explicitHomeServerIdentityId: value.explicitHomeServerIdentityId.trim() } : {}),
        ...(value.state ? { state: value.state.trim() } : {}),
        ...(value.nonce ? { nonce: value.nonce.trim() } : {}),
    };
}

function pendingAccountDirectoryAuthMatchesTarget(
    value: NormalizedPendingAccountDirectoryAuth,
    target: Readonly<{ endpoint: string; serverIdentityId: string | null }>,
): boolean {
    return normalizeAccountDirectoryEndpoint(value.endpoint) === target.endpoint
        && (normalizeAccountDirectoryIdentity(value.serverIdentityId) ?? null)
            === target.serverIdentityId;
}

function pendingAccountDirectoryAuthMatchesExact(
    current: NormalizedPendingAccountDirectoryAuth,
    expected: NormalizedPendingAccountDirectoryAuth,
): boolean {
    return current.endpoint === expected.endpoint
        && current.serverIdentityId === expected.serverIdentityId
        && current.credentialTarget === expected.credentialTarget
        && JSON.stringify(current.entryIntent) === JSON.stringify(expected.entryIntent)
        && current.canonicalServerUrl === expected.canonicalServerUrl
        && current.provider === expected.provider
        && current.purpose === expected.purpose
        && current.pending === expected.pending
        && current.desktopAttemptId === expected.desktopAttemptId
        && current.certificateUrl === expected.certificateUrl
        && current.createdAt === expected.createdAt
        && current.expiresAt === expected.expiresAt
        && current.mode === expected.mode
        && current.proof === expected.proof
        && current.secret === expected.secret
        && current.returnTo === expected.returnTo
        && current.accountEntryReturnTo === expected.accountEntryReturnTo
        && current.linkHomeServerIdentityId === expected.linkHomeServerIdentityId
        && current.explicitHomeServerIdentityId === expected.explicitHomeServerIdentityId
        && current.state === expected.state
        && current.nonce === expected.nonce;
}

function isOptionalPendingProviderPresentation(value: unknown): boolean {
    return value === undefined || AuthEntryProviderPresentationV1Schema.safeParse(value).success;
}

function isPendingExternalAuthFieldsValid(value: unknown): value is PendingExternalAuth {
    if (!value || typeof value !== 'object') return false;
    const maybe = value as Record<string, unknown>;
    if (maybe.accountPasswordEnrollment !== undefined) return false;
    if (!isNonEmptyString(maybe.provider)) return false;
    const secret = maybe.secret;
    const proof = maybe.proof;
    const mode = maybe.mode;
    const hasSecret = isNonEmptyString(secret);
    const hasProof = isNonEmptyString(proof);
    // New flow requires proof for binding. Accept legacy secret-only records for backward compatibility.
    const isNativeMtlsContinuation = maybe.provider === 'mtls'
        && maybe.accountEncryptionFirstKey === undefined
        && !hasProof
        && !hasSecret;
    if (!hasProof && !hasSecret && !isNativeMtlsContinuation) return false;
    if (mode !== undefined && mode !== 'keyed' && mode !== 'keyless') return false;
    if (!isOptionalPendingProviderPresentation(maybe.presentation)) return false;
    if (maybe.serverId !== undefined && !isNonEmptyString(maybe.serverId)) return false;
    if (maybe.serverUrl !== undefined && !isNonEmptyString(maybe.serverUrl)) return false;
    // Its readers open this path with the query kept opaque, so admission does the same: a link may name a Home by address.
    if (maybe.returnTo !== undefined && admitOpaqueInternalReturnPath(maybe.returnTo) === null) return false;
    // Kept from the validated record so the invitation check below reads the
    // same Team the continuation names rather than re-narrowing the raw value.
    let continuationTeamId: unknown;
    if (maybe.teamContinuation !== undefined) {
        const parsed = TeamAuthContinuationSchema.safeParse(maybe.teamContinuation);
        if (!parsed.success) return false;
        const team = parsed.data;
        if (
            (team.purpose === 'team_admission' && !isNonEmptyString(team.admissionReference))
            || (team.purpose === 'account_identity_connect' && (maybe.provider !== 'mtls' || !hasProof
                || hasSecret || maybe.intent !== undefined || maybe.accountEncryptionFirstKey !== undefined))
            || !isNonEmptyString(team.teamId)
            || !isNonEmptyString(team.homeServerIdentityId)
            || team.homeServerIdentityId !== maybe.serverId
            || maybe.returnTo !== undefined
            || maybe.accountContinuation !== undefined
            || team.destination.teamId !== team.teamId
            || (team.draftIntent !== undefined && (!team.returnTo || !matchesTeamSignInDraftIntent(team.returnTo, team.teamId, team.draftIntent)))
        ) return false;
        if (team.purpose === 'team_admission') continuationTeamId = team.teamId;
    }
    if (maybe.postAuthInvitation !== undefined) {
        const parsed = TeamInvitationPostAuthContinuationV1Schema.safeParse(maybe.postAuthInvitation);
        if (!parsed.success || continuationTeamId !== parsed.data.teamId) return false;
    }
    if (maybe.accountContinuation !== undefined) {
        const continuation = parseAccountHomeAuthenticationContinuation(maybe.accountContinuation);
        if (!continuation || maybe.serverId !== continuation.homeServerIdentityId || maybe.returnTo !== continuation.returnTo
            || !isNonEmptyString(maybe.serverUrl) || maybe.accountEncryptionFirstKey !== undefined) return false;
    }
    if (isNativeMtlsContinuation) {
        if (!isNonEmptyString(maybe.serverId) || !isNonEmptyString(maybe.serverUrl)) return false;
        if (maybe.teamContinuation === undefined
            && maybe.accountContinuation === undefined
            && maybe.returnTo === undefined) return false;
    }
    if (maybe.accountEncryptionFirstKey !== undefined) {
        if (
            !maybe.accountEncryptionFirstKey
            || typeof maybe.accountEncryptionFirstKey !== 'object'
            || Array.isArray(maybe.accountEncryptionFirstKey)
        ) {
            return false;
        }
        const continuation =
            maybe.accountEncryptionFirstKey as Record<string, unknown>;
        if (
            !isNonEmptyString(continuation.accountId)
            || continuation.accountId.length > 256
            || !AccountEncryptionMigrateRequestBindingDigestV1Schema
                .safeParse(continuation.requestDigest).success
            || !isNonEmptyString(continuation.requestJson)
            || (continuation.selectedFinishedRunCount !== undefined
                && (!Number.isSafeInteger(continuation.selectedFinishedRunCount) || Number(continuation.selectedFinishedRunCount) < 0))
            || !Number.isSafeInteger(continuation.createdAt)
            || !Number.isSafeInteger(continuation.expiresAt)
            || Number(continuation.createdAt) < 0
            || Number(continuation.expiresAt)
                <= Number(continuation.createdAt)
            || Number(continuation.expiresAt)
                - Number(continuation.createdAt)
                > ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS
            || (
                continuation.pending !== undefined
                && !isNonEmptyString(continuation.pending)
            )
            || (
                continuation.migrationSubmissionAttempted !== undefined
                && continuation.migrationSubmissionAttempted !== true
            )
            || (
                continuation.migrationSubmissionAttempted === true
                && !isNonEmptyString(continuation.pending)
            )
            || (
                continuation.rejectedCredentialTokenDigest !== undefined
                && (
                    continuation.migrationSubmissionAttempted !== true
                    || typeof continuation.rejectedCredentialTokenDigest
                        !== 'string'
                    || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(
                        continuation.rejectedCredentialTokenDigest,
                    )
                )
            )
        ) {
            return false;
        }
    }
    if (maybe.intent === undefined) return true;
    return maybe.intent === 'signup' || maybe.intent === 'reset';
}

const teamAuthContinuationFields = {
    teamId: z.string(), homeServerIdentityId: z.string(),
    destination: z.strictObject({ kind: z.literal('team_sign_in'), teamId: z.string() }),
    returnTo: z.optional(ContinuationEntryReturnSchema),
    draftIntent: z.optional(TeamSignInDraftIntentSchema),
};
const TeamAuthContinuationSchema = z.discriminatedUnion('purpose', [
    z.strictObject({
        v: z.literal(1), purpose: z.literal('team_admission'), admissionReference: z.string(),
        ...teamAuthContinuationFields,
    }),
    z.strictObject({
        v: z.literal(1), purpose: z.literal('account_identity_connect'), admissionReference: z.optional(z.never()),
        ...teamAuthContinuationFields,
    }),
]);

const PendingExternalAuthSchema = z.strictObject({
    provider: z.string(),
    desktopAttemptId: z.optional(z.string().check(z.minLength(1))),
    presentation: zMini.optional(AuthEntryProviderPresentationV1Schema),
    proof: z.optional(z.string()),
    secret: z.optional(z.string()),
    mode: z.optional(z.enum(['keyed', 'keyless'])),
    intent: z.optional(z.enum(['signup', 'reset'])),
    serverId: z.optional(z.string()),
    serverUrl: z.optional(z.string()),
    returnTo: z.optional(z.string()),
    accountContinuation: z.optional(AccountHomeAuthenticationContinuationSchema),
    teamContinuation: z.optional(TeamAuthContinuationSchema),
    postAuthInvitation: zMini.optional(TeamInvitationPostAuthContinuationV1Schema),
    accountEncryptionFirstKey: z.optional(z.strictObject({
        accountId: z.string(), requestDigest: z.string(), requestJson: z.string(),
        selectedFinishedRunCount: z.optional(z.number()),
        sharedReadersAwaitingEncryption: z.optional(z.literal(true)),
        createdAt: z.number(), expiresAt: z.number(), pending: z.optional(z.string()),
        migrationSubmissionAttempted: z.optional(z.literal(true)), rejectedCredentialTokenDigest: z.optional(z.string()),
    })),
    // This recognized custody is intentionally never persisted; it cannot
    // become an ignorable future field in the stored projection.
    accountPasswordEnrollment: z.optional(z.never()),
}).apply((base) => base.check(z.refine<z.output<typeof base>>(isPendingExternalAuthFieldsValid)) as typeof base & z.ZodMiniType<PendingExternalAuth, z.input<typeof base>>);
const StoredPendingExternalAuthSchema = createStoredReadSchema(PendingExternalAuthSchema);

function isPendingExternalAuthRecord(value: unknown): value is PendingExternalAuth {
    return PendingExternalAuthSchema.safeParse(value).success;
}

function parseStoredJsonValue<T>(value: unknown, validator: (value: unknown) => value is T): T | null {
    // The pending Home return consumes the same canonical fields and domain
    // checks as admission. Only persisted unknown-field policy differs.
    if (validator === isPendingExternalAuthRecord) {
        const parsed = StoredPendingExternalAuthSchema.safeParse(value);
        return parsed.success && validator(parsed.data) ? parsed.data : null;
    }
    return validator(value) ? value : null;
}

function isPendingPurposeBoundExternalAuthExpired(
    value: PendingExternalAuth,
): boolean {
    const continuation = value.accountEncryptionFirstKey;
    return Boolean(
        continuation
        && continuation.migrationSubmissionAttempted
            !== true
        && Date.now() >= continuation.expiresAt,
    );
}

function hasAttemptedFirstKeyMigration(
    value: PendingExternalAuth,
): boolean {
    return value.accountEncryptionFirstKey
        ?.migrationSubmissionAttempted === true;
}

function matchesAttemptedFirstKeyMigration(
    value: PendingExternalAuth,
    expected: PendingExternalAuth,
): boolean {
    const continuation = value.accountEncryptionFirstKey;
    const expectedContinuation =
        expected.accountEncryptionFirstKey;
    return Boolean(
        continuation?.migrationSubmissionAttempted === true
        && expectedContinuation
            ?.migrationSubmissionAttempted === true
        && value.provider.trim().toLowerCase()
            === expected.provider.trim().toLowerCase()
        && value.proof === expected.proof
        && value.secret === expected.secret
        && value.intent === expected.intent
        && value.returnTo === expected.returnTo
        && normalizeServerId(value.serverId)
            === normalizeServerId(expected.serverId)
        && normalizeUrl(value.serverUrl ?? '')
            === normalizeUrl(expected.serverUrl ?? '')
        && continuation.accountId
            === expectedContinuation.accountId
        && continuation.requestDigest
            === expectedContinuation.requestDigest
        && continuation.requestJson
            === expectedContinuation.requestJson
        && continuation.selectedFinishedRunCount === expectedContinuation.selectedFinishedRunCount
        && continuation.sharedReadersAwaitingEncryption
            === expectedContinuation.sharedReadersAwaitingEncryption
        && continuation.createdAt
            === expectedContinuation.createdAt
        && continuation.expiresAt
            === expectedContinuation.expiresAt
        && continuation.pending
            === expectedContinuation.pending
        && continuation.rejectedCredentialTokenDigest
            === expectedContinuation.rejectedCredentialTokenDigest,
    );
}

function isPendingExternalConnectRecord(value: unknown): value is PendingExternalConnect {
    if (!value || typeof value !== 'object') return false;
    const maybe = value as Record<string, unknown>;
    if (!isNonEmptyString(maybe.provider) || !isNonEmptyString(maybe.returnTo)) return false;
    if (!isOptionalPendingProviderPresentation(maybe.presentation)) return false;
    if (maybe.serverId !== undefined && !isNonEmptyString(maybe.serverId)) return false;
    if (maybe.accountId !== undefined && !isNonEmptyString(maybe.accountId)) return false;
    if (maybe.serverUrl !== undefined && !isNonEmptyString(maybe.serverUrl)) return false;
    return true;
}

function hasExactPendingExternalServerTarget(
    value: PendingExternalServerContext,
): value is PendingExternalServerContext & Readonly<{ serverId: string; serverUrl: string }> {
    return Boolean(
        normalizeServerId(typeof value.serverId === 'string' ? value.serverId : null)
        && normalizeUrl(typeof value.serverUrl === 'string' ? value.serverUrl : ''),
    );
}

function resolveExactActiveServerIdForPendingServerUrl(serverUrl: string): string | null {
    const normalizedServerUrl = normalizeUrl(serverUrl);
    if (!normalizedServerUrl) return null;
    return resolveServerIdForUrl(normalizedServerUrl, getActiveServerId());
}

function doesPendingExternalStateMatchActiveServer(
    value: PendingExternalServerContext,
    options: Readonly<{ requireExplicitServerContext: boolean }>,
): boolean {
    const pendingServerId = normalizeServerId(typeof value.serverId === 'string' ? value.serverId : null);
    if (pendingServerId) {
        const activeServerId = normalizeServerId(getActiveServerId());
        return areServerProfileIdentifiersEquivalent(activeServerId, pendingServerId);
    }

    const pendingServerUrl = normalizeUrl(typeof value.serverUrl === 'string' ? value.serverUrl : '');
    if (!pendingServerUrl) {
        if (!options.requireExplicitServerContext) {
            return true;
        }
        const activeServerId = normalizeServerId(getActiveServerId());
        const activeServerUrl = normalizeUrl(getActiveServerUrl());
        return !activeServerId && !activeServerUrl;
    }

    const activeServerUrl = normalizeUrl(getActiveServerUrl());
    if (!activeServerUrl) {
        return false;
    }

    return pendingServerUrl === activeServerUrl;
}

function doesPendingExternalStateMatchServer(
    value: PendingExternalServerContext,
    serverUrl: string,
    serverId?: string,
): boolean {
    const expectedServerId = normalizeServerId(serverId ?? null);
    const pendingServerId = normalizeServerId(
        typeof value.serverId === 'string'
            ? value.serverId
            : null,
    );
    if (expectedServerId && pendingServerId) {
        return areServerProfileIdentifiersEquivalent(
            expectedServerId,
            pendingServerId,
        );
    }
    return normalizeUrl(
        typeof value.serverUrl === 'string'
            ? value.serverUrl
            : '',
    ) === normalizeUrl(serverUrl);
}

function enrichPendingExternalServerContext<T extends PendingExternalServerContext>(
    value: T,
    options: Readonly<{ populateMissingServerUrl: boolean; preserveServerUrl?: boolean }>,
): T {
    const pendingServerId = normalizeServerId(typeof value.serverId === 'string' ? value.serverId : null);
    const suppliedServerUrl = typeof value.serverUrl === 'string' ? value.serverUrl : '';
    const pendingServerUrl = normalizeUrl(suppliedServerUrl);
    const activeServerUrl = normalizeUrl(getActiveServerUrl());
    const enriched: Record<string, unknown> = { ...value };
    const exactActiveServerId =
        pendingServerUrl
            ? resolveExactActiveServerIdForPendingServerUrl(pendingServerUrl)
            : (options.populateMissingServerUrl ? resolveExactActiveServerIdForPendingServerUrl(activeServerUrl) : null);

    if (pendingServerId) {
        enriched.serverId = pendingServerId;
    } else if (exactActiveServerId && (!pendingServerUrl || pendingServerUrl === activeServerUrl)) {
        enriched.serverId = exactActiveServerId;
    }

    if (pendingServerUrl) {
        enriched.serverUrl = options.preserveServerUrl ? suppliedServerUrl : pendingServerUrl;
    } else if (options.populateMissingServerUrl && activeServerUrl) {
        enriched.serverUrl = activeServerUrl;
    }

    return enriched as T;
}

function storedFormOfPendingExternalAuth(value: PendingExternalAuth): PendingExternalAuth {
    // Certificate returns compare the original approved address, including its literal host.
    return enrichPendingExternalServerContext(value, { populateMissingServerUrl: false, preserveServerUrl: value.provider === 'mtls' });
}

function safeParseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function resolveWebStorageBackend(): Storage | null {
    const windowStorage = (globalThis as any).window?.localStorage;
    if (windowStorage && typeof windowStorage.getItem === 'function') return windowStorage as Storage;

    const localStorage = (globalThis as any).localStorage;
    if (localStorage && typeof localStorage.getItem === 'function') return localStorage as Storage;

    return null;
}

async function readStoredJson<T>(
    key: string,
    label: string,
    validator: (value: unknown) => value is T,
    storageReadFailure: 'absent' | 'surface' = 'absent',
): Promise<T | null> {
    try {
        const stored = await readDeviceLocalStorageString(key);
        if (!stored) return null;
        const parsed = safeParseJson(stored);
        return parseStoredJsonValue(parsed, validator);
    } catch (error) {
        if (storageReadFailure === 'surface') throw error;
        console.error(`Error getting ${label}:`, error);
        return null;
    }
}

async function writeStoredJson(
    key: string,
    label: string,
    value: unknown,
): Promise<boolean> {
    try {
        await writeDeviceLocalStorageString(key, JSON.stringify(value));
        return true;
    } catch (error) {
        console.error(`Error setting ${label}:`, error);
        return false;
    }
}

async function removeStoredValue(key: string, label: string): Promise<boolean> {
    try {
        await removeDeviceLocalStorageString(key);
        return true;
    } catch (error) {
        console.error(`Error removing ${label}:`, error);
        return false;
    }
}

function getAccountDirectoryStorageKey(baseKey: string): string {
    return scopedStorageId(baseKey, readStorageScopeFromEnv());
}

async function readAccountDirectoryCredentialRecords(): Promise<
    AccountDirectoryStorageReadResult<readonly StoredAccountDirectoryCredentialRecord[]>
> {
    try {
        const raw = await readDeviceLocalStorageString(
            getAccountDirectoryStorageKey(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY),
        );
        if (raw === null) return { kind: 'absent' };
        const parsed = parseStoredAccountDirectoryCredentialRecords(safeParseJson(raw));
        return parsed ? { kind: 'valid', value: parsed } : { kind: 'corrupt' };
    } catch {
        return { kind: 'unavailable' };
    }
}

async function writeAccountDirectoryCredentialRecords(
    records: readonly StoredAccountDirectoryCredentialRecord[],
): Promise<boolean> {
    try {
        const previous = await readAccountDirectoryCredentialRecords();
        if (previous.kind === 'corrupt' || previous.kind === 'unavailable') return false;
        if (records.length === 0) {
            await removeDeviceLocalStorageString(
                getAccountDirectoryStorageKey(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY),
            );
        } else {
            await writeDeviceLocalStorageString(
                getAccountDirectoryStorageKey(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY),
                JSON.stringify(records),
            );
        }
        const scope = getAccountDirectoryStorageKey(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY);
        for (const custody of accountDirectoryCredentialCustodies.values()) {
            if (custody.scope !== scope) continue;
            const before = previous.kind === 'valid'
                ? previous.value.find((record) => accountDirectoryCredentialRecordMatchesTarget(record, custody.target))
                : undefined;
            const after = records.find((record) => accountDirectoryCredentialRecordMatchesTarget(record, custody.target));
            if (!areAccountDirectoryCredentialCustodyRecordsEqual(before, after)) custody.revision += 1;
        }
        emitAccountDirectoryCredentialMutation();
        return true;
    } catch {
        return false;
    }
}

async function readPendingAccountDirectoryAuthRecords(): Promise<
    AccountDirectoryStorageReadResult<readonly NormalizedPendingAccountDirectoryAuth[]>
> {
    try {
        const raw = await readDeviceLocalStorageString(
            getAccountDirectoryStorageKey(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY),
        );
        if (raw === null) return { kind: 'absent' };
        const parsed = safeParseJson(raw);
        if (!Array.isArray(parsed)) return { kind: 'corrupt' };
        const records: NormalizedPendingAccountDirectoryAuth[] = [];
        for (const candidate of parsed) {
            const read = StoredPendingAccountDirectoryAuthSchema.safeParse(candidate);
            if (!read.success) return { kind: 'corrupt' };
            const normalized = normalizePendingAccountDirectoryAuth(read.data, {
                includeExpired: true,
            });
            if (!normalized) return { kind: 'corrupt' };
            records.push(normalized);
        }
        return { kind: 'valid', value: records };
    } catch {
        return { kind: 'unavailable' };
    }
}

async function writePendingAccountDirectoryAuthRecords(
    records: readonly NormalizedPendingAccountDirectoryAuth[],
): Promise<boolean> {
    try {
        if (records.length === 0) {
            await removeDeviceLocalStorageString(
                getAccountDirectoryStorageKey(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY),
            );
        } else {
            await writeDeviceLocalStorageString(
                getAccountDirectoryStorageKey(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY),
                JSON.stringify(records),
            );
        }
        return true;
    } catch {
        return false;
    }
}

function parseCredentialsRaw(raw: string | null): AuthCredentials | null {
    if (!raw) return null;
    try {
        const parsed = StoredAuthCredentialsSchema.safeParse(safeParseJson(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** When this device last recorded encryption as turned off, or 0. */
export function readEncryptionOffAtMs(credentials: AuthCredentials | null): number {
    return credentials && holdsAccountE2eeMaterial(credentials) ? credentials.encryptionOffAtMs ?? 0 : 0;
}

export function areCredentialsEqual(left: AuthCredentials | null, right: AuthCredentials): boolean {
    if (!left || left.token !== right.token) return false;
    if (left.refreshCredential !== right.refreshCredential) return false;
    if (readAccountE2eeCustody(left) !== readAccountE2eeCustody(right)) return false;
    if (isLegacyAuthCredentials(left) || isLegacyAuthCredentials(right)) {
        return isLegacyAuthCredentials(left)
            && isLegacyAuthCredentials(right)
            && left.secret === right.secret
            && left.recoveryLocator === right.recoveryLocator
            && left.legacyContentKey === right.legacyContentKey;
    }
    if (isDataKeyAuthCredentials(left) || isDataKeyAuthCredentials(right)) {
        return isDataKeyAuthCredentials(left)
            && isDataKeyAuthCredentials(right)
            && left.encryption.publicKey === right.encryption.publicKey
            && left.encryption.machineKey === right.encryption.machineKey
            && left.encryption.contentRoot === right.encryption.contentRoot;
    }
    if (isRotatedContentAuthCredentials(left) || isRotatedContentAuthCredentials(right)) {
        return isRotatedContentAuthCredentials(left)
            && isRotatedContentAuthCredentials(right)
            && left.rotatedContent.contentRoot === right.rotatedContent.contentRoot
            && left.rotatedContent.recoveryLocator === right.rotatedContent.recoveryLocator;
    }
    return true;
}

function parseRecoveryKeyReminderDismissedRaw(raw: string | null): boolean {
    if (!raw) return false;
    const value = raw.trim().toLowerCase();
    return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

async function readCredentialRawByKey(
    key: string,
    storageReadFailure: 'absent' | 'surface' = 'absent',
): Promise<string | null> {
    if (Platform.OS !== 'web') {
        const cached = credentialsCacheByKey.get(key);
        if (cached) return cached;
    }

    try {
        const stored = await readDeviceLocalStorageString(key);
        if (stored && Platform.OS !== 'web') credentialsCacheByKey.set(key, stored);
        return stored;
    } catch (error) {
        if (storageReadFailure === 'surface') throw error;
        console.error('Error getting credentials:', error);
        return null;
    }
}

async function writeCredentialRawByKey(
    key: string,
    raw: string,
    storageWriteFailure: 'absent' | 'surface' = 'absent',
): Promise<boolean> {
    try {
        await writeDeviceLocalStorageString(key, raw);
        if (Platform.OS !== 'web') credentialsCacheByKey.set(key, raw);
        keylessTabSignIns.delete(key);
        return true;
    } catch (error) {
        if (storageWriteFailure === 'surface') throw error;
        console.error('Error setting credentials:', error);
        return false;
    }
}

async function removeCredentialByKey(
    key: string,
    storageWriteFailure: 'absent' | 'surface' = 'absent',
): Promise<boolean> {
    try {
        await removeDeviceLocalStorageString(key);
        if (Platform.OS !== 'web') credentialsCacheByKey.delete(key);
        keylessTabSignIns.delete(key);
        return true;
    } catch (error) {
        if (storageWriteFailure === 'surface') throw error;
        console.error('Error removing credentials:', error);
        return false;
    }
}

const credentialScopeOperationTails = new Map<string, Promise<void>>();

async function serializeCredentialScopeOperation<T>(primaryKey: string, run: () => Promise<T>): Promise<T> {
    const previous = credentialScopeOperationTails.get(primaryKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    credentialScopeOperationTails.set(primaryKey, current);
    await previous;
    try {
        return await run();
    } finally {
        release();
        if (credentialScopeOperationTails.get(primaryKey) === current) {
            credentialScopeOperationTails.delete(primaryKey);
        }
    }
}

async function serializeCredentialScopeOperations<T>(
    keys: readonly string[],
    run: () => Promise<T>,
    authority?: HomeMutationAuthority,
    preserveSharedRead = false,
): Promise<T> {
    return await withHomeMutationAuthority(authority, async () => {
        const orderedKeys = uniqueStrings(keys).sort();
        const acquire = async (index: number): Promise<T> => {
            const key = orderedKeys[index];
            if (!key) return await run();
            return await serializeCredentialScopeOperation(
                key,
                async () => await acquire(index + 1),
            );
        };
        return await acquire(0);
    }, preserveSharedRead ? 'credential-layout-read' : undefined);
}

/**
 * Single owner for "read the credentials stored under this scope layout".
 *
 * The cold-boot gate awaits this, and on native each scope is a keychain round trip. The primary
 * scope still answers the common case on its own; the legacy scopes only exist for the migration
 * path, so they are probed together instead of one round trip at a time. The declared scope order
 * still decides the winner, so precedence and the legacy -> primary migration are unchanged.
 */
async function readCredentialsForScopedKeys(
    keys: ScopedStorageKeys,
    authority?: HomeMutationAuthority,
    storageReadFailure: 'absent' | 'surface' = 'absent',
    requireConfirmedAbsence?: true,
): Promise<AuthCredentials | null> {
    return await serializeCredentialScopeOperations([keys.primary, ...keys.legacy], async () => {
    // Only the presence probes may surface a storage failure; the migration
    // re-reads below stay tolerant so a failed probe never half-migrates.
    const primaryRaw = await readCredentialRawByKey(keys.primary, storageReadFailure);
    const erasedAccountId = readNativeErasureAccountId(keys.primary);
    const isErased = (credential: AuthCredentials) => erasedAccountId !== undefined
        && credentialBelongsToAccount(credential, erasedAccountId);
    const primaryParsed = parseCredentialsRaw(primaryRaw);
    if (primaryParsed) return isErased(primaryParsed) ? null : primaryParsed;

    if (keys.legacy.length === 0) {
        if (requireConfirmedAbsence && primaryRaw !== null) throw new Error('Cannot read malformed Home credentials');
        return null;
    }
    // One unreadable legacy scope must not hide a credential a sibling scope
    // still holds; the failure surfaces only when no probe produced one.
    const legacyProbes = await Promise.allSettled(
        keys.legacy.map((legacyKey) => readCredentialRawByKey(legacyKey, storageReadFailure)),
    );
    const legacyRaws = legacyProbes.map((probe) => (probe.status === 'fulfilled' ? probe.value : null));
    const legacyReadFailure = legacyProbes.find(
        (probe): probe is PromiseRejectedResult => probe.status === 'rejected',
    );

    for (let index = 0; index < keys.legacy.length; index += 1) {
        const legacyKey = keys.legacy[index]!;
        const legacyRaw = legacyRaws[index] ?? null;
        const legacyParsed = parseCredentialsRaw(legacyRaw);
        if (!legacyParsed || !legacyRaw || isErased(legacyParsed)) continue;

        // A different writer may claim primary custody while legacy probes are
        // in flight. Re-read before migration; the concurrent primary wins and
        // the legacy scope remains available for its actual owner/recovery.
        const concurrentPrimaryRaw = await readCredentialRawByKey(keys.primary);
        const concurrentPrimary = parseCredentialsRaw(concurrentPrimaryRaw);
        if (concurrentPrimary) return isErased(concurrentPrimary) ? null : concurrentPrimary;
        const migrated = await writeCredentialRawByKey(keys.primary, legacyRaw);
        if (migrated) {
            const verifiedPrimaryRaw = await readCredentialRawByKey(keys.primary);
            if (verifiedPrimaryRaw === legacyRaw) {
                await removeCredentialByKey(legacyKey);
            } else {
                return parseCredentialsRaw(verifiedPrimaryRaw) ?? legacyParsed;
            }
        }
        return legacyParsed;
    }
        if (legacyReadFailure) throw legacyReadFailure.reason;
        if (requireConfirmedAbsence && (primaryRaw !== null || legacyRaws.some(raw => raw !== null))) {
            throw new Error('Cannot read malformed Home credentials');
        }
        return null;
    }, authority, true);
}

async function removeCredentialKeysAtomically(
    targetKeys: readonly string[],
    storageFailure: 'absent' | 'surface' = 'absent',
    previewWithdrawal: AndroidPreviewWithdrawal | null = null,
): Promise<boolean> {
    const keys = uniqueStrings(targetKeys);
    const previousRawByKey = new Map<string, string | null>();
    for (const key of keys) {
        const previousRaw = await readCredentialRawByKey(key);
        previousRawByKey.set(key, previousRaw);
    }

    if (!clearAndroidPreviewCredential(previewWithdrawal)) return false;

    for (const key of keys) {
        const previousRaw = previousRawByKey.get(key);
        if (previousRaw === undefined) continue;
        if (await readCredentialRawByKey(key) !== previousRaw) continue;
        let failure: unknown;
        try {
            if (await removeCredentialByKey(key, storageFailure)) continue;
        } catch (error) {
            failure = error;
        }

        for (const [previousKey, previousRaw] of previousRawByKey) {
            if (previousRaw === null) continue;
            if (await readCredentialRawByKey(previousKey) === null) {
                await writeCredentialRawByKey(previousKey, previousRaw);
            }
        }
        if (failure !== undefined) throw failure;
        return false;
    }
    return true;
}

type CredentialCleanupTarget = Readonly<{
    serverUrl: string;
    serverId?: string | null;
}>;

function listKnownServerCleanupTargets(): CredentialCleanupTarget[] {
    const seen = new Set<string>();
    const targets: CredentialCleanupTarget[] = [];

    const append = (serverUrlRaw: unknown, serverIdRaw?: unknown): void => {
        const serverUrl = normalizeUrl(String(serverUrlRaw ?? ''));
        if (!serverUrl) return;
        const serverId = normalizeServerId(typeof serverIdRaw === 'string' ? serverIdRaw : null);
        const key = serverId ? `id:${serverId}` : `url:${serverUrl}`;
        if (seen.has(key)) return;
        seen.add(key);
        targets.push(serverId ? { serverUrl, serverId } : { serverUrl });
    };

    for (const profile of listServerProfiles()) {
        append(profile.serverUrl, profile.serverIdentityId ?? profile.id);
    }

    const activeServerId = getActiveServerId();
    const activeProfile = findServerProfileForIdentifier(activeServerId);
    if (activeProfile) {
        append(
            activeProfile.serverUrl,
            activeProfile.serverIdentityId ?? activeProfile.id,
        );
    } else {
        append(getActiveServerUrl(), activeServerId);
    }

    return targets;
}

async function listHomeCredentialContextsUnderMutationAuthority(authority: HomeMutationAuthority): Promise<HomeCredentialContext[]> {
    // Each Home's credential is its own key, read under the one authority this caller already holds:
    // issue them together (one host round trip on Desktop) instead of one Home after another.
    const contexts = await Promise.all(listKnownServerCleanupTargets().map(async (target): Promise<HomeCredentialContext | null> => {
        const options = { serverId: target.serverId };
        const identity = resolveHomeCredentialMutationTarget(target.serverUrl, options);
        if (!identity) return null;
        const credentials = await getHomeCredentialsUnderMutationAuthority(authority, target.serverUrl, options);
        const scope = homeAccountCredentialScope(identity.serverId, credentials?.token);
        return { serverId: identity.serverId, accountId: scope?.accountId ?? null };
    }));
    return contexts.filter((context): context is HomeCredentialContext => context !== null);
}

type WebScopedCredentialSnapshot = Readonly<{
    key: string;
    raw: string;
}>;

function listWebScopedCredentialKeysForCleanup(): WebScopedCredentialSnapshot[] {
    if (Platform.OS !== 'web') return [];
    const storage = resolveWebStorageBackend();
    if (!storage) return [];
    const snapshots: WebScopedCredentialSnapshot[] = [];
    try {
        for (let i = 0; i < storage.length; i += 1) {
            const key = storage.key(i);
            if (!key) continue;
            if (key === AUTH_KEY || key.startsWith(`${AUTH_KEY}__srv_`)) {
                const raw = storage.getItem(key);
                if (raw !== null) snapshots.push({ key, raw });
            }
        }
    } catch {
        return [];
    }
    return snapshots;
}

let pendingExternalAuthMutationTail:
    Promise<void> = Promise.resolve();

async function serializePendingExternalAuthMutation<T>(
    mutation: () => Promise<T>,
): Promise<T> {
    const result =
        pendingExternalAuthMutationTail.then(
            mutation,
            mutation,
        );
    pendingExternalAuthMutationTail =
        result.then(
            () => undefined,
            () => undefined,
        );
    return await result;
}

let accountDirectoryStorageMutationTail: Promise<void> = Promise.resolve();

function accountDirectoryStorageMutationLockName(): string {
    return `${ACCOUNT_DIRECTORY_STORAGE_MUTATION_LOCK_PREFIX}:${getAccountDirectoryStorageKey('account-directory')}`;
}

/**
 * Serializes the complete latest-read/mutate/write transaction for both Account
 * Service custody arrays. Browser tabs share the Web Lock; non-web runtimes
 * retain one process-local tail around their async store.
 */
async function serializeAccountDirectoryStorageMutation<T>(
    mutation: () => Promise<T>,
): Promise<T> {
    if (Platform.OS === 'web') {
        const lockManager = typeof navigator === 'undefined'
            ? null
            : navigator.locks ?? null;
        if (!lockManager) {
            throw new Error('Browser Account Service storage locking is unavailable');
        }
        return await lockManager.request(
            accountDirectoryStorageMutationLockName(),
            mutation,
        );
    }

    const result = accountDirectoryStorageMutationTail.then(mutation, mutation);
    accountDirectoryStorageMutationTail = result.then(
        () => undefined,
        () => undefined,
    );
    return await result;
}

function parseDirectoryTokenCredentials(value: unknown): TokenOnlyAuthCredentials | null {
    const parsed = parseAuthCredentials(value);
    return parsed && isTokenOnlyAuthCredentials(parsed) ? parsed : null;
}

async function getAccountDirectoryCredentialRecordForTarget(
    target: AccountDirectoryCredentialTarget,
): Promise<AccountDirectoryStorageReadResult<StoredAccountDirectoryCredentialRecord>> {
    const normalized = normalizeAccountDirectoryTarget(target);
    if (!normalized) return { kind: 'absent' };
    const read = await readAccountDirectoryCredentialRecords();
    if (read.kind !== 'valid') return read.kind === 'absent' ? read : { kind: read.kind };
    const matches = read.value
        .filter((record) => accountDirectoryCredentialRecordMatchesTarget(record, normalized))
        .sort((left, right) => right.updatedAt - left.updatedAt);
    const record = matches[0];
    return record
        ? { kind: 'valid', value: record }
        : { kind: 'absent' };
}

async function getAccountDirectoryCredentialsForTarget(
    target: AccountDirectoryCredentialTarget,
): Promise<AccountDirectoryStorageReadResult<TokenOnlyAuthCredentials>> {
    const record = await getAccountDirectoryCredentialRecordForTarget(target);
    if (record.kind === 'valid') return { kind: 'valid', value: { token: record.value.credentials.token } };
    return record.kind === 'absent' ? record : { kind: record.kind };
}

/**
 * A verified Home mode transition applies to the Directory copy of the same
 * Account's content openers at that identity. Keep its independent bearer.
 */
export async function updateMatchingDirectoryKeyCustody(input: Readonly<{
    serverIdentityId: string;
    accountId: string;
    publicKey: string;
    custody: 'historical' | 'active';
}>): Promise<boolean> {
    return await serializeAccountDirectoryStorageMutation(async () => {
        const read = await readAccountDirectoryCredentialRecords();
        if (read.kind !== 'valid') return read.kind === 'absent';
        const records = read.value.map(record => {
            const key = record.retainedContentKey;
            if (record.serverIdentityId !== input.serverIdentityId || !key || key.publicKey !== input.publicKey
                || !credentialBelongsToAccount(record.credentials, input.accountId)
                || readAccountDirectoryE2eeCustody(record) === input.custody) return record;
            const { custody: _previous, ...material } = key;
            return { ...record, retainedContentKey: { ...material, ...(input.custody === 'historical' ? { custody: 'historical' as const } : {}) } };
        });
        return records.every((record, index) => record === read.value[index])
            || await writeAccountDirectoryCredentialRecords(records);
    });
}

export async function readAccountSignInCustody(target: Readonly<{
    endpointUrl: string;
    canonicalServerUrl: string;
    serverIdentityId: string;
    credentialTarget?: 'account_directory';
}>): Promise<AccountE2eeCustody> {
    // A contact endpoint can differ from the saved Home's address.
    const homeProfile = findServerProfileForIdentifier(target.serverIdentityId);
    const homeUrl = homeProfile?.serverUrl ?? target.endpointUrl;
    const credentials = await readHomeCredentials(homeUrl, {
        serverId: target.serverIdentityId,
        storageReadFailure: 'surface',
    });
    const homeCustody = credentials ? readAccountE2eeCustody(credentials) : 'absent';
    if (homeCustody === 'active') return homeCustody;

    // A descriptor's claimed identity cannot clear an active pin at an address it shares.
    const addresses = [normalizeUrl(target.endpointUrl), normalizeUrl(target.canonicalServerUrl)];
    for (const profile of listProfilesClaimingUrl(addresses, target.serverIdentityId)) {
        if (profile.id === homeProfile?.id) continue;
        const addressCredentials = await readHomeCredentials(profile.serverUrl, {
            serverId: profile.id,
            storageReadFailure: 'surface',
        });
        if (addressCredentials && readAccountE2eeCustody(addressCredentials) === 'active') return 'active';
    }
    if (target.credentialTarget !== 'account_directory') return homeCustody;

    const directory = await getAccountDirectoryCredentialRecordForTarget({
        endpoint: target.endpointUrl,
        serverIdentityId: target.serverIdentityId,
    });
    if (directory.kind === 'absent') return homeCustody;
    if (directory.kind !== 'valid') throw new AccountDirectoryStorageReadError(directory.kind);
    const directoryCustody = readAccountDirectoryE2eeCustody(directory.value);
    return directoryCustody === 'absent' ? homeCustody : directoryCustody;
}

async function commitAccountDirectoryOAuthCredentialValue(input: Readonly<{
    expectedPending: PendingAccountDirectoryAuth;
    credentials: TokenOnlyAuthCredentials;
    retention?: AccountDirectoryCredentialRetention;
}>): Promise<AccountDirectoryOAuthCredentialCommitResult> {
    const expectedPending = normalizePendingAccountDirectoryAuth(
        input.expectedPending,
        { includeExpired: true },
    );
    const credentials = parseDirectoryTokenCredentials(input.credentials);
    const retention = parseAccountDirectoryCredentialRetention(input.retention);
    if (!expectedPending) return { kind: 'custody_lost' };
    if (!credentials || !retention) return { kind: 'storage_failed', accountCredentialCommitted: false };

    return await serializeAccountDirectoryStorageMutation(async () => {
        const [credentialRead, pendingRead] = await Promise.all([
            readAccountDirectoryCredentialRecords(),
            readPendingAccountDirectoryAuthRecords(),
        ]);
        if (
            credentialRead.kind === 'corrupt'
            || credentialRead.kind === 'unavailable'
            || pendingRead.kind === 'corrupt'
            || pendingRead.kind === 'unavailable'
        ) return { kind: 'storage_failed', accountCredentialCommitted: false };

        const pendingRecords = pendingRead.kind === 'valid' ? pendingRead.value : [];
        if (!pendingRecords.some((record) => pendingAccountDirectoryAuthMatchesExact(record, expectedPending))) {
            return { kind: 'custody_lost' };
        }

        const target = {
            endpoint: expectedPending.endpoint,
            serverIdentityId: expectedPending.serverIdentityId,
        };
        const previousCredentials = credentialRead.kind === 'valid' ? credentialRead.value : [];
        const nextCredentials = previousCredentials.filter(
            (record) => !accountDirectoryCredentialRecordMatchesTarget(record, target),
        );
        nextCredentials.push({
            ...target,
            credentials,
            ...retention,
            updatedAt: Date.now(),
        });
        nextCredentials.sort((left, right) => right.updatedAt - left.updatedAt);
        const nextPending = pendingRecords.filter(
            (record) => !pendingAccountDirectoryAuthMatchesExact(record, expectedPending),
        );

        if (!await writeAccountDirectoryCredentialRecords(nextCredentials)) {
            return { kind: 'storage_failed', accountCredentialCommitted: false };
        }
        if (await writePendingAccountDirectoryAuthRecords(nextPending)) {
            await TokenStorage.clearHomeDeliberateSignOut(target);
            if (
                accountDirectoryOAuthReturnCustody?.endpoint === target.endpoint
                && accountDirectoryOAuthReturnCustody.serverIdentityId === target.serverIdentityId
            ) clearAccountDirectoryOAuthReturnCustody();
            return { kind: 'committed' };
        }

        const restored = await writeAccountDirectoryCredentialRecords(previousCredentials);
        return { kind: 'storage_failed', accountCredentialCommitted: !restored };
    });
}

async function setAccountDirectoryCredentialsForTarget(
    target: AccountDirectoryCredentialTarget,
    credentials: TokenOnlyAuthCredentials,
    retention?: AccountDirectoryCredentialRetention,
): Promise<boolean> {
    const normalized = normalizeAccountDirectoryTarget(target);
    const parsedCredentials = parseDirectoryTokenCredentials(credentials);
    const parsedRetention = parseAccountDirectoryCredentialRetention(retention);
    if (!normalized || !parsedCredentials || !parsedRetention) return false;

    return await serializeAccountDirectoryStorageMutation(async () => {
        const read = await readAccountDirectoryCredentialRecords();
        if (read.kind === 'corrupt' || read.kind === 'unavailable') return false;
        const records = read.kind === 'valid' ? read.value : [];
        const next = records.filter(
            (record) => !accountDirectoryCredentialRecordMatchesTarget(record, normalized),
        );
        next.push({
            endpoint: normalized.endpoint,
            serverIdentityId: normalized.serverIdentityId,
            credentials: parsedCredentials,
            ...(parsedRetention.retainedContentKey ? { retainedContentKey: parsedRetention.retainedContentKey } : {}),
            updatedAt: Date.now(),
        });
        next.sort((left, right) => right.updatedAt - left.updatedAt);
        const written = await writeAccountDirectoryCredentialRecords(next);
        if (written && accountDirectoryOAuthReturnCustody?.endpoint === normalized.endpoint
            && accountDirectoryOAuthReturnCustody.serverIdentityId === normalized.serverIdentityId) clearAccountDirectoryOAuthReturnCustody();
        return written;
    });
}

async function removeAccountDirectoryCredentialsForTarget(
    target: AccountDirectoryCredentialTarget,
): Promise<boolean> {
    const normalized = normalizeAccountDirectoryTarget(target);
    if (!normalized) return false;
    return await serializeAccountDirectoryStorageMutation(async () => {
        const read = await readAccountDirectoryCredentialRecords();
        if (read.kind === 'corrupt' || read.kind === 'unavailable') return false;
        const records = read.kind === 'valid' ? read.value : [];
        const next = records.filter((record) => !accountDirectoryCredentialRecordMatchesTarget(record, normalized));
        if (next.length === records.length) return true;
        const written = await writeAccountDirectoryCredentialRecords(next);
        if (written && accountDirectoryOAuthReturnCustody?.endpoint === normalized.endpoint
            && accountDirectoryOAuthReturnCustody.serverIdentityId === normalized.serverIdentityId) clearAccountDirectoryOAuthReturnCustody();
        return written;
    });
}

async function rememberAccountDirectorySignOut(target: AccountDirectoryCredentialTarget): Promise<void> {
    if (!await persistDeliberateSignOut({ endpoint: target.endpoint, serverIdentityId: target.serverIdentityId })) {
        log.log('Could not remember the deliberate Account Service sign-out');
    }
}

async function clearAccountDirectoryCredentials(deliberateSignOut: boolean): Promise<boolean> {
    return await serializeAccountDirectoryStorageMutation(async () => {
        const [credentialRead, pendingRead] = await Promise.all([
            readAccountDirectoryCredentialRecords(),
            readPendingAccountDirectoryAuthRecords(),
        ]);
        if (
            credentialRead.kind === 'corrupt'
            || credentialRead.kind === 'unavailable'
            || pendingRead.kind === 'corrupt'
            || pendingRead.kind === 'unavailable'
        ) return false;
        const previousCredentials = credentialRead.kind === 'valid' ? credentialRead.value : [];
        if (!await writeAccountDirectoryCredentialRecords([])) return false;
        if (await writePendingAccountDirectoryAuthRecords([])) {
            if (deliberateSignOut) {
                const previousPending = pendingRead.kind === 'valid' ? pendingRead.value : [];
                const signedOutTargets = new Map(
                    [...previousCredentials, ...previousPending].map(record => [
                        JSON.stringify([record.endpoint, record.serverIdentityId]), record,
                    ] as const),
                );
                for (const target of signedOutTargets.values()) await rememberAccountDirectorySignOut(target);
            }
            clearAccountDirectoryOAuthReturnCustody();
            return true;
        }
        await writeAccountDirectoryCredentialRecords(previousCredentials);
        return false;
    });
}

async function setPendingAccountDirectoryAuthValue(
    value: PendingAccountDirectoryAuthInput,
    automatic = false,
): Promise<boolean> {
    const normalized = normalizePendingAccountDirectoryAuth(value);
    if (!normalized) return false;

    return await serializeAccountDirectoryStorageMutation(async () => {
        const read = await readPendingAccountDirectoryAuthRecords();
        if (read.kind === 'corrupt' || read.kind === 'unavailable') return false;
        const records = read.kind === 'valid' ? read.value : [];
        const target = { endpoint: normalized.endpoint, serverIdentityId: normalized.serverIdentityId };
        if (automatic) {
            if (await TokenStorage.readHomeAutomaticSignInIntent(target) !== 'eligible') return false;
            if ((await getAccountDirectoryCredentialRecordForTarget(target)).kind !== 'absent') return false;
            const isDirectCertificate = normalized.provider === 'mtls' && !normalized.state;
            if (records.some((record) => pendingAccountDirectoryAuthMatchesTarget(record, target)
                && Date.now() < record.expiresAt
                // An approved direct certificate can replace a pending browser return for this service.
                && !(isDirectCertificate && record.provider === 'mtls' && record.state))) return false;
        }
        const next = records.filter((record) => !pendingAccountDirectoryAuthMatchesTarget(record, target));
        next.push(normalized);
        const written = await writePendingAccountDirectoryAuthRecords(next);
        if (written && accountDirectoryOAuthReturnCustody?.endpoint === target.endpoint
            && accountDirectoryOAuthReturnCustody.serverIdentityId === target.serverIdentityId) clearAccountDirectoryOAuthReturnCustody();
        return written;
    });
}

async function getPendingAccountDirectoryAuthValue(
    target: PendingAccountDirectoryAuthTarget,
    options: Readonly<{ includeExpired?: boolean }> = {},
): Promise<PendingAccountDirectoryAuth | null> {
    const normalized = normalizeAccountDirectoryTarget(target);
    if (!normalized) return null;
    const read = await readPendingAccountDirectoryAuthRecords();
    if (read.kind === 'corrupt' || read.kind === 'unavailable') {
        throw new AccountDirectoryStorageReadError(read.kind);
    }
    const records = read.kind === 'valid' ? read.value : [];
    const matches = records
        .filter((record) => pendingAccountDirectoryAuthMatchesTarget(record, normalized))
        .filter((record) => options.includeExpired === true || Date.now() < record.expiresAt)
        .sort((left, right) => right.createdAt - left.createdAt);
    return matches[0] ?? null;
}

async function resolvePendingAccountDirectoryAuthCustodyValue(
    provider: string,
    target?: PendingAccountDirectoryAuthTarget,
): Promise<PendingAccountDirectoryAuthCustodyResolution> {
    if (target) {
        try {
            const pending = await getPendingAccountDirectoryAuthValue(target, { includeExpired: true });
            return pending ? { kind: 'matched', pending } : { kind: 'absent' };
        } catch (error) {
            if (error instanceof AccountDirectoryStorageReadError) return { kind: error.reason };
            throw error;
        }
    }
    const normalizedProvider = provider.trim().toLowerCase();
    if (!normalizedProvider) return { kind: 'absent' };
    const read = await readPendingAccountDirectoryAuthRecords();
    if (read.kind === 'corrupt' || read.kind === 'unavailable') return read;
    const matches = (read.kind === 'valid' ? read.value : [])
        .filter((record) => record.provider === normalizedProvider)
        .sort((left, right) => right.createdAt - left.createdAt);
    if (matches.length === 0) return { kind: 'absent' };
    if (matches.length > 1) return { kind: 'ambiguous' };
    return { kind: 'matched', pending: matches[0]! };
}

async function clearPendingAccountDirectoryAuthValue(
    target?: PendingAccountDirectoryAuthTarget,
    options: Readonly<{ expected?: PendingAccountDirectoryAuth }> = {},
): Promise<boolean> {
    if (target === undefined) {
        return await serializeAccountDirectoryStorageMutation(async () => {
            const read = await readPendingAccountDirectoryAuthRecords();
            if (read.kind === 'corrupt' || read.kind === 'unavailable') return false;
            return await writePendingAccountDirectoryAuthRecords([]);
        });
    }
    const normalized = normalizeAccountDirectoryTarget(target);
    const expected = options.expected
        ? normalizePendingAccountDirectoryAuth(options.expected, { includeExpired: true })
        : null;
    if (
        !normalized
        || (options.expected !== undefined && !expected)
        || (expected && !pendingAccountDirectoryAuthMatchesTarget(expected, normalized))
    ) return false;
    return await serializeAccountDirectoryStorageMutation(async () => {
        const read = await readPendingAccountDirectoryAuthRecords();
        if (read.kind === 'corrupt' || read.kind === 'unavailable') return false;
        const records = read.kind === 'valid' ? read.value : [];
        const next = records.filter((record) => expected
            ? !pendingAccountDirectoryAuthMatchesExact(record, expected)
            : !pendingAccountDirectoryAuthMatchesTarget(record, normalized));
        if (next.length === records.length) return true;
        return await writePendingAccountDirectoryAuthRecords(next);
    });
}

async function logoutAccountDirectoryTarget(
    target: AccountDirectoryCredentialTarget,
    isCurrent?: () => boolean,
    expectedRecord?: StoredAccountDirectoryCredentialRecord | null,
): Promise<boolean> {
    const normalized = normalizeAccountDirectoryTarget(target);
    if (!normalized) return false;
    return await serializeAccountDirectoryStorageMutation(async () => {
        if (isCurrent && !isCurrent()) return false;
        const [credentialRead, pendingRead] = await Promise.all([
            readAccountDirectoryCredentialRecords(),
            readPendingAccountDirectoryAuthRecords(),
        ]);
        if (
            credentialRead.kind === 'corrupt'
            || credentialRead.kind === 'unavailable'
            || pendingRead.kind === 'corrupt'
            || pendingRead.kind === 'unavailable'
        ) return false;
        const credentials = credentialRead.kind === 'valid' ? credentialRead.value : [];
        if (expectedRecord !== undefined) {
            const currentRecord = credentials.find(
                (record) => accountDirectoryCredentialRecordMatchesTarget(record, normalized),
            ) ?? null;
            if (!areAccountDirectoryCredentialCustodyRecordsEqual(currentRecord, expectedRecord)) return false;
        }
        const pending = pendingRead.kind === 'valid' ? pendingRead.value : [];
        const nextCredentials = credentials.filter(
            (record) => !accountDirectoryCredentialRecordMatchesTarget(record, normalized),
        );
        const nextPending = pending.filter(
            (record) => !pendingAccountDirectoryAuthMatchesTarget(record, normalized),
        );
        if (!await writeAccountDirectoryCredentialRecords(nextCredentials)) return false;
        if (await writePendingAccountDirectoryAuthRecords(nextPending)) {
            await rememberAccountDirectorySignOut(normalized);
            if (accountDirectoryOAuthReturnCustody?.endpoint === normalized.endpoint
                && accountDirectoryOAuthReturnCustody.serverIdentityId === normalized.serverIdentityId) clearAccountDirectoryOAuthReturnCustody();
            return true;
        }
        await writeAccountDirectoryCredentialRecords(credentials);
        return false;
    });
}

// The local revision makes same-runtime invalidation immediate; the persisted-record
// comparison below extends the same custody contract across browser tabs. This is not
// an Account identity source: removing or changing the captured bearer or content key
// invalidates old work.
const accountDirectoryCredentialCustodies = new Map<string, {
    scope: string;
    target: AccountDirectoryCredentialTarget;
    revision: number;
}>();

export type AccountDirectoryCredentialCustody = Readonly<{
    isCurrent: () => boolean;
    read: () => Promise<TokenOnlyAuthCredentials | null>;
    /** The Directory client supplies its captured authenticated `/me` mode reader. */
    resolveContentEncryptionMode: (
        readReportedMode: (signal?: AbortSignal) => Promise<'plain' | 'e2ee' | null>,
        signal?: AbortSignal,
    ) => Promise<'plain' | 'e2ee' | null>;
    readXWingPublicKey?: (signal?: AbortSignal) => Promise<Uint8Array | null>;
    decryptEncryptionKey?: (encryptedDataKey: string, signal?: AbortSignal, purpose?: 'private-label' | 'artifact' | 'discussion') => Promise<Uint8Array | null>;
    openDesignPreviewReviewEmails?: (emails: readonly (PublicShareReviewEncryptedEmailV1 | undefined)[],
        signal?: AbortSignal) => Promise<readonly (string | null)[]>;
    issue: <T>(request: () => Promise<T>) => Promise<T>;
    logout: () => Promise<boolean>;
}>;

function createAccountDirectoryCredentialCustody(
    normalized: AccountDirectoryCredentialTarget,
    credentialRead: Promise<AccountDirectoryStorageReadResult<StoredAccountDirectoryCredentialRecord>>,
): AccountDirectoryCredentialCustody {
    const scope = getAccountDirectoryStorageKey(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY);
    const key = JSON.stringify([scope, normalized.endpoint, normalized.serverIdentityId]);
    let custody = accountDirectoryCredentialCustodies.get(key);
    if (!custody) {
        custody = { scope, target: normalized, revision: 0 };
        accountDirectoryCredentialCustodies.set(key, custody);
    }
    const captured = custody;
    const revision = captured.revision;
    const isCurrent = () => captured.revision === revision
        && scope === getAccountDirectoryStorageKey(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY);
    const readCapturedRecord = async (): Promise<StoredAccountDirectoryCredentialRecord | null> => {
        const result = await credentialRead;
        if (result.kind === 'valid') return result.value;
        if (result.kind === 'absent') return null;
        throw new AccountDirectoryStorageReadError(result.kind);
    };
    const readCapturedCredentials = async (): Promise<TokenOnlyAuthCredentials | null> => {
        const record = await readCapturedRecord();
        return record ? { token: record.credentials.token } : null;
    };
    const readXWingPublicKey = async (signal?: AbortSignal): Promise<Uint8Array | null> => {
        throwIfAborted(signal);
        const record = await readCapturedRecord();
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        const encodedRoot = record?.retainedContentKey?.contentRoot;
        if (!encodedRoot) return null;
        const root = decodeBase64(encodedRoot, 'base64');
        try {
            const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
            const publicKey = await deriveAccountXWingDraft11PublicKey(root);
            throwIfAborted(signal);
            if (!isCurrent()) throw new Error('Account Service credential custody superseded');
            return publicKey;
        } finally {
            root.fill(0);
        }
    };
    const decryptEncryptionKey = async (
        encryptedDataKey: string,
        signal?: AbortSignal,
        purpose: 'private-label' | 'artifact' | 'discussion' = 'private-label',
    ): Promise<Uint8Array | null> => {
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        const record = await readCapturedRecord();
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        const retainedContentKey = record?.retainedContentKey;
        if (!retainedContentKey) return null;
        const machineKey = decodeBase64(retainedContentKey.machineKey, 'base64');
        const contentRoot = retainedContentKey.contentRoot === undefined
            ? undefined : decodeBase64(retainedContentKey.contentRoot, 'base64');
        try {
            const { Encryption } = await import('@/sync/encryption/encryption');
            const encryption = await Encryption.createFromContentKeyPair({
                publicKey: decodeBase64(retainedContentKey.publicKey, 'base64'),
                machineKey,
                contentRoot,
            });
            try {
                if (!isCurrent()) throw new Error('Account Service credential custody superseded');
                return await encryption.decryptEncryptionKey(encryptedDataKey, {
                    signal,
                    shouldContinue: isCurrent,
                    dataKeyPurpose: purpose,
                    workClass: 'interactive',
                });
            } finally {
                encryption.retireAccountMaterial();
            }
        } finally {
            machineKey.fill(0);
            contentRoot?.fill(0);
        }
    };
    const resolveContentEncryptionMode = async (
        readReportedMode: (signal?: AbortSignal) => Promise<'plain' | 'e2ee' | null>,
        signal?: AbortSignal,
    ): Promise<'plain' | 'e2ee' | null> => {
        throwIfAborted(signal);
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        const record = await readCapturedRecord();
        throwIfAborted(signal);
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        const reported = await readReportedMode(signal);
        throwIfAborted(signal);
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        return reported === null ? null : admitReportedAccountMode({
            reported,
            custody: readAccountDirectoryE2eeCustody(record),
        });
    };
    const openDesignPreviewReviewEmails: NonNullable<AccountDirectoryCredentialCustody['openDesignPreviewReviewEmails']> = async (emails, signal) => {
        throwIfAborted(signal);
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        const record = await readCapturedRecord();
        throwIfAborted(signal);
        if (!isCurrent()) throw new Error('Account Service credential custody superseded');
        if (!record?.retainedContentKey) return emails.map(() => null);
        const legacyContentKey = decodeBase64(record.retainedContentKey.machineKey, 'base64');
        const contentRoot = record.retainedContentKey.contentRoot === undefined
            ? undefined : decodeBase64(record.retainedContentKey.contentRoot, 'base64');
        try {
            const { openPublicShareReviewEmailsWithAvailableKeys } = await import('@/sync/encryption/encryption');
            const addresses = await openPublicShareReviewEmailsWithAvailableKeys({
                emails, legacyContentKey, contentRoots: contentRoot ? [contentRoot] : undefined, signal,
            });
            throwIfAborted(signal);
            if (!isCurrent()) throw new Error('Account Service credential custody superseded');
            return addresses;
        } finally {
            legacyContentKey.fill(0);
            contentRoot?.fill(0);
        }
    };
    return {
        isCurrent,
        async read() {
            if (!isCurrent()) throw new Error('Account Service credential custody superseded');
            const credentials = await readCapturedCredentials();
            if (!isCurrent()) throw new Error('Account Service credential custody superseded');
            return credentials;
        },
        async issue<T>(request: () => Promise<T>): Promise<T> {
            const capturedRecord = await readCapturedRecord();
            const admission = await serializeAccountDirectoryStorageMutation(async () => {
                if (!isCurrent()) throw new Error('Account Service credential custody superseded');
                const current = await getAccountDirectoryCredentialRecordForTarget(normalized);
                if (current.kind === 'corrupt' || current.kind === 'unavailable') {
                    throw new AccountDirectoryStorageReadError(current.kind);
                }
                const currentRecord = current.kind === 'valid' ? current.value : null;
                if (!areAccountDirectoryCredentialCustodyRecordsEqual(currentRecord, capturedRecord)) {
                    throw new Error('Account Service credential custody superseded');
                }
                // Start the transport while the storage lock is still held, but
                // release the lock before awaiting the network response.
                return { issued: request() };
            });
            return await admission.issued;
        },
        resolveContentEncryptionMode,
        readXWingPublicKey,
        decryptEncryptionKey,
        openDesignPreviewReviewEmails,
        logout: async () => await logoutAccountDirectoryTarget(
            normalized,
            isCurrent,
            await readCapturedRecord(),
        ),
    };
}

export function captureAccountDirectoryCredentialCustody(
    target: AccountDirectoryCredentialTarget,
): AccountDirectoryCredentialCustody {
    const normalized = normalizeAccountDirectoryTarget(target);
    if (!normalized) throw new Error('Invalid Account Service credential target');
    // Capture under the credential writer's ordering once. Requests never reread
    // ambient credentials and therefore cannot borrow a replacement Account bearer.
    return createAccountDirectoryCredentialCustody(
        normalized,
        serializeAccountDirectoryStorageMutation(
            async () => await getAccountDirectoryCredentialRecordForTarget(normalized),
        ),
    );
}

export type AccountDirectoryOAuthReturnInput = Omit<
    AccountDirectoryOAuthReturnCustody,
    'credentialTokenDigest'
>;

export type AccountDirectoryOAuthReturnExpected = Readonly<{
    endpoint: string;
    serverIdentityId: string;
    intent: AccountContinuationIntent;
    invokingSurface: string;
    accountEntryReturnTo?: string;
}>;

export type AccountDirectoryOAuthReturnClaim = Readonly<{
    returnCustody: AccountDirectoryOAuthReturnCustody;
    credentialCustody: AccountDirectoryCredentialCustody;
}>;

export type AccountDirectoryOAuthReturnCredentialExpectation =
    | Readonly<{ expectedCredentialToken: string; expectedCredentialTokenDigest?: never }>
    | Readonly<{ expectedCredentialTokenDigest: string; expectedCredentialToken?: never }>;

function accountDirectoryOAuthReturnMatches(
    custody: AccountDirectoryOAuthReturnCustody,
    expected: AccountDirectoryOAuthReturnExpected,
): boolean {
    return custody.endpoint === normalizeAccountDirectoryEndpoint(expected.endpoint)
        && custody.serverIdentityId === expected.serverIdentityId.trim()
        && custody.returnTo === normalizeInternalReturnPath(expected.invokingSurface)
        && custody.accountEntryReturnTo === expected.accountEntryReturnTo
        && JSON.stringify(custody.entryIntent) === JSON.stringify(expected.intent);
}

async function recordAccountDirectoryOAuthReturnValue(
    value: AccountDirectoryOAuthReturnInput,
    expectation: AccountDirectoryOAuthReturnCredentialExpectation,
): Promise<boolean> {
    const entryIntent = parseAccountContinuationIntent(value.entryIntent);
    const target = normalizeAccountDirectoryTarget(value);
    if (!entryIntent || !target) return false;
    return await serializeAccountDirectoryStorageMutation(async () => {
        const [credentialRead, pendingRead] = await Promise.all([
            getAccountDirectoryCredentialsForTarget(target),
            readPendingAccountDirectoryAuthRecords(),
        ]);
        if (credentialRead.kind !== 'valid'
            || pendingRead.kind === 'corrupt'
            || pendingRead.kind === 'unavailable') return false;
        const credentialTokenDigest = await digestAccountDirectoryCredentialToken(credentialRead.value.token);
        if ('expectedCredentialToken' in expectation
            ? credentialRead.value.token !== expectation.expectedCredentialToken
            : !isAccountDirectoryCredentialTokenDigest(expectation.expectedCredentialTokenDigest)
                || credentialTokenDigest !== expectation.expectedCredentialTokenDigest) return false;
        const pending = pendingRead.kind === 'valid' ? pendingRead.value : [];
        if (pending.some((record) => pendingAccountDirectoryAuthMatchesTarget(record, target))) return false;
        clearAccountDirectoryOAuthReturnCustody();
        accountDirectoryOAuthReturnCustody = {
            ...value,
            entryIntent,
            credentialTokenDigest,
            ...(value.keyAuthSecret ? { keyAuthSecret: value.keyAuthSecret.slice() } : {}),
        };
        return true;
    });
}

async function claimAccountDirectoryOAuthReturnValue(
    expected: AccountDirectoryOAuthReturnExpected,
): Promise<AccountDirectoryOAuthReturnClaim | null> {
    return await serializeAccountDirectoryStorageMutation(async () => {
        const returnCustody = accountDirectoryOAuthReturnCustody;
        if (!returnCustody || !accountDirectoryOAuthReturnMatches(returnCustody, expected)) return null;
        const target = normalizeAccountDirectoryTarget(returnCustody);
        if (!target) {
            clearAccountDirectoryOAuthReturnCustody();
            return null;
        }
        const [credentialRead, pendingRead] = await Promise.all([
            getAccountDirectoryCredentialRecordForTarget(target),
            readPendingAccountDirectoryAuthRecords(),
        ]);
        const pending = pendingRead.kind === 'valid' ? pendingRead.value : [];
        const valid = credentialRead.kind === 'valid'
            && pendingRead.kind !== 'corrupt'
            && pendingRead.kind !== 'unavailable'
            && !pending.some((record) => pendingAccountDirectoryAuthMatchesTarget(record, target))
            && await digestAccountDirectoryCredentialToken(credentialRead.value.credentials.token) === returnCustody.credentialTokenDigest;
        if (!valid || credentialRead.kind !== 'valid') {
            clearAccountDirectoryOAuthReturnCustody();
            return null;
        }
        const credentialCustody = createAccountDirectoryCredentialCustody(
            target,
            Promise.resolve(credentialRead),
        );
        accountDirectoryOAuthReturnCustody = null;
        return { returnCustody, credentialCustody };
    });
}

export interface AccountDirectoryAuthCredentialsFacade {
    read(target: AccountDirectoryCredentialTarget): Promise<AccountDirectoryStorageReadResult<TokenOnlyAuthCredentials>>;
    get(target: AccountDirectoryCredentialTarget): Promise<TokenOnlyAuthCredentials | null>;
    set(
        target: AccountDirectoryCredentialTarget,
        credentials: TokenOnlyAuthCredentials,
        retention?: AccountDirectoryCredentialRetention,
    ): Promise<boolean>;
    remove(target: AccountDirectoryCredentialTarget): Promise<boolean>;
    clear(deliberateSignOut?: boolean): Promise<boolean>;
    logout(target: AccountDirectoryCredentialTarget): Promise<boolean>;
}

export const accountDirectoryAuthCredentials: AccountDirectoryAuthCredentialsFacade = {
    async read(
        target: AccountDirectoryCredentialTarget,
    ): Promise<AccountDirectoryStorageReadResult<TokenOnlyAuthCredentials>> {
        return await getAccountDirectoryCredentialsForTarget(target);
    },

    async get(
        target: AccountDirectoryCredentialTarget,
    ): Promise<TokenOnlyAuthCredentials | null> {
        const result = await getAccountDirectoryCredentialsForTarget(target);
        if (result.kind === 'valid') return result.value;
        if (result.kind === 'absent') return null;
        throw new AccountDirectoryStorageReadError(result.kind);
    },

    async set(
        target: AccountDirectoryCredentialTarget,
        credentials: TokenOnlyAuthCredentials,
        retention?: AccountDirectoryCredentialRetention,
    ): Promise<boolean> {
        return await setAccountDirectoryCredentialsForTarget(
            target,
            credentials,
            retention,
        );
    },

    async remove(
        target: AccountDirectoryCredentialTarget,
    ): Promise<boolean> {
        return await removeAccountDirectoryCredentialsForTarget(target);
    },

    async clear(deliberateSignOut = false): Promise<boolean> {
        return await clearAccountDirectoryCredentials(deliberateSignOut);
    },

    async logout(
        target: AccountDirectoryCredentialTarget,
    ): Promise<boolean> {
        return await logoutAccountDirectoryTarget(target);
    },
};

type HomeCredentialWriteOutcome = Readonly<{
    stored: boolean;
    serverId: string | null;
    credentials?: AuthCredentials;
    previousToken?: string;
    /** Exact-scope rollback for the attempted write; null when nothing was written. */
    rollback: (() => Promise<boolean>) | null;
    complete?: HomeCredentialWriteRollback['complete'];
}>;

/** Select custody during refresh without giving credential shape authority over Account mode. */
/**
 * The same Account's saved material under a new sign-in. A refresh credential belongs to the sign-in it was
 * issued for, so the previous one is kept only when the bearer is the same sign-in.
 */
export function moveCredentialMaterialToSignIn(
    previous: AuthCredentials,
    signIn: Pick<AuthCredentials, 'token' | 'refreshCredential'>,
): AuthCredentials {
    const { refreshCredential: previousRefresh, ...material } = previous;
    const refreshCredential = signIn.refreshCredential
        ?? (isSameAuthBearerSignIn(previous.token, signIn.token) ? previousRefresh : undefined);
    return { ...material, token: signIn.token, ...(refreshCredential ? { refreshCredential } : {}) };
}

/** What a sign-in leaves saved: the new credentials, with any key kept for the same Account. Null refuses the write. */
export function credentialsForAuthenticationRefresh(
    previous: AuthCredentials | null,
    incoming: AuthCredentials,
    verifiedPlainAccount = false,
): AuthCredentials | null {
    if (!previous) return incoming;
    const incomingCustody = readAccountE2eeCustody(incoming);
    const retainPrevious = incomingCustody === 'absent'
        || (incomingCustody === 'historical' && readAccountE2eeCustody(previous) === 'active');
    const retainedRoot = isDataKeyAuthCredentials(previous) && isDataKeyAuthCredentials(incoming)
        && previous.encryption.publicKey === incoming.encryption.publicKey
        && previous.encryption.machineKey === incoming.encryption.machineKey
        && incoming.encryption.contentRoot === undefined
        ? previous.encryption.contentRoot : undefined;
    if (!retainedRoot && !retainPrevious) return incoming;
    // Only genuine predecessor material is eligible for historical custody.
    try {
        if (isLegacyAuthCredentials(previous)) {
            if (decodeBase64(previous.secret, 'base64url').length !== 32) return incoming;
        } else if (isDataKeyAuthCredentials(previous)) {
            const key = decodeBase64(previous.encryption.machineKey, 'base64url');
            const publicKey = decodeBase64(previous.encryption.publicKey, 'base64url');
            if (key.length !== 32 || publicKey.length !== 32) return incoming;
            const derived = tweetnacl.box.keyPair.fromSecretKey(key).publicKey;
            if (!derived.every((value, index) => value === publicKey[index])) return incoming;
        } else if (!isRotatedContentAuthCredentials(previous)) return incoming;
    } catch { return incoming; }
    let previousAccountId: string;
    let nextAccountId: string;
    try {
        previousAccountId = parseToken(previous.token);
        nextAccountId = parseToken(incoming.token);
    } catch {
        // Refuse the write rather than silently discarding unassociated genuine material.
        return null;
    }
    if (previousAccountId !== nextAccountId) return incoming;
    if (!retainPrevious && retainedRoot && isDataKeyAuthCredentials(incoming)) {
        return { ...incoming, encryption: { ...incoming.encryption, contentRoot: retainedRoot } };
    }
    const retained = moveCredentialMaterialToSignIn(previous, incoming);
    return verifiedPlainAccount && retainPrevious && holdsAccountE2eeMaterial(retained)
        ? withAccountE2eeCustody(retained, 'historical') : retained;
}

/**
 * Single canonical writer for explicit Home credential scopes. The write keys
 * the primary scope by the canonical stable identity (which may precede profile
 * adoption), keeps URL-hash scopes as reader-only migration inputs, and
 * captures the exact pre-write snapshot so a failed final adoption can undo
 * precisely this write without touching a concurrent winner's credentials.
 */
async function writeHomeCredentialsForServerScope(
    serverUrl: string,
    options: HomeCredentialWriteOptions,
    credentials: AuthCredentials,
    authority?: HomeMutationAuthority,
    deferPublication?: boolean,
): Promise<HomeCredentialWriteOutcome> {
    if (!isNonEmptyString((credentials as Record<string, unknown>).token)) {
        return { stored: false, serverId: null, rollback: null };
    }
    const normalizedServerUrl = normalizeUrl(serverUrl);
    const identity = resolveHomeCredentialIdentity(
        normalizedServerUrl,
        normalizeServerId(options.serverId),
    );
    if (identity.conflict) {
        return { stored: false, serverId: null, rollback: null };
    }
    const keys = await getAuthKeys(serverUrl, options);
    // Identity/URL mismatch fails closed: never write credentials under a URL
    // scope that an existing profile's identity does not own.
    if (!keys) return { stored: false, serverId: null, rollback: null };

    return await serializeCredentialScopeOperations([keys.primary, ...keys.legacy], async () => {
    const readFailure = options.reviewedCredentials !== undefined || options.preserveHistoricalEncryption || desktopHostKind() === 'tauri'
        ? 'surface' : 'absent';
    const previousPrimaryRaw = await readCredentialRawByKey(keys.primary, readFailure);
    const previousLegacyRaws = await Promise.all(keys.legacy.map((legacyKey) => readCredentialRawByKey(legacyKey, readFailure)));
    const currentCredentials = parseCredentialsRaw(previousPrimaryRaw)
        ?? previousLegacyRaws.map(parseCredentialsRaw).find((value): value is AuthCredentials => value !== null)
        ?? null;
    if (options.expectedCredentials) {
        if (!areCredentialsEqual(currentCredentials, options.expectedCredentials)) {
            return { stored: false, serverId: identity.serverId, rollback: null };
        }
    }

    const isNewSignIn = options.preserveHistoricalEncryption === true && !options.expectedCredentials;
    const admittedCredentials = isNewSignIn
        ? credentialsForAuthenticationRefresh(currentCredentials, credentials, options.verifiedPlainAccount === true) : credentials;
    if (!admittedCredentials) return { stored: false, serverId: identity.serverId, rollback: null };
    // A new sign-in brings active keys only while the Account is encrypted, so an earlier statement that encryption was
    // turned off can't be meant for it. No save lowers the time: a credential held in memory can predate the saved one.
    const encryptionOffAtMs = Math.max(readEncryptionOffAtMs(admittedCredentials), readEncryptionOffAtMs(currentCredentials),
        isNewSignIn && readAccountE2eeCustody(credentials) === 'active' ? Date.now() : 0);
    const effectiveCredentials = encryptionOffAtMs > 0 && holdsAccountE2eeMaterial(admittedCredentials)
        ? { ...admittedCredentials, encryptionOffAtMs } : admittedCredentials;
    const previousPreviewScope = Platform.OS === 'android'
        ? homeAccountCredentialScope(identity.serverId, currentCredentials?.token) : null;
    const nextPreviewScope = Platform.OS === 'android'
        ? homeAccountCredentialScope(identity.serverId, effectiveCredentials.token) : null;
    if (Platform.OS === 'android' && identity.serverId) {
        // A missing App record cannot tell us which predecessor Account may
        // still have a protected slot. This writer already owns the exact Home.
        const accountId = previousPreviewScope?.accountId ?? null;
        if ((accountId === null || accountId !== nextPreviewScope?.accountId)
            && !clearAndroidPreviewCredential({ serverId: identity.serverId, accountId })) {
            return { stored: false, serverId: identity.serverId, rollback: null };
        }
    }
    const json = JSON.stringify(effectiveCredentials);
    const written = await writeCredentialRawByKey(keys.primary, json);
    if (!written) return { stored: false, serverId: identity.serverId, rollback: null };
    for (const [index, legacyKey] of keys.legacy.entries()) {
        // An older copy can hold this Account's only key: it stays while the record just written has none.
        const older = parseCredentialsRaw(previousLegacyRaws[index] ?? null);
        if (options.preserveHistoricalEncryption && older && !holdsAccountE2eeMaterial(effectiveCredentials)
            && credentialsForAuthenticationRefresh(older, effectiveCredentials) !== effectiveCredentials) continue;
        await removeCredentialByKey(legacyKey);
    }
    const publish = (committedServerUrl: string) => {
        writeAndroidPreviewCredential(nextPreviewScope, effectiveCredentials.token);
        return emitHomeCredentialMutation('credentials_set', committedServerUrl, options, effectiveCredentials, currentCredentials);
    };
    if (!deferPublication) publish(serverUrl);

    let rollbackCompleted = false;
    const rollback = async (): Promise<boolean> => {
        return await serializeCredentialScopeOperations([keys.primary, ...keys.legacy], async () => {
        // Only this receipt's successful restoration makes later calls an
        // idempotent success. A successor taking primary is not a rollback.
        if (rollbackCompleted) return true;
        let restored = false;
        let mutated = false;
        // Remove what this write created only while its content is still ours;
        // a key rewritten concurrently belongs to its new writer.
        const currentPrimaryRaw = await readCredentialRawByKey(keys.primary, 'surface');
        const ownsPrimary = currentPrimaryRaw === json;
        if (ownsPrimary) {
            if (!deferPublication && !clearAndroidPreviewCredential(nextPreviewScope)) return false;
            restored = previousPrimaryRaw !== null
                ? await writeCredentialRawByKey(keys.primary, previousPrimaryRaw, 'surface')
                : await removeCredentialByKey(keys.primary, 'surface');
            mutated = restored;
        }
        const currentLegacyRaws = await Promise.all(
            keys.legacy.map((legacyKey) => readCredentialRawByKey(legacyKey, 'surface')),
        );
        // Alias restoration is one ownership decision. If any alias no longer
        // has the exact empty state left by this write, a newer layout writer
        // owns the complete alias set (including aliases it deliberately
        // emptied), so restoring any older alias would resurrect stale bytes.
        if (ownsPrimary && currentLegacyRaws.every((raw) => raw === null)) {
            for (let index = 0; index < keys.legacy.length; index += 1) {
                const previousRaw = previousLegacyRaws[index] ?? null;
                if (previousRaw === null) continue;
                const legacyRestored = await writeCredentialRawByKey(keys.legacy[index]!, previousRaw, 'surface');
                restored = legacyRestored && restored;
                mutated = legacyRestored || mutated;
            }
        }
        if (restored && mutated) {
            rollbackCompleted = true;
            if (currentCredentials) writeAndroidPreviewCredential(previousPreviewScope, currentCredentials.token);
            if (!deferPublication) emitHomeCredentialMutation('credentials_removed', serverUrl, options);
        }
        return restored;
        }, authority);
    };
    const previousToken = currentCredentials?.token;
    const complete: HomeCredentialWriteRollback['complete'] = deferPublication ? async (committedServerUrl) => {
        publish(committedServerUrl);
        await completeHomeCredentialReplacement(committedServerUrl, identity.serverId, previousToken, effectiveCredentials.token);
    } : undefined;
    return { stored: true, serverId: identity.serverId, credentials: effectiveCredentials, rollback, previousToken, complete };
    }, authority);
}

/** Internal composition seam for profile adoption while it owns the Home lock. */
export async function getHomeCredentialsUnderMutationAuthority(
    authority: HomeMutationAuthority,
    serverUrl: string,
    options: ServerCredentialReadOptions = {},
): Promise<AuthCredentials | null> {
    const { storageReadFailure, requireConfirmedAbsence, ...lookup } = options;
    const keys = await getAuthKeys(serverUrl, lookup);
    if (keys) return await readCredentialsForScopedKeys(
        keys, authority, requireConfirmedAbsence ? 'surface' : storageReadFailure, requireConfirmedAbsence,
    );
    if (requireConfirmedAbsence) throw new Error('Cannot read credentials for an unresolved Home');
    return null;
}

/** A Home that announces a new address keeps its sign-in at the saved address until adoption. */
export async function readHomeCredentialsBeforeAdoptionUnderMutationAuthority(
    authority: HomeMutationAuthority,
    serverUrl: string,
    options: Pick<ServerCredentialReadOptions, 'serverId' | 'storageReadFailure'>,
): Promise<AuthCredentials | null> {
    const saved = options.serverId ? getServerProfileById(options.serverId) : null;
    return await getHomeCredentialsUnderMutationAuthority(authority, saved?.serverUrl ?? serverUrl, options);
}

/** Internal composition seam for profile adoption while it owns the Home lock. */
export async function setHomeCredentialsWithRollbackUnderMutationAuthority(
    authority: HomeMutationAuthority,
    serverUrl: string,
    options: ServerCredentialLookupOptions,
    credentials: AuthCredentials,
    publication?: 'after_profile_commit',
): Promise<HomeCredentialWriteRollback | null> {
    return await withHomeMutationAuthority(authority, async (owned) => {
        const outcome = await writeHomeCredentialsForServerScope(
            serverUrl,
            options,
            credentials,
            owned,
            publication === 'after_profile_commit',
        );
        if (!outcome.stored || !outcome.credentials || !outcome.rollback) return null;
        return {
            serverUrl: normalizeUrl(serverUrl),
            serverId: outcome.serverId,
            credentials: outcome.credentials,
            previousToken: outcome.previousToken,
            rollback: outcome.rollback,
            ...(outcome.complete ? { complete: outcome.complete } : {}),
        };
    });
}

/** Internal composition seam for profile adoption while it owns the Home lock. */
export async function removeHomeCredentialsUnderMutationAuthority(
    authority: HomeMutationAuthority,
    serverUrl: string,
    options: ServerCredentialRemovalOptions = {},
): Promise<boolean> {
    return await withHomeMutationAuthority(authority, async (owned) => {
        const keys = await getAuthKeys(serverUrl, options);
        if (!keys) return false;
        const target = resolveHomeCredentialMutationTarget(serverUrl, options);
        const androidServerId = Platform.OS === 'android' ? target?.serverId : undefined;
        const targetKeys = uniqueStrings([keys.primary, ...keys.legacy]);
        const removed = await serializeCredentialScopeOperations(
            targetKeys,
            async () => {
                if (options.confirmedErasureAccountId) {
                    const erasedAccountId = options.confirmedErasureAccountId;
                    const matchingKeys = await Promise.all(targetKeys.map(async key => {
                        const credential = parseCredentialsRaw(await readCredentialRawByKey(key, 'surface'));
                        return credential && credentialBelongsToAccount(credential, erasedAccountId) ? key : null;
                    }));
                    return await removeCredentialKeysAtomically(uniqueStrings(matchingKeys), 'surface',
                        androidServerId ? { serverId: androidServerId, accountId: erasedAccountId } : null);
                }
                let previewWithdrawal: AndroidPreviewWithdrawal | null = androidServerId
                    ? { serverId: androidServerId, accountId: null } : null;
                if (options.expectedCredentials || desktopHostKind() === 'tauri') {
                    let raws: (string | null)[];
                    try { raws = await Promise.all(targetKeys.map(key => readCredentialRawByKey(key, 'surface'))); }
                    catch { return false; }
                    const currentCredentials = raws.map(parseCredentialsRaw).find((value): value is AuthCredentials => value !== null) ?? null;
                    const expected = options.expectedCredentials;
                    if (expected) {
                        if (currentCredentials) {
                            const matches = areCredentialsEqual(currentCredentials, expected)
                                || (options.acceptRenewedSignIn
                                    && resolveAuthCredentialsScopeKey(currentCredentials) === resolveAuthCredentialsScopeKey(expected));
                            if (!matches) return false;
                        } else if (raws.some(raw => raw !== null)) return false;
                    }
                    const scope = homeAccountCredentialScope(
                        target?.serverId ?? null, currentCredentials?.token);
                    if (scope) await retireDesktopAccountWindowsBeforeCredentialChange([scope]);
                    if (options.expectedCredentials && androidServerId) {
                        previewWithdrawal = homeAccountCredentialScope(androidServerId, options.expectedCredentials.token);
                    }
                }
                return await removeCredentialKeysAtomically(targetKeys, 'absent', previewWithdrawal);
            },
            owned,
        );
        if (!removed) return false;
        if (options.deliberateSignOut && !await persistDeliberateSignOut({ serverUrl, serverId: options.serverId })) {
            options.onDeliberateSignOutPersistenceFailure?.();
        }
        try {
            await options.commitProfileRemoval?.(owned);
        } finally {
            const mutation = emitHomeCredentialMutation(
                'credentials_removed', serverUrl, options, undefined,
                options.deliberateSignOut ? options.expectedCredentials : undefined, target,
            );
            retireIrohHomeTransportDiagnostics(target?.serverId ?? '');
            if (mutation) await publishDesktopAccountCredentialMutation([mutation]);
        }
        return true;
    });
}

async function storeHomeCredentialsForServerUrl(
    serverUrl: string,
    options: HomeCredentialWriteOptions,
    credentials: AuthCredentials,
): Promise<boolean> {
    return await withHomeMutationAuthority(undefined, async (authority) => {
        const reviewed = options.reviewedCredentials;
        if (reviewed !== undefined) {
            const saved = await readHomeCredentialsBeforeAdoptionUnderMutationAuthority(authority, serverUrl, {
                serverId: options.serverId, storageReadFailure: 'surface',
            });
            if (reviewed === null ? saved !== null : !areCredentialsEqual(saved, reviewed)) {
                throw new HomeCredentialReviewChangedError();
            }
        }
        const outcome = await writeHomeCredentialsForServerScope(serverUrl, options, credentials, authority);
        if (outcome.stored) await completeHomeCredentialReplacement(serverUrl, outcome.serverId, outcome.previousToken, credentials.token);
        return outcome.stored;
    });
}

export const TokenStorage = {
    /** Dedicated Account Service credential namespace (never the active Home). */
    accountDirectoryAuthCredentials,

    /** Enumerate routing contexts from the existing Home profiles and qualified credential reader. */
    async listHomeCredentialContexts(): Promise<readonly HomeCredentialContext[]> {
        return await withHomeMutationAuthority(undefined, listHomeCredentialContextsUnderMutationAuthority);
    },

    async readHomeAutomaticSignInIntent(target: DeliberateSignOutTarget): Promise<'eligible' | 'signed_out' | 'unavailable'> {
        try {
            const key = await getDeliberateSignOutKey(target);
            if (!key) return 'unavailable';
            const raw = await readDeviceLocalStorageString(key);
            if (unsavedHomeSignOutIntents.has(key)) return 'unavailable';
            if (raw === null) return 'eligible';
            return raw === 'true' ? 'signed_out' : 'unavailable';
        } catch {
            return 'unavailable';
        }
    },

    async clearHomeDeliberateSignOut(target: DeliberateSignOutTarget): Promise<boolean> {
        try {
            const key = await getDeliberateSignOutKey(target);
            if (!key) return false;
            await removeDeviceLocalStorageString(key);
            unsavedHomeSignOutIntents.delete(key);
            return true;
        } catch {
            return false;
        }
    },

    async getRecoveryKeyReminderDismissed(target?: RecoveryKeyReminderTarget): Promise<boolean> {
        const key = await getRecoveryKeyReminderDismissedKey(target);
        if (!key) return false;

        if (Platform.OS === 'web') {
            const storage = resolveWebStorageBackend();
            if (!storage) return false;
            try {
                const raw = storage.getItem(key);
                return parseRecoveryKeyReminderDismissedRaw(raw);
            } catch {
                return false;
            }
        }

        try {
            const stored = await readNativeSecureStoreString(key);
            recoveryKeyReminderDismissedCacheByKey.set(key, stored ?? '0');
            return parseRecoveryKeyReminderDismissedRaw(stored);
        } catch {
            return false;
        }
    },

    /**
     * Whether a reminder was recorded and not yet dismissed. Unlike a Home Account, whose reminder
     * applies whenever its key is held here, an account-service reminder exists only once its
     * creation recorded one.
     */
    async getRecoveryKeyReminderPending(target: RecoveryKeyReminderTarget): Promise<boolean> {
        const key = await getRecoveryKeyReminderDismissedKey(target);
        if (!key) return false;
        try {
            const raw = Platform.OS === 'web'
                ? resolveWebStorageBackend()?.getItem(key) ?? null
                : await readNativeSecureStoreString(key);
            return raw === '0';
        } catch {
            return false;
        }
    },

    getCachedRecoveryKeyReminderDismissed(): boolean | null {
        const key = getRecoveryKeyReminderDismissedKeySync();
        if (!key) return null;

        if (Platform.OS === 'web') {
            const storage = resolveWebStorageBackend();
            if (!storage) return null;
            try {
                return parseRecoveryKeyReminderDismissedRaw(storage.getItem(key));
            } catch {
                return null;
            }
        }

        if (!recoveryKeyReminderDismissedCacheByKey.has(key)) return null;
        return parseRecoveryKeyReminderDismissedRaw(recoveryKeyReminderDismissedCacheByKey.get(key) ?? null);
    },

    async setRecoveryKeyReminderDismissed(value: boolean, target?: RecoveryKeyReminderTarget): Promise<boolean> {
        const key = await getRecoveryKeyReminderDismissedKey(target);
        if (!key) return false;
        const raw = value ? '1' : '0';

        if (Platform.OS === 'web') {
            const storage = resolveWebStorageBackend();
            if (!storage) return false;
            try {
                storage.setItem(key, raw);
                recoveryKeyReminderDismissedCacheByKey.set(key, raw);
                return true;
            } catch {
                return false;
            }
        }

        try {
            await writeNativeSecureStoreString(key, raw);
            recoveryKeyReminderDismissedCacheByKey.set(key, raw);
            return true;
        } catch {
            return false;
        }
    },

    async getCredentials(): Promise<AuthCredentials | null> {
        return await readHomeCredentials();
    },

    async getCredentialsForServerUrl(
        serverUrl: string,
        options: ServerCredentialReadOptions = {},
    ): Promise<AuthCredentials | null> {
        return await readHomeCredentials(serverUrl, options);
    },

    /** Restore the derived native slot on ordinary enrollment of a retained Home sign-in. */
    async prepareAndroidPreviewCredential(serverUrl: string, scope: ServerAccountScope, expected: AuthCredentials): Promise<boolean> {
        return await withHomeMutationAuthority(undefined, async (authority) => {
            const options = { serverId: scope.serverId };
            const target = resolveHomeCredentialMutationTarget(serverUrl, options);
            const admitted = homeAccountCredentialScope(target?.serverId ?? null, expected.token);
            if (!admitted || admitted.serverId !== scope.serverId || admitted.accountId !== scope.accountId) return false;
            const credential = await getHomeCredentialsUnderMutationAuthority(authority, serverUrl, options);
            if (!areCredentialsEqual(credential, expected)) return false;
            writeAndroidPreviewCredential(admitted, expected.token);
            return true;
        });
    },

    /**
     * Pending account-creation custody for one exact Personal Home endpoint and optional
     * stable identity. This is device-local signing material, not a Home credential.
     */
    async getPendingPersonalHomeBootstrapSeed(
        serverUrl: string,
        options: ServerCredentialLookupOptions = {},
    ): Promise<Uint8Array | null> {
        const key = await getPendingPersonalHomeBootstrapSeedStorageKey(serverUrl, options);
        if (!key) return null;
        let raw: string | null;
        try {
            raw = await readDeviceLocalStorageString(key);
        } catch {
            return null;
        }
        const parsed = parsePendingPersonalHomeBootstrapSeedRecord(safeParseJson(raw ?? ''));
        if (!parsed) return null;
        try {
            const seed = decodeBase64(parsed.seedBase64Url, 'base64url');
            return seed.length === 32 ? seed : null;
        } catch {
            return null;
        }
    },

    async setPendingPersonalHomeBootstrapSeed(
        serverUrl: string,
        options: ServerCredentialLookupOptions,
        seed: Uint8Array,
    ): Promise<boolean> {
        if (!(seed instanceof Uint8Array) || seed.length !== 32) return false;
        const key = await getPendingPersonalHomeBootstrapSeedStorageKey(serverUrl, options);
        if (!key) return false;
        const seedBase64Url = encodeBase64(seed, 'base64url');
        try {
            // Never replace an existing unreadable or different seed. It may already identify
            // a server-committed Account whose token response was lost.
            const existingRaw = await readDeviceLocalStorageString(key);
            if (existingRaw !== null) {
                const existing = parsePendingPersonalHomeBootstrapSeedRecord(safeParseJson(existingRaw));
                return existing?.seedBase64Url === seedBase64Url;
            }
            const record = JSON.stringify({
                v: 1,
                seedBase64Url,
            } satisfies PendingPersonalHomeBootstrapSeedRecord);
            await writeDeviceLocalStorageString(key, record);
            return await readDeviceLocalStorageString(key) === record;
        } catch {
            return false;
        }
    },

    async clearPendingPersonalHomeBootstrapSeed(
        serverUrl: string,
        options: ServerCredentialLookupOptions = {},
    ): Promise<boolean> {
        const key = await getPendingPersonalHomeBootstrapSeedStorageKey(serverUrl, options);
        if (!key) return false;
        try {
            await removeDeviceLocalStorageString(key);
            return true;
        } catch {
            return false;
        }
    },

    async setCredentials(credentials: AuthCredentials, options: Readonly<{ preserveHistoricalEncryption?: boolean }> = {}): Promise<boolean> {
        return await withHomeMutationAuthority(undefined, async (authority) => {
            const serverUrl = getActiveServerUrl();
            const outcome = await writeHomeCredentialsForServerScope(serverUrl, {
                serverId: getActiveServerId(), ...options,
            }, credentials, authority);
            if (!outcome.stored) return false;
            await completeHomeCredentialReplacement(serverUrl, outcome.serverId, outcome.previousToken, credentials.token);
            return true;
        });
    },

    /** Persist credentials for an explicit Home without changing focused-server state. */
    async setCredentialsForServerUrl(
        serverUrl: string,
        options: ReviewedHomeCredentialWriteOptions,
        credentials: AuthCredentials,
    ): Promise<boolean> {
        return await storeHomeCredentialsForServerUrl(serverUrl, options, credentials);
    },

    /** Commit a bearer issued by a successful Home key challenge for this exact predecessor. */
    async commitHomeKeyChallengeRenewal(
        serverUrl: string,
        options: Readonly<{ serverId: string; preserveHistoricalEncryption?: boolean }>,
        previous: LegacyAuthCredentials,
        token: string,
    ): Promise<boolean> {
        return await storeHomeCredentialsForServerUrl(
            serverUrl,
            { ...options, expectedCredentials: previous, keyChallengeRenewal: true },
            { ...previous, token },
        );
    },

    /**
     * Persist credentials for an explicit Home and return the exact-scope
     * rollback for the attempted write. Composition owners that revalidate and
     * commit a profile after the write (adoption) must call `rollback()` when
     * that final adoption fails, so a losing adoption race never leaves its
     * credentials readable by the winning identity or a URL-only lookup. The
     * rollback removes/restores only the keys this write created or emptied;
     * it never touches a concurrent winner's credentials and is idempotent.
     * Returns null when the write was rejected or failed (nothing to undo).
     */
    async setCredentialsForServerUrlWithRollback(
        serverUrl: string,
        options: ServerCredentialLookupOptions,
        credentials: AuthCredentials,
    ): Promise<HomeCredentialWriteRollback | null> {
        return await withHomeMutationAuthority(
            undefined,
            async (authority) => await setHomeCredentialsWithRollbackUnderMutationAuthority(
                authority,
                serverUrl,
                options,
                credentials,
            ),
        );
    },

    async removeCredentials(options?: Readonly<{
        deliberatelySignedOutHomes: readonly HomeSignOutIntentTarget[];
        onDeliberateSignOutPersistenceFailure?: () => void;
    }>): Promise<boolean> {
        return await withHomeMutationAuthority(undefined, async (authority) => {
        if (desktopHostKind() === 'tauri') {
            const contexts = await listHomeCredentialContextsUnderMutationAuthority(authority);
            await retireDesktopAccountWindowsBeforeCredentialChange(contexts.filter((context): context is ServerAccountScope => context.accountId !== null));
        }
        let allRemoved = true;
        const mutations: HomeCredentialMutationNotice[] = [];
        const emittedMutationTargets = new Set<string>();
        const knownTargetKeys = new Set<string>();
        const knownServerTargets = listKnownServerCleanupTargets();
        for (const target of knownServerTargets) {
            const lookup = target.serverId ? { serverId: target.serverId } : {};
            const keys = await getAuthKeys(
                target.serverUrl,
                lookup,
            );
            // A profile registry change between listing and scope resolution must
            // not sweep credentials for a target that no longer resolves.
            if (!keys) continue;
            const mutationTarget = resolveHomeCredentialMutationTarget(target.serverUrl, lookup);
            const androidServerId = Platform.OS === 'android' ? mutationTarget?.serverId : undefined;
            const targetKeys = uniqueStrings([keys.primary, ...keys.legacy]);
            for (const key of targetKeys) {
                knownTargetKeys.add(key);
            }
            const targetRemoved = await serializeCredentialScopeOperations(
                targetKeys,
                async () => await removeCredentialKeysAtomically(targetKeys, 'absent',
                    androidServerId ? { serverId: androidServerId, accountId: null } : null),
                authority,
            );
            allRemoved = allRemoved && targetRemoved;

            if (targetRemoved) {
                const signedOut = options?.deliberatelySignedOutHomes.find(home =>
                    home.serverId && mutationTarget && areServerProfileIdentifiersEquivalent(home.serverId, mutationTarget.serverId));
                if (signedOut && !await persistDeliberateSignOut(signedOut)) {
                    options?.onDeliberateSignOutPersistenceFailure?.();
                }
                if (mutationTarget) {
                    const mutationKey = `${mutationTarget.serverId}\u0000${mutationTarget.serverUrl}`;
                    if (!emittedMutationTargets.has(mutationKey)) {
                        emittedMutationTargets.add(mutationKey);
                        const mutation = emitHomeCredentialMutation('credentials_removed', target.serverUrl, lookup);
                        if (mutation) mutations.push(mutation);
                        retireIrohHomeTransportDiagnostics(mutationTarget.serverId);
                    }
                }
            }
        }

        if (Platform.OS === 'web') {
            const webScopedKeys = listWebScopedCredentialKeysForCleanup();
            const storage = resolveWebStorageBackend();
            for (const { key, raw } of webScopedKeys) {
                if (knownTargetKeys.has(key)) continue;
                const removed = await serializeCredentialScopeOperations([key], async () => {
                    // Enumeration is only a snapshot. A later writer owns changed
                    // bytes, so the orphan sweep must recheck before mutation.
                    if (storage?.getItem(key) !== raw) return true;
                    return await removeCredentialByKey(key);
                }, authority);
                allRemoved = allRemoved && removed;
            }
        }

        if (mutations.length) await publishDesktopAccountCredentialMutation(mutations);
        return allRemoved;
        });
    },

    /**
     * Native secure storage and device state have independent failure boundaries.
     * Keep only the erased Account identity while secure cleanup is unfinished.
     */
    async rememberNativeConfirmedAccountErasure(scope: ServerAccountScope): Promise<void> {
        if (Platform.OS === 'web') return;
        const profile = findServerProfileForIdentifier(scope.serverId);
        const keys = await getAuthKeys(profile?.canonicalServerUrl ?? profile?.serverUrl, { serverId: scope.serverId });
        if (!keys) throw new Error('Original Home credential scope is unavailable');
        getPersistenceStorage().set(nativeErasureKey(keys.primary), scope.accountId);
    },

    async hasPendingNativeAccountErasure(serverUrl: string, scope: ServerAccountScope): Promise<boolean> {
        if (Platform.OS === 'web') return false;
        const keys = await getAuthKeys(serverUrl, { serverId: scope.serverId });
        return keys !== null && readNativeErasureAccountId(keys.primary) === scope.accountId;
    },

    async readActiveNativeConfirmedAccountErasure(): Promise<ServerAccountScope | null> {
        if (Platform.OS === 'web') return null;
        const serverId = resolveServerCredentialKeyScope()?.serverId;
        if (!serverId) return null;
        const keys = await getAuthKeys();
        const accountId = keys && readNativeErasureAccountId(keys.primary);
        return accountId ? { serverId, accountId } : null;
    },

    async forgetNativeConfirmedAccountErasure(scope: ServerAccountScope): Promise<void> {
        if (Platform.OS === 'web') return;
        const profile = findServerProfileForIdentifier(scope.serverId);
        const keys = await getAuthKeys(profile?.canonicalServerUrl ?? profile?.serverUrl, { serverId: scope.serverId });
        if (keys && readNativeErasureAccountId(keys.primary) === scope.accountId) {
            getPersistenceStorage().delete(nativeErasureKey(keys.primary));
        }
    },

    async removeCredentialsForServerUrl(
        serverUrl: string,
        options: ServerCredentialRemovalOptions = {},
    ): Promise<boolean> {
        return await withHomeMutationAuthority(
            undefined,
            async (authority) => await removeHomeCredentialsUnderMutationAuthority(authority, serverUrl, options),
        );
    },

    /**
     * Remove a sign-in its Home refused. A record that also holds the Account's key stays, whatever the caller
     * knows about it: this may be the only copy, and only the confirmed Forget removes a key. The same Account's
     * next sign-in takes the key over. Resolves true only when the sign-in was removed.
     */
    async invalidateCredentialsTokenForServerUrl(
        serverUrl: string,
        token: string,
        options: ServerCredentialLookupOptions = {},
    ): Promise<boolean> {
        return await withHomeMutationAuthority(undefined, async (authority) => {
        const keys = await getAuthKeys(serverUrl, options);
        if (!keys) return false;
        const serverId = resolveHomeCredentialMutationTarget(serverUrl, options)?.serverId ?? null;
        const removeIfMatches = async (key: string): Promise<boolean | 'slot_unavailable'> => {
            const raw = await readCredentialRawByKey(key);
            const parsed = parseCredentialsRaw(raw);
            if (!parsed || parsed.token !== token) return false;
            if (Platform.OS === 'android' && !clearAndroidPreviewCredential(homeAccountCredentialScope(serverId, token))) {
                return 'slot_unavailable';
            }
            if (holdsAccountE2eeMaterial(parsed)) return false;
            const removed = await removeCredentialByKey(key);
            credentialsCacheByKey.delete(key);
            return removed;
        };

        return await serializeCredentialScopeOperations([keys.primary, ...keys.legacy], async () => {
            const primaryRemoved = await removeIfMatches(keys.primary);
            if (primaryRemoved === 'slot_unavailable') return false;
            if (primaryRemoved) {
                emitHomeCredentialMutation('credentials_removed', serverUrl, options);
                retireIrohHomeTransportDiagnostics(serverId ?? '');
                return true;
            }
            for (const legacyKey of keys.legacy) {
                const legacyRemoved = await removeIfMatches(legacyKey);
                if (legacyRemoved === 'slot_unavailable') return false;
                if (legacyRemoved) {
                    emitHomeCredentialMutation('credentials_removed', serverUrl, options);
                    retireIrohHomeTransportDiagnostics(serverId ?? '');
                    return true;
                }
            }
            return false;
        }, authority);
        });
    },

    /**
     * Store a short-lived Account Service OAuth continuation.  This is kept
     * separate from Home pending auth so a legacy Home reader can never
     * consume a Directory callback.
     */
    async setPendingAccountDirectoryAuth(
        value: PendingAccountDirectoryAuthInput,
        options?: Readonly<{ automatic?: boolean }>,
    ): Promise<boolean> {
        return await setPendingAccountDirectoryAuthValue(value, options?.automatic);
    },

    async commitAccountDirectoryOAuthCredential(input: Readonly<{
        expectedPending: PendingAccountDirectoryAuth;
        credentials: TokenOnlyAuthCredentials;
        retention?: AccountDirectoryCredentialRetention;
    }>): Promise<AccountDirectoryOAuthCredentialCommitResult> {
        return await commitAccountDirectoryOAuthCredentialValue(input);
    },

    async recordAccountDirectoryOAuthReturn(
        value: AccountDirectoryOAuthReturnInput,
        expectation: AccountDirectoryOAuthReturnCredentialExpectation,
    ): Promise<boolean> {
        return await recordAccountDirectoryOAuthReturnValue(value, expectation);
    },

    readAccountDirectoryOAuthReturn(expected: Readonly<{
        endpoint: string; serverIdentityId: string; intent: AccountContinuationIntent; invokingSurface: string;
        accountEntryReturnTo?: string;
    }>): AccountDirectoryOAuthReturnCustody | null {
        const custody = accountDirectoryOAuthReturnCustody;
        if (!custody || !accountDirectoryOAuthReturnMatches(custody, expected)) return null;
        return custody;
    },

    async claimAccountDirectoryOAuthReturn(expected: Readonly<{
        endpoint: string; serverIdentityId: string; intent: AccountContinuationIntent; invokingSurface: string;
        accountEntryReturnTo?: string;
    }>): Promise<AccountDirectoryOAuthReturnClaim | null> {
        return await claimAccountDirectoryOAuthReturnValue(expected);
    },

    async getPendingAccountDirectoryAuth(
        target: PendingAccountDirectoryAuthTarget,
        // The OAuth callback may inspect an expired record only to classify
        // the terminal UX. Admission still occurs in the callback finalizer,
        // which rejects it before any request or credential write.
        options: Readonly<{ includeExpired?: boolean }> = {},
    ): Promise<PendingAccountDirectoryAuth | null> {
        return await getPendingAccountDirectoryAuthValue(target, options);
    },

    /**
     * Resolve OAuth callback family from persisted custody before consulting advisory URL markers.
     * A return that names its `target` is matched by that target alone, expired records included.
     */
    async resolvePendingAccountDirectoryAuthCustody(
        provider: string,
        target?: PendingAccountDirectoryAuthTarget,
    ): Promise<PendingAccountDirectoryAuthCustodyResolution> {
        return await resolvePendingAccountDirectoryAuthCustodyValue(provider, target);
    },

    async clearPendingAccountDirectoryAuth(
        target?: PendingAccountDirectoryAuthTarget,
        options: Readonly<{ expected?: PendingAccountDirectoryAuth }> = {},
    ): Promise<boolean> {
        return await clearPendingAccountDirectoryAuthValue(target, options);
    },

    async readPendingExternalAuthState(): Promise<PendingExternalReadState<PendingExternalAuth>> {
        const keys = await getPendingExternalAuthKeys();
        for (const key of [keys.primary, ...keys.legacy]) {
            const scoped =
                await readStoredJson(
                    key,
                    'pending external auth',
                    isPendingExternalAuthRecord,
                );
            if (!scoped) continue;
            if (isPendingPurposeBoundExternalAuthExpired(scoped)) {
                await this.clearPendingExternalAuth(
                    hasAttemptedFirstKeyMigration(scoped)
                        ? {
                            removeFirstKeyMigrationAttempted:
                                scoped,
                        }
                        : undefined,
                );
                return {
                    value: null,
                    serverMismatch: false,
                };
            }
            const serverMismatch = !doesPendingExternalStateMatchActiveServer(scoped, { requireExplicitServerContext: true });
            return {
                value: scoped,
                serverMismatch,
            };
        }
        const globalKey = getPendingExternalAuthGlobalKey();
        const global = await readStoredJson(globalKey, 'pending external auth', isPendingExternalAuthRecord);
        if (!global) {
            return {
                value: null,
                serverMismatch: false,
            };
        }
        if (isPendingPurposeBoundExternalAuthExpired(global)) {
            await this.clearPendingExternalAuth(
                hasAttemptedFirstKeyMigration(global)
                    ? {
                        removeFirstKeyMigrationAttempted:
                            global,
                    }
                    : undefined,
            );
            return {
                value: null,
                serverMismatch: false,
            };
        }
        return {
            value: global,
            serverMismatch: !doesPendingExternalStateMatchActiveServer(global, { requireExplicitServerContext: true }),
        };
    },

    /** Read provider-return custody without retargeting it to the Home now focused. */
    async readPendingExternalAuthContinuationState(): Promise<PendingExternalReadState<PendingExternalAuth>> {
        const global = await readStoredJson(
            getPendingExternalAuthGlobalKey(),
            'pending external auth',
            isPendingExternalAuthRecord,
        );
        if (!global) return await this.readPendingExternalAuthState();
        if (isPendingPurposeBoundExternalAuthExpired(global)) {
            await this.clearPendingExternalAuth(
                hasAttemptedFirstKeyMigration(global)
                    ? { removeFirstKeyMigrationAttempted: global }
                    : undefined,
            );
            return { value: null, serverMismatch: false };
        }
        return {
            value: global,
            serverMismatch: hasExactPendingExternalServerTarget(global)
                ? false
                : !doesPendingExternalStateMatchActiveServer(
                    global,
                    { requireExplicitServerContext: true },
                ),
        };
    },

    async isPendingExternalAuthContinuationCurrent(expected: PendingExternalAuth): Promise<boolean> {
        const state = await this.readPendingExternalAuthContinuationState();
        const current = state.value;
        return !state.serverMismatch && current !== null
            && matchesPendingExternalAuthExact(current, expected);
    },

    async getPendingExternalAuth(): Promise<PendingExternalAuth | null> {
        const state = await this.readPendingExternalAuthState();
        if (!state.value || state.serverMismatch) {
            return null;
        }
        return state.value;
    },

    async readPendingExternalAuthStateForServerUrl(
        serverUrl: string,
        options: ServerCredentialReadOptions = {},
    ): Promise<PendingExternalReadState<PendingExternalAuth>> {
        const keys = await getServerScopedKeys(
            PENDING_EXTERNAL_AUTH_KEY,
            serverUrl,
            options,
        );
        if (!keys) {
            return { value: null, serverMismatch: true };
        }
        for (const key of [keys.primary, ...keys.legacy]) {
            const value = await readStoredJson(
                key,
                'pending external auth',
                isPendingExternalAuthRecord,
                options.storageReadFailure,
            );
            if (!value) continue;
            return {
                value: isPendingPurposeBoundExternalAuthExpired(
                    value,
                )
                    ? null
                    : value,
                serverMismatch: !doesPendingExternalStateMatchServer(
                    value,
                    serverUrl,
                    options.serverId ?? undefined,
                ),
            };
        }
        const global = await readStoredJson(
            getPendingExternalAuthGlobalKey(),
            'pending external auth',
            isPendingExternalAuthRecord,
            options.storageReadFailure,
        );
        if (
            !global
            || isPendingPurposeBoundExternalAuthExpired(global)
        ) {
            return { value: null, serverMismatch: false };
        }
        return {
            value: global,
            serverMismatch: !doesPendingExternalStateMatchServer(
                global,
                serverUrl,
                options.serverId ?? undefined,
            ),
        };
    },

    async readExactPendingExternalAuthFirstKeyMigrationAttempt(
        params: Readonly<{
            expected: PendingExternalAuth;
            serverUrl: string;
            serverId?: string;
        }>,
    ): Promise<PendingExternalAuth | null> {
        const state =
            await this.readPendingExternalAuthStateForServerUrl(
                params.serverUrl,
                params.serverId
                    ? { serverId: params.serverId }
                    : {},
            );
        if (
            state.serverMismatch
            || !state.value
            || !matchesAttemptedFirstKeyMigration(
                state.value,
                params.expected,
            )
        ) {
            return null;
        }
        return state.value;
    },

    async classifyPendingExternalAuthFirstKeyRejectedCredential(
        params: Readonly<{
            serverUrl: string;
            serverId?: string;
            token: string;
        }>,
    ): Promise<PendingExternalAuthFirstKeyRejectedCredentialClassification> {
        const state =
            await this.readPendingExternalAuthStateForServerUrl(
                params.serverUrl,
                params.serverId
                    ? { serverId: params.serverId }
                    : {},
            );
        const rejectedDigest =
            state.value?.accountEncryptionFirstKey
                ?.rejectedCredentialTokenDigest;
        if (
            state.serverMismatch
            || !state.value
            || state.value.accountEncryptionFirstKey
                ?.migrationSubmissionAttempted !== true
            || !rejectedDigest
        ) {
            return { kind: 'allowed' };
        }
        const candidateDigest =
            await digestAccountDirectoryCredentialToken(params.token);
        return candidateDigest === rejectedDigest
            ? {
                kind: 'rejected',
                pending: state.value,
            }
            : { kind: 'allowed' };
    },

    async markPendingExternalAuthFirstKeyRejectedCredential(
        params: Readonly<{
            expected: PendingExternalAuth;
            serverUrl: string;
            serverId?: string;
            token: string;
        }>,
    ): Promise<PendingExternalAuthFirstKeyRejectedCredentialMarkResult> {
        return await serializePendingExternalAuthMutation(
            async () => {
                const currentCredentials =
                    await this.getCredentialsForServerUrl(
                        params.serverUrl,
                        params.serverId
                            ? {
                                serverId:
                                    params.serverId,
                            }
                            : {},
                    );
                if (
                    currentCredentials?.token
                    !== params.token
                ) {
                    return {
                        kind: 'not_current',
                    };
                }

                const keys =
                    await getServerScopedKeys(
                        PENDING_EXTERNAL_AUTH_KEY,
                        params.serverUrl,
                        params.serverId
                            ? {
                                serverId:
                                    params.serverId,
                            }
                            : {},
                    );
                if (!keys) {
                    return {
                        kind: 'not_current',
                    };
                }
                let scoped:
                    | PendingExternalAuth
                    | null = null;
                const primary =
                    await readStoredJson(
                        keys.primary,
                        'pending external auth',
                        isPendingExternalAuthRecord,
                    );
                if (primary) {
                    if (
                        !matchesAttemptedFirstKeyMigration(
                            primary,
                            params.expected,
                        )
                    ) {
                        return {
                            kind: 'not_current',
                        };
                    }
                    scoped = primary;
                }
                for (const key of keys.legacy) {
                    if (scoped) break;
                    const candidate =
                        await readStoredJson(
                            key,
                            'pending external auth',
                            isPendingExternalAuthRecord,
                        );
                    if (!candidate) continue;
                    if (
                        !matchesAttemptedFirstKeyMigration(
                            candidate,
                            params.expected,
                        )
                    ) {
                        return {
                            kind: 'not_current',
                        };
                    }
                    scoped = candidate;
                }
                const globalKey =
                    getPendingExternalAuthGlobalKey();
                const global =
                    await readStoredJson(
                        globalKey,
                        'pending external auth',
                        isPendingExternalAuthRecord,
                    );
                const exactGlobal =
                    global
                    && doesPendingExternalStateMatchServer(
                        global,
                        params.serverUrl,
                        params.serverId,
                    )
                    && matchesAttemptedFirstKeyMigration(
                        global,
                        params.expected,
                    )
                        ? global
                        : null;
                if (
                    !scoped
                    && global
                    && !exactGlobal
                ) {
                    return {
                        kind: 'not_current',
                    };
                }
                const exact = scoped ?? exactGlobal;
                if (!exact) {
                    return {
                        kind: 'not_current',
                    };
                }

                const rejectedCredentialTokenDigest =
                    await digestAccountDirectoryCredentialToken(
                        params.token,
                    );
                const confirmedCredentials =
                    await this.getCredentialsForServerUrl(
                        params.serverUrl,
                        params.serverId
                            ? {
                                serverId:
                                    params.serverId,
                            }
                            : {},
                    );
                if (
                    confirmedCredentials?.token
                    !== params.token
                ) {
                    return {
                        kind: 'not_current',
                    };
                }
                const updated: PendingExternalAuth = {
                    ...exact,
                    accountEncryptionFirstKey: {
                        ...exact.accountEncryptionFirstKey!,
                        rejectedCredentialTokenDigest,
                    },
                };

                if (scoped) {
                    const written =
                        await writeStoredJson(
                            keys.primary,
                            'pending external auth',
                            updated,
                        );
                    if (!written) {
                        return {
                            kind: 'write_failed',
                        };
                    }
                    if (exactGlobal) {
                        await writeStoredJson(
                            globalKey,
                            'pending external auth',
                            updated,
                        ).catch(() => false);
                    }
                } else {
                    const written =
                        await writeStoredJson(
                            globalKey,
                            'pending external auth',
                            updated,
                        );
                    if (!written) {
                        return {
                            kind: 'write_failed',
                        };
                    }
                }
                return {
                    kind: 'recorded',
                    pending: updated,
                };
            },
        );
    },

    async setPendingExternalAuth(
        value: PendingExternalAuth,
        target?: Readonly<{ serverUrl: string; serverId?: string }>,
    ): Promise<boolean> {
        if (
            'accountPasswordEnrollment'
            in (value as PendingExternalAuth & Record<string, unknown>)
        ) return false;
        if (
            (value.provider === 'mtls' || value.accountContinuation !== undefined
                || value.teamContinuation !== undefined || value.postAuthInvitation !== undefined)
            && !isPendingExternalAuthRecord(value)
        ) return false;
        return await serializePendingExternalAuthMutation(
            async () => {
                const keys = target
                    ? await getServerScopedKeys(
                        PENDING_EXTERNAL_AUTH_KEY,
                        target.serverUrl,
                        target.serverId ? { serverId: target.serverId } : {},
                    )
                    : await getPendingExternalAuthKeys();
                if (!keys) return false;
                const key = keys.primary;
                const storedValue = storedFormOfPendingExternalAuth(value);
                const globalKey =
                    getPendingExternalAuthGlobalKey();
                const [existingScoped, existingGlobal] =
                    await Promise.all([
                        readStoredJson(
                            key,
                            'pending external auth',
                            isPendingExternalAuthRecord,
                        ),
                        readStoredJson(
                            globalKey,
                            'pending external auth',
                            isPendingExternalAuthRecord,
                        ),
                    ]);
                if (
                    existingScoped
                    && hasAttemptedFirstKeyMigration(
                        existingScoped,
                    )
                    && !matchesAttemptedFirstKeyMigration(
                        existingScoped,
                        storedValue,
                    )
                ) {
                    return false;
                }
                if (
                    !existingScoped
                    && existingGlobal
                    && hasAttemptedFirstKeyMigration(
                        existingGlobal,
                    )
                    && doesPendingExternalStateMatchActiveServer(
                        existingGlobal,
                        { requireExplicitServerContext: true },
                    )
                    && !matchesAttemptedFirstKeyMigration(
                        existingGlobal,
                        storedValue,
                    )
                ) {
                    return false;
                }
                const ok =
                    await writeStoredJson(
                        key,
                        'pending external auth',
                        storedValue,
                    );
                if (ok) {
                    let canReplaceGlobal = true;
                    if (
                        existingGlobal
                        && hasAttemptedFirstKeyMigration(
                            existingGlobal,
                        )
                        && !matchesAttemptedFirstKeyMigration(
                            existingGlobal,
                            storedValue,
                        )
                    ) {
                        const originalKeys =
                            await getServerScopedKeys(
                                PENDING_EXTERNAL_AUTH_KEY,
                                existingGlobal.serverUrl,
                                {
                                    serverId:
                                    existingGlobal.serverId,
                                },
                            );
                        canReplaceGlobal = false;
                        if (!originalKeys) {
                            return ok;
                        }
                        for (
                            const originalKey of [
                                originalKeys.primary,
                                ...originalKeys.legacy,
                            ]
                        ) {
                            const original =
                                await readStoredJson(
                                    originalKey,
                                    'pending external auth',
                                    isPendingExternalAuthRecord,
                                );
                            if (
                                original
                                && matchesAttemptedFirstKeyMigration(
                                    original,
                                    existingGlobal,
                                )
                            ) {
                                canReplaceGlobal = true;
                                break;
                            }
                        }
                    }
                    if (canReplaceGlobal) {
                        await writeStoredJson(
                            globalKey,
                            'pending external auth',
                            storedValue,
                        ).catch(() => false);
                    }
                }
                return ok;
            },
        );
    },

    async recordTeamInvitationPostAuthContinuation(
        expected: PendingExternalAuth,
        continuation: TeamInvitationPostAuthContinuationV1,
        target: Readonly<{ serverUrl: string; serverId?: string }>,
    ): Promise<PendingExternalAuth | null> {
        return await serializePendingExternalAuthMutation(async () => {
            const keys = await getServerScopedKeys(
                PENDING_EXTERNAL_AUTH_KEY,
                target.serverUrl,
                target.serverId ? { serverId: target.serverId } : {},
            );
            if (!keys) return null;
            const globalKey = getPendingExternalAuthGlobalKey();
            const [scoped, global] = await Promise.all([
                readStoredJson(keys.primary, 'pending external auth', isPendingExternalAuthRecord),
                readStoredJson(globalKey, 'pending external auth', isPendingExternalAuthRecord),
            ]);
            if (!scoped || !global
                || !matchesPendingExternalAuthExact(scoped, expected)
                || !matchesPendingExternalAuthExact(global, expected)) return null;
            const updated = { ...expected, postAuthInvitation: continuation };
            if (!await writeStoredJson(keys.primary, 'pending external auth', updated)) return null;
            if (!await writeStoredJson(globalKey, 'pending external auth', updated)) {
                await writeStoredJson(keys.primary, 'pending external auth', expected).catch(() => false);
                return null;
            }
            return updated;
        });
    },

    async clearPendingExternalAuth(
        options: PendingExternalAuthClearOptions = {},
    ): Promise<boolean> {
        return await serializePendingExternalAuthMutation(
            async () => {
                const globalKey =
                    getPendingExternalAuthGlobalKey();
                const scopedKeys = await (
                    options.serverUrl
                        ? getServerScopedKeys(
                                PENDING_EXTERNAL_AUTH_KEY,
                                options.serverUrl!,
                                options.serverId
                                    ? {
                                        serverId:
                                            options.serverId,
                                    }
                                    : {},
                            ).then((keys) => keys ? [keys.primary, ...keys.legacy] : [])
                        : resolvePendingExternalScopedKeysForClear(
                            PENDING_EXTERNAL_AUTH_KEY,
                            globalKey,
                            isPendingExternalAuthRecord,
                        )
                );
                const expected =
                    options.removeFirstKeyMigrationAttempted;
                // Callers may hold the value they started with; both sides are compared as this store writes them.
                const exact = options.removeExact && storedFormOfPendingExternalAuth(options.removeExact);
                if (expected || exact) {
                    const keys = [...scopedKeys, globalKey];
                    const observed = await Promise.all(
                        keys.map(async (key) => ({
                            key,
                            value: await readStoredJson(
                                key,
                                'pending external auth',
                                isPendingExternalAuthRecord,
                            ),
                        })),
                    );
                    const matching = observed.filter(
                        (entry) =>
                            entry.value !== null
                            && (expected
                                ? matchesAttemptedFirstKeyMigration(entry.value, expected)
                                : matchesPendingExternalAuthExact(storedFormOfPendingExternalAuth(entry.value), exact!)),
                    );
                    if (matching.length === 0) {
                        return false;
                    }
                    const removedKeys: string[] = [];
                    for (const entry of matching) {
                        if (
                            !await removeStoredValue(
                                entry.key,
                                'pending external auth',
                            )
                        ) {
                            for (const removedKey of removedKeys) {
                                await writeStoredJson(
                                    removedKey,
                                    'pending external auth',
                                    expected ?? exact!,
                                ).catch(() => false);
                            }
                            return false;
                        }
                        removedKeys.push(entry.key);
                    }
                    return true;
                }
                const removeIfAuthorized = async (
                    key: string,
                ): Promise<boolean> => {
                    const value = await readStoredJson(
                        key,
                        'pending external auth',
                        isPendingExternalAuthRecord,
                    );
                    if (
                        value
                        && hasAttemptedFirstKeyMigration(
                            value,
                        )
                    ) {
                        return false;
                    }
                    return await removeStoredValue(
                        key,
                        'pending external auth',
                    );
                };
                let ok = false;
                for (const key of scopedKeys) {
                    const removed =
                        await removeIfAuthorized(key);
                    ok = removed || ok;
                }
                const globalRemoved =
                    await removeIfAuthorized(globalKey)
                        .catch(() => false);
                ok = globalRemoved || ok;
                return ok;
            },
        );
    },

    /**
     * The pending connect continuation. A record carrying its exact Home
     * (`serverId` + `serverUrl`) belongs to the Home whose credential started it
     * and is returned whichever Home is focused now; the return consumer then
     * finalizes against that exact Home (teams-lane-03/02 TA-R14/TA-R16). Only a
     * record without an exact target falls back to active-server matching.
     */
    async getPendingExternalConnect(): Promise<PendingExternalConnect | null> {
        const key = await getPendingExternalConnectKey();
        const scoped = await readStoredJson(key, 'pending external connect', isPendingExternalConnectRecord);
        if (scoped) {
            return hasExactPendingExternalServerTarget(scoped)
                || doesPendingExternalStateMatchActiveServer(scoped, { requireExplicitServerContext: false })
                ? scoped
                : null;
        }
        const globalKey = getPendingExternalConnectGlobalKey();
        const global = await readStoredJson(globalKey, 'pending external connect', isPendingExternalConnectRecord);
        if (!global) return null;
        return hasExactPendingExternalServerTarget(global)
            || doesPendingExternalStateMatchActiveServer(global, { requireExplicitServerContext: true })
            ? global
            : null;
    },

    async setPendingExternalConnect(value: PendingExternalConnect): Promise<boolean> {
        // An explicitly targeted continuation is stored under that exact Home's
        // scope, never under whichever Home happens to be focused.
        const explicitTarget = hasExactPendingExternalServerTarget(value)
            ? await getServerScopedKeys(PENDING_EXTERNAL_CONNECT_KEY, value.serverUrl, { serverId: value.serverId })
            : null;
        const key = explicitTarget?.primary ?? await getPendingExternalConnectKey();
        const storedValue = enrichPendingExternalServerContext(value, { populateMissingServerUrl: true });
        const ok = await writeStoredJson(key, 'pending external connect', storedValue);
        if (ok) {
            const globalKey = getPendingExternalConnectGlobalKey();
            await writeStoredJson(globalKey, 'pending external connect', storedValue).catch(() => false);
        }
        return ok;
    },

    async clearPendingExternalConnect(): Promise<boolean> {
        const globalKey = getPendingExternalConnectGlobalKey();
        const scopedKeys = await resolvePendingExternalScopedKeysForClear(
            PENDING_EXTERNAL_CONNECT_KEY,
            globalKey,
            isPendingExternalConnectRecord,
        );
        let ok = false;
        for (const key of scopedKeys) {
            const removed = await removeStoredValue(key, 'pending external connect');
            ok = removed || ok;
        }
        await removeStoredValue(globalKey, 'pending external connect').catch(() => false);
        return ok;
    },
};
