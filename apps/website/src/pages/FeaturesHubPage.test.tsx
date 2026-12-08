// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { LocaleProvider } from '../i18n';
import { R11Nav } from '../r11/components/R11Nav';
import { LITE_PRICE } from '../r11/data/cloudPlans';
import { FEATURES, GROUPS, groupOf } from '../r11/engines/features-index.js';
import { USE_CASES } from '../r11/useCases';
import { FeaturesHubPage } from './FeaturesHubPage';

const parse = (node: React.ReactElement) =>
  new DOMParser().parseFromString(
    renderToStaticMarkup(
      <LocaleProvider locale="en" path="/">
        {node}
      </LocaleProvider>,
    ),
    'text/html',
  );

/** Group label → the feature hrefs listed under it. */
const hubGroups = (page: Document) =>
  Object.fromEntries(
    [...page.querySelectorAll('section[id][aria-labelledby^="fg-"]')].map(
      (s) => [
        s.id,
        {
          label: s.querySelector('h2')!.textContent,
          hrefs: [...s.querySelectorAll('a')].map((a) =>
            a.getAttribute('href'),
          ),
        },
      ],
    ),
  );
const menuGroups = (page: Document) =>
  Object.fromEntries(
    [...page.querySelectorAll('#r11-mega section.mega__g')].map((s) => [
      s.querySelector('h2')!.textContent,
      [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')),
    ]),
  );

it('puts every feature in the same one group on /features, in the Features menu and on its own page', () => {
  const hub = hubGroups(parse(<FeaturesHubPage />));
  const menu = menuGroups(parse(<R11Nav litePrice={LITE_PRICE} />));

  // The hub's sections are the home map's groups, in its order, and each id is the group's anchor (/features#anywhere).
  expect(Object.keys(hub)).toEqual(GROUPS.map((g) => g.id));
  expect(Object.keys(menu)).toEqual(GROUPS.map((g) => g.label));

  const seen = new Map<string, string>();
  for (const g of GROUPS) {
    expect(hub[g.id].label).toBe(g.label);
    for (const slug of g.items) {
      const href = `/features/${slug === 'usage' ? 'usage-limits' : slug}`;
      expect(seen.has(slug), `${slug} is in two groups`).toBe(false);
      seen.set(slug, g.id);
      expect(hub[g.id].hrefs).toContain(href);
      // A page the menu shows behind a door (self-hosting) is still nowhere else.
      for (const [label, hrefs] of Object.entries(menu))
        if (label !== g.label) expect(hrefs).not.toContain(href);
      // The feature page's crumb names the same group.
      expect(groupOf(slug)?.id).toBe(g.id);
      expect(
        FEATURES[slug]?.label,
        `${slug} has no page identity`,
      ).toBeTruthy();
    }
    // The home map's lead links come from the group they sit under.
    for (const lead of g.lead) expect(g.items).toContain(lead);
  }
  // Every feature page is in the catalog (the two featured doors are not features).
  expect(
    Object.keys(FEATURES)
      .filter((slug) => !seen.has(slug))
      .sort(),
  ).toEqual(['software-factory', 'why']);
});

it('shows the featured use cases in the desktop Use cases menu, then the index that lists them all', () => {
  const page = parse(<R11Nav litePrice={LITE_PRICE} />);
  const uc = [...page.querySelectorAll('#r11-uc a')].map((a) =>
    a.getAttribute('href'),
  );
  const featured = USE_CASES.filter((u) => u.featured);
  expect(featured.length).toBeGreaterThan(0);
  expect(featured.length).toBeLessThan(USE_CASES.length);
  expect(uc).toEqual([
    ...featured.map((u) => `/use-cases/${u.slug}`),
    '/use-cases',
  ]);
});
