import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));

const { WorkspaceRouteBody } = await import('@/app/(app)/bot-template');

afterEach(() => { standardCleanup(); router.replace.mockReset(); });

it('says why an address without a template cannot open, and leads Home', async () => {
    const screen = await renderScreen(<WorkspaceRouteBody />);
    // Visual Check row 143: on a phone "Template unavailable" had no reason and no way on.
    expect(screen.getTextContent()).toContain('terminal.invalidConnectionLink');
    await screen.pressByTestIdAsync('bot-template-invalid-route-home');
    expect(router.replace).toHaveBeenCalledWith('/');
});
