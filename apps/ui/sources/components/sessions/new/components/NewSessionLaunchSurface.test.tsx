import { runnerActivationKeyFixture } from '../../../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { renderScreen } from '@/dev/testkit';
import { createRunnerActivationClient } from '@/sync/api/ephemeralRunner/runnerActivationClient';
import { t } from '@/text';
import { act } from 'react-test-renderer';
import { activeTemporaryLaunch } from './activeTemporaryLaunchFixture';
import { NewSessionLaunchSurface } from './NewSessionLaunchSurface';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View' });
});

describe('NewSessionLaunchSurface', () => {
    it('shows a permanent Home refusal and returns to the same draft', async () => {
        const { launch, controlRef } = activeTemporaryLaunch();
        const signingKey = runnerActivationKeyFixture(new Uint8Array(32).fill(1));
        const client = createRunnerActivationClient(async (_path, init) => init?.method === 'POST'
            ? Response.json({ error: 'forbidden' }, { status: 403 })
            : Response.json({ error: 'not_found' }, { status: 404 }));
        const persistPublicRef = vi.fn();
        function Authoring() {
            const [prompt, setPrompt] = React.useState('');
            return React.createElement('View', { testID: 'draft-prompt', value: prompt, onChangeText: setPrompt });
        }
        const screen = await renderScreen(<NewSessionLaunchSurface temporaryComputerLaunch={{
            ...launch,
            input: {
                ...launch.input, client, persistPublicRef,
                prepareActivation: async () => ({
                    createdOnDeviceLabel: 'This device',
                    request: {
                        v: 1, draftId: launch.input.draftId, activationId: '00000000-0000-4000-8000-000000000001',
                        homeServerIdentityId: 'srv_runner', activationSigningPublicKey: encodeBase64(signingKey.publicKey, 'base64url'),
                        activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' }, authoringCommitment: 'A'.repeat(43),
                        artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'a'.repeat(64) },
                        endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'creator' },
                    },
                }),
            },
        }}><Authoring /></NewSessionLaunchSurface>);

        const prompt = 'Keep this draft';
        await act(async () => { screen.findByTestId('draft-prompt')?.props.onChangeText(prompt); });
        await act(async () => { await controlRef.current?.start(); });
        expect(screen.findByTestId('temporary-computer-launch-status')?.props.children).toBe(t('errors.permissionDenied'));
        expect(screen.findByTestId('temporary-computer-cancel')).toBeNull();
        expect(screen.findByTestId('temporary-computer-retry')).toBeNull();
        await screen.pressByTestIdAsync('temporary-computer-return-to-editing');

        expect(screen.findByTestId('temporary-computer-launch-overlay')).toBeNull();
        expect(screen.findByTestId('new-session-launch-authoring')?.props.inert).not.toBe(true);
        expect(screen.findByTestId('draft-prompt')?.props.value).toBe(prompt);
        expect(persistPublicRef).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('retains an embedded draft while the launch card replaces its footprint without a bounded overlay scroll', async () => {
        let mounts = 0;
        function Authoring() {
            React.useEffect(() => { mounts += 1; }, []);
            return <ViewFixture testID="retained-embedded-authoring" />;
        }
        const { launch } = activeTemporaryLaunch();
        const screen = await renderScreen(<NewSessionLaunchSurface presentation="embedded" temporaryComputerLaunch={launch}>
            <Authoring />
        </NewSessionLaunchSurface>);
        await vi.waitFor(() => expect(screen.findByTestId('temporary-computer-launch-surface')).not.toBeNull());
        expect(mounts).toBe(1);
        expect(screen.findByTestId('new-session-launch-authoring')?.props.inert).toBe(true);
        expect(screen.findByTestId('new-session-launch-overlay-scroll')).toBeNull();
        await screen.unmount();
    });
    it('keeps authoring renders and mounts stable while its launch leaf refreshes progress', async () => {
        let renders = 0;
        let mounts = 0;
        function Authoring() {
            renders += 1;
            React.useEffect(() => { mounts += 1; }, []);
            return <ViewFixture testID="retained-authoring" />;
        }
        const { launch, controlRef } = activeTemporaryLaunch();
        const screen = await renderScreen(<NewSessionLaunchSurface temporaryComputerLaunch={launch}><Authoring /></NewSessionLaunchSurface>);

        await vi.waitFor(() => expect(screen.findByTestId('temporary-computer-launch-surface')).not.toBeNull());
        const beforeRefresh = renders;
        await act(async () => { await controlRef.current?.refresh(); });
        expect(renders).toBe(beforeRefresh);
        expect(mounts).toBe(1);
        expect(screen.findByTestId('new-session-launch-authoring')?.props.inert).toBe(true);
        await screen.unmount();
    });

    it('keeps the mounted authoring tree inert and outside accessibility traversal while launch custody is active', async () => {
        const { launch } = activeTemporaryLaunch();
        const screen = await renderScreen(
            <NewSessionLaunchSurface temporaryComputerLaunch={launch}>
                <ViewFixture testID="authoring-tree" />
            </NewSessionLaunchSurface>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('temporary-computer-launch-surface')).not.toBeNull());

        const authoring = screen.findByTestId('new-session-launch-authoring');
        expect(authoring?.props.pointerEvents).toBe('none');
        expect(authoring?.props['aria-hidden']).toBe(true);
        expect(authoring?.props.inert).toBe(true);
        await screen.unmount();
    });

    it('leaves ordinary authoring interactive when no launch overlay owns the screen', async () => {
        const screen = await renderScreen(
            <NewSessionLaunchSurface>
                <ViewFixture testID="authoring-tree" />
            </NewSessionLaunchSurface>,
        );

        const authoring = screen.findByTestId('new-session-launch-authoring');
        expect(authoring?.props.pointerEvents).toBe('auto');
        expect(authoring?.props['aria-hidden']).not.toBe(true);
        expect(authoring?.props.inert).not.toBe(true);
        expect(screen.findByTestId('new-session-launch-overlay')).toBeNull();
    });
});

function ViewFixture(props: Readonly<{ testID: string }>): React.ReactElement {
    return React.createElement('View', props);
}
