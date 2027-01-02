import { describe, expect, it } from 'vitest';
import type { ProjectedAuthenticationCatalog } from '@happier-dev/cli-common/authentication/authMethodCatalog';

import type { VerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { projectAuthEntryMethodCapabilities } from '@/auth/capabilities/authMethodCapabilities';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';

import { composeWelcomeEntryModel, type WelcomeAuthenticationMethod } from './composeWelcomeEntryModel';
import { describeHomeAuthenticationAction } from '@/components/account/auth/homeAuthenticationActionPresentation';

const target = { kind: 'saved_profile', profileRef: 'home-a' } as const;
const method = (id: string, actionId: 'login' | 'provision', mode: 'keyed' | 'keyless'): WelcomeAuthenticationMethod => ({
    method: { id, enabledActions: [{ id: actionId, mode }] } satisfies ProjectedAuthenticationCatalog['methods'][number],
    action: { id: actionId, mode },
    execution: id === 'key_challenge'
        ? actionId === 'provision' ? { kind: 'generated_key' } : { kind: 'key_entry' }
        : id === 'mtls'
            ? { kind: 'mtls' }
            : id === 'email'
                ? { kind: 'email_password', action: actionId === 'provision' ? 'provision' : 'login', mode }
                : { kind: 'oauth', providerId: id, mode },
    authority: { purpose: 'home', target },
    intendedHome: target,
});

describe('composeWelcomeEntryModel', () => {
    const ownHome = {
        target: { kind: 'selected_home', home: target, label: 'Home A' },
        homeMethods: [method('key_challenge', 'provision', 'keyed'), method('email', 'login', 'keyless'), method('github', 'login', 'keyless')],
        context: { kind: 'home' },
        allowedNavigation: { changeHome: true, selectService: false, scanOrPasteHome: true, createPersonalHome: false },
        serviceCatalogState: { kind: 'not_offered' },
        userHistory: 'first_time',
        placement: { hasHome: true, canConnectDirectly: true, platform: 'computer', canScanQr: false, canShowQr: false },
    } as const;

    it.each(['first_time', 'returning'] as const)('opens the Home’s first enabled login when pairing is disabled (%s)', (userHistory) => {
        const model = composeWelcomeEntryModel({ ...ownHome, userHistory, homePairingAvailable: false });
        expect(model.actions.find(({ action }) => 'labelRole' in action && action.labelRole === 'login')?.action)
            .toMatchObject({ kind: 'authenticate', request: { method: { id: 'email' } } });
        if (userHistory === 'first_time') expect(model.actions).toHaveLength(2);
    });

    it.each((['home', 'restore', 'ways'] as const).flatMap((kind) => (['first_time', 'returning'] as const).map((userHistory) => ({ kind, userHistory }))))(
        'offers a certificate once when the Home makes both kinds of Account with it ($kind, $userHistory)', ({ kind, userHistory }) => {
        const catalog = projectAuthEntryMethodCapabilities({
            v: 1,
            state: 'ready',
            scope: { kind: 'home' },
            actions: [
                { kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home', presentation: { displayName: 'Device key' } },
                { kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Device key' } },
                { kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'Certificate' } },
                { kind: 'authenticate', methodId: 'mtls', action: 'connect', mode: 'either', origin: 'home', presentation: { displayName: 'Certificate' } },
                { kind: 'authenticate', methodId: 'mtls', action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Certificate' } },
                { kind: 'authenticate', methodId: 'mtls', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Certificate' } },
            ],
            autoRedirect: null,
        });
        const model = composeWelcomeEntryModel({
            ...ownHome,
            userHistory,
            context: { kind },
            homePairingAvailable: true,
            homeMethods: catalog.authenticationActions.map((action) => ({
                ...action,
                authority: { purpose: 'home', target },
                intendedHome: target,
            })),
        });

        const requests = model.actions.flatMap(({ action }) => action.kind === 'authenticate' ? [action.request] : []);
        expect(requests.some(({ execution }) => execution.kind === 'generated_key')).toBe(true);
        expect(requests.flatMap(({ execution }) => execution.kind === 'mtls' ? [execution] : [])).toEqual([{ kind: 'mtls' }]);
    });

    it.each([
        { creates: ['keyed', 'keyless'], listed: ['login'] },
        { creates: ['keyed'], listed: ['login', 'provision'] },
        { creates: ['keyless'], listed: ['login', 'provision'] },
    ] as const)('leads a new person to the certificate of a Home with no other way in (creates: $creates)', ({ creates, listed }) => {
        const model = composeWelcomeEntryModel({
            ...ownHome,
            homePairingAvailable: true,
            homeMethods: [method('mtls', 'login', 'keyless'), ...creates.map((mode) => method('mtls', 'provision', mode))],
        });
        const certificates = model.actions.flatMap(({ action }) => action.kind === 'authenticate' ? [action.request.action.id] : []);
        expect([...certificates].sort()).toEqual(listed);
        expect(model.actions[0]).toMatchObject({ emphasis: 'primary', action: { kind: 'authenticate' } });
        expect(model.hasLoginDoor).toBe(true);
        expect(model.actions.some(({ action }) => action.kind === 'run_own_home')).toBe(false);
    });

    it('names the certificate for everybody when it is the only way into a Home', () => {
        const model = composeWelcomeEntryModel({
            ...ownHome,
            homeMethods: [method('mtls', 'login', 'keyless'), method('mtls', 'provision', 'keyed'), method('mtls', 'provision', 'keyless')],
        });
        // Not "First time here": somebody with an Account has no other row to press.
        expect(model.actions.flatMap(({ action, emphasis }) => action.kind === 'authenticate'
            ? [{ emphasis, labelRole: action.labelRole, action: action.request.action.id }] : [],
        )).toEqual([{ emphasis: 'primary', labelRole: 'method', action: 'login' }]);
    });

    it('lists one Home\'s ways in as one list: the last-used way first when returning, a new account first when new', () => {
        const ways = {
            ...ownHome,
            target: { kind: 'explicit_home', home: target, label: 'Home A' },
            homeMethods: [method('key_challenge', 'provision', 'keyed'), method('key_challenge', 'login', 'keyed'),
                method('email', 'login', 'keyless'), method('github', 'login', 'keyless')],
            context: { kind: 'ways' },
            allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: false, createPersonalHome: false },
        } as const;
        const shape = (model: ReturnType<typeof composeWelcomeEntryModel>) => model.actions.map(({ action }) => (
            action.kind === 'authenticate' ? `${action.request.method.id}:${action.request.action.id}:${action.labelRole}` : action.kind));
        const returning = composeWelcomeEntryModel({ ...ways, userHistory: 'returning', lastSignInMethodId: 'github' });
        expect(returning.waysList).toBe(true);
        expect(shape(returning)).toEqual(['github:login:login', 'key_challenge:login:method', 'email:login:method', 'key_challenge:provision:new_account']);
        expect(returning.actions[0]?.action).toMatchObject({ lastUsed: true });
        const first = composeWelcomeEntryModel({ ...ways, userHistory: 'first_time' });
        expect(shape(first)).toEqual(['key_challenge:provision:new_account', 'key_challenge:login:method', 'email:login:method', 'github:login:method']);
    });

    it('keeps the Home picker in the corner after selecting a custom Home', () => {
        const custom = composeWelcomeEntryModel({ ...ownHome, selectedHomeAddress: 'relay.example.test:8443' });
        expect(custom.homeCorner).toEqual({ kind: 'selected', address: 'relay.example.test:8443' });
        expect(custom.chooseHomeDestination).toBe('picker');
        expect(custom.actions.some(({ action }) => action.kind === 'choose_home')).toBe(false);
        expect(composeWelcomeEntryModel({ ...ownHome, target: { kind: 'none' } }).homeCorner).toEqual({ kind: 'default' });
        expect(composeWelcomeEntryModel({
            ...ownHome, allowedNavigation: { ...ownHome.allowedNavigation, changeHome: false },
        }).homeCorner).toBeUndefined();
    });

    it('places the first-run restore door and self-hosting footer from device and Home facts', () => {
        const input = {
            target: { kind: 'none' },
            homeMethods: [],
            context: { kind: 'home' },
            allowedNavigation: { changeHome: true, selectService: true, scanOrPasteHome: true, createPersonalHome: false },
            serviceCatalogState: { kind: 'not_offered' },
            userHistory: 'first_time',
            placement: { hasHome: false, canConnectDirectly: true, platform: 'phone', canScanQr: true, canShowQr: false },
        } as const;
        const firstRun = composeWelcomeEntryModel(input);
        // Nothing signs up here, so a new person's way in, a Home of their own, leads.
        expect(firstRun.actions[0]?.action).toEqual({ kind: 'run_own_home' });
        expect(firstRun.actions[1]?.action).toEqual({ kind: 'scan_or_paste_home', labelRole: 'login' });
        expect(firstRun.restore).toEqual({ title: 'welcome.welcomeSecondaryButton', subtitle: 'welcome.welcomeSecondarySubtitle', icon: 'qr-code' });
        expect(firstRun.homeCorner).toEqual({ kind: 'default' });

        const returning = composeWelcomeEntryModel({
            ...input,
            userHistory: 'returning',
            homePairingAvailable: true,
            homeMethods: [method('key_challenge', 'login', 'keyed')],
            placement: { ...input.placement, hasHome: true, platform: 'computer' },
        });
        expect(returning.restore).toEqual({ title: 'welcome.welcomeReturningLoginButton', subtitle: 'welcome.loginSubtitleKeyFirst', icon: 'qr-code' });
        expect(returning.homeCorner).toEqual({ kind: 'default' });
    });

    it('offers a new person a Home of their own beside the way in of a Home that takes no new Accounts', () => {
        const closed = { ...ownHome, target: { kind: 'none' }, homePairingAvailable: true, homeMethods: [method('key_challenge', 'login', 'keyed')] } as const;
        const kinds = (input: Parameters<typeof composeWelcomeEntryModel>[0]) => composeWelcomeEntryModel(input).actions
            .map(({ action, emphasis }) => `${action.kind}:${emphasis}`);
        expect(kinds(closed).slice(0, 2)).toEqual(['scan_or_paste_home:primary', 'run_own_home:secondary']);
        for (const other of [ownHome, { ...closed, userHistory: 'returning' },
            { ...closed, allowedNavigation: { ...closed.allowedNavigation, changeHome: false } },
            { ...closed, allowedNavigation: { ...closed.allowedNavigation, createPersonalHome: true } },
            { ...closed, serviceCatalogState: { kind: 'loading' } }] as const) {
            expect(kinds(other).some((kind) => kind.startsWith('run_own_home'))).toBe(false);
        }
    });

    it('keeps Home actions live while optional service discovery is loading', () => {
        const model = composeWelcomeEntryModel({
            target: { kind: 'selected_home', home: target, label: 'Home A' },
            homeMethods: [method('key_challenge', 'provision', 'keyed'), method('github', 'login', 'keyless')],
            homePairingAvailable: true,
            context: { kind: 'home' },
            allowedNavigation: { changeHome: true, selectService: false, scanOrPasteHome: true, createPersonalHome: false },
            serviceCatalogState: { kind: 'loading', hintName: 'Happier' },
            userHistory: 'first_time',
        });

        expect(model.actions.map((row) => row.action.kind)).toEqual([
            'authenticate', 'scan_or_paste_home',
        ]);
        expect(model.actions.filter((row) => row.emphasis === 'primary')).toHaveLength(1);
        expect(model.notice).toEqual({ kind: 'service_loading', serviceName: 'Happier', hasUsableHomeMethods: true });
    });

    it('holds the primary door and shows the settled login while the first catalog loads', () => {
        const homeLoading = composeWelcomeEntryModel({
            ...ownHome, target: { kind: 'none' }, homeMethods: [], catalogFirstLoad: true,
            allowedNavigation: { ...ownHome.allowedNavigation, selectService: true },
        });
        const serviceLoading = composeWelcomeEntryModel({
            ...ownHome, target: { kind: 'none' }, homeMethods: [], catalogFirstLoad: true,
            allowedNavigation: { ...ownHome.allowedNavigation, selectService: true },
            serviceCatalogState: { kind: 'loading', hintName: 'Happier' },
        });
        for (const model of [homeLoading, serviceLoading]) {
            expect(model.primaryDoorPending).toBe(true);
            expect(model.actions).toEqual([{ id: expect.any(String), emphasis: 'secondary',
                action: { kind: 'scan_or_paste_home', labelRole: 'login' } }]);
        }
        // A retry after the first settle keeps the settled form.
        expect(composeWelcomeEntryModel({ ...ownHome, homeMethods: [], catalogFirstLoad: false }).primaryDoorPending).toBeUndefined();
        expect(composeWelcomeEntryModel({ ...ownHome, catalogFirstLoad: true }).primaryDoorPending).toBeUndefined();
    });

    describe('first-run hierarchy', () => {
        const serviceAuthority = {
            endpointUrl: 'https://accounts.example.test',
            serverIdentityId: 'service-a',
            canonicalServerUrl: 'https://accounts.example.test',
        } as unknown as VerifiedAccountServiceAuthority;
        const serviceMethod = (id: string, actionId: 'login' | 'provision', mode: 'keyed' | 'keyless'): WelcomeAuthenticationMethod => ({
            ...method(id, actionId, mode),
            authority: { purpose: 'account_service', service: serviceAuthority },
            intendedHome: null,
        } as WelcomeAuthenticationMethod);
        const shape = (model: ReturnType<typeof composeWelcomeEntryModel>) => model.actions.map((row) => [
            row.action.kind === 'authenticate'
                ? (row.action.labelRole === 'new_here' ? 'new_here'
                    : row.action.labelRole === 'login' ? `login:${row.action.request.method.id}` : row.action.request.method.id)
                : row.action.kind,
            row.emphasis,
        ]);
        const navigation = { changeHome: true, selectService: true, scanOrPasteHome: true, createPersonalHome: true };

        it('leads a first run with the service door, offers the Personal Home next, and quiets everything else', () => {
            const model = composeWelcomeEntryModel({
                target: { kind: 'none' },
                homeMethods: [],
                context: { kind: 'home' },
                allowedNavigation: navigation,
                serviceCatalogState: {
                    kind: 'ready',
                    authority: serviceAuthority,
                    name: 'Happier Cloud',
                    methods: [serviceMethod('key_challenge', 'login', 'keyed'), serviceMethod('key_challenge', 'provision', 'keyed'), serviceMethod('github', 'login', 'keyless')],
                },
                userHistory: 'first_time',
            });

            expect(shape(model)).toEqual([
                ['new_here', 'primary'],
                ['create_personal_home', 'secondary'],
                ['key_challenge', 'tertiary'],
                ['github', 'tertiary'],
                ['scan_or_paste_home', 'tertiary'],
                ['choose_home', 'tertiary'],
                ['choose_sign_in_service', 'tertiary'],
            ]);
        });

        it('gives a build without hosted defaults its own Home and service doors', () => {
            const model = composeWelcomeEntryModel({
                target: { kind: 'none' },
                homeMethods: [],
                context: { kind: 'home' },
                allowedNavigation: navigation,
                serviceCatalogState: { kind: 'not_offered' },
                userHistory: 'first_time',
            });

            expect(shape(model)).toEqual([
                ['create_personal_home', 'primary'],
                ['choose_home', 'secondary'],
                ['choose_sign_in_service', 'secondary'],
                ['scan_or_paste_home', 'tertiary'],
            ]);
        });

        it('orders Approve ways by Home method and keeps service-only providers behind the service choice', () => {
            const github = method('github', 'login', 'keyless');
            const email = method('email', 'login', 'keyless');
            const emailProvision = method('email', 'provision', 'keyless');
            const keyProvision = method('key_challenge', 'provision', 'keyed');
            const model = composeWelcomeEntryModel({
                target: { kind: 'selected_home', home: target, label: 'Home A' },
                homeMethods: [emailProvision, email, method('email', 'login', 'keyed'), github, keyProvision],
                context: { kind: 'restore' },
                allowedNavigation: { ...navigation, openTerminalLink: true },
                serviceCatalogState: {
                    kind: 'ready', authority: serviceAuthority, name: 'Acme',
                    methods: [serviceMethod('github', 'login', 'keyless'), serviceMethod('google', 'login', 'keyless')],
                },
                userHistory: 'first_time',
            });

            expect(model.actions.map(({ action }) => action)).toEqual([
                { kind: 'authenticate', request: github, labelRole: 'method' },
                { kind: 'authenticate', request: email, labelRole: 'method', emailProvision },
                { kind: 'choose_sign_in_service' },
                { kind: 'open_terminal_link' },
                { kind: 'authenticate', request: keyProvision, labelRole: 'new_account' },
            ]);
            expect(describeHomeAuthenticationAction({ execution: github.execution, providerName: 'GitHub' }).iconName).toBe('github-logo');
        });

        it('leads with connecting to a Home when no Personal Home can be created', () => {
            const model = composeWelcomeEntryModel({
                target: { kind: 'none' },
                homeMethods: [],
                context: { kind: 'home' },
                allowedNavigation: { ...navigation, createPersonalHome: false },
                serviceCatalogState: { kind: 'not_offered' },
                userHistory: 'first_time',
            });

            expect(shape(model)[0]).toEqual(['choose_home', 'primary']);
        });

        it('keeps a returning person on their own sign-in, with the rest quiet', () => {
            const model = composeWelcomeEntryModel({
                target: { kind: 'selected_home', home: target, label: 'Home A' },
                homeMethods: [method('github', 'login', 'keyless'), method('key_challenge', 'provision', 'keyed')],
                context: { kind: 'home' },
                allowedNavigation: { ...navigation, selectService: false },
                serviceCatalogState: { kind: 'not_offered' },
                userHistory: 'returning',
                lastSignInMethodId: 'github',
            });

            expect(shape(model)).toEqual([
                ['login:github', 'primary'],
                ['new_here', 'secondary'],
                ['create_personal_home', 'secondary'],
                ['scan_or_paste_home', 'tertiary'],
                ['choose_home', 'tertiary'],
            ]);
        });
    });

    // Owner decisions 11-15 (WF-BUILD-1115): 0.2's two peer doors on the 0.3 layout, flipped by this device's history.
    describe('Login and First time doors', () => {
        const homeMethods = [
            method('key_challenge', 'provision', 'keyed'),
            method('key_challenge', 'login', 'keyed'),
            method('email', 'login', 'keyless'),
            method('email', 'provision', 'keyless'),
            method('github', 'login', 'keyless'),
        ];
        const navigation = { changeHome: true, selectService: false, scanOrPasteHome: true, createPersonalHome: false };
        const compose = (input: Partial<Parameters<typeof composeWelcomeEntryModel>[0]>) => composeWelcomeEntryModel({
            target: { kind: 'selected_home', home: target, label: 'Home A' },
            homeMethods,
            homePairingAvailable: true,
            context: { kind: 'home' },
            allowedNavigation: navigation,
            serviceCatalogState: { kind: 'not_offered' },
            userHistory: 'returning',
            ...input,
        });
        const shape = (model: ReturnType<typeof composeWelcomeEntryModel>) => model.actions.map((row) => {
            const action = row.action;
            const name = action.kind !== 'authenticate' ? action.kind
                : action.labelRole === 'new_here' ? 'new_here'
                    : `${action.request.method.id}:${action.request.action.id}`;
            const loginDoor = 'labelRole' in action && action.labelRole === 'login';
            return [loginDoor ? `login:${name}` : name, row.emphasis];
        });

        it('offers only New here and Login on the first screen of a Home with one-tap account creation', () => {
            const emailSignup = method('email', 'provision', 'keyless');
            const input = {
                userHistory: 'first_time',
                homeMethods: [emailSignup, ...homeMethods.filter((row) => row.action.id !== 'provision' || row.method.id !== 'email')],
                allowedNavigation: { ...navigation, selectService: true },
            } as const;
            const entry = compose(input);
            expect(shape(entry)).toEqual([
                ['new_here', 'primary'],
                ['login:scan_or_paste_home', 'secondary'],
            ]);
            expect(entry.actions[0]?.action).toMatchObject({ request: { execution: { kind: 'generated_key' } } });
            expect(entry.restore.icon).toBe('qr-code');

            expect(shape(compose({ ...input, context: { kind: 'restore' } }))).toEqual([
                ['github:login', 'tertiary'],
                ['email:login', 'tertiary'],
                ['choose_home', 'tertiary'],
                ['choose_sign_in_service', 'tertiary'],
                ['key_challenge:provision', 'tertiary'],
            ]);
        });

        it('leaves GitHub directly available when the Home has no one-tap provisioning method', () => {
            const model = compose({ userHistory: 'first_time', homeMethods: [method('github', 'login', 'keyless')] });
            expect(shape(model)[0]).toEqual(['github:login', 'primary']);
        });

        it('returning with email last time: Login leads with email, First time follows, email is not listed twice', () => {
            const model = compose({ lastSignInMethodId: 'email' });
            expect(shape(model)).toEqual([
                ['login:email:login', 'primary'],
                ['new_here', 'secondary'],
                ['key_challenge:login', 'tertiary'],
                ['github:login', 'tertiary'],
                ['scan_or_paste_home', 'tertiary'],
                ['choose_home', 'tertiary'],
            ]);
            expect(model.actions[0]?.action).toMatchObject({ kind: 'authenticate', labelRole: 'login', lastUsed: true,
                emailProvision: { action: { id: 'provision' } } });
        });

        it('returning with a key last time: Login leads with the key', () => {
            expect(shape(compose({ lastSignInMethodId: 'key_challenge' })).slice(0, 3)).toEqual([
                ['login:key_challenge:login', 'primary'],
                ['new_here', 'secondary'],
                ['email:login', 'tertiary'],
            ]);
        });

        it('returning with nothing recorded: Login is the QR or key door', () => {
            const expected = [
                ['login:scan_or_paste_home', 'primary'],
                ['new_here', 'secondary'],
                ['email:login', 'tertiary'],
                ['github:login', 'tertiary'],
                ['choose_home', 'tertiary'],
            ];
            expect(shape(compose({}))).toEqual(expected);
            // A provider that signs in and makes accounts is one way in too.
            const provider = compose({ homeMethods: [...homeMethods, method('github', 'provision', 'keyed')] });
            expect(shape(provider)).toEqual(expected);
            expect(provider.actions.find(({ action }) => action.kind === 'authenticate' && action.request.method.id === 'email')?.action)
                .toMatchObject({ emailProvision: { action: { id: 'provision' } } });
        });

        it('returning to a Home where email only makes accounts: that way stays listed', () => {
            const model = compose({ homeMethods: homeMethods.filter((row) => row.method.id !== 'email' || row.action.id === 'provision') });
            expect(shape(model)).toContainEqual(['email:provision', 'tertiary']);
        });

        it('returning with a method this Home no longer offers: Login falls back to the server order, not marked as last time', () => {
            const model = compose({ lastSignInMethodId: 'google' });
            expect(shape(model)[0]).toEqual(['login:key_challenge:login', 'primary']);
            expect(model.actions[0]?.action).toMatchObject({ labelRole: 'login', lastUsed: false });
        });
    });

    it('distinguishes an optional-service failure from a Home entry dead end', () => {
        const base = {
            target: { kind: 'selected_home' as const, home: target, label: 'Home A' },
            context: { kind: 'home' as const },
            allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: false, createPersonalHome: false },
            serviceCatalogState: { kind: 'unavailable' as const, hintName: 'Happier' },
            userHistory: 'returning' as const,
        };

        expect(composeWelcomeEntryModel({ ...base, homeMethods: [method('github', 'login', 'keyless')] }).notice)
            .toEqual({ kind: 'service_unavailable', serviceName: 'Happier', hasUsableHomeMethods: true });
        expect(composeWelcomeEntryModel({ ...base, homeMethods: [] }).notice)
            .toEqual({ kind: 'service_unavailable', serviceName: 'Happier', hasUsableHomeMethods: false });
    });

    it('preserves every service provider and its exact authority tuple', () => {
        const features = buildServerFeaturesResponse();
        const authority = {
            endpointUrl: 'https://accounts.example.test',
            serverIdentityId: 'service-a',
            canonicalServerUrl: 'https://accounts.example.test',
            capability: {
                version: 1 as const,
                homeDirectory: true,
                homeEnrollment: true,
                homeLoginAssertion: {
                    keyId: 'a'.repeat(64),
                    publicKeyBase64Url: 'A'.repeat(2603),
                },
            },
            snapshot: {
                status: 'ready' as const,
                serverIdentityId: 'service-a',
                features: {
                    ...features,
                    capabilities: {
                        ...features.capabilities,
                        accountDirectory: {
                            version: 1 as const,
                            homeDirectory: true,
                            homeEnrollment: true,
                            homeLoginAssertion: {
                                keyId: 'a'.repeat(64),
                                publicKeyBase64Url: 'A'.repeat(2603),
                            },
                        },
                        server: { canonicalServerUrl: 'https://accounts.example.test' },
                        serverIdentity: { serverIdentityId: 'service-a' },
                    },
                },
            },
        } satisfies VerifiedAccountServiceAuthority;
        const serviceMethod = (id: string): WelcomeAuthenticationMethod => ({
            method: { id, enabledActions: [{ id: 'login', mode: 'keyless' }] },
            action: { id: 'login', mode: 'keyless' },
            execution: { kind: 'oauth', providerId: id, mode: 'keyless' },
            authority: { purpose: 'account_service', service: authority },
            intendedHome: target,
        });
        const model = composeWelcomeEntryModel({
            target: { kind: 'explicit_home', home: target, label: 'Home A' },
            homeMethods: [],
            context: { kind: 'home' },
            allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: true, createPersonalHome: false },
            serviceCatalogState: { kind: 'ready', authority, name: 'Acme', methods: [serviceMethod('github'), serviceMethod('google')] },
            userHistory: 'returning',
        });

        // Returning with nothing recorded and no Home methods: Login is the service's first way in.
        expect(model.actions.map((row) => row.action.kind === 'authenticate' ? row.action.request.method.id : row.action.kind))
            .toEqual(['github', 'google', 'scan_or_paste_home']);
        expect(model.actions[0]?.id).toContain('service:service-a:https://accounts.example.test|account_service|github|login|keyless');
    });

    describe('same-server dual-role dedupe', () => {
        const selfAuthority = (serverIdentityId: string): VerifiedAccountServiceAuthority => {
            const features = buildServerFeaturesResponse();
            const capability = {
                version: 1 as const,
                homeDirectory: true,
                homeEnrollment: true,
                homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
            };
            return {
                endpointUrl: 'https://home-a.example.test',
                serverIdentityId,
                canonicalServerUrl: 'https://home-a.example.test',
                capability,
                snapshot: {
                    status: 'ready' as const,
                    serverIdentityId,
                    features: {
                        ...features,
                        capabilities: {
                            ...features.capabilities,
                            accountDirectory: capability,
                            server: { canonicalServerUrl: 'https://home-a.example.test' },
                            serverIdentity: { serverIdentityId },
                        },
                    },
                },
            };
        };
        const serviceMethod = (
            authority: VerifiedAccountServiceAuthority,
            id: string,
            execution: WelcomeAuthenticationMethod['execution'] = { kind: 'oauth', providerId: id, mode: 'keyless' },
            actionId: 'login' | 'provision' = 'login',
            mode: 'keyed' | 'keyless' = 'keyless',
        ): WelcomeAuthenticationMethod => ({
            method: { id, enabledActions: [{ id: actionId, mode }] },
            action: { id: actionId, mode },
            execution: execution as never,
            authority: { purpose: 'account_service', service: authority },
            intendedHome: target,
        });
        const methodIds = (model: ReturnType<typeof composeWelcomeEntryModel>) => model.actions
            .filter((row) => row.action.kind === 'authenticate')
            .map((row) => row.action.kind === 'authenticate'
                ? `${row.action.request.authority.purpose}:${row.action.request.method.id}:${row.action.request.action.id}`
                : row.action.kind);

        it('targets a chosen sign-in service instead of the unrelated seeded Home', () => {
            const authority = selfAuthority('identity-service-b');
            const model = composeWelcomeEntryModel({
                target: { kind: 'none' },
                homeMethods: [method('key_challenge', 'provision', 'keyed'), method('github', 'login', 'keyless')],
                observedHomeServerIdentityId: 'identity-home-a',
                context: { kind: 'home' },
                allowedNavigation: { changeHome: true, selectService: true, scanOrPasteHome: true, createPersonalHome: false },
                serviceCatalogState: {
                    kind: 'ready', authority, name: 'Service B',
                    methods: [serviceMethod(authority, 'key_challenge', { kind: 'generated_key' }, 'provision', 'keyed'), serviceMethod(authority, 'github')],
                },
                userHistory: 'first_time',
            });
            expect(methodIds(model)).toEqual(['account_service:key_challenge:provision', 'account_service:github:login']);
            expect(model.targetContext).toEqual({ label: 'Service B' });
            expect(model.showHomeStatus).toBe(false);
            expect(model.actions[0]?.action).toMatchObject({ kind: 'authenticate', labelRole: 'new_here' });
            expect(model.actions.filter((row) => row.action.kind === 'authenticate' && row.action.labelRole === 'new_here')).toHaveLength(1);
        });

        it('keeps a selected service authoritative while unavailable, without fallback Home methods', () => {
            const model = composeWelcomeEntryModel({
                target: { kind: 'selected_service', label: 'Service B' },
                homeMethods: [method('key_challenge', 'provision', 'keyed')],
                context: { kind: 'home' },
                allowedNavigation: { changeHome: true, selectService: true, scanOrPasteHome: true, createPersonalHome: false },
                serviceCatalogState: { kind: 'unavailable', hintName: 'Service B' },
                userHistory: 'first_time',
            });
            expect(methodIds(model)).toEqual([]);
            expect(model.showHomeStatus).toBe(false);
            expect(model.notice).toEqual({ kind: 'service_unavailable', serviceName: 'Service B', hasUsableHomeMethods: false });
            expect(model.actions.some((row) => row.action.kind === 'choose_sign_in_service')).toBe(true);
        });

        it.each([
            { observedHomeServerIdentityId: 'identity-home-a' },
            { observedHomeAtServiceEndpoint: { home: target, label: 'Home A' } },
        ])('keeps direct Home rows for matching methods with same-server evidence %j', (evidence) => {
            const authority = selfAuthority('identity-home-a');
            const model = composeWelcomeEntryModel({
                target: { kind: 'selected_home', home: target, label: 'Home A' },
                homeMethods: [method('github', 'login', 'keyless'), method('email', 'login', 'keyless'), method('key_challenge', 'login', 'keyed')],
                ...evidence,
                context: { kind: 'home' },
                allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: false, createPersonalHome: false },
                serviceCatalogState: {
                    kind: 'ready', authority, name: 'Home A',
                    methods: [
                        serviceMethod(authority, 'github'),
                        serviceMethod(authority, 'email', { kind: 'email_password', action: 'login', mode: 'keyless' }),
                        serviceMethod(authority, 'google'),
                    ],
                },
                userHistory: 'returning',
            });

            expect(methodIds(model)).toEqual([
                'home:github:login',
                'home:email:login',
                'home:key_challenge:login',
                'account_service:google:login',
            ]);
        });

        it.each([undefined, 'identity-home-a'])('keeps distinct servers (%s) and distinct method/action/mode/execution', (observedHomeServerIdentityId) => {
            const foreign = selfAuthority('identity-service-b');
            const model = composeWelcomeEntryModel({
                target: { kind: 'selected_home', home: target, label: 'Home A' },
                homeMethods: [method('github', 'login', 'keyless')],
                observedHomeServerIdentityId,
                context: { kind: 'home' },
                allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: false, createPersonalHome: false },
                serviceCatalogState: { kind: 'ready', authority: foreign, name: 'Service B', methods: [serviceMethod(foreign, 'github')] },
                userHistory: 'returning',
            });
            expect(methodIds(model)).toEqual(['home:github:login', 'account_service:github:login']);

            const self = selfAuthority('identity-home-a');
            const distinct = composeWelcomeEntryModel({
                target: { kind: 'selected_home', home: target, label: 'Home A' },
                homeMethods: [method('key_challenge', 'login', 'keyed'), method('github', 'provision', 'keyed')],
                observedHomeServerIdentityId: 'identity-home-a',
                context: { kind: 'home' },
                allowedNavigation: { changeHome: false, selectService: false, scanOrPasteHome: false, createPersonalHome: false },
                serviceCatalogState: {
                    kind: 'ready', authority: self, name: 'Home A',
                    methods: [
                        // Same method id but a provisioning action the Home does not offer for it.
                        serviceMethod(self, 'key_challenge', { kind: 'generated_key' }, 'provision', 'keyed'),
                        // Same provider id, different mode.
                        serviceMethod(self, 'github', { kind: 'oauth', providerId: 'github', mode: 'keyless' }, 'provision', 'keyless'),
                    ],
                },
                userHistory: 'returning',
            });
            expect(methodIds(distinct)).toEqual([
                'home:key_challenge:login',
                'home:github:provision',
                'account_service:key_challenge:provision',
                'account_service:github:provision',
            ]);
        });
    });
});
