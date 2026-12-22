import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    getHomeCredentialsUnderMutationAuthority,
    parseAuthCredentials,
    setHomeCredentialsWithRollbackUnderMutationAuthority,
    TokenStorage,
} from '@/auth/storage/tokenStorage';
import { isTerminalConnectWebPathname, parseTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';
import { TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY } from '@/utils/path/terminalConnectWebBootstrap';
import {
    bootstrapActiveServerFromWebLocation,
    readWebDestinationServerIdFromLocation,
    readWebServerUrlOverrideFromLocation,
} from '@/sync/domains/server/url/bootstrapActiveServerFromWebLocation';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { areServerProfileIdentifiersEquivalent, getServerProfileById, resolveUniqueServerProfileByUrl } from '@/sync/domains/server/serverProfiles';
import {
    getActiveServerSnapshot,
    setActiveServer,
} from '@/sync/domains/server/serverRuntime';
import { activateStackRuntimeServer, readStackRuntimeServerUrl } from '@/sync/domains/server/stackRuntimeServer';
import { invokeDesktopHost, isDesktopHost } from '@/utils/platform/desktopHost';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { initializeMobileOrganizationPolicy, readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { parseToken } from '@/utils/auth/parseToken';
import { withHomeMutationAuthority } from '@/sync/domains/server/homeMutationLock';
import type { ReceivePreparedBootCredential } from './runAppBootSequence';
import {
    admitHomeCredential,
    captureHomeCredentialReadSuccessor,
    captureHomeCredentialRecovery,
    readHomeCredentialObservation,
} from '@/sync/runtime/orchestration/homeAccountChange';

function resolveBootServerUrlFromTerminalConnectHash(): string | null {
    if (typeof window === 'undefined') return null;
    if (typeof window.location?.href !== 'string') return null;

    const direct = parseTerminalConnectUrl(window.location.href);
    if (direct?.serverUrl) return direct.serverUrl;

    try {
        const locationUrl = new URL(window.location.href);
        if (!isTerminalConnectWebPathname(locationUrl.pathname)) {
            globalThis.sessionStorage?.removeItem?.(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY);
            return null;
        }

        const storedHash = globalThis.sessionStorage?.getItem?.(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY);
        if (!storedHash) return null;
        const suffix = storedHash.startsWith('#') ? storedHash : `#${storedHash}`;
        return parseTerminalConnectUrl(`${window.location.href}${suffix}`)?.serverUrl ?? null;
    } catch {
        return null;
    }
}

/**
 * The only decoder for the CLI's `servers/<id>/access.key` JSON, which both desktop hosts pass
 * through unread. Keys the CLI marked historical are not active E2EE material on this device, so
 * they, like a missing or invalid file, settle to ordinary sign-in.
 */
function parseDesktopBootCredentials(value: unknown): AuthCredentials | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const { secret, encryption, ...record } = value as Record<string, unknown>;
    if (record.custody === 'historical') return null;
    // Released CLIs write `null` for absent material (0.2 token-only: `encryption: null`).
    return parseAuthCredentials({
        ...record,
        ...(secret !== null && secret !== undefined ? { secret } : {}),
        ...(encryption !== null && encryption !== undefined ? { encryption } : {}),
    });
}

function canUseStackDesktopBootCredentials(bootServerUrl?: string | null): boolean {
    if (!isDesktopHost()) return false;
    const stackRuntimeServerUrl = readStackRuntimeServerUrl();
    if (!stackRuntimeServerUrl) return false;
    if (!bootServerUrl) return true;

    const runtimeServerComparableKey = createServerUrlComparableKey(stackRuntimeServerUrl);
    const bootServerComparableKey = createServerUrlComparableKey(bootServerUrl);
    if (!runtimeServerComparableKey || !bootServerComparableKey) {
        return false;
    }

    return runtimeServerComparableKey === bootServerComparableKey;
}

async function resolveStackDesktopBootCredentials(bootServerUrl?: string | null): Promise<AuthCredentials | null> {
    if (!canUseStackDesktopBootCredentials(bootServerUrl)) return null;

    try {
        const credentials = await invokeDesktopHost<unknown>('desktop_read_stack_boot_credentials');
        return parseDesktopBootCredentials(credentials);
    } catch {
        return null;
    }
}

type BootHome = Readonly<{
    serverUrl: string;
    serverId?: string;
    accountId?: string;
    receivePrepared?: ReceivePreparedBootCredential;
}>;

function isSelectedBootHome(target: BootHome): boolean {
    const active = getActiveServerSnapshot();
    return (!target.serverId || areServerProfileIdentifiersEquivalent(target.serverId, active.serverId))
        && createServerUrlComparableKey(target.serverUrl) === createServerUrlComparableKey(active.serverUrl);
}

function bindBootCredential(target: BootHome, credentials: AuthCredentials): () => AuthCredentials | null {
    if (target.serverId) admitHomeCredential(target.serverId, credentials);
    const readCurrent = target.serverId
        ? captureHomeCredentialRecovery(target.serverId, credentials, true).readCurrentCredentials
        : undefined;
    const readPrepared = () => {
        if (!isSelectedBootHome(target)) return null;
        return readCurrent ? readCurrent() : credentials;
    };
    target.receivePrepared?.(readPrepared);
    return readPrepared;
}

async function readBootHomeCredentials(target: BootHome, allowDesktopImport: boolean): Promise<AuthCredentials | null> {
    if (!target.serverUrl || !isSelectedBootHome(target)) return null;
    const readSuccessor = target.serverId ? captureHomeCredentialReadSuccessor(target.serverId) : () => undefined;
    const stored = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, {
        serverId: target.serverId,
        // Missing and unreadable are distinct when a missing value would import another credential.
        ...(allowDesktopImport ? { requireConfirmedAbsence: true } : {}),
    }).catch(() => undefined);
    const readCandidate = (): AuthCredentials | null | undefined => {
        if (!isSelectedBootHome(target)) return undefined;
        const successor = readSuccessor();
        if (!successor) return stored;
        return successor.accountLeft ? undefined : successor.credentials;
    };
    let candidate = readCandidate();
    while (candidate) {
        if (target.accountId) {
            try {
                if (parseToken(candidate.token) !== target.accountId) return null;
            } catch {
                return null;
            }
        }
        const { kind } = await TokenStorage.classifyPendingExternalAuthFirstKeyRejectedCredential({
            serverUrl: target.serverUrl, serverId: target.serverId, token: candidate.token,
        });
        const current = readCandidate();
        if (current?.token === candidate.token) {
            if (kind === 'rejected') return null;
            bindBootCredential(target, current);
            return current;
        }
        candidate = current;
    }
    if (candidate !== null || !allowDesktopImport
        || target.serverId && readHomeCredentialObservation(target.serverId) === null) return null;
    return await resolveAndPersistStackDesktopBootCredentials(target, readSuccessor);
}

async function readRetainedBootCredentials(receivePrepared?: ReceivePreparedBootCredential): Promise<AuthCredentials | null> {
    return await readBootHomeCredentials({ ...getActiveServerSnapshot(), receivePrepared }, false);
}

async function canAdoptBootServerCredentials(serverUrl: string, serverId?: string): Promise<boolean> {
    const currentGuard =
        await guardAccountEncryptionFirstKeyCredentialMutation();
    if (currentGuard.kind !== 'allowed') return false;

    const targetGuard =
        await guardAccountEncryptionFirstKeyCredentialMutation({
            serverUrl,
            ...(serverId ? { serverId } : {}),
        });
    return targetGuard.kind === 'allowed';
}

async function resolveAndPersistStackDesktopBootCredentials(
    target: BootHome,
    readSuccessor: ReturnType<typeof captureHomeCredentialReadSuccessor>,
): Promise<AuthCredentials | null> {
    const readRetained = () => readSuccessor()?.credentials === null
        ? Promise.resolve(null)
        : readBootHomeCredentials(target, false);
    const credentials = await resolveStackDesktopBootCredentials(target.serverUrl);
    if (!isSelectedBootHome(target)) return null;
    // The IPC result says only whether access.key was usable. Another window
    // can commit to the vault before its credential notice reaches this realm.
    if (!credentials) return await readRetained();
    if (readSuccessor()) return await readRetained();

    const guard = await guardAccountEncryptionFirstKeyCredentialMutation(target);
    if (!isSelectedBootHome(target)) return null;
    if (guard.kind !== 'allowed' || readSuccessor()) return await readRetained();

    const { kind } = await TokenStorage.classifyPendingExternalAuthFirstKeyRejectedCredential({
        serverUrl: target.serverUrl, serverId: target.serverId, token: credentials.token,
    });
    if (kind === 'rejected') return await readRetained();
    const stored = await withHomeMutationAuthority(undefined, async authority => {
        if (!isSelectedBootHome(target) || readSuccessor()) return false;
        // The native key file was read outside the lock. A sign-in committed
        // by a sibling during that IPC already owns this Home's vault.
        const existing = await getHomeCredentialsUnderMutationAuthority(authority, target.serverUrl, {
            serverId: target.serverId, requireConfirmedAbsence: true,
        });
        if (existing || !isSelectedBootHome(target) || readSuccessor()) return false;
        const write = await setHomeCredentialsWithRollbackUnderMutationAuthority(authority, target.serverUrl, {
            serverId: target.serverId,
        }, credentials, 'after_profile_commit');
        if (!write) return false;
        if (!isSelectedBootHome(target)) {
            await write.rollback();
            return false;
        }
        await write.complete?.(target.serverUrl);
        return true;
    }).catch(() => false);
    if (!isSelectedBootHome(target)) return null;
    const current = readSuccessor();
    if (stored && current?.credentials?.token === credentials.token) {
        return bindBootCredential(target, current.credentials)();
    }
    return await readRetained();
}

export async function resolveBootCredentials(platformOs: string, target?: Readonly<{
    serverId: string;
    accountId: string;
}>, receivePrepared?: ReceivePreparedBootCredential): Promise<AuthCredentials | null> {
    const managedPolicy = initializeMobileOrganizationPolicy();
    if (managedPolicy) {
        // Resolve the managed Home before selecting credentials or starting discovery.
        await managedPolicy;
        if (readOrganizationPolicy().status === 'invalid') return null;
    }
    if (platformOs !== 'web' && !target) {
        const scope = await TokenStorage.readActiveNativeConfirmedAccountErasure();
        if (scope) {
            const { finishNativeConfirmedAccountErasure } = await import('@/auth/flows/finishNativeConfirmedAccountErasure');
            await finishNativeConfirmedAccountErasure(scope, getActiveServerSnapshot().serverUrl);
        }
    }
    const routineSelectionScope = target ? 'tab' : resolveRoutineServerSelectionScope(platformOs, isDesktopHost());
    const webServerOverride = platformOs === 'web' && !target
        ? readWebServerUrlOverrideFromLocation()
        : null;
    const stackRuntimeServerUrl = platformOs === 'web' ? readStackRuntimeServerUrl() : null;

    const explicitBootServerUrl = webServerOverride?.serverUrl
        ?? (platformOs === 'web' && !target ? resolveBootServerUrlFromTerminalConnectHash() : null);
    const destinationServerId = target?.serverId ?? (platformOs === 'web' && !explicitBootServerUrl
        ? readWebDestinationServerIdFromLocation()
        : null);
    const destinationServer = destinationServerId ? getServerProfileById(destinationServerId) : null;
    // An explicit destination cannot borrow an unrelated Home's credential or create a profile.
    if (destinationServerId && !destinationServer) return null;
    const bootServerUrl = explicitBootServerUrl
        ?? destinationServer?.canonicalServerUrl
        ?? destinationServer?.serverUrl;

    if (bootServerUrl) {
        const savedBootServer = destinationServer ?? resolveUniqueServerProfileByUrl(bootServerUrl);
        if (!savedBootServer) {
            // The URL remains intact for the mounted Home connect flow. Boot has no
            // modal owner with which to confirm and prove a new address before saving.
            return webServerOverride || destinationServerId ? null : await readRetainedBootCredentials(receivePrepared);
        }
        // A remembered address selects a Home; it is not a credential scope.
        // Keep TokenStorage's identity/URL guard pinned to the saved authority.
        const credentialServerUrl = savedBootServer.canonicalServerUrl ?? savedBootServer.serverUrl;
        if (!await canAdoptBootServerCredentials(credentialServerUrl, savedBootServer.id)) {
            return webServerOverride || destinationServerId ? null : await readRetainedBootCredentials(receivePrepared);
        }
        if (webServerOverride) {
            await bootstrapActiveServerFromWebLocation({
                scope: routineSelectionScope,
            });
        }
        await setActiveServer({ serverId: savedBootServer.id, scope: routineSelectionScope });
        // A secondary restores only its saved Account. Native context cannot import a new bearer.
        return await readBootHomeCredentials({
            serverUrl: credentialServerUrl,
            serverId: savedBootServer.id,
            accountId: target?.accountId,
            receivePrepared,
        }, !target && canUseStackDesktopBootCredentials(credentialServerUrl));
    }

    if (stackRuntimeServerUrl) {
        if (
            !await canAdoptBootServerCredentials(
                stackRuntimeServerUrl,
            )
        ) {
            return await readRetainedBootCredentials(receivePrepared);
        }
        const stackRuntimeServerProfile = await activateStackRuntimeServer({
            scope: routineSelectionScope,
        });
        return await readBootHomeCredentials({
            serverUrl: stackRuntimeServerUrl,
            serverId: stackRuntimeServerProfile?.id,
            receivePrepared,
        }, canUseStackDesktopBootCredentials(stackRuntimeServerUrl));
    }

    const active = getActiveServerSnapshot();
    return await readBootHomeCredentials({ ...active, receivePrepared }, canUseStackDesktopBootCredentials(active.serverUrl));
}
