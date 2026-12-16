import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { readSessionsLibraryEngine, SessionsLibraryLeadStatus } from './SessionsLibraryCells';

afterEach(standardCleanup);

it('gives an open lead the same done/total chip as the column row', async () => {
  const lead = createSessionListRenderableSessionFixture({
    id: 'lead',
    active: true,
    managedSessions: {
      total: 2,
      working: 1,
      needsYou: 0,
      stalled: 0,
      finished: 1,
      attentionPrimary: null,
    },
  });
  const quiet = createSessionListRenderableSessionFixture({
    id: 'quiet',
    active: true,
  });
  const screen = await renderScreenWithHappierUi(
    <>
      <SessionsLibraryLeadStatus session={lead} occurrenceId="lead-row" />
      <SessionsLibraryLeadStatus session={quiet} occurrenceId="quiet-row" />
    </>,
  );
  expect(screen.findByTestId('session-row-progress-chip:lead-row')).toBeTruthy();
  expect(screen.getTextContent()).toContain('1/2');
  expect(screen.findByTestId('session-row-progress-chip:quiet-row')).toBeNull();
});

it('names the Engine by its Agent catalog title, not the raw agent id', () => {
  const session = createSessionListRenderableSessionFixture({
    metadata: { path: '/Users/tester/project', host: 'dev', flavor: 'claude' },
  });
  expect(readSessionsLibraryEngine(session)).toBe('Claude');
});
