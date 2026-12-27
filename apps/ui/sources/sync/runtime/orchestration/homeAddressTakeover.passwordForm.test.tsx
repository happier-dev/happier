import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANSWERS, createAddressTakeoverHarness, HOME, startMachine, STRANGER, type Machine } from '@/dev/testkit/harness/addressTakeoverHarness';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const takeover = await createAddressTakeoverHarness();
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { resolveHomeAuthenticationTarget } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
const { EmailPasswordAuthPanel } = await import('@/components/account/auth/emailPassword/EmailPasswordAuthPanel');
const { createDeferred } = await import('@/dev/testkit');
const { installPasswordKdfWorkerBoundary } = await import('@/dev/testkit/mocks/passwordKdfWorker');
const { preparePasswordCredentialMaterialV1 } = await import('@/auth/password/preparePasswordCredential');
const { t } = await import('@/text');

const EMAIL = 'alice@example.test';
const PASSWORD = 'synthetic password of alice';

// One page sends a password in two ways: signing in, and creating an Account.
const WAYS = [
    { way: 'signing in', submit: 'email-password-submit', path: '/v1/auth/email/login',
        fields: ['email', 'password'], props: { action: 'login', mode: 'either' } },
    { way: 'creating an Account', submit: 'email-password-create', path: '/v1/auth/email/provision',
        fields: ['email', 'password', 'confirm'], props: { action: 'provision', mode: 'keyless',
            admission: { kind: 'native_email_verification', token: 'C'.repeat(43) } } },
] as const;

describe('An open password page of a saved plain-HTTP Home', () => {
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    let stranger: Machine | null = null;
    /** Every attempt here ends with a message: the refusal, or the generic one for a stand-in answer. */
    const attemptEnds = () => vi.waitFor(async () => {
        await act(async () => {});
        const text = screen!.getTextContent();
        expect([t('errors.homeIdentityMismatch', { home: "Alice's Home" }), t('settingsAccount.nativePassword.offline')].some((message) => text.includes(message)), text).toBe(true);
    });
    beforeEach(() => {
        takeover.prepare();
        installPasswordKdfWorkerBoundary();
    });
    afterEach(async () => {
        await screen?.unmount();
        screen = null;
        await stranger?.close();
        stranger = null;
        await takeover.dispose();
        await standardCleanup();
    });

    it.each(WAYS.flatMap((way) => ANSWERS.map((answers) => ({ ...way, answers }))))(
        'asks who answers before the password leaves, when $answers has the address by then ($way)',
        async ({ submit, path, fields, props, answers }) => {
            const { machine: home } = await takeover.saveHome('the Home');
            const target = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: HOME })!;
            screen = await renderScreen(<EmailPasswordAuthPanel target={target} recoveryTarget={HOME}
                homeLabel="Alice's Home" onAuthenticated={vi.fn()} {...props} />);
            const field = (name: string) => screen!.findByTestId(`email-password-${name}`)!;
            await act(async () => {
                for (const name of fields) field(name).props.onChangeText(name === 'email' ? EMAIL : PASSWORD);
            });

            if (answers === 'another machine') {
                stranger = await takeover.takeOver(home);
            }
            const machine = stranger ?? home;
            await screen.pressByTestIdAsync(submit);

            if (answers === 'the Home') {
                await vi.waitFor(async () => { await act(async () => {}); expect(machine.requestedPaths()).toContain(path); });
                // The Home gets a key derived on this device, never the typed password.
                expect(machine.received.some((request) => request.includes('authKey') && request.includes(EMAIL))).toBe(true);
                expect(machine.received.some((request) => request.includes(PASSWORD))).toBe(false);
                return;
            }
            await attemptEnds();
            expect(machine.received.some((request) => request.includes(PASSWORD) || request.includes(EMAIL))).toBe(false);
            expect([...new Set(machine.requestedPaths())]).toEqual(['/v1/features']);
            expect(screen!.getTextContent()).toContain(t('errors.homeIdentityMismatch', { home: "Alice's Home" }));
            expect(fields.map((name) => field(name).props.value)).toEqual(fields.map((name) => name === 'email' ? EMAIL : PASSWORD));
        },
    );

    // The derived key leaves only after a slow derivation. A phone can be locked meanwhile and wake elsewhere.
    it.each([
        { way: 'signing in', submit: 'email-password-submit', next: '/v1/auth/email/unlock',
            fields: ['email', 'password'], props: { action: 'login', mode: 'either' } },
        { way: 'creating an Account', submit: 'email-password-create', next: '/v1/auth/challenge',
            fields: ['email', 'password', 'confirm'], props: { action: 'provision', mode: 'keyed',
                admission: { kind: 'native_email_verification', token: 'C'.repeat(43) } } },
    ] as const)('asks again after the key was derived for an encrypted Account ($way)', async ({ submit, next, fields, props }) => {
        const { envelope } = await preparePasswordCredentialMaterialV1({ password: PASSWORD, secret: new Uint8Array(32).fill(9) });
        const Derivation = globalThis.Worker;
        let started = createDeferred<void>(), finish = createDeferred<void>();
        vi.stubGlobal('Worker', class extends Derivation {
            postMessage(input: { password: Uint8Array }) {
                const copy = { ...input, password: input.password.slice() };
                started.resolve();
                void finish.promise.then(() => super.postMessage(copy));
            }
        });
        const { machine: home } = await takeover.saveHome('the Home', { homeAnswers: {
            '/v1/auth/email/prelogin': { v: 1, kind: 'e2ee_password_unlock', kdf: envelope.kdf } } });
        screen = await renderScreen(<EmailPasswordAuthPanel recoveryTarget={HOME} homeLabel="Alice's Home" onAuthenticated={vi.fn()}
            target={resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: HOME })!} {...props} />);
        const press = async () => {
            started = createDeferred<void>(); finish = createDeferred<void>();
            await act(async () => {
                for (const name of fields) screen!.findByTestId(`email-password-${name}`)!.props.onChangeText(name === 'email' ? EMAIL : PASSWORD);
            });
            await act(async () => { void screen!.findByTestId(submit)!.props.onPress(); });
            await started.promise;
        };

        // Control: with the Home still there, the step after the derivation arrives. Its stand-in answer ends the attempt.
        await press();
        finish.resolve();
        await vi.waitFor(async () => { await act(async () => {}); expect(home.requestedPaths()).toContain(next); });
        await attemptEnds();

        await press();
        stranger = await takeover.takeOver(home);
        finish.resolve();
        await attemptEnds();
        expect([...new Set(stranger.requestedPaths())]).toEqual(['/v1/features']);
        expect(screen!.getTextContent()).toContain(t('errors.homeIdentityMismatch', { home: "Alice's Home" }));
    });

    it('asks an account service that is not a saved Home too, by the identity its sign-in expects', async () => {
        const { loginEmailPassword } = await import('@/auth/password/loginEmailPassword');
        stranger = await startMachine(STRANGER);
        const address = `http://127.0.0.1:${stranger.port}`;
        const signIn = (serverIdentityId: string) => loginEmailPassword({ email: EMAIL, password: PASSWORD, credentialTarget: 'account_directory',
            target: { endpointUrl: address, canonicalServerUrl: address, addressAnchorUrl: address, serverId: serverIdentityId, serverIdentityId,
                certificateTarget: { status: 'unavailable', reason: 'no_approved_application_origin' } } }).catch((error: unknown) => error);
        await signIn(STRANGER);
        expect(stranger.requestedPaths()).toContain('/v1/auth/email/login');
        stranger.forgetRequests();
        expect(await signIn('srv_account_service')).toMatchObject({ code: 'home-identity-mismatch' });
        expect([...new Set(stranger.requestedPaths())]).toEqual(['/v1/features']);
    });
});
