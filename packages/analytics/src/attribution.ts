import {
  ANALYTICS_CAMPAIGN_KEYS,
  campaignKeys,
  campaignLabel,
  sanitizeAnalyticsCampaignLabel,
} from '@happier-dev/plugins-telemetry/analytics/campaign';

export { ANALYTICS_CAMPAIGN_KEYS, campaignKeys, campaignLabel, sanitizeAnalyticsCampaignLabel };

export function pageviewPath(path: string | undefined, currentLocation: Location | undefined): string | undefined {
  const source = path ?? currentLocation?.pathname;
  if (source === undefined) return undefined;
  const beforeFragment = source.split('#', 1)[0]!;
  const queryStart = beforeFragment.indexOf('?');
  const pathname = queryStart < 0 ? beforeFragment : beforeFragment.slice(0, queryStart);
  const search = queryStart >= 0 ? beforeFragment.slice(queryStart + 1)
    : pathname === currentLocation?.pathname ? currentLocation.search : undefined;
  if (!search) return pathname;

  const query = new URLSearchParams(search);
  const campaign = new URLSearchParams();
  for (const key of campaignKeys) {
    const value = campaignLabel(query.get(key));
    if (value !== undefined) campaign.set(key, value);
  }
  const retained = campaign.toString();
  return retained ? `${pathname}?${retained}` : pathname;
}

export function browserReferrerHost(referrer: string | undefined): string | undefined {
  if (!referrer) return undefined;
  try {
    const url = new URL(referrer);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.hostname.toLowerCase() || undefined;
  } catch {
    // Drop malformed referrers.
  }
  return undefined;
}
