// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AGENTS } from '../data/agents';
import { LocaleProvider } from '../i18n';
import { R11AgentDetailPage } from './R11AgentDetailPage';

describe('an agent page on phones', () => {
  it('shows the app’s window at a phone crop of the live session list, loaded when somebody scrolls to it', () => {
    const agent = AGENTS[0];
    const page = document.createElement('div');
    page.innerHTML = renderToStaticMarkup(
      <LocaleProvider locale="en" path={`/agents/${agent.slug}`}>
        <R11AgentDetailPage agent={agent} />
      </LocaleProvider>,
    );

    const hero = page.querySelector('.ed-hero__desk .ed-shot');
    expect(hero?.hasAttribute('data-mcrop')).toBe(true);
    expect(hero?.getAttribute('style')).toContain('--mar:');
    expect(hero?.querySelector('img')?.getAttribute('loading')).toBe('lazy');
  });
});
