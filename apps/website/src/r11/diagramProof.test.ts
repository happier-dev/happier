// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import agents from './data/agents.js';
import bots from './data/bots.js';
import browser from './data/browser.js';
import computerUse from './data/computer-use.js';
import databases from './data/databases.js';
import files from './data/files.js';
import search from './data/search.js';
import servers from './data/servers.js';
import telemetry from './data/telemetry.js';
import terminal from './data/terminal.js';
import { renderEditorialHtml } from './editorialRenderer';

const PAGES = {
  agents,
  bots,
  browser,
  'computer-use': computerUse,
  databases,
  files,
  search,
  servers,
  telemetry,
  terminal,
};

describe('a feature diagram on phones', () => {
  it.each(Object.entries(PAGES))(
    '%s: every step keeps its proof as a readable phone crop',
    (slug, data) => {
      const page = document.createElement('div');
      page.innerHTML = renderEditorialHtml(slug, data);
      const steps = [...page.querySelectorAll('.ed-dg .dg__shot')];
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        // The picture a phone shows: the step's own capture, or its `narrow` twin; a phone device is too small to read there.
        const phonePic = step.querySelector(':scope > .dg-pic:not(.only-wide)');
        expect(
          phonePic?.classList.contains('dg-pic--phone'),
          `step ${(step as HTMLElement).dataset.shot} shows a whole phone`,
        ).toBe(false);
        expect(
          phonePic?.querySelector('.ed-shot[data-mcrop]'),
          `step ${(step as HTMLElement).dataset.shot} has no phone crop`,
        ).toBeTruthy();
      }
    },
  );
});
