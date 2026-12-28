// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { HTML, limitLogHTML, renderOpen } from './open';

function page(html = HTML): Document {
  const doc = document.implementation.createHTMLDocument('open');
  doc.body.innerHTML = html;
  return doc;
}

describe('/open money and promises', () => {
  it('leaves the whole money section out while no finance month is published, with nothing pointing at it', () => {
    const doc = page();
    expect(doc.querySelector('#money, [data-money], [data-money-line]')).toBeNull();
    expect(doc.querySelector('a[href*="#money"]')).toBeNull();
    expect(doc.body.textContent).not.toContain('first monthly numbers');
  });

  it('draws the money section, still without a figure, once a month is published', () => {
    const money = page(renderOpen(undefined, 'en', true)).querySelector<HTMLElement>('#money')!;
    expect(money.querySelector('[data-money]')).not.toBeNull();
    expect(money.textContent).not.toMatch(/\$\s?\d/);
  });

  it('keeps the five promises, says no list of refusals, and follows the funding with the limit log', () => {
    const doc = page();
    expect(doc.querySelectorAll('#promises .promises li')).toHaveLength(5);
    expect([...doc.querySelectorAll('section[id]')].map((section) => section.id))
      .toEqual(['why', 'promises', 'funding', 'limits', 'supporters', 'faq', 'close']);
    expect(doc.querySelector('#never, .never, a[href*="#never"]')).toBeNull();
    expect(doc.querySelector('#limits h2')?.textContent).toBe('Changes to Happier Cloud limits.');
  });
});

describe('the limit change log', () => {
  it('says so while nothing has changed', () => {
    expect(page(limitLogHTML([])).querySelector('.log__none')?.textContent).toContain('No limit has changed yet');
  });

  it('prints each entry with its notice and effective dates, in the order given', () => {
    const doc = page(limitLogHTML([
      { announced: '2027-01-05', effective: '2027-02-04', text: 'Free keeps a session for 60 days after its last activity.' },
      { announced: '2026-12-01', effective: '2026-12-31', text: 'An earlier change.' },
    ]));
    const entries = [...doc.querySelectorAll('.log__entry')];
    expect(entries).toHaveLength(2);
    expect(entries[0]!.querySelector('dd time')?.textContent).toBe('January 5, 2027');
    expect(entries[0]!.querySelectorAll('dd time')[1]?.getAttribute('datetime')).toBe('2027-02-04');
    expect(entries[0]!.querySelector('p')?.textContent).toContain('60 days');
  });
});
