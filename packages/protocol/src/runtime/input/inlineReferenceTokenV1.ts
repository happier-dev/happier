import { parseMentionRefV1, type MentionRefV1 } from './mentionRefV1.js';

export const INLINE_REFERENCE_HREF_PREFIX_V1 = 'happier-ref:';
export const INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 = 'attachment';

// This is the MentionRef destination alphabet, including complete percent escapes.
const DESTINATION = '[A-Za-z][A-Za-z0-9+.-]*:(?:[A-Za-z0-9._~:@/-]|%[0-9A-Fa-f]{2})+';
const DESTINATION_PATTERN = new RegExp(`^(?:${DESTINATION})$`);

/** Labels are display text; only a separate typed record can bind this token. */
export function formatInlineReferenceTokenV1(params: Readonly<{ label: string; ref: string }>): string {
  const label = params.label.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');
  if (!label || !DESTINATION_PATTERN.test(params.ref) || !parseMentionRefV1(params.ref)) {
    throw new Error('An inline reference requires a label and an encoded MentionRef destination.');
  }
  return `[${label.replace(/[\\[\]]/g, '\\$&')}](${INLINE_REFERENCE_HREF_PREFIX_V1}${params.ref})`;
}

export type InlineReferenceTokenV1 = Readonly<{
  start: number;
  end: number;
  label: string;
  ref: string;
}>;

/** Grammar-only scan in UTF-16 composer-text offsets; it never creates identity. */
export function scanInlineReferenceTokensV1(text: string): InlineReferenceTokenV1[] {
  const pattern = new RegExp(`\\[((?:\\\\[\\\\\\[\\]]|[^\\[\\]\\\\\\r\\n\\u2028\\u2029])+)\\]\\(${INLINE_REFERENCE_HREF_PREFIX_V1}(${DESTINATION})\\)`, 'g');
  const tokens: InlineReferenceTokenV1[] = [];
  for (const match of text.matchAll(pattern)) {
    const ref = match[2]!;
    if (!parseMentionRefV1(ref)) continue;
    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      label: match[1]!.replace(/\\([\\[\]])/g, '$1'),
      ref,
    });
  }
  return tokens;
}

/** The chip reads the saved label, the token's label, or the reference's opaque identity. */
export function readComposerReferenceChipLabelV1(reference: Pick<MentionRefV1, 'ref' | 'token' | 'label'>): string | undefined {
  return reference.label
    ?? scanInlineReferenceTokensV1(reference.token).find((token) => token.start === 0 && token.end === reference.token.length)?.label
    ?? parseMentionRefV1(reference.ref)?.opaque;
}

/** Bind each positionless reference to its leftmost unoccupied occurrence in the document. */
export function placePositionlessComposerReferences<T extends Pick<MentionRefV1, 'token'>>(input: Readonly<{
  text: string;
  references: readonly T[];
  /** Migration reserves already exact current occurrences instead of rebinding them. */
  occupied?: readonly Readonly<{ start: number; end: number }>[];
  /** Message admission binds every equal exact token; editable drafts retain their own ranges. */
  allOccurrences?: boolean;
}>): readonly (T & Readonly<{ start: number; end: number }>)[] {
  // Maintain occupied ranges sorted by start so overlap checks run in O(log R).
  const occupied = [...(input.occupied ?? [])];
  if (occupied.length > 1) occupied.sort((left, right) => left.start - right.start || left.end - right.end);
  const placed: (T & Readonly<{ start: number; end: number }>)[] = [];
  for (const reference of input.references) {
    if (reference.token.length === 0) continue;
    let searchFrom = 0;
    while (searchFrom <= input.text.length) {
      const start = input.text.indexOf(reference.token, searchFrom);
      if (start < 0) break;
      const end = start + reference.token.length;
      let lo = 0;
      let hi = occupied.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (occupied[mid]!.end <= start) lo = mid + 1;
        else hi = mid;
      }
      const candidate = occupied[lo];
      if (candidate === undefined || candidate.start >= end) {
        if (lo === occupied.length) occupied.push({ start, end });
        else occupied.splice(lo, 0, { start, end });
        placed.push({ ...reference, start, end });
        if (!input.allOccurrences) break;
        searchFrom = end;
        continue;
      }
      searchFrom = start + 1;
    }
  }
  return placed.sort((left, right) => left.start - right.start || left.end - right.end);
}
