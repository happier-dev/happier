import { buildTerminalInstallationBindingCandidate, recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { decodeBase64, encodeBase64, encodeBase64Url } from "@/api/encryption";
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { configuration } from "@/configuration";
import { createHash, randomBytes } from "node:crypto";
import tweetnacl from 'tweetnacl';
import { setTimeout as setTimeoutAsync } from "node:timers/promises";
import { returnNullOnCliReloginRequired } from '@/auth/returnNullOnCliReloginRequired';
import {
    hasDeliberateHomeSignOut,
    StoredSignInAddressConflictError,
    prepareCredentialsTokenOnlyForServerId,
    readStoredCredentials,
    readStoredCredentialCustodyForServerId,
    recordServerProfileTailscaleServe,
    saveHttpHomeIdentityId,
    type StoredCredentials,
} from "@/persistence";
import { generateWebAuthUrl } from "@/api/webAuth";
import { sanitizeServerIdForFilesystem } from "@/server/serverId";
import { describeThisComputer } from '@/auth/describeThisComputer';
import { onTerminalEnter } from '@/ui/onTerminalEnter';
import { openBrowser, BROWSER_NOT_OPENED_NOTE, COPY_LINK_INTO_BROWSER_PROMPT } from '@/ui/openBrowser';
import type { AuthMethod } from "./ink/AuthSelector";
import { cleanupStdinAfterInk } from './ink/cleanupStdinAfterInk';
import type { CliHomeCertificateMethod } from "@/auth/cliHomeCertificateSignIn";
import { certificateAddressUnavailable, certificateGatewayNeeded, planCliHomeCertificateTarget } from '@/auth/resolveCliHomeCertificateTarget';
import { activeMachineRegistrationServerId, ensureLocalMachineId, readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { logger } from './logger';
import { projectSafeAuthError } from '@/cli/commands/auth/errorDiagnostic';
import { ensureDaemonRunningForSessionCommand, shouldAutoStartDaemonAfterAuth } from '@/daemon/ensureDaemon';
import { getOrganizationPolicyLock } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { resolveDefaultWebappUrl } from '@happier-dev/cli-common/happierCloud';
import { buildConfigureServerLinks, buildTerminalConnectLinks } from '@happier-dev/cli-common/links';
import { HAPPIER_APP_STORE_SHORT_URL, HAPPIER_GOOGLE_PLAY_SHORT_URL } from '@happier-dev/protocol/server/urls';
import { createStepPrinter } from '@happier-dev/cli-common/output';
import { tailscaleServeHttpsUrlForInternalServerUrl } from '@/integrations/tailscale/tailscaleServe';
import { TailscaleCommandError } from '@happier-dev/cli-common/tailscale';
import { warnTailscaleCommandFailure } from '@/integrations/tailscale/tailscaleCommand';
import { isLoopbackHttpServerUrl, isLoopbackServerHost } from '@/server/serverUrlClassification';
import { buildServerUrlReachabilityHintLines } from '@/server/reachability/serverUrlReachabilityHint';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import {
    createTerminalPairingAuthentication,
    applyTerminalAuthRequestExpiry,
    formatTerminalPairingExpiryNotice,
    openTerminalProvisioningResponse,
    type TerminalPairingAuthentication,
    type OpenTerminalProvisioningResponseResult,
} from '@/auth/terminalProvisioningResponse';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readServerAdvertisedUrls } from '@/server/serverCapabilities';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { resolveCurrentCliHomeTarget, resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import { assertResolvedHomeTargetIdentity, CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal, HomeTargetResolutionError, resolveHomeTargetFromDescriptor, resolveSeparateHomeCertificateGateway } from '@happier-dev/cli-common/homeTarget';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { InvalidHomeProxyConfigurationError } from '@/utils/proxy/resolveProxyForUrl';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { ApiClient } from '@/api/api';
import { acceptSignInHome } from '@/api/client/savedHttpHomeAnswer';
import { isRetryableHomeOperationError } from '@/api/client/retryHomeOperation';
import { readNormalizedConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import { isNativeHomeTlsErrorCode } from '@/api/client/tlsError';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountEncryptionModeOnce } from '@/api/client/accountEncryptionMode';
import { hasUsableAccountSettingsEncryptionMaterial } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { ensureMachineRegistered } from '@/api/machine/ensureMachineRegistered';
import { MachineSignInRePairUnavailableError } from '@/api/machine/machineRegistrationErrors';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import {
    claimTerminalAuthRequest,
    createTerminalAuthRequest,
    declineTerminalAuthRequest,
    TerminalAuthEnrollmentVerificationError,
    TerminalAuthRequestDeclinedError,
    readTerminalAuthRequestStatus,
    resolveAuthenticatedExactHomeConnectionDescriptorObservation,
    verifyTerminalAuthEnrollmentRuntime,
    verifyTerminalAuthEnrollmentFirstContact,
    type TerminalAuthEnrollmentRuntime,
} from '@/auth/terminalAuthEnrollmentClient';
import { acquireTerminalAuthEnrollmentRuntime } from '@/auth/terminalAuthEnrollmentRuntime';
import { resolveTerminalAuthHomeSelection } from './authHomeTarget';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type InteractiveTerminalAuthContext = Readonly<{
    callerIntent: AuthCallerIntent;
    keypair: tweetnacl.BoxKeyPair;
    claimSecret: string;
    pairing: TerminalPairingAuthentication;
    serverIdentityId: string;
    target: ResolvedHomeTarget;
    linkUrls: Readonly<{ serverUrl: string; webappUrl: string }>;
    runtime: TerminalAuthEnrollmentRuntime;
    signal?: AbortSignal;
    retainedCredentialForMaterialRecovery?: StoredCredentials;
    deferCredentialPersistence?: boolean;
    verifyClaimDestination(token: string, signal?: AbortSignal): Promise<CliServerFeaturesSnapshot>;
}>;

type TerminalClaim = Readonly<{
    credentials: StoredCredentials;
    persist?: () => Promise<StoredCredentials>;
}>;

type AuthenticatedTerminal = Readonly<{
    credentials: StoredCredentials;
    runtime: TerminalAuthEnrollmentRuntime;
    /** False when the Home's certificate entry signed in by itself, without a person. */
    approvedByPerson: boolean;
}>;

export type AuthCallerIntent = 'standalone' | 'setup-managed';

export class AuthenticationCancelledError extends Error {
    readonly code = 'authentication_cancelled';

    constructor() {
        super('Authentication cancelled');
        this.name = 'AuthenticationCancelledError';
    }
}

/** A person answered no in Happier. The message is all the terminal says about it. */
export class AuthenticationDeclinedError extends Error {
    readonly code = 'authentication_declined';

    constructor(cause: TerminalAuthRequestDeclinedError) {
        super('This computer wasn\'t connected: the request was declined in Happier. To connect it after all, run the same command again.', { cause });
        this.name = 'AuthenticationDeclinedError';
    }
}

function shouldAutoInferPublicServerUrl(): boolean {
    const raw = String(process.env.HAPPIER_TAILSCALE_AUTO_PUBLIC_URL ?? '').trim().toLowerCase();
    if (!raw) return true;
    return ['1', 'true', 'yes', 'on'].includes(raw);
}

function resolveTailscaleServeStatusTimeoutMs(): number {
    const raw = Number.parseInt(String(process.env.HAPPIER_TAILSCALE_SERVE_STATUS_TIMEOUT_MS ?? ''), 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 750;
}

/**
 * Omitted means unbounded: a person directly running `happier auth login` owns
 * that terminal. Guided setup supplies a bound because it must eventually hand
 * the terminal back with a named re-entry command.
 */
function resolveTerminalAuthWaitTimeoutMs(): number | null {
    const raw = Number.parseInt(String(process.env.HAPPIER_AUTH_WAIT_TIMEOUT_MS ?? ''), 10);
    return Number.isFinite(raw) && raw > 0 ? raw : null;
}

// A browser gets its approval code from the Home itself; the installed app doesn't.
const PHONE_APPROVAL_NOTE = 'If someone else runs this Home, approve from the Happier app on your phone. A browser has to trust the Home it loads from.';

function printServerUrlReachabilityHint(serverUrl: string): void {
    const lines = buildServerUrlReachabilityHintLines(serverUrl);
    if (lines.length === 0) return;
    for (const line of lines) {
        console.log(line);
    }
    console.log('');
}

function printMobileLinkMissingServerUrlHint(params: Readonly<{ serverUrl: string; kind: 'terminalConnect' | 'configureServer' }>): void {
    // eslint-disable-next-line no-console
    console.log('Note: this mobile link does not include a server URL.');
    if (isLoopbackServerHost(params.serverUrl)) {
        // eslint-disable-next-line no-console
        console.log('Your server URL is set to localhost, which is only reachable on this machine.');
        // eslint-disable-next-line no-console
        console.log('On your phone, open Happier → Settings → Servers and add a URL your phone can reach (LAN IP/VPN/Tailscale).');
        // eslint-disable-next-line no-console
        console.log('Tip (recommended): set HAPPIER_PUBLIC_SERVER_URL to a shareable https:// URL so future QR codes include it automatically.');
    } else {
        // eslint-disable-next-line no-console
        console.log('Your phone will use its currently configured server (Happier → Settings → Servers).');
    }
    // eslint-disable-next-line no-console
    console.log('');
}

async function inferPublicPairingUrlFromTailscaleServe(serverId: string): Promise<string | undefined> {
    if (!shouldAutoInferPublicServerUrl()) return;
    if (String(process.env.HAPPIER_PUBLIC_SERVER_URL ?? '').trim()) return;

    const serverUrl = String(configuration.serverUrl ?? '').trim();
    const publicServerUrl = String(configuration.publicServerUrl ?? '').trim();
    if (!serverUrl) return;
    if (publicServerUrl && publicServerUrl !== serverUrl) return;
    if (!isLoopbackHttpServerUrl(serverUrl)) return;

    const inferred = await tailscaleServeHttpsUrlForInternalServerUrl({
        internalServerUrl: serverUrl,
        timeoutMs: resolveTailscaleServeStatusTimeoutMs(),
        env: process.env,
    }).catch(error => {
        if (error instanceof TailscaleCommandError && error.failure) {
            warnTailscaleCommandFailure(error.failure);
        }
        return null;
    });
    if (!inferred) return;

    try {
        await recordServerProfileTailscaleServe(serverId, serverUrl, inferred);
    } catch {
        // Best effort: the pairing links can still use the inferred route.
    }
    return getOrganizationPolicyLock(configuration.organizationPolicy, 'home') ? undefined : inferred;
}

function rehydrateRelayScopeEnvFromConfiguration(): void {
    const activeServerId = sanitizeServerIdForFilesystem(configuration.activeServerId ?? '', '');
    if (activeServerId) {
        process.env.HAPPIER_ACTIVE_SERVER_ID = activeServerId;
    }

    const serverUrl = String(configuration.serverUrl ?? '').trim();
    if (serverUrl) {
        process.env.HAPPIER_SERVER_URL = serverUrl;
    }

    const publicServerUrl = String(configuration.publicServerUrl ?? '').trim();
    if (publicServerUrl) {
        process.env.HAPPIER_PUBLIC_SERVER_URL = publicServerUrl;
    }

    const webappUrl = String(configuration.webappUrl ?? '').trim();
    if (webappUrl) {
        process.env.HAPPIER_WEBAPP_URL = webappUrl;
    }
}

export async function doAuth(options: Readonly<{
    callerIntent?: AuthCallerIntent;
    signal?: AbortSignal;
    requireManualSignIn?: true;
    preferAdvertisedWebappUrl?: true;
    retainedCredentialForMaterialRecovery?: StoredCredentials;
    beforePersistCredential?: (input: AuthenticatedTerminal) => Promise<void>;
    onAuthenticated?: (input: AuthenticatedTerminal) => Promise<void>;
}> = {}): Promise<StoredCredentials | null> {
    options.signal?.throwIfAborted();
    // Ink requires raw mode support; in daemon/non-tty contexts we must never render Ink
    // (it will crash with "Raw mode is not supported on the current process.stdin").
    const hasRawMode = Boolean(process.stdin.isTTY && typeof (process.stdin as any).setRawMode === 'function');
    const isInteractive = Boolean(hasRawMode && process.stdout.isTTY);
    const debugRaw = (process.env.DEBUG ?? '').toString();
    const debugEnabled = Boolean(debugRaw) && debugRaw !== '0' && debugRaw.toLowerCase() !== 'false';

    const envMethodRaw = (process.env.HAPPIER_AUTH_METHOD ?? '').toString().trim().toLowerCase();
    const envMethod = envMethodRaw === 'web' || envMethodRaw === 'browser' ? 'web' : envMethodRaw === 'mobile' ? 'mobile' : null;
    let authMethod: AuthMethod | 'both' | null = envMethod ?? (isInteractive ? null : 'both');
    const serverId = configuration.activeServerId;
    const cancelAuthentication = (): never => {
        console.log('\nAuthentication cancelled.\n');
        if (options.callerIntent !== 'setup-managed') process.exit(0);
        throw new AuthenticationCancelledError();
    };

    const selection = await resolveTerminalAuthHomeSelection();
    if (!authMethod && options.signal?.aborted) return cancelAuthentication();
    if (!selection) return null;
    const { target, keptEnrollment } = selection;
    const keptDiscoveryOrigin = keptEnrollment?.kind === 'public_only' ? keptEnrollment.applicationUrl : undefined;
    // Serve discovery supplies a route for URL-only pairing links. Configuration
    // owns the selected Home and credential scope, and descriptors own their routes.
    const inferredPublicUrl = target.descriptor ? undefined : await inferPublicPairingUrlFromTailscaleServe(serverId);
    if (!authMethod && options.signal?.aborted) return cancelAuthentication();
    const acquiredRuntime = keptDiscoveryOrigin ? null : await acquireTerminalAuthEnrollmentRuntime(
        target, target.preferredTransport, options.signal, keptEnrollment?.kind === 'https' ? 'standard_only' : undefined,
        keptEnrollment?.redirect,
    );
    if (acquiredRuntime && !acquiredRuntime.ok) {
        if (keptEnrollment && acquiredRuntime.error instanceof CredentialRequestRedirectError) throw acquiredRuntime.error;
        if (!authMethod && options.signal?.aborted) return cancelAuthentication();
        console.log(`Unable to open the selected Home's authenticated enrollment carrier (${acquiredRuntime.carrierFailure.reason}).`);
        return null;
    }
    const runtime = acquiredRuntime?.runtime;
    const discoveryOrigin = keptDiscoveryOrigin ?? runtime?.runtimeOrigin;
    if (!discoveryOrigin) return null;
    try {
    const featuresSnapshot = acquiredRuntime?.publicFeaturesSnapshot ?? await fetchServerFeaturesSnapshot({
        serverUrl: discoveryOrigin,
        redirect: keptEnrollment?.publicFeaturesRedirect,
        ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!authMethod && options.signal?.aborted) return cancelAuthentication();
    let serverIdentityId;
    try {
        serverIdentityId = verifyTerminalAuthEnrollmentFirstContact({ target, runtime, snapshot: featuresSnapshot });
    } catch (error) {
        console.log(
            error instanceof TerminalAuthEnrollmentVerificationError || error instanceof HomeTargetResolutionError
                ? `${error.code}: ${error.message} The authentication request was not created.`
                : 'Unable to verify the selected Home identity due to an unexpected verification failure; '
                    + 'the authentication request was not created.',
        );
        return null;
    }
    // Public discovery informs certificate sign-in. The verified enrollment runtime owns pairing.
    const publicFeatures = featuresSnapshot.status === 'ready' ? featuresSnapshot.features : undefined;
    const publicDescriptor = keptEnrollment && !target.descriptor ? publicFeatures?.homeConnectionDescriptor : undefined;
    const observedCanonical = publicFeatures?.capabilities.server.canonicalServerUrl;
    const observed = publicDescriptor && publicDescriptor.homeServerIdentityId === serverIdentityId
        && resolveSeparateHomeCertificateGateway(publicDescriptor)
        && (!observedCanonical
            || createServerAddressComparableKey(publicDescriptor.canonicalServerUrl) === createServerAddressComparableKey(observedCanonical))
        ? publicDescriptor : undefined;
    const certificateTarget = observed ? resolveHomeTargetFromDescriptor({ descriptor: observed, authority: 'current_connection' }) : target;
    // The person signs in to the Home that just identified itself here, so its new sign-in may be sent to it.
    if (!target.descriptor) acceptSignInHome(discoveryOrigin);

    // Handle authentication based on selected method
    const authenticatedExactDescriptorObservation: {
        current: ReturnType<typeof resolveAuthenticatedExactHomeConnectionDescriptorObservation> | null;
    } = { current: null };
    const verifyClaimDestination = async (
        claimRuntime: TerminalAuthEnrollmentRuntime, token: string, signal = options.signal, claimTarget = target,
    ) => {
        const snapshot = await fetchServerFeaturesSnapshot({
            serverUrl: claimRuntime.runtimeOrigin,
            token,
            redirect: claimRuntime.featuresRedirect,
            signal,
        });
        const verified = verifyTerminalAuthEnrollmentRuntime({ target: claimTarget, runtime: claimRuntime, snapshot });
        if (claimTarget !== target) assertResolvedHomeTargetIdentity(claimTarget, verified.homeServerIdentityId);
        const exactDescriptorObservation = resolveAuthenticatedExactHomeConnectionDescriptorObservation({
            snapshot,
            expectedHomeServerIdentityId: serverIdentityId,
        });
        authenticatedExactDescriptorObservation.current = exactDescriptorObservation;
        return snapshot;
    };
    const finishAuthentication = async (claim: TerminalClaim, claimRuntime: TerminalAuthEnrollmentRuntime, approvedByPerson = true): Promise<StoredCredentials> => {
        let credentials = claim.credentials;
        const exactDescriptorObservation = authenticatedExactDescriptorObservation.current
            ?? { kind: 'unavailable' as const };
        if (exactDescriptorObservation.kind === 'available') {
            const descriptor = exactDescriptorObservation.descriptor;
            const target = await resolveCurrentCliHomeTarget();
            assertResolvedHomeTargetIdentity(target, serverIdentityId);
            // Retain the authenticated identity at the existing credential scope,
            // including env-only enrollment, without moving credentials or focus.
            await adoptServerProfileHomeConnectionDescriptor({
                descriptor,
                expectedProfileId: target.profileId ?? configuration.activeServerId,
                createIfMissing: !target.profileId,
                webappUrl: configuration.webappUrl,
                observation: 'exact',
            });
        }
        await options.beforePersistCredential?.({ credentials, runtime: claimRuntime, approvedByPerson });
        if (claim.persist) credentials = await claim.persist();
        if (!target.descriptor) {
            // Signing in here is the person's choice of Home for this address, including a reinstalled one.
            // A profile that now has its own descriptor keeps using that instead.
            await saveHttpHomeIdentityId({
                serverId, serverUrl: claimRuntime.runtimeOrigin, homeServerIdentityId: serverIdentityId, replace: true,
            });
        }
        if (options.onAuthenticated) {
            await options.onAuthenticated({
                credentials,
                runtime: claimRuntime,
                approvedByPerson,
            });
        }
        return credentials;
    };

    const plan = keptEnrollment && (isInteractive || !runtime) ? await planCliHomeCertificateTarget({
        target: certificateTarget, keptApplicationUrl: keptEnrollment.applicationUrl, serverIdentityId,
    }) : undefined;
    if (!envMethod) {
        if (options.signal?.aborted) return cancelAuthentication();
        const certificate = await import('@/auth/cliHomeCertificateSignIn');
        const offered: Awaited<ReturnType<typeof certificate.readCliHomeCertificateMethods>> =
            !isInteractive || options.beforePersistCredential || options.retainedCredentialForMaterialRecovery || configuration.isDaemonProcess
            ? { methods: [], automatic: null }
            : await certificate.readCliHomeCertificateMethods({
                target: certificateTarget,
                plan,
                runtime: { runtimeOrigin: discoveryOrigin },
                redirect: keptEnrollment?.redirect,
                signal: options.signal,
            })
                .catch(error => {
                    if (options.signal?.aborted) return cancelAuthentication();
                    throw error;
                });
        if (isInteractive && offered.unavailable === 'destination_unavailable') console.log(certificateAddressUnavailable);
        const selectedApiUrl = configuration.apiServerUrl;
        const current = () => configuration.activeServerId === serverId && configuration.apiServerUrl === selectedApiUrl;
        const canonicalServerUrl = !keptDiscoveryOrigin && featuresSnapshot.status === 'ready'
            ? featuresSnapshot.features.capabilities.server.canonicalServerUrl ?? target.canonicalAuthUrl
            : target.canonicalAuthUrl;
        const finishHomeSignIn = async (result: Readonly<{
            token: string;
            opened: OpenTerminalProvisioningResponseResult;
            createdWith?: Uint8Array;
        }>, claimRuntime: TerminalAuthEnrollmentRuntime, approvedByPerson: boolean, claimTarget = target): Promise<StoredCredentials | null> => {
            const { token, opened, createdWith } = result;
            try {
                options.signal?.throwIfAborted();
                if (!current()) return null;
                await verifyClaimDestination(claimRuntime, token, options.signal, claimTarget);
                if (!current()) return null;
                const { prepareTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
                const prepared = await prepareTerminalEnrollmentCredential({
                    token, opened, runtimeOrigin: claimRuntime.runtimeOrigin, signal: options.signal,
                });
                const credentials = await finishAuthentication(prepared, claimRuntime, approvedByPerson);
                if (createdWith) await certificate.finishCreatedHomeAccountSetup({
                    token: credentials.token, secret: createdWith, runtimeOrigin: claimRuntime.runtimeOrigin,
                    canonicalServerUrl, serverIdentityId, redirect: claimRuntime.featuresRedirect, signal: options.signal,
                });
                return credentials;
            } finally {
                createdWith?.fill(0);
            }
        };
        const automaticAllowed = !options.requireManualSignIn && (offered.automatic || offered.oauthAutomatic);
        if (automaticAllowed && offered.oauthAutomatic && runtime) {
            const { signInWithAutomaticCliHomeOAuth } = await import('@/auth/cliHomeOAuthSignIn');
            const result = await signInWithAutomaticCliHomeOAuth({
                method: offered.oauthAutomatic, runtimeOrigin: runtime.runtimeOrigin, canonicalServerUrl,
                serverId, serverIdentityId, current, isInteractive, signal: options.signal,
            });
            if (result.kind === 'authenticated') return await finishHomeSignIn(result, runtime, false);
            if (options.signal?.aborted) return cancelAuthentication();
            if (!current()) return null;
            if (result.kind === 'restore') {
                console.log(`This account is encrypted. Approve this computer from another device or a browser, or use your recovery key with \`${readCliToolName()} auth recovery-key login\`.`);
            } else if (result.kind === 'keyless-disabled') {
                console.log('This Home does not let accounts without encryption sign in this way. Sign in another way, or ask the person who runs this Home.');
            } else if (result.kind === 'signup-disabled') {
                console.log(result.reason === 'username-required'
                    ? 'This Home needs a username. You can finish signing up in the Happier app or in a browser.'
                    : "This Home can't create your Account from the terminal with this sign-in method. Choose another way to continue.");
            } else if (result.kind === 'refused') {
                console.log('Browser sign-in could not finish. Choose another way to continue.');
            }
        }
        let automatic = automaticAllowed && isInteractive ? offered.automatic : null;
        if (!authMethod) authMethod = automatic ?? await selectAuthenticationMethod(offered.methods, options.signal);
        if (!authMethod) return cancelAuthentication();
        while (authMethod === 'certificate' || authMethod === 'certificate-enroll') {
            if (!offered.methods.includes(authMethod)) return cancelAuthentication();
            const result = await certificate.signInWithCliHomeCertificate({
                method: authMethod, target: certificateTarget, plan, runtime, serverId, serverIdentityId, canonicalServerUrl,
                automatic: automatic !== null, current, signal: options.signal,
                ...(isInteractive && automatic === null ? {
                    confirmGateway: async (address: string) => {
                        const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
                        return await promptConfirmYesNo(`This Home accepts certificates at ${address}. Use yours there?`, { default: 'no', signal: options.signal });
                    },
                } : {}),
            }).catch(error => {
                if (options.signal?.aborted) return cancelAuthentication();
                const code = readNormalizedConnectionErrorCode(error);
                if (error instanceof HomeClientCertificateUnavailableError
                    || error instanceof InvalidHomeProxyConfigurationError
                    || error instanceof CredentialRequestRedirectError
                    || (code !== null && isNativeHomeTlsErrorCode(code, true))) return { kind: 'refused' as const };
                throw error;
            });
            if (result.kind === 'authenticated') {
                // On first sign-in, the claim must identify the Home seen at first contact.
                const claimTarget = observed
                    ? { ...target, homeServerIdentityId: serverIdentityId, applicationUrl: result.runtime.runtimeOrigin }
                    : target;
                return await finishHomeSignIn(result.response, result.runtime, automatic === null, claimTarget);
            }
            if (result.kind === 'cancelled') return cancelAuthentication();
            if (result.kind === 'destination_unavailable' && result.gatewayUrl) {
                console.log(certificateGatewayNeeded(result.gatewayUrl));
                return null;
            }
            if (result.kind !== 'declined') {
                console.log(result.kind === 'restore'
                    ? `This certificate already has an encrypted account. Approve this computer from another device or a browser below, or stop here and use your recovery key with \`${readCliToolName()} auth recovery-key login\`.`
                    : result.kind === 'destination_unavailable'
                        ? certificateAddressUnavailable
                        : result.kind === 'connection_unavailable'
                            ? 'Can’t reach the Home for certificate sign-in. Try again or choose another way to continue.'
                            : 'This certificate can’t sign you in. Try again or choose another way to continue.');
            }
            automatic = null;
            authMethod = await selectAuthenticationMethod(offered.methods, options.signal);
            if (!authMethod) return cancelAuthentication();
        }
    }

    if (!runtime) {
        console.log(certificateGatewayNeeded(keptEnrollment?.kind === 'public_only' ? keptEnrollment.gatewayUrl : undefined));
        return null;
    }
    const authRuntimeOrigin = runtime.runtimeOrigin;
    // Generating ephemeral key
    const secret = new Uint8Array(randomBytes(32));
    const keypair = tweetnacl.box.keyPair.fromSecretKey(secret);
    const claimSecret = new Uint8Array(randomBytes(32));
    const claimSecretB64Url = Buffer.from(claimSecret).toString('base64url');
    const claimSecretHash = createHash('sha256').update(Buffer.from(claimSecret)).digest('base64url');
    let pairing = createTerminalPairingAuthentication({
        nowMs: Date.now(),
        randomBytes: (length) => new Uint8Array(randomBytes(length)),
    });

    // Create a new authentication request
    try {
        const publicKey = encodeBase64(keypair.publicKey);
        if (debugEnabled) {
            console.log(`[AUTH DEBUG] Sending auth request to: ${authRuntimeOrigin}/v1/auth/request`);
            console.log(`[AUTH DEBUG] Public key: ${publicKey.substring(0, 20)}...`);
        }
        const response = await createTerminalAuthRequest({
            runtime,
            publicKey,
            supportsV2: true,
            claimSecretHash,
            installationBindingCandidate: await buildTerminalInstallationBindingCandidate({
                pairingSecret: pairing.secret, terminalPublicKey: keypair.publicKey, homeServerIdentityId: serverIdentityId,
            }),
            headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            ...(options.signal ? { signal: options.signal } : {}),
        });
        pairing = applyTerminalAuthRequestExpiry(pairing, response);
        if (debugEnabled) {
            console.log(`[AUTH DEBUG] Auth request sent successfully`);
        }
    } catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        if (debugEnabled) {
            console.log(`[AUTH DEBUG] Failed to send auth request:`, projectSafeAuthError(error));
        }
        console.log('Failed to create authentication request, please try again later.');
        return null;
    }

    console.log(formatTerminalPairingExpiryNotice(pairing, resolveTerminalAuthWaitTimeoutMs()));

    const authContext: InteractiveTerminalAuthContext = {
        callerIntent: options.callerIntent ?? 'standalone',
        keypair,
        claimSecret: claimSecretB64Url,
        pairing,
        serverIdentityId,
        target,
        linkUrls: {
            serverUrl: inferredPublicUrl ?? configuration.publicServerUrl,
            webappUrl: (options.preferAdvertisedWebappUrl ? readServerAdvertisedUrls(featuresSnapshot)?.webappUrl : null)
                ?? (inferredPublicUrl
                    && !process.env.HAPPIER_WEBAPP_URL?.trim()
                    && configuration.webappUrl === resolveDefaultWebappUrl(configuration.serverUrl, configuration.buildDefaultProfile)
                    ? resolveDefaultWebappUrl(inferredPublicUrl, configuration.buildDefaultProfile)
                    : configuration.webappUrl),
        },
        runtime,
        ...(options.beforePersistCredential ? { deferCredentialPersistence: true } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.retainedCredentialForMaterialRecovery
            ? { retainedCredentialForMaterialRecovery: options.retainedCredentialForMaterialRecovery }
            : {}),
        verifyClaimDestination: (token, signal) => verifyClaimDestination(runtime, token, signal),
    };
    const claim = authMethod === 'mobile'
        ? await doMobileAuth(authContext)
        : authMethod === 'web'
            ? await doWebAuth(authContext)
            : await doBothAuth(authContext);
    return claim ? await finishAuthentication(claim, runtime) : null;
    } finally {
        await acquiredRuntime?.close();
    }
}

function toTerminalConnectPairingContext(pairing: TerminalPairingAuthentication): Readonly<{
    secretB64Url: string;
    createdAtMs: number;
    expiresAtMs: number;
}> {
    return {
        secretB64Url: Buffer.from(pairing.secret).toString('base64url'),
        createdAtMs: pairing.createdAtMs,
        expiresAtMs: pairing.expiresAtMs,
    };
}

function buildInteractiveTerminalConnectLinks(params: InteractiveTerminalAuthContext) {
    const common = {
        webappUrl: params.linkUrls.webappUrl,
        publicKeyB64Url: encodeBase64Url(params.keypair.publicKey),
        pairing: toTerminalConnectPairingContext(params.pairing),
        supportsTokenOnly: true,
        machineName: describeThisComputer(),
    } as const;
    return params.target.descriptor
        ? buildTerminalConnectLinks({
            ...common,
            homeConnectionDescriptor: params.target.descriptor,
        })
        : buildTerminalConnectLinks({
            ...common,
            serverUrl: params.linkUrls.serverUrl,
            verifiedApplicationUrl: params.target.applicationUrl,
            serverIdentityId: params.serverIdentityId,
        });
}

async function doBothAuth(params: InteractiveTerminalAuthContext): Promise<TerminalClaim | null> {
    const terminalLinks = buildInteractiveTerminalConnectLinks(params);
    const terminalMobileEmbedsServerUrl = terminalLinks.mobileUrl.includes('server=');

    console.log('\nAuthenticate this machine\n');
    console.log(`Home: ${configuration.serverUrl}\n`);
    printServerUrlReachabilityHint(params.linkUrls.serverUrl);
    console.log('Recommended: use the mobile app first. It makes linking additional devices easier.');
    console.log(PHONE_APPROVAL_NOTE);
    console.log('');
    console.log('Before you continue:');
    if (terminalMobileEmbedsServerUrl) {
        console.log('- Make sure your phone/browser can reach the server URL embedded in the QR/deep link');
        console.log('- The app/web UI may prompt you to switch servers automatically (because the link includes server=...)');
    } else {
        console.log('- Make sure your phone is already configured to the right server (Happier → Settings → Servers)');
        console.log('- Tip: set HAPPIER_PUBLIC_SERVER_URL to embed a shareable server URL in future QR codes');
    }
    console.log('- Sign in (or create an account)');
    console.log('- If you already have a Happier account on another device, sign in with that same account');
    console.log('');

    if (!terminalMobileEmbedsServerUrl) {
        printMobileLinkMissingServerUrlHint({ serverUrl: configuration.serverUrl, kind: 'terminalConnect' });
    }

    const printConfigureLinksRaw = String(process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS ?? '').trim().toLowerCase();
    const printConfigureLinks = ['1', 'true', 'yes', 'on'].includes(printConfigureLinksRaw);
    if (printConfigureLinks) {
        const configureLinks = buildConfigureServerLinks(params.linkUrls);
        console.log('Optional — Configure server in app/web (advanced)');
        console.log('Web (prefill + confirm):');
        console.log(configureLinks.webUrl);
        console.log('Mobile deep link:');
        console.log(configureLinks.mobileUrl);
        console.log('');
        if (!configureLinks.mobileUrl.includes('url=')) {
            printMobileLinkMissingServerUrlHint({ serverUrl: configuration.serverUrl, kind: 'configureServer' });
        }
    }

    console.log('Mobile (recommended)');
    await printTerminalMobilePairing(terminalLinks.mobileUrl);

    console.log('Web (fallback)');
    console.log('Open this URL in a browser where you are signed in to Happier:');
    console.log(terminalLinks.webUrl);
    console.log('');

    const noOpenRaw = (process.env.HAPPIER_NO_BROWSER_OPEN ?? '').toString().trim();
    const noOpen = Boolean(noOpenRaw) && noOpenRaw !== '0' && noOpenRaw.toLowerCase() !== 'false';
    if (!noOpen && process.stdout.isTTY) {
        try {
            await openBrowser(terminalLinks.webUrl);
        } catch {
            // best-effort
        }
    }

    return await waitForAuthentication(params);
}

/**
 * Display authentication method selector and return user choice
 */
async function selectAuthenticationMethod(
    certificateMethods: readonly CliHomeCertificateMethod[],
    signal?: AbortSignal,
): Promise<AuthMethod | null> {
    const [{ AuthSelector }, { render }, { default: React }] = await Promise.all([
        import('./ink/AuthSelector'),
        import('ink'),
        import('react'),
    ]);
    if (signal?.aborted) return null;
    const method = await new Promise<AuthMethod | null>((resolve) => {
        let hasResolved = false;
        let app: ReturnType<typeof render> | null = null;

        const finish = (value: AuthMethod | null): void => {
            if (hasResolved) return;
            hasResolved = true;
            signal?.removeEventListener('abort', onAbort);
            app?.unmount();
            resolve(value);
        };

        const onSelect = (method: AuthMethod) => {
            finish(method);
        };

        const onCancel = () => {
            finish(null);
        };

        const onAbort = (): void => finish(null);

        app = render(React.createElement(AuthSelector, { onSelect, onCancel, certificateMethods }), {
            exitOnCtrlC: false,
            patchConsole: false
        });
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });
    await cleanupStdinAfterInk({ stdin: process.stdin });
    return method;
}

async function printTerminalMobilePairing(mobileUrl: string): Promise<void> {
    console.log('Get Happier on your phone first:');
    console.log(`App Store: ${HAPPIER_APP_STORE_SHORT_URL}  Google Play: ${HAPPIER_GOOGLE_PLAY_SHORT_URL}`);
    console.log('');
    (await import('./qrcode')).displayQRCode(mobileUrl, { title: 'Scan this QR code with your Happier mobile app:' });
    console.log('\nMobile pairing link:');
    console.log(mobileUrl);
    console.log('');
}

/**
 * Handle mobile authentication flow
 */
async function doMobileAuth(params: InteractiveTerminalAuthContext): Promise<TerminalClaim | null> {
    console.log('\nConnect this computer\n');
    console.log(`Home: ${configuration.serverUrl}\n`);
    printServerUrlReachabilityHint(params.linkUrls.serverUrl);
    console.log('Approve this computer with Happier on your phone.');
    console.log(PHONE_APPROVAL_NOTE);
    console.log('If you already have a Happier account on another device, sign in with that same account.\n');

    const terminalLinks = buildInteractiveTerminalConnectLinks(params);
    const terminalMobileEmbedsServerUrl = terminalLinks.mobileUrl.includes('server=');

    const printConfigureLinksRaw = String(process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS ?? '').trim().toLowerCase();
    const printConfigureLinks = ['1', 'true', 'yes', 'on'].includes(printConfigureLinksRaw);
    if (printConfigureLinks) {
        const configureLinks = buildConfigureServerLinks(params.linkUrls);
        console.log('Optional — Configure server in app/web (advanced)');
        console.log('Web (prefill + confirm):');
        console.log(configureLinks.webUrl);
        console.log('Mobile deep link:');
        console.log(configureLinks.mobileUrl);
        console.log('');
        if (!configureLinks.mobileUrl.includes('url=')) {
            printMobileLinkMissingServerUrlHint({ serverUrl: configuration.serverUrl, kind: 'configureServer' });
        }
    }

    if (!terminalMobileEmbedsServerUrl) {
        printMobileLinkMissingServerUrlHint({ serverUrl: configuration.serverUrl, kind: 'terminalConnect' });
    }

    await printTerminalMobilePairing(terminalLinks.mobileUrl);

    return await waitForAuthentication(params, 'compact', {
        offer: 'Prefer a browser? Press Enter to use a browser instead.',
        show: () => openTerminalWebLink(terminalLinks.webUrl),
    });
}

async function openTerminalWebLink(webUrl: string): Promise<void> {
    const noOpenRaw = (process.env.HAPPIER_NO_BROWSER_OPEN ?? '').toString().trim();
    const noOpen = Boolean(noOpenRaw) && noOpenRaw !== '0' && noOpenRaw.toLowerCase() !== 'false';
    if (!noOpen) {
        console.log('Opening your browser...');

        const browserOpened = await openBrowser(webUrl);

        if (browserOpened) {
            console.log('✓ Browser opened');
        } else {
            console.log(BROWSER_NOT_OPENED_NOTE);
        }
    } else {
        console.log('Browser opening is disabled; use the link below from any browser.');
    }

    // I changed this to always show the URL because we got a report from
    // someone running happy inside the dev-box container image that they saw the
    // "Complete authentication in your browser window." but nothing opened.
    // https://github.com/slopus/happy/issues/19
    console.log(`\n${COPY_LINK_INTO_BROWSER_PROMPT}`);
    console.log(webUrl);
    console.log('');
}

/**
 * Handle web authentication flow
 */
async function doWebAuth(params: InteractiveTerminalAuthContext): Promise<TerminalClaim | null> {
    console.log('\nConnect this computer\n');
    console.log(`Home: ${configuration.serverUrl}\n`);
    printServerUrlReachabilityHint(params.linkUrls.serverUrl);
    console.log(`${PHONE_APPROVAL_NOTE}\n`);
    console.log('If you already have a Happier account on another device, sign in with that same account.\n');

    const terminalLinks = buildInteractiveTerminalConnectLinks(params);
    await openTerminalWebLink(terminalLinks.webUrl);
    console.log('Sign in to the same Happier account you use on your other devices, then approve this computer.');

    return await waitForAuthentication(params, 'planet', {
        offer: 'Prefer the mobile app? Press Enter to use your phone instead.',
        show: () => printTerminalMobilePairing(terminalLinks.mobileUrl),
    });
}

/**
 * Wait for authentication to complete and return credentials
 */
async function waitForAuthentication(
    params: InteractiveTerminalAuthContext,
    appearance: 'compact' | 'planet' = 'compact',
    /** The other way to approve this same request, shown when the person asks for it. */
    otherWay?: Readonly<{ offer: string; show: () => Promise<void> }>,
): Promise<TerminalClaim | null> {
    const waitTimeoutMs = resolveTerminalAuthWaitTimeoutMs();
    if (otherWay && process.stdin.isTTY) console.log(`${otherWay.offer}\n`);
    let steps = createStepPrinter({ appearance });
    const print = (...args: unknown[]): void => {
        steps.pause();
        console.log(...args);
    };
    steps.start('Waiting for authentication');
    const publicKey = encodeBase64(params.keypair.publicKey);
    const interrupt = new AbortController();
    const signal = params.signal ? AbortSignal.any([params.signal, interrupt.signal]) : interrupt.signal;
    const withdrawalCancellation = new AbortController();
    let withdrawal: Promise<void> | undefined;
    const throwIfCancelled = (): void => {
        if (signal.aborted) throw new AuthenticationCancelledError();
    };

    // Handle Ctrl-C during waiting
    const handleInterrupt = () => {
        if (withdrawal) {
            if (params.callerIntent === 'standalone') process.exit(0);
            withdrawalCancellation.abort();
            return;
        }
        withdrawal = declineTerminalAuthRequest({
            runtime: params.runtime, publicKey, signal: withdrawalCancellation.signal,
        }).catch(() => { /* The Home may already be unreachable or the request settled. */ });
        print('\n\nAuthentication cancelled.');
        interrupt.abort();
    };

    process.on('SIGINT', handleInterrupt);
    const stopListeningForOtherWay = otherWay ? onTerminalEnter(() => {
        steps.pause();
        // A code on screen must stay put, so the wait goes on in one line below it.
        steps = createStepPrinter();
        void otherWay.show().finally(() => { if (waiting) steps.start('Waiting for authentication'); });
    }) : null;
    let waiting = true;

    try {
        const pollIntervalMsRaw = Number(process.env.HAPPIER_AUTH_POLL_INTERVAL_MS ?? '');
        const pollIntervalMs = Number.isFinite(pollIntervalMsRaw) && pollIntervalMsRaw > 0 ? pollIntervalMsRaw : 1000;
        const waitDeadlineMs = waitTimeoutMs === null ? null : Date.now() + waitTimeoutMs;

        const remainingRequestTimeoutMs = (): number | undefined => {
            if (waitDeadlineMs === null) return undefined;
            return Math.max(1, waitDeadlineMs - Date.now());
        };
        const waitExpired = (): boolean => waitDeadlineMs !== null && Date.now() >= waitDeadlineMs;
        const printWaitExpired = (): void => {
            print('\n\nStopped waiting for the sign-in to be approved.');
            print(`Run \`${readCliToolName()} auth login\` again to create a new sign-in request.`);
        };
        const waitForNextPoll = async (): Promise<void> => {
            await setTimeoutAsync(pollIntervalMs, undefined, { signal, ref: !params.signal }).catch((error: unknown) => {
                throwIfCancelled();
                throw error;
            });
            throwIfCancelled();
        };

        while (!signal.aborted) {
            if (waitExpired()) {
                printWaitExpired();
                return null;
            }
            try {
                const tryFinalizeWithTokenAndEncryptedResponse = async (
                    token: string,
                    responseB64: string,
                    observedServerIdentityId: unknown,
                ): Promise<(TerminalClaim & Readonly<{ accountMlDsa65PublicKey?: Uint8Array }>) | null> => {
                    if (String(observedServerIdentityId ?? '').trim() !== params.serverIdentityId) {
                        print(
                            '\n\nThe authentication response came from a different Home identity. '
                            + `Credentials were not changed; run \`${readCliToolName()} auth login\` again for the intended Home.`,
                        );
                        return null;
                    }
                    try {
                        await params.verifyClaimDestination(token, signal);
                        throwIfCancelled();
                    } catch (error) {
                        throwIfCancelled();
                        if (error instanceof CredentialRequestRedirectError) throw error;
                        print(
                            '\n\nThe authentication response did not match the selected Home destination. '
                            + `Credentials were not changed; run \`${readCliToolName()} auth login\` again for the intended Home.`,
                        );
                        return null;
                    }
                    const r = decodeBase64(responseB64);
                    const opened = openTerminalProvisioningResponse({
                        payload: r,
                        terminalSecretKey: params.keypair.secretKey,
                        terminalPublicKey: params.keypair.publicKey,
                        pairing: params.pairing,
                        nowMs: Date.now(),
                        supportsTokenOnly: true,
                    });
                    if (opened.type === 'failure') {
                        print(`\n\n${opened.message}`);
                        return null;
                    }
                    const { accountMlDsa65PublicKey } = opened;

                    if (opened.type === 'tokenOnly') {
                        if (params.retainedCredentialForMaterialRecovery) {
                            print('\n\nThe approving device did not provide the encryption material required by this Home.');
                            return null;
                        }
                        const { prepareTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
                        const { persist } = await prepareTerminalEnrollmentCredential({
                            token, opened, runtimeOrigin: params.runtime.runtimeOrigin, signal,
                            ...(remainingRequestTimeoutMs() === undefined ? {} : { timeoutMs: remainingRequestTimeoutMs() }),
                        });
                        if (params.deferCredentialPersistence) {
                            const credentials = await prepareCredentialsTokenOnlyForServerId(configuration.activeServerId, { token }, { forSignIn: true });
                            return { credentials, persist, accountMlDsa65PublicKey };
                        }
                        return { credentials: await persist(), accountMlDsa65PublicKey };
                    }

                    const retainedCredential = params.retainedCredentialForMaterialRecovery;
                    const persistedToken = retainedCredential
                        ? (() => {
                            const retainedAccountId = readAccountIdFromToken(retainedCredential.token);
                            if (!retainedAccountId || readAccountIdFromToken(token) !== retainedAccountId) {
                                return null;
                            }
                            return retainedCredential.token;
                        })()
                        : token;
                    if (!persistedToken) {
                        print('\n\nThe approving device belongs to a different Account. Existing Home credentials were kept.');
                        return null;
                    }
                    if (opened.type === 'rotatedContent') {
                        const { prepareTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
                        // Current rotation custody requires this exact consumed pairing sign-in for the Machine ACK.
                        const { credentials, persist } = await prepareTerminalEnrollmentCredential({
                            token, opened, runtimeOrigin: params.runtime.runtimeOrigin, signal,
                            ...(remainingRequestTimeoutMs() === undefined ? {} : { timeoutMs: remainingRequestTimeoutMs() }),
                        });
                        return params.deferCredentialPersistence ? { credentials, persist, accountMlDsa65PublicKey }
                            : { credentials: await persist(), accountMlDsa65PublicKey };
                    }
                    const { prepareTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
                    const { credentials, persist } = await prepareTerminalEnrollmentCredential({
                        token: persistedToken, opened, runtimeOrigin: params.runtime.runtimeOrigin, signal,
                        ...(remainingRequestTimeoutMs() === undefined ? {} : { timeoutMs: remainingRequestTimeoutMs() }),
                    });
                    return params.deferCredentialPersistence ? { credentials, persist, accountMlDsa65PublicKey }
                        : { credentials: await persist(), accountMlDsa65PublicKey };
                };

                {
                    let statusRes: any;
                    try {
                        statusRes = { data: await readTerminalAuthRequestStatus({
                            runtime: params.runtime,
                            publicKey,
                            headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                            timeoutMs: remainingRequestTimeoutMs(),
                            signal,
                        }) };
                        throwIfCancelled();
                    } catch (e: any) {
                        const code = e?.response?.status;
                        if (code === 404) {
                            print('\n\nThis Home runs an older Happier that can\'t connect this computer. Update the Home and try again.');
                            return null;
                        }
                        if (isRetryableHomeOperationError(e)) {
                            await waitForNextPoll();
                            continue;
                        }
                        throw e;
                    }

                    const status = statusRes.data?.status;
                    if (status === 'not_found') {
                        print(`\n\nAuthentication request expired. Please run \`${readCliToolName()} auth login\` again.`);
                        return null;
                    }

                    if (status === 'authorized') {
                        try {
                            const claimRes = { data: await claimTerminalAuthRequest({
                                runtime: params.runtime,
                                publicKey,
                                claimSecret: params.claimSecret,
                                headers: buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                                timeoutMs: remainingRequestTimeoutMs(),
                                signal,
                            }) };
                            throwIfCancelled();

                            const claimData = claimRes?.data;
                            if (!claimData || typeof claimData !== 'object' || Array.isArray(claimData)) {
                                print('\n\nUnexpected response from server. Please try again.');
                                return null;
                            }
                            const claim = claimData as Record<string, unknown>;
                            if (claim.state !== 'authorized') {
                                await waitForNextPoll();
                                continue;
                            }

                            if (typeof claim.token !== 'string' || typeof claim.response !== 'string') {
                                print('\n\nUnexpected response from server. Please try again.');
                                return null;
                            }

                            const token = claim.token;
                            const responseB64 = claim.response;
                            const finalized = await tryFinalizeWithTokenAndEncryptedResponse(
                                token,
                                responseB64,
                                claim.serverIdentityId,
                            );
                            if (!finalized) return null;
                            await recordPairedInstallationBinding({
                                binding: claim.installationBinding, token, homeServerIdentityId: params.serverIdentityId,
                                accountMlDsa65PublicKey: finalized.accountMlDsa65PublicKey,
                            });
                            return finalized;
                        } catch (e: any) {
                            const code = e?.response?.status;
                            const err = e?.response?.data?.error;
                            if (code === 410 && (err === 'expired' || err === 'consumed')) {
                                const message =
                                    err === 'consumed'
                                        ? `Authentication request was already claimed. Please run \`${readCliToolName()} auth login\` again.`
                                        : `Authentication request expired. Please run \`${readCliToolName()} auth login\` again.`;
                                print(`\n\n${message}`);
                                return null;
                            }
                            if (code === 404 || (code === 400 && err === 'claim_not_supported') || (code === 409 && err === 'claim_not_supported')) {
                                print('\n\nThis Home runs an older Happier that can\'t connect this computer. Update the Home and try again.');
                                return null;
                            }
                            throw e;
                        }
                    }
                }
            } catch (error) {
                if (error instanceof CredentialRequestRedirectError || error instanceof StoredSignInAddressConflictError) throw error;
                throwIfCancelled();
                if (error instanceof AuthenticationCancelledError) throw error;
                if (error instanceof TerminalAuthRequestDeclinedError) throw new AuthenticationDeclinedError(error);
                if (waitExpired()) {
                    printWaitExpired();
                    return null;
                }
                print('\n\nFailed to check authentication status. Please try again.');
                return null;
            }

            if (waitExpired()) {
                printWaitExpired();
                return null;
            }

            await waitForNextPoll();
        }
    } finally {
        waiting = false;
        stopListeningForOtherWay?.();
        steps.pause();
        await withdrawal;
        process.off('SIGINT', handleInterrupt);
        if (withdrawal && params.callerIntent === 'standalone') process.exit(0);
    }

    throwIfCancelled();
    return null;
}

export async function ensureMachineIdForCredentials(
    credentials: StoredCredentials,
    opts?: { forceNew?: boolean; initialMachineId?: string },
): Promise<{ machineId: string }> {
    // Session commands can enter here directly after reading private requester
    // custody. Their admitted Machine never selects the custodian's global one.
    const requester = credentials.requesterSessionCredentialScope?.requesterSession;
    if (requester) return { machineId: requester.attribution.machineId };
    if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) {
        throw new Error('requester_session_credentials_unavailable');
    }

    const accountId = readAccountIdFromToken(credentials.token);

    let previousAccountId: string | null = null;
    let activeServerIdForLog: string | null = null;
    if (accountId) {
        try {
            activeServerIdForLog = activeMachineRegistrationServerId();
            previousAccountId = (await readMachineRegistration(activeServerIdForLog)).accountId?.trim() ?? null;
        } catch {
            // best-effort only
        }
    }

    const ensured = await ensureLocalMachineId({
        accountId,
        forceNew: Boolean(opts?.forceNew) && !accountId,
        initialMachineId: opts?.initialMachineId,
    });
    if (accountId && previousAccountId && previousAccountId !== accountId) {
        logger.info(
            `[AUTH] tokenSub changed for server=${activeServerIdForLog ?? 'unknown'} machineId=${ensured.machineId} (account ids redacted)`,
        );
    }

    return ensured;
}


type MachineSignInRePairTarget = Readonly<{
    serverId: string;
    accountId: string;
    machineId: string;
    installation: MachineInstallationIdentityV1;
}>;

export async function resolveMachineSignInRePairTarget(): Promise<MachineSignInRePairTarget> {
    if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) {
        throw new MachineSignInRePairUnavailableError('Run this command from this installation’s own terminal.');
    }
    const serverId = activeMachineRegistrationServerId();
    const registration = await readMachineRegistration(serverId);
    const accountId = registration.accountId?.trim();
    const machineId = resolveRegisteredMachineId(registration);
    const retained = await readStoredCredentialCustodyForServerId(serverId);
    // Whether the Home knows this Machine is the Home's answer: a computer from 0.2 never recorded a confirmation.
    if (!accountId || !machineId || registration.machineId?.trim() !== machineId
        || (retained && readAccountIdFromToken(retained.token) !== accountId)) {
        throw new MachineSignInRePairUnavailableError('This computer has no matching Machine registration for this Home.');
    }
    let installation: MachineInstallationIdentityV1 | null;
    try {
        installation = readInstallationIdentityIfExistsSync();
    } catch {
        installation = null;
    }
    if (!installation) throw new MachineSignInRePairUnavailableError('This computer has no usable installation identity.');
    return { serverId, accountId, machineId, installation };
}

/** The new sign-in must belong to the Account and selected Home of the Machine it re-pairs. */
export function assertMachineSignInRePairMatches(rePair: MachineSignInRePairTarget, token: string): void {
    if (activeMachineRegistrationServerId() !== rePair.serverId || readAccountIdFromToken(token) !== rePair.accountId) {
        throw new MachineSignInRePairUnavailableError('Approve the request from the Account that owns this Machine on the selected Home.');
    }
}

/**
 * The Machine an approved pairing may move to its new sign-in: the one this installation already holds on the selected
 * Home, approved from the same Account. Null leaves the pairing to ordinary registration.
 */
export async function resolveApprovedMachineSignInRePair(token: string): Promise<MachineSignInRePairTarget | null> {
    try {
        const rePair = await resolveMachineSignInRePairTarget();
        assertMachineSignInRePairMatches(rePair, token);
        return rePair;
    } catch (error) {
        if (error instanceof MachineSignInRePairUnavailableError) return null;
        throw error;
    }
}

type AuthAndMachineSetupOptions = Readonly<{
    /** Session dispatch applies the selected Agent policy before daemon startup. */
    deferDaemonAutostart?: boolean;
    callerIntent?: AuthCallerIntent;
    explicitSignIn?: true;
    requireManualSignIn?: true;
    preferAdvertisedWebappUrl?: true;
    requireAccountMaterial?: boolean;
    rePair?: MachineSignInRePairTarget;
    signal?: AbortSignal;
}>;

type MachineRegistrationMode = 'immediate' | 'deferred-to-daemon-runtime';

async function authAndPrepareMachineIfNeeded(
    opts: AuthAndMachineSetupOptions,
    machineRegistrationMode: MachineRegistrationMode,
    persistedCredentials?: StoredCredentials | null,
): Promise<{
    credentials: StoredCredentials;
    machineId: string;
}> {
    opts.signal?.throwIfAborted();
    logger.debug('[AUTH] Starting auth and machine setup...');

    // Step 1: Handle authentication
    // An obsolete stored bearer means signing in again; this flow's login replaces it.
    let credentials = opts.rePair ? null : persistedCredentials;
    if (credentials === undefined) {
        credentials = await readStoredCredentials().catch(returnNullOnCliReloginRequired);
    }
    let machineSetup: Readonly<{ machineId: string }> | null = null;
    let accountMaterialRecoveryRequired = false;

    if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) {
        // The private-custody reader already validates this child's exact Home
        // and Session. It runs on the admitted Machine, without selecting or
        // registering a new requester Machine in the custodian's settings.
        if (!credentials) throw new Error('requester_session_credentials_unavailable');
        return { credentials, ...await ensureMachineIdForCredentials(credentials) };
    }

    const usesAuthenticatedRuntime = opts.requireAccountMaterial === true || machineRegistrationMode === 'immediate';
    const selection = credentials && usesAuthenticatedRuntime
        ? await resolveCurrentCliHomeTargetWithProfile().catch(error => {
            if (opts.requireAccountMaterial === true) throw error;
            return null;
        }) : null;
    const keptEnrollment = selection?.keptEnrollment;
    if (keptEnrollment?.kind === 'public_only') {
        if (!opts.explicitSignIn || opts.requireAccountMaterial === true) {
            throw new TerminalAuthEnrollmentVerificationError(
                'HOME_CREDENTIAL_DESTINATION_UNVERIFIED', certificateGatewayNeeded(keptEnrollment.gatewayUrl),
            );
        }
        // Keep the on-disk sign-in until the person completes a new sign-in.
        credentials = null;
    } else if (credentials && usesAuthenticatedRuntime) {
        const authenticatedCredentials = credentials;
        const target = selection?.target;
        const acquired = target?.descriptor ? await acquireTerminalAuthEnrollmentRuntime(
            target, target.preferredTransport, opts.signal, keptEnrollment?.kind === 'https' ? 'standard_only' : undefined,
            keptEnrollment?.redirect,
        ) : null;
        if (acquired && !acquired.ok) {
            throw new Error('Unable to reach the selected Home through an authenticated enrollment carrier');
        }
        try {
            const runtimeOrigin = acquired?.runtime.runtimeOrigin ?? resolveServerHttpBaseUrl();
            if (target && acquired) {
                const snapshot = await fetchServerFeaturesSnapshot({
                    serverUrl: runtimeOrigin,
                    token: authenticatedCredentials.token,
                    redirect: acquired.runtime.featuresRedirect,
                    ...(opts.signal ? { signal: opts.signal } : {}),
                });
                verifyTerminalAuthEnrollmentRuntime({ target, runtime: acquired.runtime, snapshot });
            }
            if (opts.requireAccountMaterial === true) {
                const mode = await readAccountEncryptionModeOnce({
                    credentials: authenticatedCredentials,
                    request: async () => {
                        const response = await fetchWithCredentialRedirectRefusal(`${runtimeOrigin.replace(/\/+$/u, '')}/v1/account/encryption`, {
                            headers: { Authorization: `Bearer ${authenticatedCredentials.token}` },
                            ...(opts.signal ? { signal: opts.signal } : {}),
                        }, fetchWithConfiguredHomeTransport);
                        return { status: response.status, data: await response.json().catch(() => null) };
                    },
                });
                if (mode.kind !== 'resolved') {
                    throw new Error('Selected Home encryption mode is unavailable');
                }
                accountMaterialRecoveryRequired = mode.mode === 'e2ee'
                    && !hasUsableAccountSettingsEncryptionMaterial(authenticatedCredentials);
            }
            if (!accountMaterialRecoveryRequired && machineRegistrationMode === 'immediate') {
                machineSetup = await registerMachineWithAuthenticatedHomeRuntime({
                    credentials: authenticatedCredentials, runtimeOrigin,
                });
            }
        } finally {
            if (acquired) await acquired.close();
        }
    }

    if (!credentials || accountMaterialRecoveryRequired) {
        if (!credentials && !opts.explicitSignIn && await hasDeliberateHomeSignOut(configuration.activeServerId)) {
            throw new Error(`You are signed out of this Home. Run ${readCliToolName()} auth login to continue.`);
        }
        logger.debug('[AUTH] No credentials found, starting authentication flow...');
        const retainedCredentialForMaterialRecovery = credentials && opts.requireAccountMaterial === true
            ? credentials
            : null;
        const onAuthenticated = async ({ credentials: issuedCredentials, runtime, approvedByPerson }: AuthenticatedTerminal) => {
            opts.signal?.throwIfAborted();
            if (approvedByPerson) console.log('Approved. Setting up this computer…');
            machineSetup = machineRegistrationMode === 'immediate'
                ? await registerMachineWithAuthenticatedHomeRuntime({
                    credentials: issuedCredentials,
                    forceNew: true,
                    runtimeOrigin: runtime.runtimeOrigin,
                    rePair: opts.rePair,
                    ...(approvedByPerson ? { approvedPairing: true } : {}),
                })
                : await ensureMachineIdForCredentials(issuedCredentials, { forceNew: true });
        };
        const authResult = await doAuth({
            callerIntent: opts.callerIntent,
            ...(opts.requireManualSignIn ? { requireManualSignIn: true } : {}),
            ...(opts.preferAdvertisedWebappUrl ? { preferAdvertisedWebappUrl: true } : {}),
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(retainedCredentialForMaterialRecovery ? { retainedCredentialForMaterialRecovery } : {}),
            ...(opts.rePair ? { beforePersistCredential: onAuthenticated } : { onAuthenticated }),
        });
        if (!authResult) {
            throw new Error('Authentication failed or was cancelled');
        }
        credentials = authResult;
    } else if (machineRegistrationMode === 'deferred-to-daemon-runtime') {
        machineSetup = await ensureMachineIdForCredentials(credentials);
    }

    if (!machineSetup) {
        throw new Error(
            machineRegistrationMode === 'immediate'
                ? 'Machine registration did not complete'
                : 'Machine identity preparation did not complete',
        );
    }

    if (machineRegistrationMode === 'deferred-to-daemon-runtime') {
        rehydrateRelayScopeEnvFromConfiguration();
    }

    if (
      machineRegistrationMode === 'immediate'
      && !opts.deferDaemonAutostart
      && shouldAutoStartDaemonAfterAuth({
        env: process.env,
        isDaemonProcess: configuration.isDaemonProcess,
        startedBy: 'terminal',
        callerIntent: opts.callerIntent,
      })
    ) {
      try {
        await ensureDaemonRunningForSessionCommand();
      } catch (e) {
        // Non-fatal: the session can still run without daemon, but remote spawn/control will be degraded.
        logger.debug('[AUTH] Failed to auto-start daemon (non-fatal)', e);
      }
    }

    return { credentials, machineId: machineSetup.machineId };
}

/**
 * Ensure terminal authentication and synchronous machine registration.
 * This replaces the onboarding flow and ensures everything is ready.
 */
export async function authAndSetupMachineIfNeeded(opts: AuthAndMachineSetupOptions = {}): Promise<{
    credentials: StoredCredentials;
    machineId: string;
}> {
    return await authAndPrepareMachineIfNeeded(opts, 'immediate');
}

/**
 * Prepare local daemon identity without registering it over the network.
 * Daemon registration and retry ownership begins after bootstrap state is published.
 */
export async function authAndPrepareDaemonMachineIfNeeded(
    persistedCredentials?: StoredCredentials | null,
    admitted?: Readonly<{ machineId: string; credentials: StoredCredentials }>,
): Promise<{
    credentials: StoredCredentials;
    machineId: string;
}> {
    if (admitted) {
        rehydrateRelayScopeEnvFromConfiguration();
        return admitted;
    }
    return await authAndPrepareMachineIfNeeded({}, 'deferred-to-daemon-runtime', persistedCredentials);
}

export async function registerMachineWithAuthenticatedHomeRuntime(input: Readonly<{
    credentials: StoredCredentials;
    forceNew?: boolean;
    runtimeOrigin: string;
    rePair?: MachineSignInRePairTarget;
    newMachineRecoveryProof?: Parameters<ApiClient['getOrCreateMachine']>[0]['newMachineRecoveryProof'];
    /** A person just approved this sign-in, now stored, for this computer: its Machine may move to it when the Home asks. */
    approvedPairing?: true;
}>): Promise<Readonly<{ machineId: string }>> {
    return await runWithServerHttpBaseUrl(input.runtimeOrigin, async () => {
        if (input.rePair) assertMachineSignInRePairMatches(input.rePair, input.credentials.token);
        const machineId = input.rePair?.machineId ?? (await ensureMachineIdForCredentials(input.credentials, {
            forceNew: input.forceNew,
        })).machineId;
        logger.debug(`[AUTH] Machine ID: ${machineId}`);
        rehydrateRelayScopeEnvFromConfiguration();
        const api = await ApiClient.create(input.credentials);
        const approvedRePair = input.approvedPairing && !input.rePair
            ? await resolveApprovedMachineSignInRePair(input.credentials.token) : null;
        const registration = await ensureMachineRegistered({
            api,
            machineId,
            metadata: initialMachineMetadata,
            caller: 'auth.login',
            ...(input.newMachineRecoveryProof ? { newMachineRecoveryProof: input.newMachineRecoveryProof } : {}),
            ...(input.rePair ? { rePairInstallation: input.rePair.installation } : {}),
            ...(approvedRePair ? { approvedRePairInstallation: approvedRePair.installation, approvedSignInStored: true } : {}),
        });
        return { machineId: registration.machineId };
    });
}
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
