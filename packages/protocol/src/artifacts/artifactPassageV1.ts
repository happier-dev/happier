import { PromptDocArtifactRefV1Schema, type PromptDocArtifactRefV1 } from '../prompts/library/promptArtifactRefsV1.js';
import { DocEditProposalV1Schema, DocPassageRefV1Schema, type DocPassageRefV1 } from './artifactCollaborationV1.js';
import type { ArtifactRevisionV1 } from './artifactRevisionV1.js';
import type { DiscussionOpenedMessageV1 } from '../discussions/actions.js';

type DocSourceV1 = Readonly<{ ref: PromptDocArtifactRefV1; revision: ArtifactRevisionV1; source: string }>;
type PassageRangeV1 = DocPassageRefV1['range'];
const PARAGRAPH_SEPARATOR = /\r?\n(?:[\t ]*\r?\n)+/g;

/** Reattachment is a later passage comment; suggestions retain their own immutable review basis. */
export function selectDocPassageThreadAnchorMessageV1<M extends Pick<DiscussionOpenedMessageV1,
  'seq' | 'content' | 'replyTarget'>>(messages: readonly M[]): M | null {
  let anchor: M | null = null;
  for (const message of messages) {
    if (message.replyTarget?.kind !== 'doc_passage') continue;
    const content = message.content;
    if (content !== null && (!('kind' in content)
      || (content.kind !== 'doc_passage_comment' && !(message.seq === 1 && content.kind === 'doc_edit_proposal')))) continue;
    if (!anchor || message.seq > anchor.seq) anchor = message;
  }
  return anchor;
}

/**
 * A later suggested edit replaces the ones before it on the same Doc in its Discussion for good, open or decided.
 * A Discussion holds one place per Doc (re-attaching moves it), so the Doc names what a suggestion replaces.
 */
export function selectCurrentDocEditProposalsV1<M extends Readonly<{ seq: number }>>(
  proposals: readonly M[], docArtifactId: (proposal: M) => string): ReadonlyMap<string, M> {
  const current = new Map<string, M>();
  for (const proposal of proposals) {
    const doc = docArtifactId(proposal);
    const latest = current.get(doc);
    if (!latest || proposal.seq > latest.seq) current.set(doc, proposal);
  }
  return current;
}

function refuse(code: string): never { throw Object.assign(new Error(code), { code }); }

function contextMatches(source: string, target: DocPassageRefV1, start: number): boolean {
  const end = start + target.quote.length;
  return (target.prefix === undefined || start >= target.prefix.length
    && source.slice(start - target.prefix.length, start) === target.prefix)
    && (target.suffix === undefined || source.slice(end, end + target.suffix.length) === target.suffix);
}

/** Called only with source already opened under current Artifact access and Account mode. */
export function captureDocPassageV1(input: DocSourceV1 & Readonly<{ range: PassageRangeV1 }>): DocPassageRefV1 {
  if (!input.ref.serverId) refuse('server_target_required');
  const passage = DocPassageRefV1Schema.parse({ ref: input.ref, revision: input.revision,
    range: input.range, quote: input.source.slice(input.range.start, input.range.end) });
  // Markdown paragraphs contain complete prose without guessing at abbreviations
  // or treating soft-wrapped lines as sentence boundaries. Keep separators outside.
  let start = 0;
  let end = input.source.length;
  for (const separator of input.source.matchAll(PARAGRAPH_SEPARATOR)) {
    const nextStart = separator.index + separator[0].length;
    if (nextStart <= input.range.start) start = nextStart;
    if (separator.index >= input.range.end) { end = separator.index; break; }
  }
  return { ...passage, prefix: input.source.slice(start, input.range.start), suffix: input.source.slice(input.range.end, end) };
}

/** Capture retains the highlight; only a suggested edit replaces the containing paragraphs. */
export function docPassageEditTargetV1(passage: DocPassageRefV1): DocPassageRefV1 {
  const prefix = passage.prefix ?? '';
  const suffix = passage.suffix ?? '';
  return { ...passage, range: { start: passage.range.start - prefix.length, end: passage.range.end + suffix.length },
    quote: prefix + passage.quote + suffix, prefix: '', suffix: '' };
}

export type DocPassageLocationV1 = Readonly<{ state: 'exact' | 'relocated'; range: PassageRangeV1 }>
  | Readonly<{ state: 'revised'; range: PassageRangeV1 }>
  | Readonly<{ state: 'detached' }>;

export type DocPassageThreadLocationV1 = DocPassageLocationV1;

/** One placement owner; new proposals may recover the retained selection after surrounding edits or Undo. */
export function locateDocPassageThreadV1<M extends Pick<DiscussionOpenedMessageV1,
  'seq' | 'content' | 'replyTarget' | 'docEditProposalDispositionV1'>>(input: Readonly<{
    target: DocPassageRefV1; source: string; revision: ArtifactRevisionV1; messages: readonly M[];
    purpose?: 'display' | 'propose';
  }>): Readonly<{ location: DocPassageThreadLocationV1; quote: string; quoteRevision: ArtifactRevisionV1; acceptedProposal: M | null }> {
  const allowRevised = input.purpose !== 'propose';
  const anchor = selectDocPassageThreadAnchorMessageV1(input.messages);
  let acceptedProposal: M | null = null;
  for (const message of input.messages) {
    const disposition = message.docEditProposalDispositionV1;
    if (message.content && 'kind' in message.content && message.content.kind === 'doc_edit_proposal'
      && disposition?.state === 'accepted'
      && message.seq >= (anchor?.seq ?? 0)
      && disposition.acceptedRevision.headerVersion <= input.revision.headerVersion
      && disposition.acceptedRevision.bodyVersion <= input.revision.bodyVersion
      && (!acceptedProposal || message.seq > acceptedProposal.seq)) acceptedProposal = message;
  }
  const content = acceptedProposal?.content;
  const disposition = acceptedProposal?.docEditProposalDispositionV1;
  if (content && 'kind' in content && content.kind === 'doc_edit_proposal' && disposition?.state === 'accepted') {
    const { target, after } = content.proposal;
    const start = target.range.start;
    const range = disposition.acceptedRange ?? { start, end: start + after.length };
    if (after.length > 0) {
      const location = locateDocPassageV1({ source: input.source, revision: input.revision,
        allowRevised, target: { ...target, revision: disposition.acceptedRevision,
          range, quote: after } });
      if (location.state !== 'detached' || input.purpose !== 'propose') {
        return { location: location.state === 'detached' ? location : { state: 'revised', range: location.range },
          quote: after, quoteRevision: disposition.acceptedRevision, acceptedProposal };
      }
    }
    // Display retains an accepted deletion's receipt even though it has no remaining range.
    if (input.purpose !== 'propose') {
      return { location: { state: 'detached' }, quote: after, quoteRevision: disposition.acceptedRevision, acceptedProposal };
    }
  }
  let location = locateDocPassageV1({ ...input, allowRevised });
  if (location.state === 'detached' && input.purpose === 'propose'
    && (input.target.revision.headerVersion !== input.revision.headerVersion
      || input.target.revision.bodyVersion !== input.revision.bodyVersion)) {
    // Context is a capture of the old paragraph, not part of the person's selection.
    // The locator still refuses missing or ambiguous quotes; Accept never uses this recovery.
    location = locateDocPassageV1({ ...input, allowRevised, target: { ...input.target, prefix: undefined, suffix: undefined } });
  }
  return { location, quote: input.target.quote, quoteRevision: input.target.revision, acceptedProposal };
}

function* paragraphRanges(source: string): Iterable<PassageRangeV1> {
  let start = 0;
  for (const separator of source.matchAll(PARAGRAPH_SEPARATOR)) {
    yield { start, end: separator.index };
    start = separator.index + separator[0].length;
  }
  yield { start, end: source.length };
}

// Recover only a single, plainly delimited sentence. More complex prose can still use exact placement.
const SINGLE_SENTENCE = /^(?=\S)[^.!?\u3002\uFF01\uFF1F]*[.!?\u3002\uFF01\uFF1F]+["'\u2019\u201D)\]]*$/u;
const PRECEDING_SENTENCE_END = /(?:[.!?]["'\u2019\u201D)\]]*\s+|[\u3002\uFF01\uFF1F]["'\u2019\u201D)\]]*\s*)$/u;

function findRevisedPassageRange(source: string, target: DocPassageRefV1): PassageRangeV1 | null {
  const { prefix, suffix, quote } = target;
  if (prefix === undefined || suffix === undefined || (!prefix && !suffix) || !SINGLE_SENTENCE.test(quote)
    || (prefix && !PRECEDING_SENTENCE_END.test(prefix))
    || (suffix && !/^\s/u.test(suffix) && !/[\u3002\uFF01\uFF1F]["'\u2019\u201D)\]]*$/u.test(quote))) return null;

  // Captured context covers the containing paragraph. Match both sides inside one
  // paragraph, including its edge when the selected sentence is first or last.
  let found: PassageRangeV1 | null = null;
  for (const paragraph of paragraphRanges(source)) {
    const start = paragraph.start + prefix.length;
    const end = paragraph.end - suffix.length;
    if (start > end || !source.startsWith(prefix, paragraph.start) || !source.endsWith(suffix, paragraph.end)) continue;
    if (found) return null;
    found = { start, end };
  }
  return found && SINGLE_SENTENCE.test(source.slice(found.start, found.end)) ? found : null;
}

/** Locate a passage for display. Writes can request that its original words still stand. */
export function locateDocPassageV1(input: Readonly<{
  target: DocPassageRefV1; source: string; revision: ArtifactRevisionV1; allowRevised?: boolean;
}>): DocPassageLocationV1 {
  const target = DocPassageRefV1Schema.parse(input.target);
  if (target.revision.headerVersion === input.revision.headerVersion && target.revision.bodyVersion === input.revision.bodyVersion) {
    return input.source.slice(target.range.start, target.range.end) === target.quote && contextMatches(input.source, target, target.range.start)
      ? { state: 'exact', range: target.range } : { state: 'detached' };
  }
  let found: PassageRangeV1 | null = null;
  for (let start = input.source.indexOf(target.quote); start !== -1; start = input.source.indexOf(target.quote, start + 1)) {
    if (!contextMatches(input.source, target, start)) continue;
    if (found) return { state: 'detached' };
    found = { start, end: start + target.quote.length };
  }
  if (found) return { state: 'relocated', range: found };
  const revised = input.allowRevised === false ? null : findRevisedPassageRange(input.source, target);
  return revised ? { state: 'revised', range: revised } : { state: 'detached' };
}

/**
 * The key-holding client prepares text; the server's Artifact writer still owns CAS and persistence.
 * A later version keeps everybody's other changes: the edit applies where its passage still stands exactly once,
 * and is refused as `version_mismatch` when those words changed or are ambiguous.
 */
export function prepareDocEditV1(input: DocSourceV1 & Readonly<{ proposal: unknown }>):
  Readonly<{ body: string; acceptedRange: PassageRangeV1 }> {
  const proposal = DocEditProposalV1Schema.parse(input.proposal);
  const ref = PromptDocArtifactRefV1Schema.parse(input.ref);
  if (!ref.serverId || !proposal.target.ref.serverId || proposal.target.ref.serverId !== ref.serverId) refuse('server_target_mismatch');
  if (proposal.target.ref.artifactId !== ref.artifactId) refuse('doc_target_mismatch');
  const location = locateDocPassageV1({ target: proposal.target, source: input.source,
    revision: input.revision, allowRevised: false });
  if (location.state === 'detached') {
    refuse(proposal.baseRevision.headerVersion === input.revision.headerVersion
      && proposal.baseRevision.bodyVersion === input.revision.bodyVersion ? 'doc_passage_mismatch' : 'version_mismatch');
  }
  const { start, end } = location.range;
  return { body: input.source.slice(0, start) + proposal.after + input.source.slice(end),
    acceptedRange: { start, end: start + proposal.after.length } };
}

export function prepareDocEditBodyV1(input: DocSourceV1 & Readonly<{ proposal: unknown }>): string {
  return prepareDocEditV1(input).body;
}
