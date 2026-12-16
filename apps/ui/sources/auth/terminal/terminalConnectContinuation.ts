import { Platform } from 'react-native';
import { focusTerminalConnectHome } from './focusTerminalConnectHome';
import { clearPendingTerminalConnect, getPendingTerminalConnect, setPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { isTerminalPairingExpired } from '@/sync/domains/pending/pendingTerminalConnect.shared';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerUrl, resolveUniqueServerProfileByUrl } from '@/sync/domains/server/serverProfiles';
import { resolveSavedHomeForTerminalLink } from './resolveTerminalApprovalTarget';
import { normalizeServerUrl, setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { shouldSwitchToServerUrl } from '@/sync/domains/server/url/serverUrlOverridePolicy';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { connectHomeAtAddress, type ConnectHomeAtAddressResult } from '@/sync/ops/home/connectHomeAtAddress';
import { confirmCanonicalHomeUrl, confirmInsecureHomeHttp, homeConnectFailureMessage } from '@/components/homes/add/homeConnectPresentation';
import { Modal } from '@/modal';
import { t } from '@/text';
import { resolveTerminalConnectPreAuthTarget, type ParsedTerminalConnectUrl, type TerminalConnectPreAuthTargetDecision } from '@/utils/path/terminalConnectUrl';
import { promptLegacyPairingUpdateRequired } from '@/auth/pairing/legacyPairingUpdateRequired';

export type TerminalConnectHomeFailure = Exclude<ConnectHomeAtAddressResult, { kind: 'connected' | 'declined' }>;

export type TerminalConnectLinkState = 'ready' | 'invalid' | 'expired' | 'update_required';

/** Parsing owns shape; terminal admission owns the request's issued expiry at each new entry/action. */
export function resolveTerminalConnectLinkState(request: ParsedTerminalConnectUrl | null): TerminalConnectLinkState {
    if (!request) return 'invalid';
    if (request.compatibility?.admission === 'update_required') return 'update_required';
    if (request.pairing && isTerminalPairingExpired(request.pairing)) return 'expired';
    return 'ready';
}

export type TerminalConnectEntryResult = 'opened' | 'expired' | 'update_required' | 'unavailable' | 'declined';

/** Opening a pasted link retains custody and navigates without approving or putting secrets in history. */
export async function openTerminalConnectApproval(request: ParsedTerminalConnectUrl, options: Readonly<{
    navigate: (href: ReturnType<typeof terminalConnectResumeHref> | '/scan/terminal') => void;
    refreshAuth: () => Promise<void>;
    isAuthenticated: boolean;
    onHomeFailure?: (failure: TerminalConnectHomeFailure) => void;
}>): Promise<TerminalConnectEntryResult> {
    const state = resolveTerminalConnectLinkState(request);
    if (state === 'expired') return state;
    if (state === 'update_required') {
        if (await promptLegacyPairingUpdateRequired() === 'scan_new_qr') options.navigate('/scan/terminal');
        return 'update_required';
    }
    const target = await prepareTerminalConnect(request);
    if (!target?.canNavigateToAuth) {
        Modal.alert(t('welcome.serverUnavailableTitle'), t('welcome.serverUnavailableBody', { serverUrl: target?.pendingServerUrl ?? '' }));
        return 'unavailable';
    }
    const signedInServerUrl = getActiveServerUrl();
    if (options.isAuthenticated && shouldSwitchToServerUrl({ targetServerUrl: target.pendingServerUrl, activeServerUrl: signedInServerUrl })) {
        if (!await confirmTerminalConnectHomeSwitch(target.pendingServerUrl, signedInServerUrl)) return 'declined';
    }
    const serverUrl = await focusTerminalConnectTarget({
        request, serverUrl: target.pendingServerUrl, refreshAuth: options.refreshAuth, onHomeFailure: options.onHomeFailure,
    });
    if (serverUrl) options.navigate(terminalConnectResumeHref());
    return serverUrl ? 'opened' : 'declined';
}

export async function confirmTerminalConnectHomeSwitch(serverUrl: string, signedInServerUrl: string): Promise<boolean> {
    const accepted = await Modal.confirm(
        t('terminal.connectTerminal'),
        t('terminal.switchServerToConnectTerminal', { serverUrl, signedInServerUrl }),
        { confirmText: t('server.switchToServer') },
    );
    if (!accepted) clearPendingTerminalConnect();
    return accepted;
}

/** Capture before discovery or navigation can unmount the input adapter. */
export function captureTerminalConnect(request: ParsedTerminalConnectUrl, serverUrl?: string): void {
    const pending = {
        publicKeyB64Url: request.publicKeyB64Url,
        serverUrl: normalizeServerUrl(serverUrl ?? request.homeConnectionDescriptor?.canonicalServerUrl ?? request.serverUrl ?? getActiveServerUrl()),
        serverIdentityId: request.serverIdentityId ?? '',
        ...(request.pairing ? { pairing: request.pairing } : {}),
        ...(request.supportsTokenOnly ? { supportsTokenOnly: true as const } : {}),
        ...(request.homeConnectionDescriptor ? { homeConnectionDescriptor: request.homeConnectionDescriptor } : {}),
    };
    setPendingTerminalConnect(pending);
}

export async function prepareTerminalConnect(
    request: ParsedTerminalConnectUrl,
    allowLegacyLoopbackOverride = false,
): Promise<TerminalConnectPreAuthTargetDecision | null> {
    captureTerminalConnect(request);
    // A link naming a Home this device saved goes to that Home's established address, not the one the link carries.
    const target = await resolveTerminalConnectPreAuthTarget({
        requestedServerUrl: resolveSavedHomeForTerminalLink(request)?.serverUrl ?? request.serverUrl,
        activeServerUrl: getActiveServerUrl(),
        ...(request.homeConnectionDescriptor ? { homeConnectionDescriptor: request.homeConnectionDescriptor } : {}),
        allowLegacyLoopbackOverride,
    });
    if (target) captureTerminalConnect(request, target.pendingServerUrl);
    return target;
}

/** Routes, scanner sign-in and root resume share the same Home focus operation. */
export async function focusTerminalConnectTarget(params: Readonly<{
    request: ParsedTerminalConnectUrl;
    serverUrl: string;
    refreshAuth: () => Promise<void>;
    onHomeFailure?: (failure: TerminalConnectHomeFailure) => void;
}>): Promise<string | null> {
    if (params.request.homeConnectionDescriptor) {
        // Matching addresses do not establish the link's identity or transport.
        // The existing adoption owner must install its advisory descriptor before sign-in too.
        const profile = await focusTerminalConnectHome({ descriptor: params.request.homeConnectionDescriptor, refreshAuth: params.refreshAuth });
        if (!profile) return null;
        captureTerminalConnect(params.request, profile.serverUrl);
        return profile.serverUrl;
    }
    const alreadyFocused = !shouldSwitchToServerUrl({ targetServerUrl: params.serverUrl, activeServerUrl: getActiveServerUrl() });
    let profile = resolveUniqueServerProfileByUrl(params.serverUrl);
    // A fresh browser can already point at this origin without having observed the Home.
    // Run normal address admission before handing a bound request to sign-in on that Home.
    if (alreadyFocused && (!params.request.serverIdentityId || profile?.serverIdentityId)) {
        return params.serverUrl;
    }
    const reportFailure = (failure: TerminalConnectHomeFailure): null => {
        // Another Home answers at the link's address: no retry can make this link valid.
        if (failure.kind === 'identity_mismatch') clearPendingTerminalConnect();
        if (params.onHomeFailure) {
            params.onHomeFailure(failure);
        } else {
            Modal.alert(t('welcome.serverUnavailableTitle'), homeConnectFailureMessage(failure) ?? t('errors.operationFailed'));
        }
        return null;
    };
    // The link only claims its Home. The Home it focuses is the one verified at that address.
    const expectedServerIdentityId = params.request.serverIdentityId?.trim() || undefined;
    if (profile && !alreadyFocused && expectedServerIdentityId && profile.serverIdentityId
        && profile.serverIdentityId !== expectedServerIdentityId) {
        return reportFailure({ kind: 'identity_mismatch', home: profile.name });
    }
    if (!profile || alreadyFocused) {
        const connected = await connectHomeAtAddress({
            serverUrl: params.serverUrl, source: 'url',
            ...(expectedServerIdentityId ? { expectedServerIdentityId } : {}),
            confirmInsecureHttp: confirmInsecureHomeHttp, confirmCanonicalUrl: confirmCanonicalHomeUrl,
        });
        if (connected.kind === 'declined') {
            clearPendingTerminalConnect();
            return null;
        }
        if (connected.kind !== 'connected') return reportFailure(connected);
        profile = connected.profile;
    }
    const switched = await setActiveServerAndSwitch({
        serverId: profile.id,
        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
        refreshAuth: params.refreshAuth,
    });
    if (switched === 'blocked') return null;
    captureTerminalConnect(params.request, profile.serverUrl);
    return profile.serverUrl;
}

export function terminalConnectResumeHref(): '/terminal/connect' | '/terminal' {
    return Platform.OS === 'web' ? '/terminal/connect' : '/terminal';
}

export function resolveTerminalConnectPostAuthResume():
    | Readonly<{ kind: 'ready'; href: ReturnType<typeof terminalConnectResumeHref> }>
    | Readonly<{ kind: 'awaiting_account' }>
    | null {
    if (!getPendingTerminalConnect()) return null;
    // The retained request can only resume on its Home Account after scope hydration.
    return getActiveServerAccountScope()
        ? { kind: 'ready', href: terminalConnectResumeHref() }
        : { kind: 'awaiting_account' };
}
