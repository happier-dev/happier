import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { AlertButton } from '@/modal/types';
import { storage } from '@/sync/domains/state/storageStore';
import type { Settings } from '@/sync/domains/settings/settings';

import { ConnectedServiceAccountStatusSettings } from './ConnectedServiceAccountStatusSettings';

// The sync singleton pushes account settings to the server (system boundary); apply the delta locally.
vi.mock('@/sync/runtime/getSyncSingleton', () => ({
    getSyncSingleton: () => ({
        applySettings: (delta: Partial<Settings>) => {
            storage.setState((state) => ({ ...state, settings: { ...state.settings, ...delta } }));
        },
    }),
}));

const openExternalUrl = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl }));

// The dialog is a platform boundary: answer it by pressing the next scripted button.
const dialog = vi.hoisted(() => ({ answers: [] as string[], messages: [] as Array<string | undefined> }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alertAsync: async (_title: string, message?: string, buttons?: AlertButton[]) => {
                dialog.messages.push(message);
                const answer = dialog.answers.shift();
                buttons?.find((button) => button.text === answer)?.onPress?.();
            },
        },
    }).module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

describe('ConnectedServiceAccountStatusSettings', () => {
    const previousState = storage.getState();
    afterEach(() => {
        storage.setState(previousState, true);
        dialog.answers = [];
        dialog.messages = [];
        standardCleanup();
    });

    it('turns Antigravity reads on only after the consent dialog is continued', async () => {
        const screen = await renderScreen(<ConnectedServiceAccountStatusSettings serviceId="antigravity" />);
        const switchId = 'settings-connected-service-usage-reads:antigravity:switch';
        expect(screen.tree.findByTestId(switchId)!.props.value).toBe(false);

        dialog.answers = ['connectedServices.accountStatusConsent.learnMore', 'common.cancel'];
        await act(async () => { await screen.tree.findByTestId(switchId)!.props.onValueChange(true); });
        expect(openExternalUrl).toHaveBeenCalledWith('https://antigravity.google/docs/faq');
        expect(dialog.messages).toEqual([
            'connectedServices.accountStatusConsent.noticeBody',
            'connectedServices.accountStatusConsent.noticeBody',
        ]);
        expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1.antigravity).not.toBe(true);
        expect(screen.tree.findByTestId(switchId)!.props.value).toBe(false);

        dialog.answers = ['common.continue'];
        await act(async () => { await screen.tree.findByTestId(switchId)!.props.onValueChange(true); });
        expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1).toEqual({ antigravity: true });

        // Turning it off needs no consent.
        await act(async () => { await screen.tree.findByTestId(switchId)!.props.onValueChange(false); });
        expect(dialog.messages).toHaveLength(3);
        expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1).toEqual({ antigravity: false });
    });

    it('asks for consent to read the native Devin account before enabling usage', async () => {
        const screen = await renderScreen(<ConnectedServiceAccountStatusSettings serviceId="devin" />);
        const toggle = screen.tree.findByTestId('settings-connected-service-usage-reads:devin:switch')!;
        expect(toggle.props.value).toBe(false);

        dialog.answers = ['common.cancel'];
        await act(async () => { await toggle.props.onValueChange(true); });
        expect(dialog.messages).toEqual(['connectedServices.accountStatusConsent.devinNoticeBody']);
        expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1.devin).not.toBe(true);

        dialog.answers = ['common.continue'];
        await act(async () => { await toggle.props.onValueChange(true); });
        expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1.devin).toBe(true);
    });

    it('shows a released per-agent Google value as on', async () => {
        storage.setState((state) => ({ ...state, settings: { ...state.settings,
            connectedServicesAccountStatusByAgentIdV1: { agy: true } } }));
        const screen = await renderScreen(<ConnectedServiceAccountStatusSettings serviceId="antigravity" />);
        expect(screen.tree.findByTestId('settings-connected-service-usage-reads:antigravity:switch')!.props.value).toBe(true);
    });

    it('starts on for a default-on service and turns off without a dialog', async () => {
        const screen = await renderScreen(<ConnectedServiceAccountStatusSettings serviceId="claude-subscription" />);
        const switchId = 'settings-connected-service-usage-reads:claude-subscription:switch';
        expect(screen.tree.findByTestId(switchId)!.props.value).toBe(true);

        await act(async () => { await screen.tree.findByTestId(switchId)!.props.onValueChange(false); });
        expect(dialog.messages).toEqual([]);
        expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1).toEqual({ 'claude-subscription': false });
        expect(screen.tree.findByTestId(switchId)!.props.value).toBe(false);
    });

    it('renders nothing for a service without Happier-side usage reads', async () => {
        const screen = await renderScreen(<ConnectedServiceAccountStatusSettings serviceId="anthropic" />);
        expect(screen.tree.findByTestId('settings-connected-service-usage-reads:anthropic')).toBeNull();
    });
});
