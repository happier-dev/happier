/**
 * Keywords: one Account-wide library of lists, attached to sites (and, through their owners, Projects and Social
 * campaigns). The list holds the words; target pages, positions and clicks belong to each site, never to the list.
 * Reads and writes go through `seo/keywords/list|save|remove`; this module only shapes what those return.
 */
import type { Site } from '../sites.js';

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

export const KEYWORD_SOURCE_NAMES: Readonly<Record<SeoKeywordSource, string>> =
  {
    manual: 'You',
    gsc: 'Search Console',
    bing: 'Bing',
    dataforseo: 'DataForSEO',
    agent: 'Agent',
  };

/** Priority as a word; the Action stores a number where higher leads. */
export function priorityWord(priority: number): 'High' | 'Medium' | 'Low' {
  return priority >= 3 ? 'High' : priority === 2 ? 'Medium' : 'Low';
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

export function attachmentLine(attachment: SeoListAttachment): string {
  const targets = `${attachment.targets} target page${attachment.targets === 1 ? '' : 's'} set`;
  return attachment.unassigned
    ? `Site · ${targets}, ${attachment.unassigned} unassigned`
    : `Site · ${targets}`;
}

/** What one "Search & add with AI" inserted: the agent-sourced terms that were not in the list when it started. */
export function aiAddition(
  before: SeoKeywordList,
  after: SeoKeywordList,
): readonly SeoKeywordTerm[] {
  const existing = new Set(before.terms.map((term) => term.id));
  return after.terms.filter(
    (term) => term.source === 'agent' && !existing.has(term.id),
  );
}

export function aiAdditionLine(added: readonly SeoKeywordTerm[]): string {
  const clusters = new Set(added.map((term) => term.cluster ?? '')).size;
  return `Added ${added.length} keyword${added.length === 1 ? '' : 's'} in ${clusters} cluster${clusters === 1 ? '' : 's'}`;
}

/**
 * The save input that undoes one AI add: the current list without exactly the terms that add inserted. Terms the
 * person or another source added since, and every existing term, stay as they are now.
 */
export function undoAiAddition(
  current: SeoKeywordList,
  added: readonly SeoKeywordTerm[],
) {
  const remove = new Set(added.map((term) => term.id));
  return {
    listId: current.id,
    name: current.name,
    terms: current.terms
      .filter((term) => !remove.has(term.id))
      .map(({ targetUrl: _site, ...term }) => term),
  };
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
