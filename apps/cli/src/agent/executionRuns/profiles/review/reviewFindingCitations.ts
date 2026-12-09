import { z } from 'zod/mini';
import type { ScmDiffSummaryModelOutput } from '@happier-dev/protocol';

/** Private admission evidence, never accepted from an execution.run.start caller. */
export const reviewFindingCitationsSchema = z.array(z.strictObject({
  alias: z.string().check(z.regex(/^F[1-9]\d*$/)), runId: z.string().check(z.minLength(1)), findingId: z.string().check(z.minLength(1)),
}));
export type ReviewFindingCitations = z.infer<typeof reviewFindingCitationsSchema>;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

/** Both retained single-review payloads and multi-review host context use this owner. */
export function collectReviewFindingCitations(narration: unknown, findingsContext?: string): ReviewFindingCitations {
  const input = record(narration);
  const runs = record(input.provenance).reviewedRuns;
  const payloads = Array.isArray(input.reviewFindings) ? input.reviewFindings : [];
  let reviews: unknown[] = [];
  try { const parsed = record(JSON.parse(findingsContext ?? '{}')); if (Array.isArray(parsed.reviews)) reviews = parsed.reviews; } catch { /* Human instructions carry no findings authority. */ }
  const sources = reviews.length ? reviews.map(value => ({ run: record(record(value).runRef), findings: record(value).findings }))
    : payloads.map(value => ({ run: record(record(value).runRef), findings: record(value).findings }));
  const runsById = new Map<string, Record<string, unknown>[]>();
  if (Array.isArray(runs)) {
    for (const value of runs) {
      const run = record(value);
      if (typeof run.runId !== 'string') continue;
      const group = runsById.get(run.runId);
      if (group) group.push(run);
      else runsById.set(run.runId, [run]);
    }
  }
  const citations: ReviewFindingCitations = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (typeof source.run.runId !== 'string' || !Array.isArray(source.findings)) continue;
    const matchingRuns = runsById.get(source.run.runId);
    if (!matchingRuns?.some(run => run.callId === source.run.callId && run.backendId === source.run.backendId)) continue;
    for (const value of source.findings) {
      const finding = record(value);
      if (typeof finding.id !== 'string' || !finding.id) continue;
      const key = `${source.run.runId}\0${finding.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      citations.push({ alias: `F${citations.length + 1}`, runId: source.run.runId, findingId: finding.id });
    }
  }
  return citations;
}

export const findingCitationInstructions = 'Finding citations: use only the supplied F aliases in findingRefs and Markdown links [text](finding:F3). A link must be listed in that stop\'s findingRefs. Never write real finding IDs or run-qualified finding URLs.';

function encodeFindingDestination(identity: string): string | undefined {
  try { return encodeURI(identity).replace(/\(/g, '%28').replace(/\)/g, '%29'); }
  catch { return undefined; } // A lone surrogate is not a serializable URI; keep its label.
}

function decodeFindingDestination(destination: string): string | undefined {
  try { return decodeURI(destination); }
  catch { return undefined; }
}

function rewriteLinks(markdown: string, resolve: (reference: string) => string | undefined): string {
  if (!markdown.includes('finding:')) return markdown;
  // Only explicit finding links are in this contract. Match balanced labels/destinations,
  // including Markdown's angle destination and optional title, without parsing other prose.
  function closing(start: number, open: string, close: string) {
    let depth = 1;
    for (let index = start + 1; index < markdown.length; index++) {
      if (markdown[index] === '\\') { index++; continue; }
      if (markdown[index] === open) depth++;
      else if (markdown[index] === close && --depth === 0) return index;
    }
    return -1;
  }
  const parts: string[] = [];
  let cursor = 0;
  for (let index = 0; index < markdown.length; index++) {
    if (markdown[index] !== '[' || markdown[index - 1] === '\\' || markdown[index - 1] === '!') continue;
    const labelEnd = closing(index, '[', ']');
    const end = labelEnd >= 0 && markdown[labelEnd + 1] === '(' ? closing(labelEnd + 1, '(', ')') : -1;
    const destination = end >= 0 ? markdown.slice(labelEnd + 2, end).trimStart() : '';
    const reference = /^<?finding:([^\s>]+)>?(?:\s|$)/.exec(destination)?.[1];
    if (!reference) continue;
    if (index > cursor) parts.push(markdown.slice(cursor, index));
    const label = rewriteLinks(markdown.slice(index + 1, labelEnd), resolve);
    const target = resolve(reference);
    parts.push(target ? `[${label}](finding:${target})` : label);
    index = end;
    cursor = end + 1;
  }
  if (cursor === 0) return markdown;
  if (cursor < markdown.length) parts.push(markdown.slice(cursor));
  return parts.join('');
}

function indexCitationsByAlias(citations: ReviewFindingCitations): ReadonlyMap<string, Readonly<{ citation: ReviewFindingCitations[number]; order: number }>> {
  const byAlias = new Map<string, Readonly<{ citation: ReviewFindingCitations[number]; order: number }>>();
  for (let i = 0; i < citations.length; i += 1) {
    const item = citations[i]!;
    if (!byAlias.has(item.alias)) byAlias.set(item.alias, { citation: item, order: i });
  }
  return byAlias;
}

function publishFindingCitationMarkdownIndexed(
  markdown: string,
  aliasSet: ReadonlySet<string>,
  byAlias: ReadonlyMap<string, Readonly<{ citation: ReviewFindingCitations[number]; order: number }>>,
): string {
  return rewriteLinks(markdown, reference => {
    const entry = aliasSet.has(reference) ? byAlias.get(reference) : undefined;
    return entry ? encodeFindingDestination(`${entry.citation.runId}:${entry.citation.findingId}`) : undefined;
  });
}

export function publishFindingCitationMarkdown(markdown: string, aliases: readonly string[], citations: ReviewFindingCitations): string {
  if (!markdown.includes('finding:')) return markdown;
  return publishFindingCitationMarkdownIndexed(markdown, new Set(aliases), indexCitationsByAlias(citations));
}

export function publishReviewFindingCitations(model: ScmDiffSummaryModelOutput, citations: ReviewFindingCitations): ScmDiffSummaryModelOutput {
  if (!model.walkthrough) return model;
  const byAlias = indexCitationsByAlias(citations);
  return { ...model, walkthrough: { ...model.walkthrough, stops: model.walkthrough.stops.map(stop => {
    const aliases = stop.findingRefs ?? [];
    const aliasSet = new Set(aliases);
    const matched: Array<Readonly<{ citation: ReviewFindingCitations[number]; order: number }>> = [];
    for (const alias of aliasSet) {
      const entry = byAlias.get(alias);
      if (entry) matched.push(entry);
    }
    matched.sort((a, b) => a.order - b.order);
    const findingRefs = matched.map(({ citation }) => `${citation.runId}:${citation.findingId}`);
    return { ...stop, ...(stop.findingRefs ? { findingRefs } : {}),
      explanationMarkdown: publishFindingCitationMarkdownIndexed(stop.explanationMarkdown, aliasSet, byAlias) };
  }) } };
}

/** Carryforward may keep a canonical link only when current host evidence still owns it. */
export function validatePublishedFindingCitationMarkdown(markdown: string, refs: readonly string[], citations: ReviewFindingCitations): string {
  if (!markdown.includes('finding:')) return markdown;
  const refSet = new Set(refs);
  const identities = new Set<string>();
  for (let i = 0; i < citations.length; i += 1) {
    const item = citations[i]!;
    identities.add(`${item.runId}:${item.findingId}`);
  }
  return rewriteLinks(markdown, reference => {
    const identity = decodeFindingDestination(reference);
    return identity !== undefined && refSet.has(identity) && identities.has(identity)
      ? encodeFindingDestination(identity) : undefined;
  });
}

type CitationPresentationIndex = Readonly<{
  aliasByIdentity: ReadonlyMap<string, string>;
  aliasesByFindingId: ReadonlyMap<string, readonly string[]>;
  aliasesByRunAndFindingId: ReadonlyMap<string, readonly string[]>;
}>;

function buildCitationPresentationIndex(citations: ReviewFindingCitations): CitationPresentationIndex {
  const aliasByIdentity = new Map<string, string>();
  const aliasesByFindingId = new Map<string, string[]>();
  const aliasesByRunAndFindingId = new Map<string, string[]>();
  for (let i = 0; i < citations.length; i += 1) {
    const item = citations[i]!;
    const identity = `${item.runId}:${item.findingId}`;
    if (!aliasByIdentity.has(identity)) aliasByIdentity.set(identity, item.alias);
    const byId = aliasesByFindingId.get(item.findingId);
    if (byId) byId.push(item.alias);
    else aliasesByFindingId.set(item.findingId, [item.alias]);
    const byRunAndId = aliasesByRunAndFindingId.get(identity);
    if (byRunAndId) byRunAndId.push(item.alias);
    else aliasesByRunAndFindingId.set(identity, [item.alias]);
  }
  return { aliasByIdentity, aliasesByFindingId, aliasesByRunAndFindingId };
}

function presentNodeWithCitations(value: unknown, index: CitationPresentationIndex): unknown {
  if (typeof value === 'string') return rewriteLinks(value, reference => {
    const identity = decodeFindingDestination(reference);
    return identity !== undefined ? index.aliasByIdentity.get(identity) : undefined;
  });
  if (Array.isArray(value)) return value.map(item => presentNodeWithCitations(item, index));
  if (!value || typeof value !== 'object') return value;
  const input = record(value);
  return Object.fromEntries(Object.entries(input).map(([key, entry]) => {
    if (key === 'findingRefs' && Array.isArray(entry)) return [key, entry.flatMap(ref => {
      const identity = typeof ref === 'string' ? ref : `${record(ref).runId}:${record(ref).findingId}`;
      const alias = index.aliasByIdentity.get(identity);
      return alias !== undefined ? [alias] : [];
    })];
    if (key === 'findings' && Array.isArray(entry)) {
      const runId = record(input.runRef).runId;
      return [key, entry.map(finding => {
        const row = record(finding);
        const matches = typeof row.id === 'string'
          ? (runId === undefined
            ? index.aliasesByFindingId.get(row.id)
            : typeof runId === 'string'
              ? index.aliasesByRunAndFindingId.get(`${runId}:${row.id}`)
              : undefined)
          : undefined;
        return presentNodeWithCitations({ ...row, id: matches?.length === 1 ? matches[0] : undefined }, index);
      })];
    }
    // Proposed-comment and anchor indexes contain real finding IDs, not narrator evidence.
    if (key === 'proposedComments' || key === 'anchorsByFindingId') return [key, undefined];
    return [key, presentNodeWithCitations(entry, index)];
  }));
}

/** Present existing saved/context identities as aliases without manufacturing membership. */
export function presentReviewFindingCitations(value: unknown, citations: ReviewFindingCitations): unknown {
  return presentNodeWithCitations(value, buildCitationPresentationIndex(citations));
}
