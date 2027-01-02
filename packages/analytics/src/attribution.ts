export const ANALYTICS_PUBLICATION_CAMPAIGN_KEY = 'happier_post';
export const ANALYTICS_DIRECT_SOURCE_KEY = '__direct__';

export const ANALYTICS_CAMPAIGN_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  ANALYTICS_PUBLICATION_CAMPAIGN_KEY,
] as const;

export type AnalyticsCampaignKey = typeof ANALYTICS_CAMPAIGN_KEYS[number];

export const campaignKeys: ReadonlySet<string> = new Set<string>(ANALYTICS_CAMPAIGN_KEYS);

/** Keep public campaign labels only; exclude URL/email delimiters, bearer/JWT syntax, and opaque key shapes. */
export function sanitizeAnalyticsCampaignLabel(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 128) return undefined;
  const label = value.trim();
  if (!/^[\p{L}\p{M}\p{N} ._-]+$/u.test(label)
    || /\bbearer(?:[ ._-]|$)/iu.test(label)
    || /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\./u.test(label)
    || /(?:^|[ .])[A-Za-z0-9_-]{32,}(?=$|[ .])/u.test(label)) return undefined;
  return label;
}

export const campaignLabel = sanitizeAnalyticsCampaignLabel;

export function readPageviewAttribution(path: string | undefined, currentLocation: Pick<Location, 'pathname' | 'search'> | undefined, entry: boolean): {
  pathname?: string;
  campaign?: Partial<Record<AnalyticsCampaignKey, string>>;
} {
  const source = path ?? currentLocation?.pathname;
  if (source === undefined) return {};
  const beforeFragment = source.split('#', 1)[0]!;
  const queryStart = beforeFragment.indexOf('?');
  const pathname = queryStart < 0 ? beforeFragment : beforeFragment.slice(0, queryStart);
  if (!entry) return { pathname };
  const search = queryStart >= 0 ? beforeFragment.slice(queryStart + 1)
    : pathname === currentLocation?.pathname ? currentLocation.search : undefined;
  if (!search) return { pathname };

  const query = new URLSearchParams(search);
  const campaign: Partial<Record<AnalyticsCampaignKey, string>> = {};
  for (const key of ANALYTICS_CAMPAIGN_KEYS) {
    const value = campaignLabel(query.get(key));
    if (value !== undefined) campaign[key] = value;
  }
  return { pathname, campaign };
}

/** Formats a path with public campaign parameters for callers of the attribution subpath. */
export function pageviewPath(path: string | undefined, currentLocation: Location | undefined): string | undefined {
  const { pathname, campaign } = readPageviewAttribution(path, currentLocation, true);
  const retained = campaign && new URLSearchParams(campaign).toString();
  return retained ? `${pathname}?${retained}` : pathname;
}

export function browserReferrerHost(referrer: string | null | undefined): string | undefined {
  if (!referrer) return undefined;
  const bareHost = /^(?:[\p{L}\p{N}_.-]+|\[[a-f\d:.]+\])$/iu.test(referrer);
  try {
    const url = new URL(bareHost ? `https://${referrer}` : referrer);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.hostname.replace(/\.$/u, '') || undefined;
  } catch {
    // Drop malformed referrers.
  }
  return undefined;
}
