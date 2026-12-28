import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createSessionFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { projectSessionSelectionRows } from '@/components/sessions/selection/projectSessionSelectionRows';
import type { SessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { ReviewImplementationOptions } from '@/components/reviews/detail/ReviewImplementationOptions';
import { TranscriptSendToSessionModal } from './TranscriptSendToSessionModal';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return await createLegendListModuleMock({ renderItems: true, renderItemLimit: 20 });
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
afterEach(async () => { await standardCleanup(); await homes.reset(); });

it.each(['snapshot', 'paged'] as const)('offers New Session in the %s chooser only when the destination permits creation', async (mode) => {
    const serverId = await homes.addHome({ name: 'Review destination', serverUrl: 'https://review-destination.test', accountId: 'alice', currentAccount: true });
    const onResolve = vi.fn();
    const onOptions = vi.fn();
    const existing = createSessionFixture({ id: 'existing-destination' });
    const readPage: SessionSelectionPageReader = {
        serverId,
        read: async () => ({ rows: projectSessionSelectionRows([{ ...existing, serverId }]), nextCursor: null }),
    };
    const props = { sourceServerId: serverId, sessionCandidates: [], onResolve, onClose: vi.fn(),
        ...(mode === 'paged' ? { readPage } : {}),
    };
    const newSessionOption = 'transcript-send-to-session-option-new-session';
    const restricted = await renderScreen(<TranscriptSendToSessionModal {...props} selectionOnly />);
    try {
        await flushHookEffects();
        expect(restricted.findByTestId(newSessionOption)).toBeNull();
    } finally { await restricted.unmount(); }
    const screen = await renderScreen(<TranscriptSendToSessionModal {...props} selectionOnly destination={{
        excludedSessionId: '', capability: 'submitAgentInput', title: 'Apply findings', allowNewSession: true,
        newSessionContent: <ReviewImplementationOptions source={mode === 'snapshot'
            ? { kind: 'branch', base: 'main', head: 'topic' }
            : { kind: 'workingTree', area: 'pending' }} folderCount={2} initialCheckFix={true} onChange={onOptions} />,
    }} />);
    try {
        await flushHookEffects();
        expect(screen.findByTestId(newSessionOption), screen.getTextContent()).not.toBeNull();
        expect(screen.findByTestId('review-implement:per-folder') !== null).toBe(mode === 'snapshot');
        const checker = screen.findByTestId('review-implement:check-fix-switch');
        expect(checker?.props.value).toBe(true);
        await screen.pressByTestIdAsync('review-implement:check-fix');
        expect(onOptions).toHaveBeenLastCalledWith({ checkFix: false, perFolder: false });
        expect(onResolve).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync(newSessionOption);
        expect(onResolve).toHaveBeenCalledExactlyOnceWith({ kind: 'newSession' });
        expect(homes.requests.some(request => request.method === 'POST' && request.path.includes('/messages'))).toBe(false);
    } finally { await screen.unmount(); }
});
