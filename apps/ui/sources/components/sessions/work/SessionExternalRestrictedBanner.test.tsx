/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import type { Session } from '@/sync/domains/state/storageTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const executeActionMock = vi.fn();

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

vi.mock('@hugeicons/react-native', () => ({
    HugeiconsIcon: (props: Record<string, unknown>) => React.createElement('HugeiconsIcon', props),
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Text', props, props.children),
}));

const useApprovalProfilesSpy = vi.fn(() => {
    throw new Error('SessionExternalRestrictedBanner must not subscribe to useApprovalProfiles');
});
const useServerCredentialAccountScopeBindingMock = vi.fn(() => ({
    binding: { serverId: 'server-1', accountId: 'account-1' },
}));

vi.mock('@/hooks/approvals/useApprovalProfiles', () => ({
    useApprovalProfiles: (...args: unknown[]) => useApprovalProfilesSpy(...args),
}));

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: (...args: unknown[]) =>
        useServerCredentialAccountScopeBindingMock(...args),
}));

vi.mock('@/components/approvals/ApprovalProfileAction', () => ({
    ApprovalProfileAction: ({ request }: { request: { run: (execute: typeof executeActionMock) => Promise<void> } }) => {
        React.useEffect(() => {
            void request.run(executeActionMock);
        }, [request]);
        return null;
    },
}));

function makeSession(approvalProfileId: string | null, accessLevel?: 'view'): Session {
    return {
        id: 'session-ext-1',
        metadataVersion: 7,
        ...(accessLevel ? { accessLevel } : {}),
        metadata: {
            path: '/repo',
            host: 'machine-1',
            machineId: 'machine-1',
            approvalProfileId,
        },
    } as unknown as Session;
}

const { SessionExternalRestrictedBanner } = await import('./SessionExternalRestrictedBanner');

describe('SessionExternalRestrictedBanner (U2)', () => {
    beforeEach(() => {
        executeActionMock.mockReset();
        executeActionMock.mockResolvedValue({ ok: true });
        useApprovalProfilesSpy.mockClear();
        useServerCredentialAccountScopeBindingMock.mockClear();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('hides for a Session using the normal Account default approval profile', async () => {
        const screen = await renderScreen(
            <SessionExternalRestrictedBanner session={makeSession(null)} serverId="server-1" />,
        );

        expect(screen.findByTestId('session-external-restricted-banner')).toBeNull();
    });

    it('renders calmly for External / Restricted and switches to Account default in one click via session.approval_profile.set with Undo', async () => {
        const restrictedSession = makeSession(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);

        const screen = await renderScreen(
            <SessionExternalRestrictedBanner session={restrictedSession} serverId="server-1" />,
        );

        // 1. Calm neutral banner: where it started as the title, what asks as its subtitle, and the owner's
        //    direct Trust thread button.
        expect(screen.findByTestId('session-external-restricted-banner')).not.toBeNull();
        const { t } = await import('@/text');
        const bannerText = screen.findByTestId('session-external-restricted-banner')!
            .findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
            .map((node) => node.props.children as string);
        expect(bannerText).toContain(t('session.externalRestricted.bannerTitle', { source: t('session.externalRestricted.defaultSource') }));
        expect(bannerText).toContain(t('session.externalRestricted.bannerSubtitle'));
        expect(screen.findByTestId('session-external-restricted-trust')).not.toBeNull();

        // 2. Clicking Trust thread directly invokes the person-only session.approval_profile.set Action with approvalProfileId: null.
        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-trust'));
        expect(screen.findByTestId('session-external-restricted-confirm')).toBeNull();
        expect(executeActionMock).toHaveBeenCalledTimes(1);
        expect(executeActionMock).toHaveBeenCalledWith('session.approval_profile.set', {
            sessionId: 'session-ext-1',
            serverId: 'server-1',
            expectedMetadataRevision: 7,
            approvalProfileId: null,
        });

        // 3. Re-render with updated Session metadata (Account default) -> shows quiet one-line Undo state.
        await screen.update(
            <SessionExternalRestrictedBanner session={makeSession(null)} serverId="server-1" />,
        );
        expect(screen.findByTestId('session-external-restricted-trusted')).not.toBeNull();
        expect(screen.findByTestId('session-external-restricted-undo')).not.toBeNull();

        // 4. Clicking Undo re-applies External / Restricted via session.approval_profile.set.
        executeActionMock.mockClear();
        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-undo'));
        expect(executeActionMock).toHaveBeenCalledWith('session.approval_profile.set', {
            sessionId: 'session-ext-1',
            serverId: 'server-1',
            expectedMetadataRevision: 7,
            approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
        });
    });

    it('keeps the restricted notice and names the Action owner’s permission refusal', async () => {
        executeActionMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'action_forbidden',
            error: 'action_forbidden',
            effectAttempted: false,
        } satisfies ActionExecuteFailure);
        const screen = await renderScreen(
            <SessionExternalRestrictedBanner
                session={makeSession(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)}
                serverId="server-1"
            />,
        );

        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-trust'));

        const { t } = await import('@/text');
        expect(screen.findByTestId('session-external-restricted-save-failed-text')?.props.children)
            .toBe(t('errors.permissionDenied'));
        expect(screen.findByTestId('session-external-restricted-banner')).not.toBeNull();
        expect(screen.findByTestId('session-external-restricted-undo')).toBeNull();
        expect(executeActionMock).toHaveBeenCalledTimes(1);
    });

    it('holds a stale Trust attempt for review and applies it with the updated revision only on request', async () => {
        const conflict = {
            ok: false,
            errorCode: 'conflict',
            error: 'Session metadata changed',
            effectAttempted: false,
        } satisfies ActionExecuteFailure;
        executeActionMock.mockResolvedValueOnce(conflict).mockResolvedValueOnce(conflict);
        const session = makeSession(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
        const screen = await renderScreen(
            <SessionExternalRestrictedBanner session={session} serverId="server-1" />,
        );

        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-trust'));
        expect(screen.findByTestId('session-external-restricted-conflict')).not.toBeNull();
        expect(screen.findByTestId('session-external-restricted-banner')).not.toBeNull();
        expect(screen.findByTestId('session-external-restricted-undo')).toBeNull();
        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-conflict.keep'));
        expect(screen.findByTestId('session-external-restricted-conflict')).toBeNull();
        expect(executeActionMock).toHaveBeenCalledTimes(1);

        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-trust'));
        await screen.update(
            <SessionExternalRestrictedBanner session={{ ...session, metadataVersion: 8 }} serverId="server-1" />,
        );
        expect(executeActionMock).toHaveBeenCalledTimes(2);
        await pressTestInstanceAsync(screen.findByTestId('session-external-restricted-conflict.apply'));
        expect(executeActionMock).toHaveBeenLastCalledWith('session.approval_profile.set', {
            sessionId: session.id,
            serverId: 'server-1',
            expectedMetadataRevision: 8,
            approvalProfileId: null,
        });
        expect(screen.findByTestId('session-external-restricted-conflict')).toBeNull();
    });

    it('hides the Trust thread action for read-only viewers who cannot change the Session approval profile', async () => {
        const screen = await renderScreen(
            <SessionExternalRestrictedBanner
                session={makeSession(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, 'view')}
                serverId="server-1"
            />,
        );

        expect(screen.findByTestId('session-external-restricted-banner')).not.toBeNull();
        expect(screen.findByTestId('session-external-restricted-trust')).toBeNull();
    });

    it('skips re-renders on transcript ticks when primitive banner inputs are unchanged and never subscribes to useApprovalProfiles', async () => {
        const firstSession = {
            ...makeSession(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID),
            seq: 1,
            updatedAt: 1_000,
        } as unknown as Session;

        const screen = await renderScreen(
            <SessionExternalRestrictedBanner session={firstSession} serverId="server-1" />,
        );

        expect(useApprovalProfilesSpy).not.toHaveBeenCalled();
        expect(useServerCredentialAccountScopeBindingMock).toHaveBeenCalledTimes(1);
        expect(useServerCredentialAccountScopeBindingMock).toHaveBeenCalledWith('server-1');

        // Simulate a transcript tick: new session object reference with different seq/updatedAt
        // but identical id, metadataVersion, approvalProfileId, access/accessLevel, and serverId.
        const tickedSession = {
            ...makeSession(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID),
            seq: 2,
            updatedAt: 2_000,
        } as unknown as Session;

        await screen.update(
            <SessionExternalRestrictedBanner session={tickedSession} serverId="server-1" />,
        );

        expect(useServerCredentialAccountScopeBindingMock).toHaveBeenCalledTimes(1);
        expect(useApprovalProfilesSpy).not.toHaveBeenCalled();
    });
});
