import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { chooseReviewRound } from '@/dev/testkit/harness/chooseReviewRound';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { formatMoment } from '@/utils/datetime/formatMoment';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ReviewRoundPicker } = await import('./ReviewRoundPicker');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

const ENDED = Date.now() - 60_000;
const CHOICES = [{ ordinal: 1, at: ENDED, line: '9c1e4b2 · 5 findings' }, { ordinal: 2, at: null, line: '' }];

it('names each round with when it ended and what it found, and opens the chosen one', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://round-picker.test', request: async () => Response.json({}, { status: 404 }) });
  function Page() {
    const [round, setRound] = React.useState(2);
    return <ReviewRoundPicker choices={CHOICES} selectedRound={round} onSelectRound={setRound} />;
  }
  const screen = await fixture.render(<Page />);
  try {
    expect(screen.getTextContent()).toContain('Round 2');
    expect(screen.getTextContent()).not.toContain('5 findings');
    await screen.pressByTestIdAsync('review-detail:rounds');
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(screen.getTextContent()).toContain('9c1e4b2 · 5 findings');
    });
    expect(screen.getTextContent().replaceAll('\u00a0', ' ')).toContain(`Round 1 · ${formatMoment(ENDED, Date.now())}`.replaceAll('\u00a0', ' '));
    expect(screen.findHostByTestId('review-detail:round:2')).not.toBeNull();
    // The same press closes the open menu; choosing goes through its own opening.
    await screen.pressByTestIdAsync('review-detail:rounds');
    await chooseReviewRound(screen, 1);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:round:1')).toBeNull());
    expect(screen.getTextContent()).toContain('Round 1');
  } finally { await screen.unmount(); }
});
