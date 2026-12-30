import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { confirmLinkedHomeHttpAddress } from '@/auth/flows/homeAddressTrust';
import { Platform } from 'react-native';
import type { TerminalAuthRequestStatus } from '@happier-dev/protocol/auth/terminalApproval';
import { readAuthRequestStatus, TerminalApprovalRefusal, type AdmittedTerminalAuthRequest } from '@/auth/flows/approve';
import { readHomeTransportFailure } from '@/sync/http/client';
import { probeServerFeaturesAtUrl, readServerFeaturesCertificateFailure } from '@/sync/api/capabilities/serverFeaturesClient';
import { commitVerifiedHomeClientCertificate } from '@/sync/runtime/homeClientCertificates/runtime';
import { createServerUrlComparableKey, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import {
    HomeClientCertificateTransportError, readHomeClientCertificateFailure, type HomeClientCertificateRepair,
} from '@/sync/runtime/homeClientCertificates/types';
import { buildEstablishedHomeTransportDescriptor, resolveHomeEnrollmentTransport, type HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { resolveSavedHomeForTerminalLink } from './resolveTerminalApprovalTarget';
import { focusTerminalConnectHome } from './focusTerminalConnectHome';
import { clearPendingTerminalConnect, getPendingTerminalConnect, setPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { isSameTerminalConnectRequest, isTerminalPairingExpired } from '@/sync/domains/pending/pendingTerminalConnect.shared';
import { homeAccountCredentialScope, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerId, getActiveServerUrl, resolveServerProfileScopeIdForIdentifier, resolveServerProfileForPortableIdentity, resolveUniqueServerProfileByUrl, buildHomeConnectionDescriptorForProfile, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { resolveHttpsHomeAddressForUnselectedHttp } from '@/sync/domains/server/homeAddressSelection';
import { normalizeServerUrl, setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { shouldSwitchToServerUrl } from '@/sync/domains/server/url/serverUrlOverridePolicy';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { connectHomeAtAddress, prepareHomeAtAddress, type ConnectHomeAtAddressResult } from '@/sync/ops/home/connectHomeAtAddress';
import { homeAddressQuestions } from '@/components/homes/add/homeConnectPresentation';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { clearTerminalConnectWebBootstrapHash } from '@/utils/path/terminalConnectWebBootstrap';
import { parseTerminalConnectUrl, resolveTerminalConnectPreAuthTarget, TERMINAL_CONNECT_WEB_PATH, type ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';

export type TerminalConnectHomeFailure = Exclude<ConnectHomeAtAddressResult, { kind: 'connected' | 'declined' }>;
export type TerminalConnectProblem = Readonly<{
    kind: 'invalid' | 'expired' | 'update_required' | 'unavailable' | 'declined' | 'used' | 'gone';
    homeFailure?: TerminalConnectHomeFailure;
    certificateRepair?: HomeClientCertificateRepair;
    serverUrl?: string;
    code?: string;
    reason?: string;
}>;
export type TerminalConnectLinkState = TerminalConnectProblem['kind'];
export type UsableTerminalConnectRequest = ParsedTerminalConnectUrl & Required<Pick<ParsedTerminalConnectUrl, 'pairing' | 'serverIdentityId'>>;
export type AdmittedTerminalConnect = Readonly<{
    kind: 'ready';
    request: UsableTerminalConnectRequest;
    admittedRequest: AdmittedTerminalAuthRequest;
    admittedProfile?: ServerProfile;
    /** The checked Home of a link this device hasn't saved; it is saved when the person goes there. */
    saveHome?: () => Promise<ServerProfile>;
    serverUrl: string;
    /** The HTTPS address that answered for this link; absent for a Home reached directly. */
    contactedUrl?: string;
}>;
export type TerminalConnectPresentation = AdmittedTerminalConnect | TerminalConnectProblem;
export type TerminalConnectEntryOptions = Readonly<{
    refreshAuth: () => Promise<void>;
    isAuthenticated: boolean;
    allowLoopbackServerOverride?: boolean;
    onCaptured?: (request: ParsedTerminalConnectUrl) => void;
    openingAccount?: ServerAccountScope | null;
    ownsQuestion?: () => boolean;
    certificateAttempt?: HomeCertificateAttempt;
    signal?: AbortSignal;
}>;

function isPairingKey(value: string): boolean {
    try {
        const decoded = decodeBase64(value, 'base64url');
        return decoded.length === 32 && encodeBase64(decoded, 'base64url') === value;
    } catch {
        return false;
    }
}

/** Decide admission once per presentation, including the anonymous answer on the entry carrier. */
export async function resolveTerminalConnectLinkState(
    request: ParsedTerminalConnectUrl | null,
    options: TerminalConnectEntryOptions,
): Promise<TerminalConnectPresentation> {
    const openingAccount = options.openingAccount === undefined && options.isAuthenticated
        ? getActiveServerAccountScope() : options.openingAccount ?? null;
    if (request?.compatibility?.admission === 'update_required') {
        if (options.ownsQuestion?.() !== false) options.onCaptured?.(request);
        return { kind: 'update_required' };
    }
    if (!request?.pairing || !request.serverIdentityId || !isPairingKey(request.publicKeyB64Url)
        || !isPairingKey(request.pairing.secretB64Url)) return { kind: 'invalid' };
    if (isTerminalPairingExpired(request.pairing)) return { kind: 'expired' };

    const usable = { ...request, pairing: request.pairing, serverIdentityId: request.serverIdentityId };
    const activeServerUrl = getActiveServerUrl();
    const { signal } = options;
    let certificateAttempt = options.certificateAttempt;
    let probedCertificateAddress: string | null = null;
    let verifiedCertificateAddress: string | null = null;
    let contactedUrl: string | undefined;
    let unavailable: TerminalConnectProblem = { kind: 'unavailable' };
    const readStatus = async (transport: HomeEnrollmentTransport) => {
        const destination = transport.authenticatedCredentialDestination;
        contactedUrl = destination?.kind === 'https' ? destination.applicationUrl : undefined;
        if (destination?.kind === 'https') {
            unavailable = { kind: 'unavailable', serverUrl: destination.applicationUrl };
        }
        const address = destination?.kind === 'https' && resolveHomeClientCertificateOrigin(destination.applicationUrl)
            ? destination.applicationUrl : null;
        probedCertificateAddress = address;
        const fetchAt = transport.createRequest({ credentials: null });
        const status = await readAuthRequestStatus(async (path, init, requestOptions) => {
            const response = await fetchAt(path, init, requestOptions);
            if (address && response.status === 400) {
                throw new HomeClientCertificateTransportError('http_bad_request');
            }
            return response;
        }, encodeBase64(decodeBase64(request.publicKeyB64Url, 'base64url')), signal);
        if (certificateAttempt && status.status === 'pending' && status.supportsV2) {
            if (!address || !transport.certificateEndpoint) {
                throw new HomeClientCertificateTransportError('client_certificate_unavailable');
            }
            const observation = await probeServerFeaturesAtUrl({
                endpointUrl: transport.endpointUrl, runtimeOrigin: transport.runtimeOrigin,
                certificateEndpoint: transport.certificateEndpoint, signal, force: true,
            });
            const refusal = readServerFeaturesCertificateFailure(observation);
            if (refusal) throw new HomeClientCertificateTransportError(refusal.code);
            if (observation.status !== 'ready' || observation.serverIdentityId !== usable.serverIdentityId) {
                throw new TerminalApprovalRefusal('wrong_home_identity');
            }
            verifiedCertificateAddress = address;
        }
        return status;
    };
    try {
        signal?.throwIfAborted();
        let status: TerminalAuthRequestStatus | undefined;
        let profile = resolveSavedHomeForTerminalLink(usable);
        let descriptor = request.homeConnectionDescriptor;
        if (descriptor) {
            const saved = resolveServerProfileForPortableIdentity(usable.serverIdentityId);
            const savedProfile = saved.kind === 'resolved' ? saved.profile : null;
            const candidateAddress = resolveDescriptorApplicationOrigin(descriptor);
            const secureAddress = savedProfile && candidateAddress
                ? resolveHttpsHomeAddressForUnselectedHttp(savedProfile, candidateAddress) : null;
            if (savedProfile && secureAddress) {
                profile = savedProfile;
                descriptor = buildHomeConnectionDescriptorForProfile(profile) ?? buildEstablishedHomeTransportDescriptor({
                    canonicalServerUrl: secureAddress, homeServerIdentityId: usable.serverIdentityId,
                }) ?? undefined;
                if (!descriptor) return {
                    ...unavailable, homeFailure: { kind: 'invalid_address', secureAddress },
                };
            } else if (savedProfile && candidateAddress
                && await confirmLinkedHomeHttpAddress(savedProfile, candidateAddress, signal) === 'declined') {
                // Nobody told the link's Home, so the link stays open.
                return { kind: 'declined', code: 'link_open' };
            }
        }
        const target = await resolveTerminalConnectPreAuthTarget({
            requestedServerUrl: profile?.serverUrl ?? request.serverUrl,
            activeServerUrl,
            homeConnectionDescriptor: descriptor,
            allowLegacyLoopbackOverride: options.allowLoopbackServerOverride,
            transportOptions: { certificate: { attempt: certificateAttempt, signal } },
            onTransport: async transport => { status = await readStatus(transport); },
        });
        if (!target) return unavailable;
        const serverUrl = target.pendingServerUrl;
        unavailable = { kind: 'unavailable', serverUrl };
        if (!target.canNavigateToAuth) {
            if (target.certificateRepair) {
                return { ...unavailable, certificateRepair: target.certificateRepair };
            }
            // Keep the unresolved descriptor for the target Home without changing focus.
            if (options.ownsQuestion?.() !== false) captureTerminalConnect(usable, serverUrl, undefined, openingAccount);
            return { ...unavailable, code: target.transportFailure };
        }

        let saveHome: AdmittedTerminalConnect['saveHome'];
        if (!descriptor) {
            profile ??= resolveUniqueServerProfileByUrl(serverUrl);
            if (profile?.serverIdentityId && profile.serverIdentityId !== usable.serverIdentityId) {
                return { ...unavailable, homeFailure: { kind: 'identity_mismatch', home: profile.name } };
            }
            if (!profile?.serverIdentityId) {
                const home = {
                    serverUrl, source: 'url' as const, expectedServerIdentityId: usable.serverIdentityId,
                    ...homeAddressQuestions(signal),
                    certificateAttempt, signal,
                };
                // Somebody's link must not save a Home before the person goes there; a saved one only learns its identity.
                const connected = profile ? await connectHomeAtAddress(home) : await prepareHomeAtAddress(home);
                if (connected.kind === 'declined') return { kind: connected.kind, code: 'link_open' };
                if (connected.kind !== 'connected' && connected.kind !== 'prepared') return {
                    ...unavailable, homeFailure: connected,
                    ...(connected.kind === 'unreachable' && connected.certificateFailure && resolveHomeClientCertificateOrigin(serverUrl)
                        ? { certificateRepair: { address: serverUrl, failure: connected.certificateFailure } } : {}),
                };
                certificateAttempt = undefined;
                if (connected.kind === 'connected') profile = connected.profile;
                else saveHome = () => connected.save();
            }
            descriptor = (profile && buildHomeConnectionDescriptorForProfile(profile)) ?? buildEstablishedHomeTransportDescriptor({
                canonicalServerUrl: profile?.serverUrl ?? serverUrl, homeServerIdentityId: usable.serverIdentityId,
            }) ?? undefined;
        }
        if (!status) {
            if (!descriptor) return unavailable;
            const resolution = await resolveHomeEnrollmentTransport(descriptor, { certificate: { attempt: certificateAttempt, signal } });
            if (!resolution.ok) return {
                ...unavailable, code: resolution.reason,
                ...(resolution.certificateRepair ? { certificateRepair: resolution.certificateRepair } : {}),
            };
            const transport = resolution.transport;
            status = await readStatus(transport).finally(() => transport.close().catch(() => {}));
        }
        if (status.status === 'authorized') return { kind: 'used' };
        if (status.status === 'not_found') return { kind: status.declined ? 'declined' : 'gone' };
        if (!status.supportsV2) return { kind: 'update_required' };

        // A descriptor cannot move a Home this device already saved: it is reached at the saved address.
        const saved = resolveServerProfileForPortableIdentity(usable.serverIdentityId);
        const targetHomeUrl = profile?.serverUrl ?? (saved.kind === 'resolved' ? saved.profile.serverUrl : serverUrl);
        const changingHome = shouldSwitchToServerUrl({ targetServerUrl: targetHomeUrl, activeServerUrl });
        signal?.throwIfAborted();
        if (isTerminalPairingExpired(usable.pairing)) return { kind: 'expired' };
        if (certificateAttempt && verifiedCertificateAddress) {
            const failure = await commitVerifiedHomeClientCertificate(verifiedCertificateAddress, certificateAttempt);
            if (failure) return { ...unavailable, certificateRepair: { address: verifiedCertificateAddress, failure } };
        }

        const admitted: AdmittedTerminalConnect = {
            kind: 'ready',
            request: {
                ...usable, serverUrl: targetHomeUrl,
                ...(request.homeConnectionDescriptor ? { homeConnectionDescriptor: descriptor } : {}),
            },
            admittedRequest: { installationBindingCandidate: status.installationBindingCandidate },
            ...(profile ? { admittedProfile: profile } : {}),
            ...(saveHome ? { saveHome } : {}),
            serverUrl: targetHomeUrl,
            ...(contactedUrl ? { contactedUrl } : {}),
        };
        // The App keeps its Home and saves none until the person has answered; signed out, that is the sign-in button.
        if (changingHome || !options.isAuthenticated) return admitted;
        return await openAdmittedTerminalConnectHome(admitted, { ...options, openingAccount }) ?? unavailable;
    } catch (error) {
        const failure = readHomeClientCertificateFailure(error);
        if (failure && probedCertificateAddress && !signal?.aborted) {
            return { ...unavailable, certificateRepair: { address: probedCertificateAddress, failure } };
        }
        if (error instanceof TerminalApprovalRefusal) {
            return { ...unavailable, code: error.code, reason: error.reason };
        }
        return { ...unavailable, code: readHomeTransportFailure(error) ?? 'action_failed' };
    }
}

/** Make the link's Home the active one and hold the link for it, so that its question follows the sign-in there. */
export async function openAdmittedTerminalConnectHome(
    admitted: AdmittedTerminalConnect,
    options: Pick<TerminalConnectEntryOptions, 'refreshAuth' | 'isAuthenticated' | 'onCaptured' | 'openingAccount' | 'ownsQuestion'>
        & Readonly<{ signIn?: true }>,
): Promise<AdmittedTerminalConnect | null> {
    const { request } = admitted;
    // The Home can have been saved since the link was opened; then it is opened at its saved address.
    const profile = admitted.admittedProfile ?? resolveSavedHomeForTerminalLink(request) ?? await admitted.saveHome?.();
    let serverUrl = admitted.admittedProfile ? admitted.serverUrl : profile?.serverUrl ?? admitted.serverUrl;
    const changingHome = shouldSwitchToServerUrl({ targetServerUrl: serverUrl, activeServerUrl: getActiveServerUrl() });
    if (options.ownsQuestion?.() === false) return null;
    if (changingHome && !options.signIn) return admitted;
    let captured = false;
    if (request.homeConnectionDescriptor && (changingHome || !options.isAuthenticated)) {
        const focused = await focusTerminalConnectHome({
            descriptor: request.homeConnectionDescriptor, refreshAuth: options.refreshAuth,
            onProfileReady: selected => {
                if (options.ownsQuestion?.() === false) return false;
                captured = captureTerminalConnect(request, selected.serverUrl, selected, options.openingAccount, changingHome);
            },
        });
        if (!focused) return null;
        serverUrl = focused.serverUrl;
    } else {
        captured = captureTerminalConnect(request, serverUrl, profile ?? undefined, options.openingAccount, changingHome);
        if (profile && changingHome && await setActiveServerAndSwitch({
            serverId: profile.id,
            scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
            refreshAuth: options.refreshAuth,
        }) === 'blocked') return null;
    }
    if (captured) options.onCaptured?.(request);
    return { ...admitted, ...(profile ? { admittedProfile: profile } : {}), request: { ...request, serverUrl }, serverUrl };
}

export type TerminalConnectQuestionSource = 'native' | 'web' | 'scan' | 'inline' | 'pending';
type TerminalConnectQuestion = {
    request: ParsedTerminalConnectUrl | null;
    source: TerminalConnectQuestionSource | 'retired';
    account: ServerAccountScope | null;
    presentation: TerminalConnectPresentation | null;
};
let question: TerminalConnectQuestion | null = null;

/** Null is signed out. Undefined means mounted Auth and applied Sync disagree. */
export function resolveTerminalConnectAccount(
    credentials: AuthCredentials | null,
    serverId = getActiveServerId(),
    applied = getActiveServerAccountScope(),
): ServerAccountScope | null | undefined {
    if (!credentials) return null;
    const canonicalServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    const mounted = homeAccountCredentialScope(canonicalServerId, credentials.token)
        ?? { serverId: canonicalServerId, accountId: resolveAuthCredentialsScopeKey(credentials) };
    return applied?.serverId === canonicalServerId && !areServerAccountScopesEqual(mounted, applied) ? undefined : mounted;
}

export function readTerminalConnectQuestion(account: ServerAccountScope | null | undefined): TerminalConnectQuestion | null {
    return question?.source !== 'retired' && question && ownsTerminalConnectQuestion(question, account) ? question : null;
}

export function ownsTerminalConnectQuestion(held: TerminalConnectQuestion, account: ServerAccountScope | null | undefined): boolean {
    return account !== undefined && (held.account === null || areServerAccountScopesEqual(held.account, account));
}

export function claimTerminalConnectQuestion(held: TerminalConnectQuestion | null, account: ServerAccountScope | null): TerminalConnectQuestion | null {
    if (account && question?.account && question.source !== 'retired' && !ownsTerminalConnectQuestion(question, account)) {
        // Native params or a web hash can outlive their question on this route.
        question = question.source === 'native' || question.source === 'web'
            ? { ...question, source: 'retired', presentation: null } : null;
    }
    if (!held || readTerminalConnectQuestion(account) !== held) return null;
    held.account ??= account;
    return held;
}

export function readTerminalConnectQuestionPresentation(held: TerminalConnectQuestion): TerminalConnectPresentation | null {
    const pairing = held.request?.pairing;
    return pairing && held.presentation?.kind !== 'expired' && !held.request?.compatibility && isTerminalPairingExpired(pairing)
        ? { kind: 'expired' } : held.presentation;
}

export function beginTerminalConnectQuestion(
    request: ParsedTerminalConnectUrl | null,
    source: TerminalConnectQuestionSource,
    account: ServerAccountScope | null,
): TerminalConnectQuestion {
    // A route may remount with the same input. A browser reload starts with an empty slot.
    if ((source === 'native' || source === 'web') && (question?.source === source || question?.source === 'retired')
        && request && isSameTerminalConnectRequest(question.request, request)) {
        return question;
    }
    question = { request, source, account, presentation: null };
    return question;
}

export async function resolveTerminalConnectQuestion(
    held: TerminalConnectQuestion,
    options: TerminalConnectEntryOptions,
): Promise<void> {
    const presentation = await resolveTerminalConnectLinkState(held.request, {
        ...options,
        openingAccount: held.account,
        ownsQuestion: () => question === held && !options.signal?.aborted,
    });
    if (question === held && !options.signal?.aborted) held.presentation = presentation;
}

export function clearTerminalConnectPresentation(request?: ParsedTerminalConnectUrl | null): void {
    if (request === null) return;
    if (!request || isSameTerminalConnectRequest(question?.request, request)) question = null;
    clearPendingTerminalConnect(request);
    clearTerminalConnectWebBootstrapHash(request ? hash => {
        const url = new URL(TERMINAL_CONNECT_WEB_PATH, window.location.href);
        url.hash = hash;
        return isSameTerminalConnectRequest(parseTerminalConnectUrl(url.href), request);
    } : undefined);
}

export function discardTerminalConnectQuestion(held: TerminalConnectQuestion): void {
    if (question === held) question = null;
    if (held.request) clearTerminalConnectPresentation(held.request);
}

export async function openTerminalConnectApproval(request: ParsedTerminalConnectUrl | null, options: TerminalConnectEntryOptions & Readonly<{
    credentials: AuthCredentials | null;
    navigate: (href: ReturnType<typeof terminalConnectResumeHref>) => void;
    onPresentation?: () => void;
}>): Promise<void> {
    const account = resolveTerminalConnectAccount(options.credentials);
    if (account === undefined) return;
    const held = beginTerminalConnectQuestion(request, options.onPresentation ? 'inline' : 'scan', account);
    await resolveTerminalConnectQuestion(held, options);
    if (readTerminalConnectQuestion(resolveTerminalConnectAccount(options.credentials)) !== held || !held.presentation) return;
    if (options.onPresentation) options.onPresentation();
    else options.navigate(terminalConnectResumeHref());
}

export function captureTerminalConnect(
    request: ParsedTerminalConnectUrl,
    serverUrl?: string,
    profile?: ServerProfile,
    openingAccount?: ServerAccountScope | null,
    changingHome = false,
): boolean {
    const address = normalizeServerUrl(serverUrl ?? request.homeConnectionDescriptor?.canonicalServerUrl ?? request.serverUrl ?? getActiveServerUrl());
    const addressKey = createServerUrlComparableKey(address);
    let descriptor = request.homeConnectionDescriptor;
    if (profile && descriptor && createServerUrlComparableKey(descriptor.canonicalServerUrl) !== addressKey) {
        const savedDescriptor = buildHomeConnectionDescriptorForProfile(profile);
        descriptor = savedDescriptor && createServerUrlComparableKey(savedDescriptor.canonicalServerUrl) === addressKey
            ? savedDescriptor
            : undefined;
    }
    return setPendingTerminalConnect({
        publicKeyB64Url: request.publicKeyB64Url,
        serverUrl: address,
        serverIdentityId: request.serverIdentityId ?? '',
        ...(request.pairing ? { pairing: request.pairing } : {}),
        ...(request.supportsTokenOnly ? { supportsTokenOnly: true as const } : {}),
        ...(descriptor ? { homeConnectionDescriptor: descriptor } : {}),
        ...(request.machineName ? { machineName: request.machineName } : {}),
    }, openingAccount, changingHome);
}

export function terminalConnectResumeHref(): '/terminal/connect' | '/terminal' {
    return Platform.OS === 'web' ? '/terminal/connect' : '/terminal';
}

export function resolveTerminalConnectPostAuthResume():
    | Readonly<{ kind: 'ready'; href: ReturnType<typeof terminalConnectResumeHref> }>
    | Readonly<{ kind: 'awaiting_account' }>
    | null {
    if (!getPendingTerminalConnect()) return null;
    return getActiveServerAccountScope()
        ? { kind: 'ready', href: terminalConnectResumeHref() }
        : { kind: 'awaiting_account' };
}
