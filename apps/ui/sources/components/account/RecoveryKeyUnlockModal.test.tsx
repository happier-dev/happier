import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { installAccountCommonModuleMocks } from './accountTestHelpers';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { keyChallengeV2Fixture } from '@/dev/testkit/fixtures/authChallengeFixtures';

const runtime = vi.hoisted(() => ({
    focused: [] as string[],
}));

// The host TextInput is the platform boundary that receives focus; PasswordField and its ref
// forwarding stay real above it.
installAccountCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock, createFocusableTextInputMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            TextInput: createFocusableTextInputMock(() => {}, (props) => { runtime.focused.push(String(props.testID)); }),
        });
    },
});

// installAccountCommonModuleMocks registers its mocks when it runs, so the owner graph loads after it.
const { RecoveryKeyUnlockModal } = await import('./RecoveryKeyUnlockModal');
const recovery = await import('@/auth/password/recoverPasswordEnvelopeSecret');
const { preparePasswordCredentialMaterialV1 } = await import('@/auth/password/preparePasswordCredential');

async function passwordService(secret: Uint8Array) {
    const prepared = await preparePasswordCredentialMaterialV1({ password: 'right password value', secret });
    return vi.fn(async (path: string, _init?: RequestInit) => path.endsWith('/prelogin')
        ? Response.json({ v: 1, kind: 'e2ee_password_unlock', kdf: prepared.envelope.kdf })
        : Response.json({ envelope: prepared.envelope, expectedAccountId: 'account-a',
            challenge: keyChallengeV2Fixture({ challengeId: 'recovery-challenge', nonce: 'recovery-nonce' }),
        }));
}

beforeEach(() => installPasswordKdfWorkerBoundary());

afterEach(() => {
    standardCleanup();
    runtime.focused.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('RecoveryKeyUnlockModal', () => {
    it('focuses the password field after a failed local unlock', async () => {
        const request = await passwordService(new Uint8Array(32).fill(29));
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email="person@example.test"
            request={request}
            onUnlocked={vi.fn()}
            onClose={vi.fn()}
            readAddress={() => null}
        />);

        await act(async () => screen.findByTestId('recovery-key-unlock-password')?.props.onChangeText('wrong password value'));
        await screen.pressByTestIdAsync('recovery-key-unlock-submit');

        await vi.waitFor(async () => { await act(async () => {}); expect(runtime.focused).toEqual(['recovery-key-unlock-password']); });
        const { t } = await import('@/text');
        expect(screen.getTextContent()).toContain(t('settingsAccount.nativePassword.signInFailed'));
    });

    it('shows the password service rate limit during recovery key unlock', async () => {
        const { t } = await import('@/text');
        const passwordRequest = await passwordService(new Uint8Array(32).fill(29));
        const onUnlocked = vi.fn();
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email="person@example.test"
            request={async (path, init) => path.endsWith('/prelogin')
                ? await passwordRequest(path, init)
                : Response.json({ error: 'password_hash_overloaded' }, { status: 429 })}
            onUnlocked={onUnlocked}
            onClose={vi.fn()}
            readAddress={() => null}
        />);

        await act(async () => screen.findByTestId('recovery-key-unlock-password')?.props.onChangeText('right password value'));
        await screen.pressByTestIdAsync('recovery-key-unlock-submit');

        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(t('settingsAccount.nativePassword.rateLimited')); });
        expect(onUnlocked).not.toHaveBeenCalled();
    });

    it('does not call the password wrong when nothing could be sent', async () => {
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email="person@example.test"
            request={async () => { throw new TypeError('Network request failed'); }}
            onUnlocked={vi.fn()}
            onClose={vi.fn()}
            readAddress={() => null}
        />);

        await act(async () => screen.findByTestId('recovery-key-unlock-password')?.props.onChangeText('right password value'));
        await screen.pressByTestIdAsync('recovery-key-unlock-submit');

        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findHostByTestId('recovery-key-unlock-password-error')).not.toBeNull(); });
        const { t } = await import('@/text');
        expect(screen.getTextContent()).toContain(t('settingsAccount.nativePassword.offline'));
        expect(screen.getTextContent()).not.toContain(t('settingsAccount.nativePassword.signInFailed'));
    });

    it('says so when the phone could not unlock, and keeps the password ready', async () => {
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email="person@example.test"
            request={vi.fn()}
            onUnlocked={vi.fn()}
            onClose={vi.fn()}
            readAddress={() => null}
            unlockWithPhone={async () => 'failed'}
        />);

        await screen.pressByTestIdAsync('recovery-key-unlock-phone');

        const { t } = await import('@/text');
        expect(screen.getTextContent()).toContain(t('settingsAccount.phoneUnlockFailed'));
        expect(screen.findByTestId('recovery-key-unlock-password')).not.toBeNull();
    });

    it('clears the recovered bytes after handing a usable view to the disclosure owner', async () => {
        const request = await passwordService(new Uint8Array(32).fill(29));
        // Observe the real return value to verify the caller erases its local secret buffer.
        const recover = vi.spyOn(recovery, 'recoverPasswordEnvelopeSecret');
        const observed: Array<Uint8Array | string> = [];
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email="person@example.test"
            request={request}
            onUnlocked={(value) => { observed.push(typeof value === 'string' ? value : value.slice()); }}
            onClose={vi.fn()}
            readAddress={() => null}
        />);

        await act(async () => screen.findByTestId('recovery-key-unlock-password')?.props.onChangeText('right password value'));
        await screen.pressByTestIdAsync('recovery-key-unlock-submit');

        await vi.waitFor(async () => { await act(async () => {}); expect(observed[0]).toEqual(new Uint8Array(32).fill(29)); });
        expect(await recover.mock.results[0]!.value).toEqual(new Uint8Array(32));
        expect(screen.findByTestId('recovery-key-unlock-password')?.props.value).toBe('');
    });

    it('does not disclose the key when the unlock response arrives after dismissal', async () => {
        const passwordRequest = await passwordService(new Uint8Array(32).fill(29));
        const unlockSent = createDeferred<void>();
        const unlockResponse = createDeferred<void>();
        const onUnlocked = vi.fn();
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email="person@example.test"
            request={async (path, init) => {
                if (!path.endsWith('/prelogin')) {
                    unlockSent.resolve();
                    await unlockResponse.promise;
                }
                return await passwordRequest(path, init);
            }}
            onUnlocked={onUnlocked}
            onClose={vi.fn()}
            readAddress={() => null}
        />);

        const password = screen.findByTestId('recovery-key-unlock-password')!;
        await act(async () => password.props.onChangeText('right password value'));
        let submission: Promise<void> | undefined;
        act(() => { submission = password.props.onSubmitEditing(); });
        try {
            await unlockSent.promise;
            await screen.unmount();
        } finally {
            await act(async () => {
                unlockResponse.resolve();
                await submission;
            });
        }
        expect(onUnlocked).not.toHaveBeenCalled();
    });

    it('asks for the sign-in email too when the caller does not know it, and unlocks with what was typed', async () => {
        const request = await passwordService(new Uint8Array(32).fill(5));
        const onUnlocked = vi.fn();
        const screen = await renderScreen(<RecoveryKeyUnlockModal
            email={null}
            request={request}
            onUnlocked={onUnlocked}
            onClose={vi.fn()}
            readAddress={() => null}
        />);

        await act(async () => screen.findByTestId('recovery-key-unlock-email')?.props.onChangeText('person@example.test'));
        await act(async () => screen.findByTestId('recovery-key-unlock-password')?.props.onChangeText('wrong password value'));
        await screen.pressByTestIdAsync('recovery-key-unlock-submit');
        // A wrong pair is a typed error under the field; the key is not disclosed.
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findHostByTestId('recovery-key-unlock-password-error')).not.toBeNull(); });
        expect(onUnlocked).not.toHaveBeenCalled();
        expect(request.mock.calls.every(([, init]) => JSON.parse(String(init?.body)).email === 'person@example.test')).toBe(true);

        await act(async () => screen.findByTestId('recovery-key-unlock-password')?.props.onChangeText('right password value'));
        await screen.pressByTestIdAsync('recovery-key-unlock-submit');
        await vi.waitFor(async () => { await act(async () => {}); expect(onUnlocked).toHaveBeenCalledTimes(1); });
    });
});
