import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';

installNavigationCommonModuleMocks({ text: () => vi.importActual('@/text') });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const { TranscriptMarkerRow } = await import('./TranscriptMarkerRow');
const { formatActiveStepElapsed } = await import('@/components/projects/deployments/DeploymentStepStrip');

afterEach(standardCleanup);

it('renders the ready machine and its recorded duration through the real translation', async () => {
  const screen = await renderScreen(<TranscriptMarkerRow marker={{
    type: 'machine-ready', operationId: 'spawn', firstTurnLocalId: 'first-turn',
    machineName: 'Devbox', durationMs: 41000,
  }} />);

  expect(screen.getTextContent()).toContain('Devbox');
  expect(screen.getTextContent()).toContain(formatActiveStepElapsed(41000));
});

it('says how long a turn worked before its usage limit, never that it failed', async () => {
  const line = async (outcome: 'limited' | 'failed') => (await renderScreen(<TranscriptMarkerRow
    marker={{ type: 'turn-end', outcome, durationMs: 14_000, joinsChanges: false }} />)).getTextContent();
  expect(await line('limited')).toBe('Worked for 14s');
  expect(await line('failed')).toBe('Failed after 14s');
});
