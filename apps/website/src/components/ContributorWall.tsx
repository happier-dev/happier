import { useSiteData } from '../i18n/siteData';
import { statsUrl, usePublicStat } from './publicStats';

/**
 * The contributor grid on /contributors, from `contributors.json`
 * (`{ updatedAt, total, contributors: [{ login, avatarUrl, profileUrl, contributions }] }`).
 *
 * The file is third-party input to this bundle like every other public stat, so
 * each entry is validated rather than trusted: the login must be a GitHub login,
 * and the avatar and profile must be GitHub URLs, because both end up in an
 * `src` and an `href`. An entry that fails is left out; a document that fails as
 * a whole keeps the compiled fallback, a link to GitHub's own contributor list.
 * That fallback is also what prerenders, so the page is never a blank grid or a
 * spinner that might not resolve.
 */

export type Contributor = { login: string; avatarUrl: string; profileUrl: string; contributions: number };
export type Contributors = { total: number; contributors: Contributor[] };

const EMPTY: Contributors = { total: 0, contributors: [] };

/** GitHub's own login rule: 1–39 letters, digits or single hyphens, not at either end. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

function githubUrl(raw: unknown, hosts: readonly string[]): string | null {
    if (typeof raw !== 'string') return null;
    try {
        const url = new URL(raw);
        return url.protocol === 'https:' && hosts.includes(url.hostname) ? url.href : null;
    } catch {
        return null;
    }
}

function parseContributor(raw: unknown): Contributor | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const { login, avatarUrl, profileUrl, contributions } = raw as Record<string, unknown>;
    if (typeof login !== 'string' || !LOGIN.test(login)) return null;
    if (typeof contributions !== 'number' || !Number.isInteger(contributions) || contributions < 1) return null;
    const avatar = githubUrl(avatarUrl, ['avatars.githubusercontent.com']);
    const profile = githubUrl(profileUrl, ['github.com']);
    if (!avatar || !profile) return null;
    return { login, avatarUrl: avatar, profileUrl: profile, contributions };
}

export function parseContributors(raw: unknown): Contributors | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const { total, contributors } = raw as Record<string, unknown>;
    if (!Array.isArray(contributors)) return null;
    const list = contributors
        .map(parseContributor)
        .filter((entry): entry is Contributor => entry !== null)
        .sort((a, b) => b.contributions - a.contributions || a.login.localeCompare(b.login));
    if (list.length === 0) return null;
    const count = typeof total === 'number' && Number.isInteger(total) && total >= list.length ? total : list.length;
    return { total: count, contributors: list };
}

function fill(template: string, count: number): string {
    return template.replace('{count}', count.toLocaleString('en-US'));
}

/** GitHub serves any avatar size on request; 2× the 40 px it is drawn at. */
function avatarAt(url: string, size: number): string {
    const sized = new URL(url);
    sized.searchParams.set('s', String(size));
    return sized.href;
}

export function ContributorWall() {
    const { plans: { CONTRIBUTORS_PAGE } } = useSiteData();
    const wall = usePublicStat(statsUrl('contributors.json'), parseContributors, EMPTY);

    return (
        <div className="money-sheet">
            <section className="money-full">
                {wall.contributors.length > 0 ? (
                    <>
                        <div className="mb-4 text-[13px] tabular-nums" style={{ color: 'var(--muted)' }}>
                            {fill(wall.total === 1 ? CONTRIBUTORS_PAGE.countOne : CONTRIBUTORS_PAGE.countMany, wall.total)}
                        </div>
                        <ul className="-mx-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
                            {wall.contributors.map((contributor) => (
                                <li key={contributor.login} className="min-w-0">
                                    <a href={contributor.profileUrl} target="_blank" rel="noopener" className="contributor-row">
                                        <img
                                            src={avatarAt(contributor.avatarUrl, 80)}
                                            alt=""
                                            width={40}
                                            height={40}
                                            loading="lazy"
                                            decoding="async"
                                            className="contributor-avatar"
                                        />
                                        <span className="flex min-w-0 flex-col">
                                            <span className="truncate text-[14px] font-medium" style={{ color: 'var(--fg)' }}>
                                                @{contributor.login}
                                            </span>
                                            <span className="text-[12px] tabular-nums" style={{ color: 'var(--muted)' }}>
                                                {fill(
                                                    contributor.contributions === 1 ? CONTRIBUTORS_PAGE.contributionsOne : CONTRIBUTORS_PAGE.contributionsMany,
                                                    contributor.contributions,
                                                )}
                                            </span>
                                        </span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </>
                ) : (
                    <p className="text-[16px] leading-[1.6]" style={{ color: 'var(--muted)' }}>
                        {CONTRIBUTORS_PAGE.fallback}{' '}
                        <a href={CONTRIBUTORS_PAGE.fallbackUrl} target="_blank" rel="noopener" className="underline underline-offset-2" style={{ color: 'var(--fg)' }}>
                            {CONTRIBUTORS_PAGE.fallbackLinkText}
                        </a>
                        .
                    </p>
                )}
            </section>
        </div>
    );
}
