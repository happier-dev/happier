import { formatExpressionFallbackV1 } from '../../expressions/expressionRefV1.js';
import { MessageReactionEqualityTokenV1Schema, type MessageReactionV1 } from '../../expressions/reactionsV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1 } from '../../runtime/input/composerAttachmentV1.js';
import { z } from '../../zodRuntimePolicy.js';
import type { SessionInputAdmissionReceiptV1 } from './sessionInputAdmission.js';
import { SessionTranscriptSourceTimestampMsSchema } from './transcriptSourceTimestampV1.js';

export const SESSION_REACTION_WAKE_META_KEY_V1 = 'sessionReactionV1' as const;
export const SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1 = 'reaction:';

export function isSessionReactionWakeLocalIdV1(localId: string): boolean {
  return localId.startsWith(SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1);
}

const matchesCompactExcerpt = (text: string) => text.length > 0
  && Array.from(text).length <= MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1
  && !/[\r\n\u2028\u2029]/u.test(text);

export const SessionReactionTargetPositionV1Schema = lazyZodSchema(() => z.strictObject({
  createdAt: z.optional(SessionTranscriptSourceTimestampMsSchema),
  seq: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER))),
}));
export type SessionReactionTargetPositionV1 = z.infer<typeof SessionReactionTargetPositionV1Schema>;

const reactionTargetSchema = lazyZodSchema(() => z.extend(SessionReactionTargetPositionV1Schema, {
  messageId: z.string().check(z.minLength(1)),
  equalityToken: MessageReactionEqualityTokenV1Schema,
}));

/** Protected presentation data of the wake itself, never actor or execution authority. */
export const SessionReactionWakeMetaV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  emoji: z.string().check(z.minLength(1)),
  changedFrom: z.optional(z.string().check(z.minLength(1))),
  quote: z.optional(z.string().check(z.refine(matchesCompactExcerpt))),
  target: z.optional(reactionTargetSchema),
}));
export type SessionReactionWakeMetaV1 = z.infer<typeof SessionReactionWakeMetaV1Schema>;

export function readSessionReactionWakeMetaV1(meta: unknown): SessionReactionWakeMetaV1 | null {
  if (!meta || typeof meta !== 'object' || !(SESSION_REACTION_WAKE_META_KEY_V1 in meta)) return null;
  const parsed = SessionReactionWakeMetaV1Schema.safeParse(meta[SESSION_REACTION_WAKE_META_KEY_V1]);
  return parsed.success ? parsed.data : null;
}

export function isSessionReactionWakeAdmissionV1(
  receipt: unknown,
): receipt is Readonly<{ issuer: 'authenticatedAccount'; eventKind: 'reaction' }> {
  return typeof receipt === 'object' && receipt !== null
    && 'issuer' in receipt && receipt.issuer === 'authenticatedAccount'
    && 'eventKind' in receipt && receipt.eventKind === 'reaction';
}

export function readAdmittedSessionReactionWakeV1(
  meta: unknown,
  receipt: SessionInputAdmissionReceiptV1 | undefined,
): Readonly<{ actorAccountId: string; reaction: SessionReactionWakeMetaV1 }> | null {
  if (!isSessionReactionWakeAdmissionV1(receipt)) return null;
  const reaction = readSessionReactionWakeMetaV1(meta);
  return reaction ? { reaction, actorAccountId: receipt.actorAccountId } : null;
}

export function formatMessageReactionV1(reaction: MessageReactionV1): string {
  return reaction.kind === 'unicode' ? reaction.emoji : formatExpressionFallbackV1(reaction);
}

function escapeReactionPromptData(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
    .replaceAll('\r', '&#13;').replaceAll('\n', '&#10;')
    .replaceAll('\u2028', '&#8232;').replaceAll('\u2029', '&#8233;');
}

export function renderSessionReactionWakeV1(
  reaction: SessionReactionWakeMetaV1,
  input?: Readonly<{ actorAccountId: string }>,
): string {
  const emoji = `emoji="${escapeReactionPromptData(reaction.emoji)}"`;
  const replacement = reaction.changedFrom ? ` changed_from="${escapeReactionPromptData(reaction.changedFrom)}"` : '';
  const actor = input ? ` actor_account_id="${escapeReactionPromptData(input.actorAccountId)}"` : '';
  return [
    `<happier_reaction ${emoji}${replacement}${actor}>`,
    ...(reaction.quote ? [`> ${escapeReactionPromptData(reaction.quote)}`] : []),
    '</happier_reaction>',
  ].join('\n');
}

export function buildSessionReactionWakeMessageV1(input: Omit<SessionReactionWakeMetaV1, 'v'>) {
  // Keep the existing one-line transcript quote presentation and its composer
  // label budget. Truncating by code point preserves supplementary Unicode.
  const quote = Array.from((input.quote ?? '').replace(/\s+/gu, ' ').trim())
    .slice(0, MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1).join('').trimEnd();
  const reaction = SessionReactionWakeMetaV1Schema.parse({
    v: 1,
    emoji: input.emoji,
    ...(input.changedFrom === undefined ? {} : { changedFrom: input.changedFrom }),
    ...(quote ? { quote } : {}),
    ...(input.target ? { target: input.target } : {}),
  });
  return {
    role: 'user' as const,
    content: { type: 'text' as const, text: renderSessionReactionWakeV1(reaction) },
    meta: { displayText: reaction.emoji, [SESSION_REACTION_WAKE_META_KEY_V1]: reaction },
  };
}
