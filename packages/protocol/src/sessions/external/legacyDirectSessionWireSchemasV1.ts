import { decodeBase64 } from '../../crypto/base64.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { ExternalSessionsRpcErrorCodeSchema } from './rpcErrorCodes.js';

export const CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND = 'codexForwardStreamVector' as const;
export const CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND = 'codexBackwardStreamVector' as const;

/** Identifies persisted Codex cursors that released daemons would silently misread. */
export function isReleasedDaemonIncompatibleCodexTranscriptCursor(cursor: string): boolean {
  try {
    const decoded: unknown = JSON.parse(new TextDecoder().decode(decodeBase64(cursor, 'base64url')));
    if (!decoded || typeof decoded !== 'object' || !('v' in decoded) || !('kind' in decoded)) return false;
    const { v, kind } = decoded;
    if (v === 3) return kind === CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND;
    return (v === 4 || v === 5 || v === 6 || v === 7)
      && (kind === CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND || kind === CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND);
  } catch {
    return false;
  }
}

export const ExternalSessionTakeoverRequestSchema = lazyZodSchema(() => z.looseObject({
    machineId: z.string().check(z.minLength(1)),
    sessionId: z.string().check(z.minLength(1)),
    forceStop: z.optional(z.boolean()),
  }));
export type ExternalSessionTakeoverRequest = z.infer<typeof ExternalSessionTakeoverRequestSchema>;

export const ExternalSessionTakeoverResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({ ok: z.literal(true) }),
  z.looseObject({
      ok: z.literal(false),
      errorCode: ExternalSessionsRpcErrorCodeSchema,
      error: z.string().check(z.minLength(1)),
    }),
]));
export type ExternalSessionTakeoverResponse = z.infer<typeof ExternalSessionTakeoverResponseSchema>;

export const ExternalSessionTakeoverPersistRequestSchema = lazyZodSchema(() => z.looseObject({
    machineId: z.string().check(z.minLength(1)),
    sessionId: z.string().check(z.minLength(1)),
    forceStop: z.optional(z.boolean()),
  }));
export type ExternalSessionTakeoverPersistRequest = z.infer<typeof ExternalSessionTakeoverPersistRequestSchema>;

export const ExternalSessionTakeoverPersistResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({ ok: z.literal(true), converted: z.optional(z.boolean()) }),
  z.looseObject({
      ok: z.literal(false),
      errorCode: ExternalSessionsRpcErrorCodeSchema,
      error: z.string().check(z.minLength(1)),
    }),
]));
export type ExternalSessionTakeoverPersistResponse = z.infer<typeof ExternalSessionTakeoverPersistResponseSchema>;
