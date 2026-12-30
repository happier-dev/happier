/**
 * Crawl and indexation view model: graph-backed findings grouped for the summary, crawlers by purpose with their
 * vendor, the read-only Search Console URL Inspection, and IndexNow receipts per host.
 */
import { crawlerPurposes } from '../robots.js';
import { seoCrawlGroup, type SeoFindingGroup } from '../checkRegistry.js';
import { pagesText, type SeoIssue } from './model.js';
import { formatSeoTime, formatSeoDate } from './seoIntlCache.js';
import { ENGLISH_WORDS, type SeoWords } from './words.js';

type Text = SeoWords['text'];

export type { SeoFindingGroup } from '../checkRegistry.js';
const FINDING_GROUPS: readonly SeoFindingGroup[] = ['links', 'rendering', 'structuredData', 'duplicates'];
export const findingGroupTitles = (text: Text): Readonly<Record<SeoFindingGroup, string>> => ({
  links: text('plugins.seo.ui.linksAndCanonicals', 'Links and canonicals'),
  rendering: text('plugins.seo.ui.rendering', 'Rendering'),
  structuredData: text('plugins.seo.ui.structuredData', 'Structured data'),
  duplicates: text('plugins.seo.ui.duplicates', 'Duplicates'),
});

export type SeoFindingSummary = Readonly<{
  group: SeoFindingGroup;
  issues: readonly SeoIssue[];
}>;

export function findingSummary(
  issues: readonly SeoIssue[],
): readonly SeoFindingSummary[] {
  return FINDING_GROUPS.map(
    (group) => ({
      group,
      issues: issues.filter((issue) => seoCrawlGroup(issue.code) === group),
    }),
  );
}

export type SeoCrawlerPurpose =
  | 'traditional_search'
  | 'ai_search'
  | 'user_retrieval'
  | 'training';
const CRAWLER_PURPOSES: readonly SeoCrawlerPurpose[] = ['traditional_search', 'ai_search', 'user_retrieval', 'training'];
export const purposeTitles = (text: Text): Readonly<Record<SeoCrawlerPurpose, string>> => ({
  traditional_search: text('plugins.seo.ui.traditionalSearch', 'Traditional search'),
  ai_search: text('plugins.seo.ui.aiSearch', 'AI search'),
  user_retrieval: text('plugins.seo.ui.userDirectedRetrieval', 'User-directed retrieval'),
  training: text('plugins.seo.ui.modelTraining', 'Model training'),
});
export const purposeLines = (text: Text): Readonly<Record<SeoCrawlerPurpose, string>> => ({
  traditional_search: text('plugins.seo.ui.classicSearchResults', 'Classic search results.'),
  ai_search: text('plugins.seo.ui.quoteYourPagesInAi', 'Quote your pages in AI answers, with a link.'),
  user_retrieval: text('plugins.seo.ui.fetchAPageWhenSomeone', 'Fetch a page when someone asks an assistant to read it.'),
  training:
    text('plugins.seo.ui.collectPagesToTrainModels', 'Collect pages to train models. Blocking these does not affect search.'),
});

const VENDOR_BY_AGENT: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(googlebot|google-extended)$/iu, 'Google'],
  [/^bingbot$/iu, 'Microsoft Bing'],
  [/^(oai-searchbot|chatgpt-user|gptbot)$/iu, 'OpenAI'],
  [/^claude/iu, 'Anthropic'],
  [/^perplexity/iu, 'Perplexity'],
  [/^applebot/iu, 'Apple'],
  [/^ccbot$/iu, 'Common Crawl'],
  [/^duckduckbot$/iu, 'DuckDuckGo'],
  [/^yandexbot$/iu, 'Yandex'],
  [/^baiduspider$/iu, 'Baidu'],
];

export function crawlerVendor(agent: string): string {
  return VENDOR_BY_AGENT.find(([pattern]) => pattern.test(agent))?.[1] ?? agent;
}

/** A crawler as its owner writes it. Traffic names it in lower case; robots.txt keeps the spelling for those it checks. */
const CRAWLER_NAMES = new Map([...Object.values(crawlerPurposes).flat(), 'DuckDuckBot', 'YandexBot', 'Baiduspider', 'Applebot']
  .map((name) => [name.toLowerCase(), name]));
export const crawlerName = (family: string): string => CRAWLER_NAMES.get(family) ?? family;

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
  return CRAWLER_PURPOSES.map(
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
export const llmsStatus = (text: Text): Readonly<Record<SeoLlmsDocument['status'], string>> => ({
  present: text('plugins.seo.ui.found', 'Found'),
  absent: text('plugins.seo.ui.notOnTheSite', 'Not on the site'),
  blocked: text('plugins.seo.ui.blockedByRobotsTxt', 'Blocked by robots.txt'),
  inconclusive: text('plugins.seo.ui.couldntBeReadInThis', "Couldn't be read in this crawl"),
});

/** Search Console URL Inspection, read only. Google offers no API to request indexing for a normal page. */
export type SeoInspection = Readonly<{
  /** Can Google show this page: yes, no, or null while Google hasn't said. */
  shown: boolean | null;
  answer: string;
  /** Why, in one line: what stands in the way, else what Google says about the page. */
  reason: string | null;
  declaredCanonical: string | null;
  googleCanonical: string | null;
  canonicalDiffers: boolean;
  facts: readonly Readonly<{ label: string; value: string }>[];
}>;

const stringOf = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value : null;
function inspectionState(code: string, text: Text): string {
  switch (code) {
    case 'MOBILE': return text('plugins.seo.ui.mobileCrawler', 'Mobile crawler');
    case 'DESKTOP': return text('plugins.seo.ui.desktopCrawler', 'Desktop crawler');
    case 'SUCCESSFUL': return text('plugins.seo.ui.fetchedSuccessfully', 'Fetched successfully');
    case 'SOFT_404': return text('plugins.seo.ui.soft404', 'Page treated as missing (soft 404)');
    case 'NOT_FOUND': return text('plugins.seo.ui.pageNotFound', 'Page not found (404)');
    case 'ACCESS_DENIED': return text('plugins.seo.ui.fetchNeedsAuthentication', 'Authentication required (401)');
    case 'ACCESS_FORBIDDEN': return text('plugins.seo.ui.fetchForbidden', 'Access forbidden (403)');
    case 'BLOCKED_4XX': return text('plugins.seo.ui.fetchClientError', 'Client error (4xx)');
    case 'SERVER_ERROR': return text('plugins.seo.ui.fetchServerError', 'Server error (5xx)');
    case 'REDIRECT_ERROR': return text('plugins.seo.ui.fetchRedirectError', 'Redirect error');
    case 'INTERNAL_CRAWL_ERROR': return text('plugins.seo.ui.fetchInternalCrawlError', 'Internal crawl error');
    case 'INVALID_URL': return text('plugins.seo.ui.invalidInspectionUrl', 'Invalid URL');
    case 'INDEXING_ALLOWED': return text('plugins.seo.ui.indexingAllowed', 'Indexing allowed');
    case 'BLOCKED_BY_META_TAG': return text('plugins.seo.ui.indexingBlockedByMetaTag', 'Blocked by a meta tag');
    case 'BLOCKED_BY_HTTP_HEADER': return text('plugins.seo.ui.indexingBlockedByHttpHeader', 'Blocked by an HTTP header');
    case 'ALLOWED': return text('plugins.seo.ui.crawlAllowed', 'Crawling allowed');
    case 'ROBOTS_TXT_STATE_UNSPECIFIED':
    case 'INDEXING_STATE_UNSPECIFIED':
    case 'PAGE_FETCH_STATE_UNSPECIFIED':
    case 'CRAWLING_USER_AGENT_UNSPECIFIED': return text('plugins.seo.ui.unknown', 'Unknown');
    case 'DISALLOWED':
    case 'BLOCKED_BY_ROBOTS_TXT':
    case 'BLOCKED_ROBOTS_TXT': return text('plugins.seo.ui.blockedByRobotsTxt', 'Blocked by robots.txt');
    default: return code;
  }
}

export function inspectionView(result: unknown, { text, locale }: SeoWords = ENGLISH_WORDS): SeoInspection {
  const root =
    result && typeof result === 'object'
      ? (result as Record<string, unknown>)
      : {};
  const index =
    root.indexStatusResult && typeof root.indexStatusResult === 'object'
      ? (root.indexStatusResult as Record<string, unknown>)
      : {};
  const declared = stringOf(index.userCanonical);
  const google = stringOf(index.googleCanonical);
  const lastCrawl = stringOf(index.lastCrawlTime);
  const sitemaps = Array.isArray(index.sitemap)
    ? index.sitemap.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  const fact = (label: string, value: unknown) => {
    const shown = stringOf(value);
    return shown ? [{ label, value: inspectionState(shown, text) }] : [];
  };
  const verdict = stringOf(index.verdict);
  const canonicalDiffers = declared !== null && google !== null && declared !== google;
  // The first thing that keeps Google out, in the order Google meets them.
  const obstacle = [
    [index.robotsTxtState, 'ALLOWED'], [index.pageFetchState, 'SUCCESSFUL'], [index.indexingState, 'INDEXING_ALLOWED'],
  ].flatMap(([state, open]) => {
    const code = stringOf(state);
    return code && code !== open && !code.endsWith('_UNSPECIFIED') ? [inspectionState(code, text)] : [];
  })[0];
  return {
    shown: verdict === 'PASS' || verdict === 'PARTIAL' ? true : verdict === 'FAIL' || verdict === 'NEUTRAL' ? false : null,
    answer: verdict === 'PASS' ? text('plugins.seo.ui.googleCanShow', 'Google can show this page')
      : verdict === 'PARTIAL' ? text('plugins.seo.ui.googleCanShowWithProblems', 'Google can show this page, with problems')
        : verdict === 'FAIL' || verdict === 'NEUTRAL' ? text('plugins.seo.ui.googleDoesNotShow', 'Google doesn’t show this page')
          : text('plugins.seo.ui.googleHasNotSaid', 'Google hasn’t said whether it shows this page'),
    reason: obstacle ?? (canonicalDiffers ? text('plugins.seo.ui.googleShowsAnotherAddress', 'Google uses another address for this page.')
      : stringOf(index.coverageState)),
    declaredCanonical: declared,
    googleCanonical: google,
    canonicalDiffers,
    facts: [
      ...(lastCrawl
        ? [
            {
              label: text('plugins.seo.ui.lastCrawl', 'Last crawl'),
              value: `${formatSeoDate(Date.parse(lastCrawl), locale)} ${formatSeoTime(Date.parse(lastCrawl), locale)}`,
            },
          ]
        : []),
      ...fact(text('plugins.seo.ui.crawledAs', 'Crawled as'), index.crawledAs),
      ...fact(text('plugins.seo.ui.pageFetch', 'Page fetch'), index.pageFetchState),
      ...fact(text('plugins.seo.ui.indexing', 'Indexing'), index.indexingState),
      ...fact('robots.txt', index.robotsTxtState),
      {
        label: text('plugins.seo.ui.foundInSitemap', 'Found in sitemap'),
        value: sitemaps.length ? sitemaps.join(', ') : text('plugins.seo.ui.no', 'No'),
      },
    ],
  };
}

export type SeoIndexNowHost = Readonly<{
  host: string;
  status: 'accepted' | 'partial' | 'refused' | 'rate_limited' | 'unconfirmed';
  submitted: number;
  total: number;
  receiptRevision?: number;
  httpStatus?: number;
  code?: string;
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
  { text }: SeoWords = ENGLISH_WORDS,
): readonly SeoIndexNowReceipt[] {
  const deployById = new Map<string, SeoDeployRef>();
  for (const entry of deploys) {
    const id = entry.deploymentId;
    if (id && !deployById.has(id)) deployById.set(id, entry);
  }
  const deployAt = (id: string | null) => {
    const deploy = id ? deployById.get(id) : undefined;
    return deploy ? (deploy.deploymentObservedAt ?? deploy.startedAt) : -1;
  };
  const deployName = (id: string | null) => {
    const sha = id ? deployById.get(id)?.commitSha : undefined;
    return sha ? text('plugins.seo.ui.deploy3', 'Deploy {version}', { version: sha.slice(0, 7) }) : text('plugins.seo.ui.anEarlierDeploy', 'An earlier deploy');
  };
  const byKey = new Map<string, { receipt: SeoIndexNowReceipt; hosts: SeoIndexNowHost[]; at: number }>();
  for (const row of rows) {
    const selection = row.key.startsWith(SELECTION_PREFIX);
    const host: SeoIndexNowHost = {
      host: row.host, status: row.status, submitted: row.submitted, total: row.total,
      ...(row.receiptRevision === undefined ? {} : { receiptRevision: row.receiptRevision }),
      ...(row.httpStatus === undefined ? {} : { httpStatus: row.httpStatus }),
      ...(row.code === undefined ? {} : { code: row.code }),
    };
    const entry = byKey.get(row.key);
    if (entry) {
      entry.hosts.push(host);
      continue;
    }
    const hosts: SeoIndexNowHost[] = [host];
    byKey.set(row.key, {
      at: deployAt(selection ? row.deploymentId : row.key),
      hosts,
      receipt: {
        deploymentId: row.key,
        label: selection
          ? row.deploymentId ? `${text('plugins.seo.ui.selectedPages', 'Selected pages')} · ${deployName(row.deploymentId)}` : text('plugins.seo.ui.selectedPages', 'Selected pages')
          : deployName(row.key),
        retryable: !selection,
        hosts,
      },
    });
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).map((entry) => entry.receipt);
}

/** One host's receipt in words, and whether the person can retry it. 202 means accepted for processing, not indexed. */
export function receiptLine(
  host: SeoIndexNowHost,
  words: SeoWords = ENGLISH_WORDS,
): Readonly<{
  text: string;
  tone: 'neutral' | 'warning' | 'danger';
  retry: boolean;
}> {
  const { text } = words;
  const pages = host.total === 1 ? text('plugins.seo.ui.of1Page2', '{part} of 1 page', { part: host.submitted })
    : text('plugins.seo.ui.ofPages2', '{part} of {total} pages', { part: host.submitted, total: host.total });
  switch (host.code) {
    case 'indexnow_key_mismatch':
      return { text: text('plugins.seo.ui.thePublishedIndexnowKeyDoes', 'The published IndexNow key does not match the site setting.'), tone: 'danger', retry: true };
    case 'indexnow_key_unavailable':
      return { text: text('plugins.seo.ui.theSiteDidNotServe', 'The site did not serve its IndexNow key file.'), tone: 'danger', retry: true };
    case 'site_address_disallowed':
      return { text: text('plugins.seo.ui.theIndexnowKeyFileMust', 'The IndexNow key file must be on a public site address.'), tone: 'danger', retry: true };
  }
  switch (host.status) {
    case 'accepted':
      return {
        text: `${pagesText(host.total, words)} · ${host.httpStatus === 200 ? '200 OK' : text('plugins.seo.ui.acceptedForProcessing', 'Accepted for processing')}`,
        tone: 'neutral',
        retry: false,
      };
    case 'rate_limited':
      return { text: text('plugins.seo.ui.429TryAgainLater', '429 · try again later'), tone: 'warning', retry: true };
    case 'partial':
      return { text: `${text('plugins.seo.ui.partlySent', 'Partly sent')} · ${pages}`, tone: 'warning', retry: true };
    case 'unconfirmed':
      return { text: `${text('plugins.seo.ui.notConfirmed', 'Not confirmed')} · ${pages}`, tone: 'warning', retry: true };
    case 'refused':
      return {
        text: `${text('plugins.seo.ui.refused', 'Refused')}${host.httpStatus ? ` · ${host.httpStatus}` : ''}`,
        tone: 'danger',
        retry: true,
      };
  }
}
