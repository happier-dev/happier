import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  contributorRowHtml,
  fetchPublicStat,
  latestSupportersHtml,
  parseContributors,
  parseSupporters,
  supporterLineHtml,
  supporterRowHtml,
  supportersSummary,
} from './publicWalls';

/** Text a reader or screen reader gets from a fragment: tags dropped, entities decoded. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

/** A `supporters.json` document. Names are test values. */
const WALL = {
  schemaVersion: 1,
  generatedAt: '2026-11-29T08:00:00Z',
  total: 50,
  entries: [
    { number: 42, name: 'Sofia Ortega', since: 2026 },
    {
      number: 1,
      name: '  Mara K. ',
      since: 2026,
      link: 'https://example.com/mara',
    },
    { number: 2, name: 'jonas.dev', since: 2026, link: 'javascript:alert(1)' },
    // Supporters who chose no public name are on the wall by number alone.
    { number: 3, name: null, since: 2026 },
    { number: 7, since: 2026 },
    { number: 9, name: '   ' },
    // The live API row carries no year.
    { number: 11, name: 'Lee' },
  ],
};

describe('supporters.json', () => {
  it('reads named and anonymous entries, ignoring every link, in number order', () => {
    const wall = parseSupporters(WALL);
    expect(wall).toEqual({
      total: 50,
      entries: [
        { number: 1, name: 'Mara K.', since: 2026 },
        { number: 2, name: 'jonas.dev', since: 2026 },
        { number: 3, name: null, since: 2026 },
        { number: 7, name: null, since: 2026 },
        { number: 9, name: null, since: null },
        { number: 11, name: 'Lee', since: null },
        { number: 42, name: 'Sofia Ortega', since: 2026 },
      ],
    });
  });

  it('rejects the whole document when any entry is malformed, so the page keeps what it had', () => {
    expect(
      parseSupporters({
        ...WALL,
        entries: [{ number: 'x', name: 'Mallory', since: 2026 }],
      }),
    ).toBeNull();
    expect(
      parseSupporters({ ...WALL, entries: [{ number: 0, name: 'Zero' }] }),
    ).toBeNull();
    expect(
      parseSupporters({ ...WALL, entries: [{ number: 4, name: 7 }] }),
    ).toBeNull();
    expect(
      parseSupporters({
        ...WALL,
        entries: [{ number: 4, name: 'Old', since: 1999 }],
      }),
    ).toBeNull();
    expect(parseSupporters({ entries: [] })).toBeNull();
    expect(parseSupporters('nope')).toBeNull();
  });

  it('never counts fewer supporters than it lists', () => {
    expect(parseSupporters({ ...WALL, total: 2 })?.total).toBe(7);
  });

  it('thanks a /s/<n> holder in four lines: named or not, with or without a year', () => {
    expect(
      text(supporterLineHtml({ number: 1, name: 'Mara K.', since: 2026 })),
    ).toBe('No. 1 · Mara K. · since 2026, thank you');
    expect(
      text(supporterLineHtml({ number: 3, name: null, since: 2026 })),
    ).toBe('No. 3 · since 2026, thank you');
    expect(
      text(supporterLineHtml({ number: 11, name: 'Lee', since: null })),
    ).toBe('No. 11 · Lee, thank you');
    expect(
      text(supporterLineHtml({ number: 9, name: null, since: null })),
    ).toBe('No. 9, thank you');
    expect(
      supporterLineHtml({ number: 5, name: '<img src=x>', since: null }),
    ).not.toContain('<img');
  });

  it('lists a named supporter with their name and an anonymous one by number alone, linking nowhere', () => {
    const named = supporterRowHtml({
      number: 2,
      name: 'jonas.dev',
      since: 2026,
    });
    const anonymous = supporterRowHtml({ number: 3, name: null, since: null });
    expect(named).not.toContain('<a');
    expect(anonymous).not.toContain('<a');
    expect(text(named)).toContain('jonas.dev');
    // Visible by number alone; assistive tech hears the same words the planet tooltip shows.
    expect(anonymous).toContain('<span class="sr">Name not shown</span>');
    expect(text(anonymous).replace('Name not shown', '').trim()).toBe('3');
    expect(
      supporterRowHtml({ number: 4, name: '"><script>', since: null }),
    ).not.toContain('<script');
  });

  it('shows the latest six on /open as supporter chips, an anonymous one visibly by number', () => {
    const wall = parseSupporters(WALL)!;
    const html = latestSupportersHtml(wall.entries, { mark: '<i class="mark"></i>' });
    expect(html).not.toContain('<a');
    const chips = [...html.matchAll(/<span class="b-chip">(.*?)<\/span><\/span>/g)].map((m) => text(m[1]));
    expect(chips).toEqual(['No. 42 · Sofia Ortega', 'No. 11 · Lee', 'No. 9', 'No. 7', 'No. 3', 'No. 2 · jonas.dev']);
    expect(html.split('<i class="mark"></i>')).toHaveLength(7);
    expect(latestSupportersHtml([{ number: 4, name: '"><script>', since: null }])).not.toContain('<script');
  });

  it('sums the wall up in one line, naming the anonymous numbers only when there are some', () => {
    expect(supportersSummary(parseSupporters(WALL)!)).toBe(
      '4 names from 50 supporter numbers. A number with no name is someone who chose not to show one, and they count just the same.',
    );
    expect(supportersSummary({ total: 3, entries: [1, 2, 3].map((number) => ({ number, name: null, since: null })) })).toBe(
      '3 supporters so far. None has chosen to show a name yet, and every number counts just the same.',
    );
    expect(supportersSummary({ total: 1, entries: [{ number: 1, name: 'Mara K.', since: null }] })).toBe('1 name from 1 supporter number.');
    expect(supportersSummary({ total: 0, entries: [] })).toBeNull();
  });
});

/** A `contributors.json` document. Logins are test values. */
const DOC = {
  updatedAt: '2026-11-29T06:00:00Z',
  total: 4,
  contributors: [
    {
      login: 'mara-k',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      profileUrl: 'https://github.com/mara-k',
      contributions: 3,
    },
    {
      login: 'jonas',
      avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4',
      profileUrl: 'https://github.com/jonas',
      contributions: 41,
    },
    {
      login: 'sofia',
      avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
      profileUrl: 'https://github.com/sofia',
      contributions: 1,
    },
    {
      login: 'anna',
      avatarUrl: 'https://avatars.githubusercontent.com/u/6?v=4',
      profileUrl: 'https://github.com/anna',
      contributions: 3,
    },
    // Both end up in an href or a src, so neither may point anywhere but GitHub, over https.
    {
      login: 'mallory',
      avatarUrl: 'https://avatars.githubusercontent.com/u/4',
      profileUrl: 'javascript:alert(1)',
      contributions: 9,
    },
    {
      login: 'eve',
      avatarUrl: 'https://evil.example/u/5',
      profileUrl: 'https://github.com/eve',
      contributions: 9,
    },
    {
      login: 'trent',
      avatarUrl: 'http://avatars.githubusercontent.com/u/7',
      profileUrl: 'https://github.com/trent',
      contributions: 9,
    },
    {
      login: 'not a login',
      avatarUrl: 'https://avatars.githubusercontent.com/u/5',
      profileUrl: 'https://github.com/x',
      contributions: 2,
    },
    {
      login: 'zero',
      avatarUrl: 'https://avatars.githubusercontent.com/u/8',
      profileUrl: 'https://github.com/zero',
      contributions: 0,
    },
  ],
};

describe('contributors.json', () => {
  it('keeps only valid GitHub contributors, most contributions first, then by login', () => {
    const wall = parseContributors(DOC);
    expect(wall?.contributors.map((c) => c.login)).toEqual([
      'jonas',
      'anna',
      'mara-k',
      'sofia',
    ]);
    expect(wall?.total).toBe(4);
  });

  it('keeps the GitHub fallback when nothing usable is in the document', () => {
    expect(
      parseContributors({ ...DOC, contributors: [DOC.contributors[4]] }),
    ).toBeNull();
    expect(parseContributors({ total: 3 })).toBeNull();
    expect(parseContributors(null)).toBeNull();
  });

  it('links each row to the GitHub profile with a sized GitHub avatar', () => {
    const [jonas, , , sofia] = parseContributors(DOC)!.contributors;
    const row = contributorRowHtml(jonas);
    expect(row).toContain('href="https://github.com/jonas"');
    expect(row).toContain(
      'src="https://avatars.githubusercontent.com/u/2?v=4&amp;s=56"',
    );
    expect(text(row)).toContain('@jonas');
    expect(text(row)).toContain('41 contributions');
    expect(text(contributorRowHtml(sofia))).toContain('1 contribution');
    expect(text(contributorRowHtml(sofia))).not.toContain('1 contributions');
  });
});

describe('reading a public wall', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns the parsed document, or null when the stats host is unreachable or unreadable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(DOC), { status: 200 })),
    );
    expect(
      (await fetchPublicStat('contributors.json', parseContributors))
        ?.contributors,
    ).toHaveLength(4);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not found', { status: 404 })),
    );
    expect(
      await fetchPublicStat('contributors.json', parseContributors),
    ).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('CORS');
      }),
    );
    expect(
      await fetchPublicStat('supporters.json', parseSupporters),
    ).toBeNull();
  });
});
