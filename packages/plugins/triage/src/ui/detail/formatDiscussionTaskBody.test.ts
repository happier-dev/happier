import { expect, it } from 'vitest';
import { formatDiscussionTaskBody, readDiscussionTaskBody } from './formatDiscussionTaskBody.js';

it('reads back who said what from a saved task, and leaves the person’s own words alone', () => {
  const quotes = [
    { author: 'Sarah *S.*', text: 'It is the **delivery price**.\n\n> as I wrote\n- since March' },
    { author: 'Pasqual', text: 'We raised it.' },
  ];
  const notes = '> **Not a quote** of ours\n\nPlease check **March**.';
  expect(readDiscussionTaskBody(formatDiscussionTaskBody(quotes, notes))).toEqual({ quotes, notes });
  expect(readDiscussionTaskBody(formatDiscussionTaskBody(quotes, ''))).toEqual({ quotes, notes: '' });
  expect(readDiscussionTaskBody('Only my notes')).toEqual({ quotes: [], notes: 'Only my notes' });
});
