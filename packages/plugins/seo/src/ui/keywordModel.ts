/**
 * Keywords: one Account-wide library of lists, attached to sites (and, through their owners, Projects and Social
 * campaigns). The list holds the words; target pages, positions and clicks belong to each site, never to the list.
 * Reads and writes go through `seo/keywords/list|save|remove`; this module only shapes what those return.
 */
import type { Site } from '../sites.js';
import { ENGLISH_WORDS, type SeoWords } from './words.js';

export const normalizeKeyword = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** What a person typed one per line, each once. */
export const distinctLines = (value: string) => [...new Set(value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean))];

export type SeoKeywordSource =
  | 'manual'
  | 'gsc'
  | 'bing'
  | 'dataforseo'
  | 'agent';
export type SeoKeywordTerm = Readonly<{
  id: string;
  keyword: string;
  cluster?: string;
  priority: number;
  notes?: string;
  source: SeoKeywordSource;
  /** Present only in a site read: this site's target page for the term, null when unassigned. */
  targetUrl?: string | null;
}>;
export type SeoKeywordList = Readonly<{
  id: string;
  name: string;
  terms: readonly SeoKeywordTerm[];
}>;

export const keywordSourceNames = (text: SeoWords['text']): Readonly<Record<SeoKeywordSource, string>> => ({
  manual: text('plugins.seo.ui.you', 'You'),
  gsc: 'Search Console',
  bing: 'Bing',
  dataforseo: 'DataForSEO',
  agent: text('plugins.seo.ui.agent', 'Agent'),
});

/** Priority as a word; the Action stores a number where higher leads. */
export function priorityWord(priority: number, { text }: SeoWords = ENGLISH_WORDS): string {
  return priority >= 3 ? text('plugins.seo.ui.high', 'High') : priority === 2 ? text('plugins.seo.ui.medium', 'Medium') : text('plugins.seo.ui.low', 'Low');
}

export type SeoListAttachment = Readonly<{
  kind: 'site';
  id: string;
  name: string;
  targets: number;
  unassigned: number;
}>;
export type SeoLibraryRow = Readonly<{
  list: SeoKeywordList;
  attachments: readonly SeoListAttachment[];
}>;

/** Each list with the sites it is attached to, read from each site's own attachment (one owner per fact). */
export function libraryRows(
  lists: readonly SeoKeywordList[],
  sites: readonly Site[],
): readonly SeoLibraryRow[] {
  return lists.map((list) => ({
    list,
    attachments: sites.flatMap((site) => {
      const attachment = site.keywordAttachments?.find(
        (entry) => entry.listId === list.id,
      );
      if (!attachment) return [];
      const targets = new Set(
        attachment.targets.map((target) => target.termId),
      );
      const set = list.terms.filter((term) => targets.has(term.id)).length;
      return [
        {
          kind: 'site' as const,
          id: site.id,
          name: site.displayName,
          targets: set,
          unassigned: list.terms.length - set,
        },
      ];
    }),
  }));
}

export function attachmentLine(attachment: SeoListAttachment, { text }: SeoWords = ENGLISH_WORDS): string {
  const targets = attachment.targets === 1 ? text('plugins.seo.ui.1TargetPageSet', '1 target page set')
    : text('plugins.seo.ui.targetPagesSet', '{count} target pages set', { count: attachment.targets });
  return attachment.unassigned
    ? `${text('plugins.seo.ui.site', 'Site')} · ${targets}, ${text('plugins.seo.ui.unassigned3', '{count} unassigned', { count: attachment.unassigned })}`
    : `${text('plugins.seo.ui.site', 'Site')} · ${targets}`;
}

export function aiAdditionLine(added: readonly SeoKeywordTerm[], { text }: SeoWords = ENGLISH_WORDS): string {
  const clusters = new Set(added.map((term) => term.cluster ?? '')).size;
  if (added.length === 1) return text('plugins.seo.ui.added1KeywordIn1', 'Added 1 keyword in 1 cluster');
  return clusters === 1 ? text('plugins.seo.ui.addedKeywordsIn1Cluster', 'Added {keywords} keywords in 1 cluster', { keywords: added.length })
    : text('plugins.seo.ui.addedKeywordsInClusters', 'Added {keywords} keywords in {clusters} clusters', { keywords: added.length, clusters });
}

export type SeoSiteKeywordRow = Readonly<{
  term: SeoKeywordTerm;
  list: string;
  /** This site's target page as a path, or the reason it has none. */
  target:
    | Readonly<{ kind: 'page'; path: string }>
    | Readonly<{ kind: 'unassigned' }>;
}>;

export function siteKeywordRows(
  lists: readonly SeoKeywordList[],
  baseUrl: string,
): readonly SeoSiteKeywordRow[] {
  return lists.flatMap((list) =>
    list.terms.map((term) => ({
      term,
      list: list.name,
      target: term.targetUrl
        ? { kind: 'page' as const, path: pathOf(term.targetUrl, baseUrl) }
        : { kind: 'unassigned' as const },
    })),
  );
}

function pathOf(url: string, baseUrl: string): string {
  try {
    const parsed = new URL(url, baseUrl);
    return parsed.origin === new URL(baseUrl).origin
      ? parsed.pathname + parsed.search
      : parsed.href;
  } catch {
    return url;
  }
}
