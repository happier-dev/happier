import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const { WorkflowMissingDefinitionState } = await import('./WorkflowMissingDefinitionState');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');

afterEach(() => standardCleanup());

const drawsScene = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllHostsByTestId('scene-planet').length > 0;

describe('whole-page failures', () => {
    it('draws the failed scene for a workflow route that cannot open, and keeps a local card\'s glyph', async () => {
        // SWEEP-B: a whole page that could not load reads as a failed scene, never the offline cloud.
        expect(drawsScene(await renderScreen(<WorkflowMissingDefinitionState />))).toBe(true);
        // A section's own failure stays its small glyph (the page opts in; local cards do not).
        expect(drawsScene(await renderScreen(<SurfaceStateCard kind="unavailable" title="Couldn’t load" />))).toBe(false);
    });
});
