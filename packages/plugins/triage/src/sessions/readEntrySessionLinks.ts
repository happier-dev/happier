import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { CorpusCollectionHandleV1 } from '../corpus/collections/handles.js';
import { CORPUS_SESSION_LINKS_INDEX_ID } from '../corpus/collections/ids.js';
import { fromCorpusStoredRow, type CorpusRowV1 } from '../corpus/collections/rowCodec.js';
import type { CorpusSessionLinkRowV1 } from '../corpus/collections/rows.js';
import { deriveSessionLinkEntryTag } from '../corpus/identity/tags.js';

export type TriageSessionLinksReaderV1 = Pick<CorpusCollectionHandleV1, 'query' | 'identityTag'>;

/** The same exact indexed selection serves reads and content-free observation. */
export async function triageSessionLinksSelectionV1(
  collection: Pick<TriageSessionLinksReaderV1, 'identityTag'>,
  relation: Readonly<{ entryRef: TriageEntryRefV1 }> | Readonly<{ sessionId: string }> | undefined,
  options?: PluginCancellationOptions,
) {
  const bySession = relation !== undefined && 'sessionId' in relation;
  const prefix = relation === undefined ? undefined : bySession ? [relation.sessionId]
    : [await deriveSessionLinkEntryTag(collection, relation.entryRef, options)];
  return { index: bySession ? CORPUS_SESSION_LINKS_INDEX_ID.bySession : CORPUS_SESSION_LINKS_INDEX_ID.byEntry,
    ...(prefix === undefined ? {} : { prefix }), order: 'asc' as const };
}

/** Resolve a current relationship record (with revision) from a pre-derived entryTag. */
export async function findTriageEntrySessionLinkRecordByTagV1(
  collection: Pick<CorpusCollectionHandleV1, 'query'>,
  input: Readonly<{ entryTag: string; sessionId: string }>,
  options?: PluginCancellationOptions,
): Promise<CorpusRowV1<CorpusSessionLinkRowV1> | null> {
  let cursor: string | undefined;
  do {
    const page = await collection.query({
      index: CORPUS_SESSION_LINKS_INDEX_ID.byEntry,
      prefix: [input.entryTag],
      order: 'asc',
      limit: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
      ...(cursor === undefined ? {} : { cursor }),
    }, options);
    for (const stored of page.rows) {
      const record = fromCorpusStoredRow<CorpusSessionLinkRowV1>(stored);
      if (record.value.sessionId === input.sessionId) return record;
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return null;
}

/** Resolve a current relationship without assuming its immutable storage identity. */
export async function findTriageEntrySessionLinkV1(
  collection: TriageSessionLinksReaderV1,
  input: Readonly<{ entryRef: TriageEntryRefV1; sessionId: string }>,
  options?: PluginCancellationOptions,
): Promise<CorpusSessionLinkRowV1 | null> {
  const entryTag = await deriveSessionLinkEntryTag(collection, input.entryRef, options);
  const record = await findTriageEntrySessionLinkRecordByTagV1(collection, { entryTag, sessionId: input.sessionId }, options);
  return record?.value ?? null;
}

/** The existing link indexes, one Collection page and one decoding boundary. */
export async function readTriageSessionLinksPageV1(
  collection: TriageSessionLinksReaderV1,
  input: Readonly<{
    relation?: Readonly<{ entryRef: TriageEntryRefV1 }> | Readonly<{ sessionId: string }>;
    cursor?: string;
  }> = {},
  options?: PluginCancellationOptions,
): Promise<Readonly<{ links: readonly CorpusSessionLinkRowV1[]; records: readonly CorpusRowV1<CorpusSessionLinkRowV1>[]; nextCursor?: string }>> {
  const selection = await triageSessionLinksSelectionV1(collection, input.relation, options);
  const page = await collection.query({
    ...selection,
    limit: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  }, options);
  const records = Object.freeze(page.rows.map((row) => fromCorpusStoredRow<CorpusSessionLinkRowV1>(row)));
  return Object.freeze({
    links: Object.freeze(records.map(row => row.value)), records,
    ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
  });
}

/** Exact entry-set demand shares the Collection's indexed paging owner. */
export async function readTriageSessionLinksForEntriesV1(
  collection: TriageSessionLinksReaderV1,
  entries: readonly TriageEntryRefV1[],
  options?: PluginCancellationOptions,
): Promise<readonly CorpusSessionLinkRowV1[]> {
  if (entries.length === 0) return [];
  const tags = await Promise.all(entries.map(entry => deriveSessionLinkEntryTag(collection, entry, options)));
  return readTriageSessionLinksForPrefixesV1(collection, CORPUS_SESSION_LINKS_INDEX_ID.byEntry,
    [...new Set(tags)].map(tag => [tag]), options);
}

async function readTriageSessionLinksForPrefixesV1(
  collection: TriageSessionLinksReaderV1,
  index: typeof CORPUS_SESSION_LINKS_INDEX_ID.byEntry | typeof CORPUS_SESSION_LINKS_INDEX_ID.bySession,
  prefixes: string[][],
  options?: PluginCancellationOptions,
): Promise<readonly CorpusSessionLinkRowV1[]> {
  const links: CorpusSessionLinkRowV1[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await collection.query({ index, prefixes,
      order: 'asc', limit: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
      ...(cursor === undefined ? {} : { cursor }),
    }, options);
    links.push(...page.rows.map(row => fromCorpusStoredRow<CorpusSessionLinkRowV1>(row).value));
    if (page.nextCursor !== undefined && seen.has(page.nextCursor)) throw new Error('triage:sessionLinks:cursorDidNotAdvance');
    if (page.nextCursor !== undefined) seen.add(page.nextCursor);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return links;
}

/** Retain proven rows when the incumbent exact Fix PR corpus recovery finds an unreadable Session. */
export async function recoverTriageSessionLinksForSessionsV1(
  collection: TriageSessionLinksReaderV1,
  sessionIds: readonly string[],
  options?: PluginCancellationOptions,
): Promise<Readonly<{ links: readonly CorpusSessionLinkRowV1[]; incomplete?: boolean }>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length > 1) {
    try { return { links: await readTriageSessionLinksForSessionsV1(collection, ids, options) }; }
    catch { options?.signal?.throwIfAborted(); }
  }
  const outcomes = await Promise.all(ids.map(async (sessionId) => {
    const sessionLinks: CorpusSessionLinkRowV1[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    try {
      do {
        const page = await readTriageSessionLinksPageV1(collection, { relation: { sessionId }, cursor }, options);
        sessionLinks.push(...page.links);
        cursor = page.nextCursor;
        if (cursor !== undefined && seen.has(cursor)) throw new Error('triage:sessionLinks:cursorDidNotAdvance');
        if (cursor !== undefined) seen.add(cursor);
      } while (cursor !== undefined);
      return { sessionLinks, incomplete: false };
    } catch {
      options?.signal?.throwIfAborted();
      return { sessionLinks, incomplete: true };
    }
  }));
  const links: CorpusSessionLinkRowV1[] = [];
  let incomplete = false;
  for (const outcome of outcomes) {
    links.push(...outcome.sessionLinks);
    if (outcome.incomplete) incomplete = true;
  }
  return { links, incomplete };
}

/** A Board's Session set uses the same Collection index in one set query. */
export async function readTriageSessionLinksForSessionsV1(
  collection: TriageSessionLinksReaderV1,
  sessionIds: readonly string[],
  options?: PluginCancellationOptions,
): Promise<readonly CorpusSessionLinkRowV1[]> {
  if (sessionIds.length === 0) return [];
  return readTriageSessionLinksForPrefixesV1(collection, CORPUS_SESSION_LINKS_INDEX_ID.bySession,
    [...new Set(sessionIds)].map(id => [id]), options);
}
