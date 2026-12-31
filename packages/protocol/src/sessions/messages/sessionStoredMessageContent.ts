import { exactAnswerPart } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionMessageRoleSchema } from './sessionMessageRole.js';

export const SessionStoredMessageContentEnvelopeSchema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.object({
    t: z.literal('encrypted'),
    c: z.string().check(z.minLength(1)),
  }),
  z.object({
    t: z.literal('plain'),
    v: z.unknown(),
  }),
]));

export const StrictSessionStoredMessageContentEnvelopeSchema = exactAnswerPart(lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('encrypted'),
    c: z.string().check(z.minLength(1)),
  }),
  z.strictObject({
    t: z.literal('plain'),
    v: z.unknown().check(z.refine((value) => value !== undefined, { message: 'Plain envelope value is required' })),
  }),
])));

export const SessionStoredMessageContentSchema = lazyZodSchema(() => z.codec(
  z.unknown(),
  SessionStoredMessageContentEnvelopeSchema,
  {
    decode: (value) => {
      // Backwards compatibility: older clients/servers stored message content as a bare ciphertext string.
      if (typeof value === 'string') {
        const ciphertext = value.trim();
        return (ciphertext ? { t: 'encrypted', c: ciphertext } : value) as z.output<typeof SessionStoredMessageContentEnvelopeSchema>;
      }
      // Backwards compatibility: some call sites used `{ ciphertext: string }`.
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.ciphertext === 'string') {
          const ciphertext = record.ciphertext.trim();
          return (ciphertext ? { t: 'encrypted', c: ciphertext } : value) as z.output<typeof SessionStoredMessageContentEnvelopeSchema>;
        }
      }
      return value as z.output<typeof SessionStoredMessageContentEnvelopeSchema>;
    },
    encode: (value) => value,
  },
));

export const SessionStoredTranscriptRowV1Schema = lazyZodSchema(() => z.object({
  id: z.string().check(z.minLength(1)),
  seq: z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER)),
  localId: z.nullish(z.string()),
  sidechainId: z.optional(z.nullable(z.string())),
  messageRole: z.nullish(SessionMessageRoleSchema),
  content: SessionStoredMessageContentSchema,
  createdAt: z.number(),
  updatedAt: z.optional(z.number()),
}));
export type SessionStoredTranscriptRowV1 = z.infer<typeof SessionStoredTranscriptRowV1Schema>;

export const SessionTranscriptPageCursorV1Schema = lazyZodSchema(() => z.object({
  hasMore: z.optional(z.boolean()),
  nextBeforeSeq: z.optional(z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER)))),
}));

/** The standard loaded transcript window shared by Session roster readers. */
export const SESSION_MESSAGES_PAGE_SIZE = 150;

const INVALID_KEY = Symbol("invalid-json-key");

/** PostgreSQL JSONB cannot represent NUL. Normalize before persistence AND idempotency checks. */
export function normalizeSessionStoredMessageContentForStorage(
    content: SessionStoredMessageContentEnvelope,
): SessionStoredMessageContentEnvelope | null {
    // Ciphertext is opaque base64. Never repair encrypted data.
    if (content.t === "encrypted") return content.c.includes("\u0000") ? null : content;
    let changed = false;
    function normalize(value: unknown): unknown {
        if (typeof value === "string") {
            const normalized = value.replaceAll("\u0000", "");
            if (normalized !== value) changed = true;
            return normalized;
        }
        if (Array.isArray(value)) {
            const normalized = value.map(normalize);
            return normalized.includes(INVALID_KEY) ? INVALID_KEY : normalized;
        }
        if (value && typeof value === "object") {
            const entries: [string, unknown][] = [];
            for (const [key, child] of Object.entries(value)) {
                // Rewriting keys can collapse distinct fields and silently lose data.
                if (key.includes("\u0000")) return INVALID_KEY;
                const normalized = normalize(child);
                if (normalized === INVALID_KEY) return INVALID_KEY;
                entries.push([key, normalized]);
            }
            return Object.fromEntries(entries);
        }
        return value;
    }
    const value = normalize(content.v);
    if (value === INVALID_KEY) return null;
    if (!changed) return content;
    return { t: "plain", v: value };
}

export const SessionMessageToolOutputAvailabilitySchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available') }),
  z.strictObject({ status: z.literal('expired'), days: z.number().check(z.int(), z.minimum(1)) }),
]));

export type SessionMessageToolOutputAvailability = z.infer<typeof SessionMessageToolOutputAvailabilitySchema>;

export type SessionStoredMessageContent = z.infer<typeof SessionStoredMessageContentSchema>;
export type SessionStoredMessageContentEnvelope = z.infer<
  typeof SessionStoredMessageContentEnvelopeSchema
>;
export type StrictSessionStoredMessageContentEnvelope = z.infer<
  typeof StrictSessionStoredMessageContentEnvelopeSchema
>;
