import type { ProjectedAuthenticationCatalog } from '@happier-dev/cli-common/authentication/authMethodCatalog';
import type { HomeTargetInput } from '@happier-dev/cli-common/homeTarget';

import type { AccountDirectoryAuthenticationAction, VerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { omitChosenCertificateSignUp, selectAccountServiceEntryActions, selectOAuthEntryActions, type HomeAuthenticationExecution } from '@/auth/capabilities/authMethodCapabilities';
import type { HomeCertificateSignInSource } from '@/auth/flows/homeCertificateSignIn';

type CatalogMethod = ProjectedAuthenticationCatalog['methods'][number];
type CatalogAction = CatalogMethod['enabledActions'][number];

export type WelcomeAuthenticationMethod =
    | Readonly<{
        method: CatalogMethod;
        action: CatalogAction;
        execution: HomeAuthenticationExecution;
        authority: Readonly<{ purpose: 'home'; target: HomeTargetInput }>;
        intendedHome: HomeTargetInput | null;
        certificateSource?: HomeCertificateSignInSource;
    }>
    | Readonly<{
        method: CatalogMethod;
        action: CatalogAction;
        execution: AccountDirectoryAuthenticationAction['execution'];
        authority: Readonly<{ purpose: 'account_service'; service: VerifiedAccountServiceAuthority }>;
        intendedHome: HomeTargetInput | null;
    }>;

/**
 * `login` is the Login door: "Login — I already use Happier" beside First time here on a first run,
 * "Login — let's get back to it" leading on a returning device. As a method it names the way this
 * device signed in last time (`lastUsed`), or the Home's first way in when that is no longer offered.
 */
export type WelcomeAction =
    | Readonly<{ kind: 'authenticate'; request: WelcomeAuthenticationMethod; labelRole: 'new_here' | 'new_account' | 'method'; emailProvision?: WelcomeAuthenticationMethod }>
    | Readonly<{ kind: 'authenticate'; request: WelcomeAuthenticationMethod; labelRole: 'login'; lastUsed: boolean; emailProvision?: WelcomeAuthenticationMethod }>
    | Readonly<{ kind: 'scan_or_paste_home'; labelRole: 'login' | 'method' }>
    | Readonly<{ kind: 'choose_home' }>
    | Readonly<{ kind: 'choose_sign_in_service' }>
    | Readonly<{ kind: 'open_terminal_link' }>
    | Readonly<{ kind: 'use_service_as_home'; name: string; url: string }>
    | Readonly<{ kind: 'open_organization_team'; organization: string }>
    | Readonly<{ kind: 'create_personal_home' }>
    | Readonly<{ kind: 'run_own_home' }>;

export type WelcomeEntryModel = Readonly<{
    heading: 'first_time' | 'returning';
    chooseHomeDestination: 'direct' | 'picker';
    homeCorner?: Readonly<{ kind: 'default' } | { kind: 'selected'; address: string }>;
    homeChangeLocked: boolean;
    showWaysHeading: boolean;
    showKeyProvisioningIntro: boolean;
    hasLoginDoor: boolean;
    restore: Readonly<{
        title: 'welcome.welcomeSecondaryButton' | 'welcome.welcomeReturningLoginButton' | 'connect.scanExistingHomeQrTitle' | 'connect.usePairingLinkTitle';
        subtitle: 'welcome.loginSubtitleKeyFirst' | 'welcome.loginSubtitleLinkFirst' | 'welcome.welcomeSecondarySubtitle' | 'connect.pairingLinkRequired';
        icon: 'link' | 'qr-code';
    }>;
    /** Only notices about the effective Home target belong in this entry. */
    showHomeStatus: boolean;
    /** The first catalog is still loading: the primary door keeps its place until the ways in are known. */
    primaryDoorPending?: boolean;
    /** The actions are one Home's ways in as a single list to choose from (context `ways`), not doors and quiet ways. */
    waysList?: true;
    targetContext?: Readonly<{ label: string }>;
    /** The offered providers through which this Home makes new Accounts without end-to-end encryption, and no other kind. */
    plainSignUpMethods?: readonly CatalogMethod[];
    actions: readonly Readonly<{
        id: string;
        emphasis: 'primary' | 'secondary' | 'tertiary';
        action: WelcomeAction;
    }>[];
    notice?: Readonly<{
        kind: 'service_loading' | 'service_unavailable' | 'service_unsupported' | 'service_methodless';
        serviceName: string | null;
        hasUsableHomeMethods: boolean;
    }>;
}>;

export type ComposeWelcomeEntryModelInput = Readonly<{
    target:
        | Readonly<{ kind: 'none' }>
        | Readonly<{ kind: 'selected_service'; label: string }>
        | Readonly<{ kind: 'explicit_home' | 'selected_home'; home: HomeTargetInput; label: string }>;
    homeMethods: readonly WelcomeAuthenticationMethod[];
    preferredSignInMethods?: Readonly<{ home?: string; accountService?: string }>;
    /** No Home or service catalog has settled on this welcome yet; `homeMethods` is empty until one does. */
    catalogFirstLoad?: boolean;
    /** Decision from the exact Home observation, including the client's pairing policy. */
    homePairingAvailable?: boolean;
    /** The organization whose policy names a Team on this Home; the Team's own sign-in then leads. */
    organizationTeam?: string;
    /** The host and port of an explicitly selected custom Home. */
    selectedHomeAddress?: string;
    /**
     * Exact identity the Home methods were observed from. When known, it takes
     * precedence over matching endpoint evidence for same-server dedupe.
     */
    observedHomeServerIdentityId?: string;
    /** An admitted Home catalog observed at the exact selected service endpoint, never a fallback Home. */
    observedHomeAtServiceEndpoint?: Readonly<{ home: HomeTargetInput; label: string }>;
    /**
     * `ways`: one Home's ways in as one list (the Add a Home sheet's Sign in): every direct way and a new account, the
     * way this device used last first on a returning device, the new account first on a first one.
     */
    context:
        | Readonly<{ kind: 'home' | 'restore' | 'ways' }>
        | Readonly<{ kind: 'team' | 'invitation'; label: string; dominantActionId: string | null }>;
    terminalWaiting?: boolean;
    allowedNavigation: Readonly<{
        changeHome: boolean;
        selectService: boolean;
        scanOrPasteHome: boolean;
        openTerminalLink?: boolean;
        createPersonalHome: boolean;
    }>;
    serviceCatalogState:
        | Readonly<{ kind: 'not_offered' }>
        | Readonly<{ kind: 'loading'; hintName?: string }>
        | Readonly<{
            kind: 'ready';
            authority: VerifiedAccountServiceAuthority;
            name: string;
            methods: readonly WelcomeAuthenticationMethod[];
        }>
        | Readonly<{ kind: 'unavailable' | 'unsupported' | 'methodless'; hintName?: string }>;
    userHistory: 'first_time' | 'returning';
    placement?: Readonly<{
        hasHome: boolean;
        canConnectDirectly: boolean;
        platform: 'phone' | 'computer';
        canScanQr: boolean;
        canShowQr: boolean;
        serviceHome?: Readonly<{ name: string; url: string }>;
    }>;
    /** Catalog method id of this device's last successful sign-in; absent when nothing is recorded. */
    lastSignInMethodId?: string | null;
}>;

function targetIdentity(target: HomeTargetInput | null): string {
    if (!target) return 'none';
    if (target.kind === 'saved_profile') return `profile:${target.profileRef}`;
    if (target.kind === 'https_url') return `url:${target.url}`;
    return `descriptor:${target.descriptor.homeServerIdentityId}:${target.authority}`;
}

function methodAction(request: WelcomeAuthenticationMethod, labelRole: 'new_here' | 'method' = 'method'): WelcomeAction {
    return { kind: 'authenticate', request, labelRole };
}

/** The external provider a catalog row signs in with, if it is one. */
function oauthProviderOf(row: WelcomeAuthenticationMethod): string | null {
    return row.execution.kind === 'oauth' ? row.execution.providerId : null;
}

/** What the Home says about a provider's new Accounts: sign-up without a key, and no sign-up with one to choose instead. */
function isPlainSignUpOnly(homeMethods: readonly WelcomeAuthenticationMethod[], providerId: string): boolean {
    const signUps = homeMethods.filter((row) => row.action.id === 'provision' && oauthProviderOf(row) === providerId);
    return signUps.length > 0 && signUps.every((row) => row.action.mode === 'keyless');
}

function isRecordedMethod(row: WelcomeAuthenticationMethod, methodId: string): boolean {
    if (row.action.id === 'provision') return false;
    return row.method.id === methodId || (row.execution.kind === 'oauth' && row.execution.providerId === methodId);
}

function actionIdentity(action: WelcomeAction): string {
    if (action.kind !== 'authenticate') return action.kind;
    const request = action.request;
    const authority = request.authority.purpose === 'home'
        ? `home:${targetIdentity(request.authority.target)}`
        : `service:${request.authority.service.serverIdentityId}:${request.authority.service.endpointUrl}`;
    return [authority, request.authority.purpose, request.method.id, request.action.id, request.action.mode, targetIdentity(request.intendedHome)].join('|');
}

function executionEquivalent(
    home: WelcomeAuthenticationMethod['execution'],
    service: WelcomeAuthenticationMethod['execution'],
): boolean {
    if (home.kind !== service.kind) return false;
    if (home.kind === 'oauth' && service.kind === 'oauth') {
        return home.providerId === service.providerId && home.mode === service.mode;
    }
    return true;
}

function preferCatalogSignIn(
    rows: readonly WelcomeAuthenticationMethod[],
    preferredMethodId: string | undefined,
): readonly WelcomeAuthenticationMethod[] {
    if (!preferredMethodId) return rows;
    const firstLogin = rows.findIndex((row) => row.action.id === 'login');
    if (firstLogin < 0) return rows;
    const preferred = rows.findIndex((row) => row.action.id === 'login' && isRecordedMethod(row, preferredMethodId));
    if (preferred <= firstLogin) return rows;
    return [...rows.slice(0, firstLogin), rows[preferred]!, ...rows.slice(firstLogin, preferred), ...rows.slice(preferred + 1)];
}

function withoutProvision(rows: readonly WelcomeAuthenticationMethod[]): readonly WelcomeAuthenticationMethod[] {
    return rows.filter((row) => row.action.id !== 'provision');
}

/**
 * Same-server dual-role dedupe: on a `self` deployment the Home and its own
 * sign-in service advertise the same methods. While the Home identity is
 * pending, use the observed Home at the service endpoint. Keep the direct Home
 * row when method/action/mode/execution also match.
 */
function withoutSameServerDuplicates(
    input: ComposeWelcomeEntryModelInput,
): readonly WelcomeAuthenticationMethod[] {
    if (input.serviceCatalogState.kind !== 'ready') return [];
    const service = input.serviceCatalogState;
    const sameServer = input.observedHomeServerIdentityId === undefined
        ? input.observedHomeAtServiceEndpoint !== undefined
        : service.authority.serverIdentityId === input.observedHomeServerIdentityId;
    if (!sameServer) return service.methods;
    return service.methods.filter((row) => !input.homeMethods.some((home) => (
        home.method.id === row.method.id
        && home.action.id === row.action.id
        && home.action.mode === row.action.mode
        && executionEquivalent(home.execution, row.execution)
    )));
}

/** A door someone walks through stays a card; everything else is a quiet way in beneath the doors. */
function emphasisOf(action: WelcomeAction, hasAuthentication: boolean): 'secondary' | 'tertiary' {
    if (action.kind === 'create_personal_home' || action.kind === 'run_own_home' || action.kind === 'open_organization_team') return 'secondary';
    if ((action.kind === 'authenticate' || action.kind === 'scan_or_paste_home') && action.labelRole !== 'method') return 'secondary';
    if (!hasAuthentication && (action.kind === 'choose_home' || action.kind === 'choose_sign_in_service')) return 'secondary';
    return 'tertiary';
}

export function composeWelcomeEntryModel(input: ComposeWelcomeEntryModelInput): WelcomeEntryModel {
    // A verified Home without account sign-in still offers its own key/recovery
    // methods. Only same-endpoint evidence can resolve a mistaken service entry;
    // an unsupported foreign service must never retarget the focused Home.
    if ((input.target.kind === 'none' || input.target.kind === 'selected_service')
        && input.serviceCatalogState.kind === 'unsupported' && input.observedHomeAtServiceEndpoint) {
        input = { ...input, target: { kind: 'selected_home', ...input.observedHomeAtServiceEndpoint } };
    }
    // A service offer without a chosen Home supersedes the unrelated seeded
    // Home. An explicit service choice does so even on a dual-role endpoint,
    // including while discovery is loading or unavailable.
    const sameServer = input.serviceCatalogState.kind === 'ready'
        && input.observedHomeServerIdentityId !== undefined
        && input.serviceCatalogState.authority.serverIdentityId === input.observedHomeServerIdentityId;
    const showHomeStatus = input.target.kind !== 'selected_service'
        && (input.target.kind !== 'none' || input.serviceCatalogState.kind === 'not_offered' || sameServer);
    if (!showHomeStatus) input = { ...input, homeMethods: [], observedHomeServerIdentityId: undefined };
    const homeMethods = selectOAuthEntryActions(input.homeMethods);
    const listedOnce = omitChosenCertificateSignUp(homeMethods, (row) => ({
        methodId: row.method.id, actionId: row.action.id, mode: row.action.mode,
    }));
    // A certificate that leads a new person to either kind of Account is also their way to start here.
    const certificateEntry = homeMethods.some((row) => row.execution.kind === 'mtls' && row.action.id === 'provision'
        && row.action.mode !== 'keyless' && !listedOnce.includes(row))
        ? homeMethods.find((row) => row.execution.kind === 'mtls' && row.action.id === 'login')
        : undefined;
    const homeProvision = homeMethods.filter((row) => row.action.id === 'provision'
        && !(certificateEntry && row.execution.kind === 'mtls'));
    // Certificate linking belongs to the signed-in Account Security flow.
    const homeDirect = preferCatalogSignIn(
        homeMethods.filter(({ action, execution }) => action.id !== 'provision' && !(action.id === 'connect' && execution.kind === 'mtls')),
        input.preferredSignInMethods?.home,
    );
    const offeredByService = withoutSameServerDuplicates(input);
    const serviceMethods = preferCatalogSignIn(selectAccountServiceEntryActions(offeredByService), input.preferredSignInMethods?.accountService);
    const actions: WelcomeAction[] = [];
    const isRestore = input.context.kind === 'restore';
    const waysList = input.context.kind === 'ways';
    const firstTime = input.userHistory === 'first_time';
    const oneTapProvision = firstTime && (input.context.kind === 'home' || isRestore || waysList)
        ? homeProvision.find((row) => row.execution.kind === 'generated_key')
        : undefined;
    const primaryProvision = oneTapProvision ?? homeProvision[0];
    const remainingProvision = homeProvision.filter((row) => row !== primaryProvision && listedOnce.includes(row));
    const certificateEnrollment = remainingProvision.find((row) =>
        row.execution.kind === 'mtls' && row.execution.mode === 'keyed');
    const alternateProvision = remainingProvision.filter((row) => {
        if (row === certificateEnrollment) return true;
        const provider = oauthProviderOf(row);
        return provider !== null && !homeDirect.some((direct) => oauthProviderOf(direct) === provider);
    });
    const newHereService = primaryProvision || certificateEntry
        ? undefined
        : serviceMethods.find((row) => row.action.id === 'provision')
            ?? offeredByService.find((row) => row.action.id === 'provision' && row.execution.kind === 'mtls');
    const signInOnService = serviceMethods.filter((row) => row !== newHereService).map((row) => methodAction(row));
    const createPersonalHome: readonly WelcomeAction[] = input.allowedNavigation.createPersonalHome
        ? [{ kind: 'create_personal_home' }]
        : [];
    const changeHome: readonly WelcomeAction[] = input.allowedNavigation.changeHome ? [{ kind: 'choose_home' }] : [];
    const chooseService: readonly WelcomeAction[] = input.allowedNavigation.selectService && (input.target.kind === 'none' || input.target.kind === 'selected_service')
        ? [{ kind: 'choose_sign_in_service' }]
        : [];
    const scanOrPaste: readonly WelcomeAction[] = input.allowedNavigation.scanOrPasteHome ? [{ kind: 'scan_or_paste_home', labelRole: 'method' }] : [];
    const pairingDoor = showHomeStatus && input.allowedNavigation.scanOrPasteHome && input.homePairingAvailable === true;
    const pairingLogin: WelcomeAction = { kind: 'scan_or_paste_home', labelRole: 'login' };
    // Email is one way in: its sign-in step also leads to making an account, so only a Home without email
    // sign-in lists the account separately. A provider already listed is likewise not listed a second time.
    const emailProvision = homeProvision.find((row) => row.execution.kind === 'email_password' && row !== primaryProvision);
    const withEmailProvision = (action: WelcomeAction): WelcomeAction => (
        emailProvision && action.kind === 'authenticate' && action.request.execution.kind === 'email_password'
            && action.request.authority.purpose === 'home' && action.request.action.id !== 'provision'
            ? { ...action, emailProvision } : action);
    const firstHomeLogin = homeDirect[0];
    const homeLogin: WelcomeAction | undefined = pairingDoor ? pairingLogin : firstHomeLogin
        ? withEmailProvision({ kind: 'authenticate', request: firstHomeLogin, labelRole: 'login', lastUsed: false })
        : undefined;
    const quietHomeWays = (login: WelcomeAction | undefined) => [
        ...homeDirect.filter((row) => !(login === pairingLogin && row.execution.kind === 'key_entry'))
            .map((row) => withEmailProvision(methodAction(row))),
        ...remainingProvision.filter((row) => alternateProvision.includes(row)
            || (row === emailProvision && !homeDirect.some((direct) => direct.execution.kind === 'email_password')))
            .map((row) => methodAction(row)),
    ];
    const newHere = [
        ...(primaryProvision ? [methodAction(primaryProvision, 'new_here')]
            : certificateEntry ? [methodAction(certificateEntry, pairingDoor ? 'new_here' : 'method')] : []),
        ...(newHereService ? [methodAction(newHereService, 'new_here')] : []),
    ];

    // Until a first catalog settles, a first-time welcome shows the form it settles into in the common case (the
    // primary door's place, then "I already use Happier") instead of the dead-end doors for a Home with no ways in.
    const catalogPending = !isRestore && firstTime && input.context.kind === 'home' && input.placement?.hasHome !== false
        && input.catalogFirstLoad === true && input.homeMethods.length === 0;

    if (isRestore) {
        const directWays = homeDirect.filter((row) => row.execution.kind !== 'key_entry');
        const provider = oauthProviderOf;
        // This list is for an account someone already has; creating one with a certificate stands named on Welcome.
        const ways = [...directWays, ...alternateProvision.filter((row) => row !== certificateEnrollment)];
        const github = ways.find((row) => provider(row) === 'github');
        if (github) actions.push(methodAction(github));
        const emailLogin = directWays.find((row) => row.execution.kind === 'email_password');
        const restoreEmailProvision = homeProvision.find((row) => row.execution.kind === 'email_password');
        if (emailLogin) actions.push({ kind: 'authenticate', request: emailLogin, labelRole: 'method', ...(restoreEmailProvision ? { emailProvision: restoreEmailProvision } : {}) });
        else if (emailProvision) actions.push(methodAction(emailProvision));
        actions.push(...ways.filter((row) => row.execution.kind !== 'email_password' && provider(row) !== 'github').map((row) => methodAction(row)));
        if (!input.allowedNavigation.openTerminalLink && oneTapProvision && pairingDoor && input.target.kind !== 'none') actions.push(...changeHome);
        if (input.allowedNavigation.selectService) actions.push({ kind: 'choose_sign_in_service' });
        if (input.allowedNavigation.openTerminalLink) actions.push({ kind: 'open_terminal_link' });
        if (primaryProvision) actions.push({ kind: 'authenticate', request: primaryProvision, labelRole: 'new_account' });
    } else if (waysList) {
        const ways = [...homeDirect, ...alternateProvision];
        const record = firstTime ? null : input.lastSignInMethodId ?? null;
        const recorded = record ? ways.find((row) => isRecordedMethod(row, record)) : undefined;
        const others = ways.filter((row) => row !== recorded).map((row) => withEmailProvision(methodAction(row)));
        const lastUsed = recorded ? [withEmailProvision({ kind: 'authenticate', request: recorded, labelRole: 'login', lastUsed: true })] : [];
        const newAccount: WelcomeAction[] = primaryProvision
            ? [{ kind: 'authenticate', request: primaryProvision, labelRole: 'new_account' }]
            : [];
        actions.push(...(firstTime ? [...newAccount, ...others] : [...lastUsed, ...others, ...newAccount]));
    } else if (catalogPending) {
        if (input.allowedNavigation.scanOrPasteHome) actions.push(pairingLogin);
    } else if (oneTapProvision && homeLogin) {
        actions.push(methodAction(oneTapProvision, 'new_here'), homeLogin);
        const certificate = certificateEntry ?? certificateEnrollment;
        if (certificate) actions.push(methodAction(certificate));
    } else if (firstTime) {
        // Service-backed and sign-in-only Homes need to show their actual ways in.
        actions.push(...newHere, ...createPersonalHome);
        const login = actions.length > 0 ? homeLogin : undefined;
        if (login) actions.push(login);
        const signIn = [
            ...quietHomeWays(login),
            ...signInOnService,
        ];
        actions.push(...signIn);
        // Without anything to sign in to, reaching a Home or a service is the first decision.
        if (actions.length === createPersonalHome.length) actions.push(...changeHome, ...chooseService, ...scanOrPaste);
        else actions.push(...(login ? [] : scanOrPaste), ...changeHome, ...chooseService);
    } else {
        // A returning device leads with Login: the way it signed in last time when the Home still offers
        // it, otherwise the QR or key door, otherwise the Home's own order. Starting fresh follows.
        const signInRows = [...homeDirect, ...withoutProvision(serviceMethods)];
        const record = input.lastSignInMethodId ?? null;
        const recorded = record ? signInRows.find((row) => isRecordedMethod(row, record)) : undefined;
        const serverFirst = signInRows[0];
        const login: WelcomeAction | undefined = recorded
            ? { kind: 'authenticate', request: recorded, labelRole: 'login', lastUsed: true }
            : record === null && pairingDoor
                ? pairingLogin
                : serverFirst
                    ? { kind: 'authenticate', request: serverFirst, labelRole: 'login', lastUsed: false }
                    : pairingDoor ? pairingLogin : undefined;
        if (login) actions.push(withEmailProvision(login));
        actions.push(...newHere, ...createPersonalHome);
        actions.push(...quietHomeWays(login));
        actions.push(...signInOnService);
        actions.push(...(login === pairingLogin ? [] : scanOrPaste), ...changeHome, ...chooseService);
    }

    const unique = actions.filter((action, index) => (
        actions.findIndex((candidate) => actionIdentity(candidate) === actionIdentity(action)) === index
    ));
    const dominantActionId = 'dominantActionId' in input.context ? input.context.dominantActionId : null;
    const { placement } = input;
    const hasHome = placement?.hasHome ?? false;
    const chooseHomeDestination = hasHome ? 'picker' : 'direct';
    const canChooseHome = !placement || hasHome || placement.canConnectDirectly;
    const showKeyProvisioningIntro = unique.some((action) =>
        action.kind === 'authenticate' && action.labelRole === 'new_here' && action.request.execution.kind === 'generated_key');
    const restoreDoorFirst = placement && firstTime
        && input.context.kind === 'home'
        && input.target.kind === 'none'
        && !input.allowedNavigation.createPersonalHome
        && (!hasHome || pairingDoor && !showKeyProvisioningIntro)
        && input.allowedNavigation.scanOrPasteHome;
    if (!canChooseHome) {
        const chooseHomeIndex = unique.findIndex((action) => action.kind === 'choose_home');
        if (chooseHomeIndex >= 0) unique.splice(chooseHomeIndex, 1);
    }
    if (restoreDoorFirst) {
        const restoreIndex = unique.findIndex((action) => action.kind === 'scan_or_paste_home');
        if (restoreIndex >= 0) unique.splice(restoreIndex, 1);
        unique.unshift(pairingLogin);
        if (placement.serviceHome) unique.push({ kind: 'use_service_as_home', ...placement.serviceHome });
    }
    // Nobody new can start here: a Home of one's own is a door then, not the corner. It leads where no Home is known yet.
    if (placement && firstTime && input.context.kind === 'home' && input.allowedNavigation.changeHome
        && newHere.length + createPersonalHome.length === 0 && !catalogPending && input.serviceCatalogState.kind !== 'loading') {
        unique.splice(hasHome ? 1 : 0, 0, { kind: 'run_own_home' });
    }
    if (dominantActionId) {
        const dominantIndex = unique.findIndex((action) => actionIdentity(action) === dominantActionId);
        if (dominantIndex > 0) unique.unshift(unique.splice(dominantIndex, 1)[0]!);
    }
    if (input.organizationTeam && input.context.kind === 'home' && showHomeStatus && !catalogPending) {
        unique.unshift({ kind: 'open_organization_team', organization: input.organizationTeam });
    }
    const loginIndex = unique.findIndex((action) =>
        (action.kind === 'authenticate' || action.kind === 'scan_or_paste_home') && action.labelRole === 'login');
    const hasLoginDoor = loginIndex >= 0;
    const terminalLeadsWithLogin = input.terminalWaiting && input.context.kind === 'home' && hasLoginDoor;
    if (terminalLeadsWithLogin && loginIndex > 0) unique.unshift(unique.splice(loginIndex, 1)[0]!);
    const preservePrimaryDoor = catalogPending && !terminalLeadsWithLogin;

    // `choose_sign_in_service` is already an ordinary action row whenever the
    // navigation allows it. The notice also distinguishes an optional service
    // failure from a Home entry dead end so the UI never tells users to abandon
    // working Home methods.
    const noticeKindByCatalogState = {
        loading: 'service_loading',
        unavailable: 'service_unavailable',
        unsupported: 'service_unsupported',
        methodless: 'service_methodless',
    } as const;
    const noticeState = input.serviceCatalogState.kind === 'ready' || input.serviceCatalogState.kind === 'not_offered'
        ? null
        : input.serviceCatalogState;
    const notice = noticeState === null
        ? undefined
        : {
            kind: noticeKindByCatalogState[noticeState.kind],
            serviceName: noticeState.hintName ?? null,
            hasUsableHomeMethods: input.homeMethods.length > 0,
        };

    const hasAuthentication = unique.some((action) => action.kind === 'authenticate' || action.kind === 'run_own_home');
    const plainSignUpMethods = unique.flatMap((action) => {
        if (action.kind !== 'authenticate' || action.request.authority.purpose !== 'home') return [];
        const provider = oauthProviderOf(action.request);
        return provider !== null && isPlainSignUpOnly(input.homeMethods, provider) ? [action.request.method] : [];
    });
    const leadWithLink = placement?.platform === 'phone';
    const qrAvailable = leadWithLink && (placement.canScanQr || placement.canShowQr);
    return {
        heading: input.userHistory,
        chooseHomeDestination,
        homeCorner: !isRestore && input.allowedNavigation.changeHome
            ? input.selectedHomeAddress ? { kind: 'selected', address: input.selectedHomeAddress } : { kind: 'default' }
            : undefined,
        homeChangeLocked: !isRestore && !input.allowedNavigation.changeHome,
        showWaysHeading: !isRestore && firstTime && !hasLoginDoor,
        showKeyProvisioningIntro,
        hasLoginDoor,
        restore: !unique.some((action) => action.kind === 'scan_or_paste_home' && action.labelRole === 'login') ? {
            title: placement?.canScanQr ? 'connect.scanExistingHomeQrTitle' : 'connect.usePairingLinkTitle',
            subtitle: placement?.canScanQr ? 'welcome.welcomeSecondarySubtitle' : 'connect.pairingLinkRequired',
            icon: placement?.canScanQr ? 'qr-code' : 'link',
        } : {
            title: firstTime ? 'welcome.welcomeSecondaryButton' : 'welcome.welcomeReturningLoginButton',
            subtitle: !leadWithLink
                ? 'welcome.loginSubtitleKeyFirst'
                : qrAvailable ? 'welcome.welcomeSecondarySubtitle' : 'welcome.loginSubtitleLinkFirst',
            icon: 'qr-code',
        },
        showHomeStatus: !isRestore && showHomeStatus,
        ...(preservePrimaryDoor ? { primaryDoorPending: true } : {}),
        ...(waysList ? { waysList: true as const } : {}),
        ...(input.target.kind === 'none'
            ? input.serviceCatalogState.kind === 'ready' ? { targetContext: { label: input.serviceCatalogState.name } } : {}
            : { targetContext: { label: input.target.label } }),
        ...(plainSignUpMethods.length > 0 ? { plainSignUpMethods } : {}),
        actions: unique.map((action, index) => ({
            id: actionIdentity(action),
            emphasis: isRestore ? 'tertiary' : index === 0 && !preservePrimaryDoor ? 'primary' : emphasisOf(action, hasAuthentication),
            action,
        })),
        ...(!isRestore && notice ? { notice } : {}),
    };
}
