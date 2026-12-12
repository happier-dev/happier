// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { HTML, limitLogHTML } from './open';

function page(html = HTML): Document {
  const doc = document.implementation.createHTMLDocument('open');
  doc.body.innerHTML = html;
  return doc;
}

describe('/open money and promises', () => {
  it('draws the money section as its empty state, with no figure, until a month is published', () => {
    const money = page().querySelector<HTMLElement>('#money')!;
    expect(money.hidden).toBe(false);
    expect(money.querySelector('[data-money] .mempty')?.textContent).toContain('first monthly numbers');
    expect(money.textContent).not.toMatch(/\$\s?\d/);
  });

  it('lists what Happier will not do, and keeps the limit log in its own section', () => {
    const doc = page();
    expect(doc.querySelectorAll('#never .never li').length).toBeGreaterThanOrEqual(3);
    expect(doc.querySelector('#never')?.textContent).toContain('Charge for export');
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
