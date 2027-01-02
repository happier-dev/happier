import { isPublicRouteForUnauthenticated, isWelcomeRoute } from '@/auth/routing/authRouting';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    getHomeCredentialsUnderMutationAuthority,
    parseAuthCredentials,
    setHomeCredentialsWithRollbackUnderMutationAuthority,
    TokenStorage,
} from '@/auth/storage/tokenStorage';
import {
    bootstrapActiveServerFromWebLocation,
    readWebDestinationServerIdFromLocation,
    readWebServerUrlOverrideFromLocation,
} from '@/sync/domains/server/url/bootstrapActiveServerFromWebLocation';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { areServerProfileIdentifiersEquivalent, captureAcceptedHomeDescriptorSuccessor, getServerProfileById, getTabActiveServerId, listServerProfiles, resolveSavedServerProfileByUrl, resolveUniqueServerProfileByUrl } from '@/sync/domains/server/serverProfiles';
import {
    getActiveServerSnapshot,
    isActiveServerSelectionExplicit,
    setActiveServer,
} from '@/sync/domains/server/serverRuntime';
import { activateStackRuntimeServer, readStackRuntimeServerUrl } from '@/sync/domains/server/stackRuntimeServer';
import { invokeDesktopHost, isDesktopHost } from '@/utils/platform/desktopHost';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { getOrganizationPolicyFieldLock, initializeMobileOrganizationPolicy, readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { parseToken } from '@/utils/auth/parseToken';
import { withHomeMutationAuthority } from '@/sync/domains/server/homeMutationLock';
import type { ReceivePreparedBootCredential } from './runAppBootSequence';
import {
    admitHomeCredential,
    captureHomeCredentialReadSuccessor,
    captureHomeCredentialRecovery,
    readHomeCredentialObservation,
} from '@/sync/runtime/orchestration/homeAccountChange';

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

function isSelectedBootHome(target: BootHome, active = getActiveServerSnapshot()): boolean {
    return (!target.serverId || areServerProfileIdentifiersEquivalent(target.serverId, active.serverId))
        && createServerUrlComparableKey(target.serverUrl) === createServerUrlComparableKey(active.serverUrl);
}

function bindBootCredential(target: BootHome, credentials: AuthCredentials): () => AuthCredentials | null {
    const selected = getActiveServerSnapshot();
    const followsDescriptor = isSelectedBootHome(target, selected)
        ? captureAcceptedHomeDescriptorSuccessor(selected)
        : undefined;
    if (target.serverId) admitHomeCredential(target.serverId, credentials);
    const readCurrent = target.serverId
        ? captureHomeCredentialRecovery(target.serverId, credentials, true).readCurrentCredentials
        : undefined;
    const readPrepared = () => {
        const active = getActiveServerSnapshot();
        if (!isSelectedBootHome(target, active) && !followsDescriptor?.(active)) return null;
        return readCurrent ? readCurrent() : credentials;
    };
    target.receivePrepared?.(readPrepared);
    return readPrepared;
}

async function readBootHomeCredentials(target: BootHome, allowDesktopImport: boolean, selection?: Readonly<{
    isPending: () => boolean;
    select?: () => Promise<void>;
}>): Promise<AuthCredentials | null> {
    const isCurrent = () => selection ? selection.isPending() : isSelectedBootHome(target);
    if (!target.serverUrl || !isCurrent()) return null;
    const readSuccessor = target.serverId ? captureHomeCredentialReadSuccessor(target.serverId) : () => undefined;
    const stored = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, {
        serverId: target.serverId,
        // Missing and unreadable are distinct when a missing value would import another credential.
        ...(allowDesktopImport ? { requireConfirmedAbsence: true } : {}),
    }).catch(() => undefined);
    const readCandidate = (): AuthCredentials | null | undefined => {
        const successor = readSuccessor();
        if (!successor) return stored;
        return successor.accountLeft ? undefined : successor.credentials;
    };
    let candidate = isCurrent() ? readCandidate() : undefined;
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
        const current = isCurrent() ? readCandidate() : undefined;
        if (current?.token === candidate.token) {
            if (kind === 'rejected') return null;
            // Probing an unselected Home must not admit its credential.
            if (selection && !selection.select) return current;
            if (selection?.select) {
                await selection.select();
                if (!isSelectedBootHome(target)) return null;
                if (readCandidate() !== current) return await readBootHomeCredentials(target, false);
            }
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

/** An exact web destination chooses the boot Home only when it can supply the boot Account. */
async function readAddressedWebBootCredentials(
    target: BootHome & { serverId: string },
    scope: 'device' | 'tab',
    preferForegroundHome: boolean,
): Promise<AuthCredentials | null> {
    const active = getActiveServerSnapshot();
    const isPending = () => getActiveServerSnapshot().generation === active.generation;
    const targetIsForeground = isSelectedBootHome(target, active);
    if (targetIsForeground || preferForegroundHome) {
        const retained = targetIsForeground
            ? await readBootHomeCredentials(target, false)
            : await readRetainedBootCredentials(target.receivePrepared);
        if (retained) return retained;
        if (!isPending()) return null;
    }
    if (!targetIsForeground) {
        const addressed = await readBootHomeCredentials(target, false, {
            isPending,
            select: () => setActiveServer({ serverId: target.serverId, scope }),
        });
        if (addressed) return addressed;
        if (!isPending()) return null;
        if (!preferForegroundHome) {
            const retained = await readRetainedBootCredentials(target.receivePrepared);
            if (retained) return retained;
        }
    }

    const fallbackProfiles = listServerProfiles().filter(profile =>
        !areServerProfileIdentifiersEquivalent(profile.id, target.serverId)
        && !areServerProfileIdentifiersEquivalent(profile.id, active.serverId),
    );
    if (fallbackProfiles.length > 0 && isPending() && await canAdoptBootCredentialsFromCurrentCustody()) {
        for (const profile of fallbackProfiles) {
            if (!isPending()) return null;
            const serverUrl = profile.canonicalServerUrl ?? profile.serverUrl;
            if (!await canAdoptBootTargetCredentials(serverUrl, profile.id)) continue;
            const credentials = await readBootHomeCredentials({ serverUrl, serverId: profile.id, receivePrepared: target.receivePrepared }, false, {
                isPending,
                select: () => setActiveServer({ serverId: profile.id, scope }),
            });
            if (credentials) return credentials;
        }
    }
    // Welcome and the protected-route continuation belong to the addressed Home.
    if (isPending()) await setActiveServer({ serverId: target.serverId, scope });
    return null;
}

async function canAdoptBootCredentialsFromCurrentCustody(): Promise<boolean> {
    const currentGuard =
        await guardAccountEncryptionFirstKeyCredentialMutation();
    return currentGuard.kind === 'allowed';
}

async function canAdoptBootTargetCredentials(serverUrl: string, serverId?: string): Promise<boolean> {
    const targetGuard =
        await guardAccountEncryptionFirstKeyCredentialMutation({
            serverUrl,
            ...(serverId ? { serverId } : {}),
        });
    return targetGuard.kind === 'allowed';
}

async function canAdoptBootServerCredentials(serverUrl: string, serverId?: string): Promise<boolean> {
    if (!await canAdoptBootCredentialsFromCurrentCustody()) return false;
    return await canAdoptBootTargetCredentials(serverUrl, serverId);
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
    const desktopHost = isDesktopHost();
    const routineSelectionScope = target ? 'tab' : resolveRoutineServerSelectionScope(platformOs, desktopHost);
    const webServerOverride = platformOs === 'web' && !target
        ? readWebServerUrlOverrideFromLocation()
        : null;
    const stackRuntimeServerUrl = platformOs === 'web' ? readStackRuntimeServerUrl() : null;

    // A computer's link chooses no Home here: its mounted page asks first, and moves only when the person answers.
    const destinationServerId = target?.serverId ?? (platformOs === 'web' && !webServerOverride
        ? readWebDestinationServerIdFromLocation()
        : null);
    const destinationServer = destinationServerId ? getServerProfileById(destinationServerId) : null;
    // An explicit destination cannot borrow an unrelated Home's credential or create a profile.
    if (destinationServerId && !destinationServer) return null;
    const bootServerUrl = webServerOverride?.serverUrl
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
        if (destinationServer && !target && !webServerOverride && !canUseStackDesktopBootCredentials(credentialServerUrl)) {
            const navigation = desktopHost ? undefined : globalThis.window?.performance
                ?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
            const preferForegroundHome = navigation?.type === 'reload' || navigation?.type === 'back_forward';
            return await readAddressedWebBootCredentials({
                serverUrl: credentialServerUrl,
                serverId: savedBootServer.id,
                receivePrepared,
            }, routineSelectionScope, preferForegroundHome);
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
        const saved = resolveSavedServerProfileByUrl(stackRuntimeServerUrl);
        if (saved.kind === 'ambiguous') return await readRetainedBootCredentials(receivePrepared);
        const savedProfile = saved.kind === 'resolved' ? saved.profile : null;
        if (!await canAdoptBootServerCredentials(
            savedProfile?.canonicalServerUrl ?? savedProfile?.serverUrl ?? stackRuntimeServerUrl,
            savedProfile?.id,
        )) {
            return await readRetainedBootCredentials(receivePrepared);
        }
        const profile = savedProfile ?? await activateStackRuntimeServer({ scope: routineSelectionScope });
        if (!profile) return null;
        if (savedProfile) await setActiveServer({ serverId: savedProfile.id, scope: routineSelectionScope });
        const credentialServerUrl = profile.canonicalServerUrl ?? profile.serverUrl;
        return await readBootHomeCredentials({
            serverUrl: credentialServerUrl,
            serverId: profile.id,
            receivePrepared,
        }, canUseStackDesktopBootCredentials(credentialServerUrl));
    }

    const active = getActiveServerSnapshot();
    const credentials = await readBootHomeCredentials({ ...active, receivePrepared }, canUseStackDesktopBootCredentials(active.serverUrl));
    if (credentials || platformOs !== 'web' || routineSelectionScope !== 'tab' || active.isSelectionExplicit) {
        return credentials;
    }

    const segments = globalThis.window?.location?.pathname?.split('/').filter(Boolean) ?? [];
    if (!isWelcomeRoute(segments) && isPublicRouteForUnauthenticated(segments)) return null;

    const isPending = () => getActiveServerSnapshot().generation === active.generation
        && !getTabActiveServerId()
        && !isActiveServerSelectionExplicit()
        && !getOrganizationPolicyFieldLock('home');
    if (!isPending()) return null;

    const candidateProfiles = listServerProfiles().filter(profile =>
        !areServerProfileIdentifiersEquivalent(profile.id, active.serverId),
    );
    if (candidateProfiles.length === 0) return null;
    if (!await canAdoptBootCredentialsFromCurrentCustody()) return null;

    let candidate: (BootHome & { serverId: string }) | undefined;
    for (const profile of candidateProfiles) {
        if (!isPending()) return null;
        const serverUrl = profile.canonicalServerUrl ?? profile.serverUrl;
        if (!await canAdoptBootTargetCredentials(serverUrl, profile.id)) continue;
        const home = { serverUrl, serverId: profile.id };
        if (!await readBootHomeCredentials(home, false, { isPending })) continue;
        if (candidate) return null;
        candidate = home;
    }
    if (!candidate || !isPending()) return null;

    const { serverId } = candidate;
    return await readBootHomeCredentials({ ...candidate, receivePrepared }, false, {
        isPending,
        select: () => setActiveServer({ serverId, scope: routineSelectionScope }),
    });
}
