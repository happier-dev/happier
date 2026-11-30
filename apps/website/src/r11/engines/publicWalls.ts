import { statsUrl } from '../../components/publicStats';

/**
 * The two public walls the R11 pages read from stats.happier.dev: the supporter wall (/supporters, /s/<n> and the
 * /open money sheet) and the contributor grid (/contributors).
 *
 * Both files are third-party input to this bundle like every other public stat, so they are validated rather than
 * trusted, and every string reaches the page escaped. A supporter's name is plain text and never a link: links on the
 * wall are kept for company sponsorships. A contributor row links only to a GitHub profile and draws only a GitHub
 * avatar, over https. A document that cannot be read leaves the page on what it already shows.
 */

export type SupporterEntry = {
  number: number;
  name: string | null;
  since: number | null;
};
export type Supporters = { total: number; entries: SupporterEntry[] };
export type Contributor = {
  login: string;
  avatarUrl: string;
  profileUrl: string;
  contributions: number;
};
export type Contributors = { total: number; contributors: Contributor[] };

export const CONTRIBUTORS_GRAPH_URL =
  'https://github.com/happier-dev/happier/graphs/contributors';

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const escapeHtml = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** The listed count: the document's total, but never fewer than the entries it lists. */
function totalOf(total: unknown, listed: number): number {
  return typeof total === 'number' && Number.isInteger(total) && total >= listed
    ? total
    : listed;
}

/** `{ number, name?, since? }`: `name` null, empty or absent means the supporter chose no public name. */
function parseSupporterEntry(raw: unknown): SupporterEntry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { number, name, since } = raw as Record<string, unknown>;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1)
    return null;
  if (name !== undefined && name !== null && typeof name !== 'string')
    return null;
  if (
    since !== undefined &&
    (typeof since !== 'number' ||
      !Number.isInteger(since) ||
      since < 2024 ||
      since > 9999)
  )
    return null;
  // Any `link` in the document is ignored on purpose.
  const trimmed = typeof name === 'string' ? name.trim() : '';
  return {
    number,
    name: trimmed.length > 0 ? trimmed : null,
    since: typeof since === 'number' ? since : null,
  };
}

/** `{ schemaVersion, generatedAt, total, entries }`, whole or not at all. */
export function parseSupporters(raw: unknown): Supporters | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { schemaVersion, total, entries } = raw as Record<string, unknown>;
  if (typeof schemaVersion !== 'number' || !Array.isArray(entries)) return null;
  const parsed = entries.map(parseSupporterEntry);
  if (parsed.some((entry) => entry === null)) return null;
  const list = (parsed as SupporterEntry[]).sort((a, b) => a.number - b.number);
  return { total: totalOf(total, list.length), entries: list };
}

/** GitHub's own login rule: 1–39 letters, digits or single hyphens, not at either end. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

function githubUrl(raw: unknown, host: string): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === host ? url.href : null;
  } catch {
    return null;
  }
}

function parseContributor(raw: unknown): Contributor | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { login, avatarUrl, profileUrl, contributions } = raw as Record<
    string,
    unknown
  >;
  if (typeof login !== 'string' || !LOGIN.test(login)) return null;
  if (
    typeof contributions !== 'number' ||
    !Number.isInteger(contributions) ||
    contributions < 1
  )
    return null;
  const avatar = githubUrl(avatarUrl, 'avatars.githubusercontent.com');
  const profile = githubUrl(profileUrl, 'github.com');
  if (!avatar || !profile) return null;
  return { login, avatarUrl: avatar, profileUrl: profile, contributions };
}

/** `{ updatedAt, total, contributors }`. An entry that fails is left out; no usable entry keeps the GitHub fallback. */
export function parseContributors(raw: unknown): Contributors | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { total, contributors } = raw as Record<string, unknown>;
  if (!Array.isArray(contributors)) return null;
  const list = contributors
    .map(parseContributor)
    .filter((entry): entry is Contributor => entry !== null)
    .sort(
      (a, b) =>
        b.contributions - a.contributions || a.login.localeCompare(b.login),
    );
  if (list.length === 0) return null;
  return { total: totalOf(total, list.length), contributors: list };
}

/** The parsed document, or null when the stats host is unreachable or answers something unreadable. */
export async function fetchPublicStat<T>(
  file: string,
  parse: (raw: unknown) => T | null,
): Promise<T | null> {
  try {
    const response = await fetch(statsUrl(file), {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return null;
    return parse(await response.json());
  } catch {
    return null;
  }
}

/** The /s/<n> line, in one of four shapes: named or not, with or without a year. */
export function supporterLineHtml({
  number,
  name,
  since,
}: SupporterEntry): string {
  return `<b>No. ${number}</b>${name ? ` · ${escapeHtml(name)}` : ''}${since ? ` · since ${since}` : ''}, thank you`;
}

/** One row of the wall. A supporter with no public name is listed by number alone. */
export function supporterRowHtml(
  { number, name, since }: SupporterEntry,
  { me = false, mark = '' } = {},
): string {
  const label = name
    ? `<span title="${escapeHtml(name)}">${escapeHtml(name)}</span>`
    : '<span class="sr">Name not shown</span>';
  return `<div class="wr${me ? ' wr--me' : ''}"><span class="no">${number}</span><span class="nm">${label}${me ? mark : ''}</span><small>${since ?? ''}</small></div>`;
}

/** The /open strip: the latest supporters, highest number first, each as the in-app supporter chip (`mark` is its smile). */
export function latestSupportersHtml(
  entries: readonly SupporterEntry[],
  { count = 6, mark = '' }: { count?: number; mark?: string } = {},
): string {
  return [...entries]
    .sort((a, b) => b.number - a.number)
    .slice(0, count)
    .map(
      ({ number, name }) =>
        `<span class="b-chip">${mark}<span>No. ${number}${name ? ` · ${escapeHtml(name)}` : ''}</span></span>`,
    )
    .join('');
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The wall in one line, for /supporters and /open. Null when there is no supporter yet: each page invites instead. */
export function supportersSummary({ total, entries }: Supporters): string | null {
  if (total === 0) return null;
  const shown = entries.filter((e) => e.name).length;
  if (shown === 0)
    return `${plural(total, 'supporter', 'supporters')} so far. None has chosen to show a name yet, and every number counts just the same.`;
  return `${plural(shown, 'name', 'names')} from ${plural(total, 'supporter number', 'supporter numbers')}.${shown < total ? ' A number with no name is someone who chose not to show one, and they count just the same.' : ''}`;
}

/** GitHub serves any avatar size on request; 2× the 28 px it is drawn at. */
const AVATAR_PX = 28;
function avatarAt(url: string): string {
  const sized = new URL(url);
  sized.searchParams.set('s', String(AVATAR_PX * 2));
  return sized.href;
}

/** One row of the contributor grid, the whole row a link to the GitHub profile. */
export function contributorRowHtml({
  login,
  avatarUrl,
  profileUrl,
  contributions,
}: Contributor): string {
  const count = `${contributions.toLocaleString('en-US')} contribution${contributions === 1 ? '' : 's'}`;
  return `<a class="wr wr--person" href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener"><img src="${escapeHtml(avatarAt(avatarUrl))}" alt="" width="${AVATAR_PX}" height="${AVATAR_PX}" loading="lazy" decoding="async"><span class="nm"><span>@${escapeHtml(login)}</span></span><small>${count}</small></a>`;
}
