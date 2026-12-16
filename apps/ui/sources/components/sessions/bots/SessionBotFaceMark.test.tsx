import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
// The Session composer's draft is owned by the sync runtime (materialized through the engine, written through the
// composer document owner); the chooser only hands it the request text, so that is the boundary this suite stands on.
const appendToActiveSessionDraft = vi.hoisted(() => vi.fn(async (_input: unknown, _lifetime: unknown, _createdAtMs: number) => ({ status: 'appended' as const })));
vi.mock('@/sync/ops/actions/appShellAction', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/ops/actions/appShellAction')>()),
    appendToActiveSessionDraft,
}));

const runtime = installSessionPaneRuntimeTestHarness({ scopeId: ({ sessionId, serverId }) => createSessionPaneScopeId(sessionId, serverId),
    features: () => createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: false } } } }),
});
const { SessionBotFaceMark } = await import('./SessionBotFaceMark');

describe('SessionBotFaceMark Custom', () => {
    afterEach(async () => {
        appendToActiveSessionDraft.mockClear();
        await standardCleanup();
    });

    it('puts the shape request in the Bot\'s composer and closes the chooser when an empty Custom tile is pressed', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime()!;
        const screen = await renderScreen(<runtime.Wrapper><SessionBotFaceMark sessionId="release-captain"
            serverId={accountLifetime.scope.serverId} accountLifetime={accountLifetime} size={32}
            facts={{ seed: 'release-captain', face: null }} /></runtime.Wrapper>);
        await screen.pressByTestIdAsync('bot-face-mark');
        await screen.pressByTestIdAsync('bot-face-body:custom');
        await vi.waitFor(() => expect(appendToActiveSessionDraft).toHaveBeenCalledTimes(1));
        expect(appendToActiveSessionDraft.mock.calls[0]![0]).toEqual({ sessionId: 'release-captain', text: t('bots.face.customPrompt') });
        expect(appendToActiveSessionDraft.mock.calls[0]![1]).toBe(accountLifetime);
        await vi.waitFor(() => expect(screen.findByTestId('bot-face-picker')).toBeNull());
    });

    it('offers no empty Custom tile when the Bot\'s Account is not known, so there is nothing to ask', async () => {
        const screen = await renderScreen(<runtime.Wrapper><SessionBotFaceMark sessionId="release-captain" serverId={null}
            size={32} facts={{ seed: 'release-captain', face: null }} /></runtime.Wrapper>);
        await screen.pressByTestIdAsync('bot-face-mark');
        expect(screen.findByTestId('bot-face-body:surprise')).not.toBeNull();
        expect(screen.findByTestId('bot-face-body:custom')).toBeNull();
    });
});
