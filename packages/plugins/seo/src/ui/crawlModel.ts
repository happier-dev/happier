/**
 * Crawl and indexation view model: graph-backed findings grouped for the summary, crawlers by purpose with their
 * vendor, the read-only Search Console URL Inspection, and IndexNow receipts per host.
 */
import type { SeoIssue } from './model.js';

export type SeoFindingGroup =
  | 'links'
  | 'rendering'
  | 'structuredData'
  | 'duplicates';
export const FINDING_GROUP_TITLES: Readonly<Record<SeoFindingGroup, string>> = {
  links: 'Links and canonicals',
  rendering: 'Rendering',
  structuredData: 'Structured data',
  duplicates: 'Duplicates',
};

/** Which summary group a crawl finding belongs to. Unlisted codes stay in the Audit list only. */
const GROUP_BY_CODE: Readonly<Record<string, SeoFindingGroup>> = {
  http_error: 'links',
  broken_internal_link: 'links',
  broken_canonical: 'links',
  redirect_chain: 'links',
  redirect_loop: 'links',
  orphan_page: 'links',
  canonical_elsewhere: 'links',
  hreflang_no_return: 'links',
  sitemap_mismatch: 'links',
  csr_shell: 'rendering',
  noindex: 'rendering',
  invalid_json_ld: 'structuredData',
  no_static_json_ld: 'structuredData',
  retired_schema: 'structuredData',
  near_duplicate: 'duplicates',
  duplicate_title: 'duplicates',
  duplicate_meta_description: 'duplicates',
};

export type SeoFindingSummary = Readonly<{
  group: SeoFindingGroup;
  issues: readonly SeoIssue[];
}>;

export function findingSummary(
  issues: readonly SeoIssue[],
): readonly SeoFindingSummary[] {
  return (Object.keys(FINDING_GROUP_TITLES) as SeoFindingGroup[]).map(
    (group) => ({
      group,
      issues: issues.filter((issue) => GROUP_BY_CODE[issue.code] === group),
    }),
  );
}

export type SeoCrawlerPurpose =
  | 'traditional_search'
  | 'ai_search'
  | 'user_retrieval'
  | 'training';
export const PURPOSE_TITLES: Readonly<Record<SeoCrawlerPurpose, string>> = {
  traditional_search: 'Traditional search',
  ai_search: 'AI search',
  user_retrieval: 'User-directed retrieval',
  training: 'Model training',
};
export const PURPOSE_LINES: Readonly<Record<SeoCrawlerPurpose, string>> = {
  traditional_search: 'Classic search results.',
  ai_search: 'Quote your pages in AI answers, with a link.',
  user_retrieval: 'Fetch a page when someone asks an assistant to read it.',
  training:
    'Collect pages to train models. Blocking these does not affect search.',
};

const VENDOR_BY_AGENT: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(googlebot|google-extended)$/iu, 'Google'],
  [/^bingbot$/iu, 'Microsoft Bing'],
  [/^(oai-searchbot|chatgpt-user|gptbot)$/iu, 'OpenAI'],
  [/^claude/iu, 'Anthropic'],
  [/^perplexity/iu, 'Perplexity'],
  [/^applebot/iu, 'Apple'],
  [/^ccbot$/iu, 'Common Crawl'],
];

export function crawlerVendor(agent: string): string {
  return VENDOR_BY_AGENT.find(([pattern]) => pattern.test(agent))?.[1] ?? agent;
}

export type SeoBotRow = Readonly<{
  agent: string;
  vendor: string;
  allowed: boolean;
}>;

/** All four purposes, each with its crawlers. The legacy `search` purpose reads as AI search. */
export function botsByPurpose(
  bots: readonly Readonly<{
    agent: string;
    purpose: string;
    allowed: boolean;
  }>[],
) {
  return (Object.keys(PURPOSE_TITLES) as SeoCrawlerPurpose[]).map(
    (purpose) => ({
      purpose,
      rows: bots
        .filter(
          (bot) =>
            bot.purpose === purpose ||
            (purpose === 'ai_search' && bot.purpose === 'search'),
        )
        .map((bot): SeoBotRow => ({
          agent: bot.agent,
          vendor: crawlerVendor(bot.agent),
          allowed: bot.allowed,
        })),
    }),
  );
}

export type SeoLlmsDocument = Readonly<{
  status: 'present' | 'absent' | 'blocked' | 'inconclusive';
  brokenLinks: readonly string[];
}>;
export const LLMS_STATUS: Readonly<Record<SeoLlmsDocument['status'], string>> =
  {
    present: 'Found',
    absent: 'Not on the site',
    blocked: 'Blocked by robots.txt',
    inconclusive: "Couldn't be read in this crawl",
  };

/** Search Console URL Inspection, read only. Google offers no API to request indexing for a normal page. */
export type SeoInspection = Readonly<{
  verdict: string;
  coverage: string | null;
  declaredCanonical: string | null;
  googleCanonical: string | null;
  canonicalDiffers: boolean;
  facts: readonly Readonly<{ label: string; value: string }>[];
}>;

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value : null;
const VERDICTS: Readonly<Record<string, string>> = {
  PASS: 'On Google',
  PARTIAL: 'On Google, with problems',
  FAIL: 'Not on Google',
  NEUTRAL: 'Excluded',
  VERDICT_UNSPECIFIED: 'Unknown',
};

export function inspectionView(result: unknown): SeoInspection {
  const root =
    result && typeof result === 'object'
      ? (result as Record<string, unknown>)
      : {};
  const index =
    root.indexStatusResult && typeof root.indexStatusResult === 'object'
      ? (root.indexStatusResult as Record<string, unknown>)
      : {};
  const declared = text(index.userCanonical);
  const google = text(index.googleCanonical);
  const lastCrawl = text(index.lastCrawlTime);
  const sitemaps = Array.isArray(index.sitemap)
    ? index.sitemap.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  const fact = (label: string, value: unknown) => {
    const shown = text(value);
    return shown ? [{ label, value: shown }] : [];
  };
  return {
    verdict:
      VERDICTS[text(index.verdict) ?? 'VERDICT_UNSPECIFIED'] ?? 'Unknown',
    coverage: text(index.coverageState),
    declaredCanonical: declared,
    googleCanonical: google,
    canonicalDiffers:
      declared !== null && google !== null && declared !== google,
    facts: [
      ...(lastCrawl
        ? [
            {
              label: 'Last crawl',
              value: new Date(lastCrawl).toUTCString().replace(' GMT', ''),
            },
          ]
        : []),
      ...fact('Crawled as', index.crawledAs),
      ...fact('Page fetch', index.pageFetchState),
      ...fact('Indexing', index.indexingState),
      ...fact('robots.txt', index.robotsTxtState),
      {
        label: 'Found in sitemap',
        value: sitemaps.length ? sitemaps.join(', ') : 'No',
      },
    ],
  };
}

export type SeoIndexNowHost = Readonly<{
  host: string;
  status: 'accepted' | 'partial' | 'refused' | 'rate_limited' | 'unconfirmed';
  submitted: number;
  total: number;
  httpStatus?: number;
}>;
export type SeoIndexNowReceipt = Readonly<{
  /** The receipt key: a deployment id, or `selection:…` for a hand-picked set of URLs. */
  deploymentId: string;
  label: string;
  /** A deploy's receipt is retried by its deploy; a selection would need its URLs again, so it is not retried here. */
  retryable: boolean;
  hosts: readonly SeoIndexNowHost[];
}>;

/** One `indexnow/receipts` row as the Action returns it. */
export type SeoIndexNowReceiptRow = SeoIndexNowHost &
  Readonly<{ key: string; deploymentId: string | null }>;
type SeoDeployRef = Readonly<{
  deploymentId: string;
  commitSha: string | null;
  startedAt: number;
  deploymentObservedAt: number | null;
}>;

const SELECTION_PREFIX = 'selection:';

/** The receipt rows grouped per receipt, newest deploy first, each named by its deploy's commit. */
export function indexNowReceipts(
  rows: readonly SeoIndexNowReceiptRow[],
  deploys: readonly SeoDeployRef[],
): readonly SeoIndexNowReceipt[] {
  const deployAt = (id: string | null) => {
    const deploy = id ? deploys.find((entry) => entry.deploymentId === id) : undefined;
    return deploy ? (deploy.deploymentObservedAt ?? deploy.startedAt) : -1;
  };
  const deployName = (id: string | null) => {
    const sha = deploys.find((entry) => entry.deploymentId === id)?.commitSha;
    return sha ? `Deploy ${sha.slice(0, 7)}` : 'An earlier deploy';
  };
  const byKey = new Map<string, { receipt: SeoIndexNowReceipt; at: number }>();
  for (const row of rows) {
    const selection = row.key.startsWith(SELECTION_PREFIX);
    const host: SeoIndexNowHost = {
      host: row.host, status: row.status, submitted: row.submitted, total: row.total,
      ...(row.httpStatus === undefined ? {} : { httpStatus: row.httpStatus }),
    };
    const entry = byKey.get(row.key);
    if (entry) {
      byKey.set(row.key, { ...entry, receipt: { ...entry.receipt, hosts: [...entry.receipt.hosts, host] } });
      continue;
    }
    byKey.set(row.key, {
      at: deployAt(selection ? row.deploymentId : row.key),
      receipt: {
        deploymentId: row.key,
        label: selection
          ? row.deploymentId ? `Selected pages · ${deployName(row.deploymentId)}` : 'Selected pages'
          : deployName(row.key),
        retryable: !selection,
        hosts: [host],
      },
    });
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).map((entry) => entry.receipt);
}

/** One host's receipt in words, and whether the person can retry it. 202 means accepted for processing, not indexed. */
export function receiptLine(
  host: SeoIndexNowHost,
): Readonly<{
  text: string;
  tone: 'neutral' | 'warning' | 'danger';
  retry: boolean;
}> {
  const pages = `${host.submitted} of ${host.total} pages`;
  switch (host.status) {
    case 'accepted':
      return {
        text: `${host.total} pages · ${host.httpStatus === 200 ? '200 OK' : 'Accepted for processing'}`,
        tone: 'neutral',
        retry: false,
      };
    case 'rate_limited':
      return { text: '429 · try again later', tone: 'warning', retry: true };
    case 'partial':
      return { text: `Partly sent · ${pages}`, tone: 'warning', retry: true };
    case 'unconfirmed':
      return { text: `Not confirmed · ${pages}`, tone: 'warning', retry: true };
    case 'refused':
      return {
        text: `Refused${host.httpStatus ? ` · ${host.httpStatus}` : ''}`,
        tone: 'danger',
        retry: true,
      };
  }
}
