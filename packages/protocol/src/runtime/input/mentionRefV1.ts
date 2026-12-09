import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/**
 * `MentionRefV1` is the one-way persisted, transmitted and publicly exported shape
 * for a composer reference (D-13). Additive changes only.
 *
 * It carries **identity only** — never provider context. Provider context (a skill's
 * `path`, a vendor plugin's label) is reconstructed at send time from canonical state
 * (D-3, INV-9), because a path embedded in a long-lived reference goes stale.
 */

/**
 * Built-in kinds are namespaced so a later plugin-contributed kind cannot collide with
 * one of ours (D-12). `kind` itself stays an OPEN string: a well-formed reference of an
 * unknown kind survives load, save and transmission inert, and is never reinterpreted as
 * a known kind (INV-4).
 */
export const MENTION_KIND_V1 = {
  file: 'happier.file',
  skill: 'happier.skill',
  vendorPlugin: 'happier.vendorPlugin',
  session: 'happier.session',
  workflow: 'happier.workflow',
  widget: 'happier.widget',
  workflowInput: 'happier.workflowInput',
  board: 'happier.board',
  discussion: 'happier.discussion',
  artifact: 'happier.artifact',
} as const;

export type BuiltInMentionKindV1 = (typeof MENTION_KIND_V1)[keyof typeof MENTION_KIND_V1];

/** The `<scheme>` each built-in kind's `ref` uses. Derived in EU-D0 from producer state. */
export const MENTION_REF_SCHEME_V1 = {
  [MENTION_KIND_V1.file]: 'file',
  [MENTION_KIND_V1.skill]: 'skill',
  [MENTION_KIND_V1.vendorPlugin]: 'vendorPlugin',
  [MENTION_KIND_V1.session]: 'session',
  [MENTION_KIND_V1.workflow]: 'workflow',
  [MENTION_KIND_V1.widget]: 'widget',
  [MENTION_KIND_V1.workflowInput]: 'workflowInput',
  [MENTION_KIND_V1.board]: 'board',
  [MENTION_KIND_V1.discussion]: 'discussion',
  [MENTION_KIND_V1.artifact]: 'artifact',
} as const satisfies Readonly<Record<BuiltInMentionKindV1, string>>;

const MAX_MENTION_LABEL_CHARS = 256;
const MAX_MENTION_REF_CHARS = 512;

export const MENTION_BOUNDS = {
  maxPerMessage: 64,
  maxKindChars: 64,
  maxRefChars: MAX_MENTION_REF_CHARS,
  maxTokenChars: 2 * MAX_MENTION_LABEL_CHARS + MAX_MENTION_REF_CHARS + 16,
  maxLabelChars: MAX_MENTION_LABEL_CHARS,
} as const;

/**
 * Reference grammar (binding): `<scheme>:<opaque>`. No authority, query, fragment or
 * user-info component — the authority form was rejected in D-8 because the nearest
 * server-scope owner falls back to a device-local profile id, which must never enter a
 * persisted cross-device reference.
 *
 * Everything outside this set is percent-encoded in `<opaque>`, `%` included, so the
 * encoding is lossless and the readable case stays readable (`skill:vendor:codex:review`).
 * `:` is deliberately unreserved: the scheme is delimited by the FIRST colon only.
 */
const MENTION_REF_UNRESERVED = /^[A-Za-z0-9._~:@/-]$/;
const MENTION_REF_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*$/;
const MENTION_REF_PERCENT_ESCAPE = /^%[0-9A-Fa-f]{2}/;

/** One encoder for every call: refs are parsed on each composer keystroke, once per reference. */
let utf8Encoder: InstanceType<typeof TextEncoder> | null = null;
const encodeUtf8 = (value: string): Uint8Array => (utf8Encoder ??= new TextEncoder()).encode(value);

export function encodeMentionRefComponent(value: string): string {
  let encoded = '';
  for (const character of value) {
    if (character.length === 1 && MENTION_REF_UNRESERVED.test(character)) {
      encoded += character;
      continue;
    }
    for (const byte of encodeUtf8(character)) {
      encoded += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return encoded;
}

/** Returns `null` for a malformed escape sequence rather than silently keeping it raw. */
export function decodeMentionRefComponent(value: string): string | null {
  const bytes: number[] = [];
  let index = 0;
  while (index < value.length) {
    if (value[index] !== '%') {
      // A whole unescaped run at once, so a character outside the basic plane keeps its surrogate pair.
      const next = value.indexOf('%', index);
      const end = next === -1 ? value.length : next;
      for (const byte of encodeUtf8(value.slice(index, end))) bytes.push(byte);
      index = end;
      continue;
    }
    const escape = value.slice(index, index + 3);
    if (!MENTION_REF_PERCENT_ESCAPE.test(escape)) return null;
    bytes.push(Number.parseInt(escape.slice(1), 16));
    index += 3;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

export function buildMentionRefV1(scheme: string, opaque: string): string {
  return `${scheme}:${encodeMentionRefComponent(opaque)}`;
}

export function parseMentionRefV1(ref: string): Readonly<{ scheme: string; opaque: string }> | null {
  const separator = ref.indexOf(':');
  if (separator <= 0 || separator === ref.length - 1) return null;
  const scheme = ref.slice(0, separator);
  if (!MENTION_REF_SCHEME_PATTERN.test(scheme)) return null;
  const opaque = decodeMentionRefComponent(ref.slice(separator + 1));
  if (opaque === null || opaque.length === 0) return null;
  return { scheme, opaque };
}

/**
 * Token contract (binding): `token` is the exact text the composer inserted, and the
 * reference is carried by the message whose text still contains it verbatim.
 *
 * A reference is IDENTITY plus the token that names it — never a position. Offsets were the
 * original contract and were removed once it was clear that no consumer read one: the
 * provider projection (`sessionInputReferenceProjectionV1`) and the transcript row
 * (`messageStructuredReferences`) both work from `{kind, ref}` and both deduplicate position
 * away. What positions did instead was delete correct references, because the submitted text
 * is a TRANSFORM of the composed text — `messageToSend.trim()`, an attachments block, a
 * review-comments wrapper — and every such transform moved the token out from under its range.
 *
 * The bound that needs the message text cannot live here, because the protocol sanitizer
 * parses metadata independently of the text it accompanies — it is the composed admission
 * step, `admitMentionRefsV1ForText`.
 *
 * `token` is deliberately NOT trimmed: it must occur in the text exactly as inserted.
 */
export const MentionRefV1Schema = lazyZodSchema(() => z.looseObject({
  kind: z.string().check(z.trim(), z.minLength(1), z.maxLength(MENTION_BOUNDS.maxKindChars)),
  ref: z.string().check(z.trim(), z.minLength(1), z.maxLength(MENTION_BOUNDS.maxRefChars)),
  token: z.string().check(z.minLength(1), z.maxLength(MENTION_BOUNDS.maxTokenChars)),
  label: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(MENTION_BOUNDS.maxLabelChars))),
}).check(z.refine((mention) => parseMentionRefV1(mention.ref) !== null, { path: ['ref'] })));

export type MentionRefV1 = z.infer<typeof MentionRefV1Schema>;

/**
 * The two directions of a built-in kind's reference, so no consumer has to know which
 * `<scheme>` belongs to which kind. `readMentionRefOpaqueForKindV1` returns `null` when the
 * scheme does not match the kind asked for, which is what keeps a mismatched or unknown
 * reference from being reinterpreted as a known kind (INV-4).
 */
export function buildMentionRefForKindV1(kind: BuiltInMentionKindV1, opaque: string): string {
  return buildMentionRefV1(MENTION_REF_SCHEME_V1[kind], opaque);
}

export function readMentionRefOpaqueForKindV1(kind: BuiltInMentionKindV1, ref: string): string | null {
  const parsed = parseMentionRefV1(ref);
  if (!parsed || parsed.scheme !== MENTION_REF_SCHEME_V1[kind]) return null;
  return parsed.opaque;
}

/**
 * Whether the rendered `token` alone still names what the user picked.
 *
 * Some persistence keeps only the rendered prompt program and never this array — an
 * Automation template stores the message a later run will send. A writer with that
 * shape must refuse exactly the references whose identity the token cannot express,
 * and must NOT refuse the ones it can: a `@docs/README.md` file mention is text the
 * agent already acts on correctly, and refusing it removes a working flow.
 *
 * The per-kind verdict is derived from what each kind's `<opaque>` holds against what
 * its composer token renders:
 *
 * - `happier.file` — opaque is the workspace path; the token is that same path behind
 *   the `@` trigger (quoted when it contains a token boundary). **Survives**, and the
 *   containment check below proves it for the instance at hand rather than assuming it.
 * - `happier.skill` — opaque is the catalog identity (`vendor:codex:review`); the token
 *   is the bare display name. Send time reconstructs the skill's `path` from that
 *   identity (D-3/INV-9), which the name cannot recover. **Refused.**
 * - `happier.vendorPlugin` — opaque is the marketplace ref; the token is the plugin
 *   name. **Refused.**
 * - `happier.session` — opaque is the session id; the token is a title slug plus a
 *   short id tail, so the reference projection has nothing to resolve. **Refused.**
 * - `happier.composerReference` — opaque is a provider-defined candidate id and the
 *   contributing plugin identity rides alongside it; the token is the candidate label.
 *   **Refused.**
 * - any other `kind` — `kind` is deliberately open, so a later or plugin-contributed
 *   kind is unknown here. **Refused**: fail closed is the safe default of a narrowing.
 *
 * `reference.insert` lets a caller supply `token` itself, so a file-kind reference is
 * not self-describing by construction — the token must actually contain the path.
 * Containment, not the composer's token grammar: recognising a token boundary here
 * would put a second copy of that grammar in the protocol, and the only reference this
 * admits beyond an exact composer token is one that names its own path anyway.
 */
export function mentionRefV1SurvivesRenderedTokenAlone(
  mention: Readonly<Pick<MentionRefV1, 'kind' | 'ref' | 'token'>>,
): boolean {
  if (mention.kind !== MENTION_KIND_V1.file) return false;
  const path = readMentionRefOpaqueForKindV1(MENTION_KIND_V1.file, mention.ref);
  return path !== null && mention.token.includes(path);
}

/**
 * Element-wise sanitization (INV-4). A failing element is dropped **individually**; its
 * siblings survive.
 *
 * Order is first occurrence, and a repeat of an already-accepted `{kind, ref}` is dropped
 * (D-26). Without a range, a second entry for the same reference is byte-identical to the
 * first: it carries nothing, and keeping it would spend the per-message budget on nothing.
 * This makes `mentions[]` the SET of references a message carries, which is what every
 * consumer already reduced it to on its own.
 */
export function sanitizeMentionRefsV1(value: unknown): MentionRefV1[] {
  if (!Array.isArray(value)) return [];

  const sanitized: MentionRefV1[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (sanitized.length >= MENTION_BOUNDS.maxPerMessage) break;
    const result = MentionRefV1Schema.safeParse(entry);
    if (!result.success) continue;
    const identity = `${result.data.kind} ${result.data.ref}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    sanitized.push(result.data);
  }
  return sanitized;
}

/**
 * The composed admission step: compares references against the submitted message text.
 * A reference whose token no longer occurs in that text is rejected; its siblings are
 * admitted (INV-4).
 *
 * This is what keeps a reference honest without making it fragile. It still enforces the one
 * rule a user can see — delete the `@…` text and the reference goes with it — while surviving
 * every transform the send path applies between composing the text and submitting it.
 *
 * Containment, not a delimited match: a user who deletes the picked token and then writes
 * text that happens to contain it keeps the reference. Recognising a token boundary here
 * would put a second copy of the composer's token grammar in the protocol, and the cost of
 * being wrong is one extra reference the agent is told to use only if the request calls for it.
 */
export function admitMentionRefsV1ForText(
  text: string,
  mentions: readonly MentionRefV1[],
): MentionRefV1[] {
  return mentions.filter((mention) => text.includes(mention.token));
}
