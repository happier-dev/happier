import { TodoClaimAttemptBindingV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

type TodoClaimAttemptBindingV1 = ReturnType<typeof TodoClaimAttemptBindingV1ProtocolSchema.parse>;

/**
 * A Happier Task's exact-read `detailData` (written by `taskGetResult` in `source.ts`): its canonical state, the
 * Run that last worked on it, and its live claim. The detail reads it back through this one reader; anything else is
 * no fact.
 */
export type InternalTaskDetailLinkV1 = Readonly<{ url: string; title?: string }>;
export type InternalTaskDetailAccessV1 = 'owner' | 'view' | 'edit' | 'admin';

export type InternalTaskDetailDataV1 = Readonly<{
  state?: string;
  notes?: string;
  access?: InternalTaskDetailAccessV1;
  links?: readonly InternalTaskDetailLinkV1[];
  runLink?: Readonly<{ sessionId: string; runId: string }>;
  /** The attempt still holding the Task; its release is read from that Session's own facts. */
  claim?: Readonly<{ attemptBinding: TodoClaimAttemptBindingV1; claimedAt?: number }>;
}>;

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function readAccess(value: unknown): InternalTaskDetailAccessV1 | undefined {
  return value === 'owner' || value === 'view' || value === 'edit' || value === 'admin' ? value : undefined;
}

function readLinks(value: unknown): readonly InternalTaskDetailLinkV1[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const links: InternalTaskDetailLinkV1[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (!nonEmptyString(record.url)) continue;
    links.push({ url: record.url, ...(nonEmptyString(record.title) ? { title: record.title } : {}) });
  }
  return links;
}

export function readInternalTaskDetailDataV1(
  value: unknown,
): InternalTaskDetailDataV1 | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const record = value as Record<string, unknown>;
  const access = readAccess(record.access);
  const links = readLinks(record.links);
  const link = record.runLink;
  const runLink =
    link !== null &&
    typeof link === 'object' &&
    !Array.isArray(link) &&
    nonEmptyString((link as Record<string, unknown>).sessionId) &&
    nonEmptyString((link as Record<string, unknown>).runId)
      ? {
          sessionId: (link as { sessionId: string }).sessionId,
          runId: (link as { runId: string }).runId,
        }
      : undefined;
  const claim = record.claim !== null && typeof record.claim === 'object' && !Array.isArray(record.claim)
    ? (record.claim as Record<string, unknown>) : undefined;
  const attemptBinding = claim === undefined ? undefined : TodoClaimAttemptBindingV1ProtocolSchema.safeParse(claim.attemptBinding);
  return {
    ...(nonEmptyString(record.state) ? { state: record.state } : {}),
    ...(typeof record.notes === 'string' ? { notes: record.notes } : {}),
    ...(access === undefined ? {} : { access }),
    ...(links === undefined ? {} : { links }),
    ...(runLink === undefined ? {} : { runLink }),
    ...(attemptBinding?.success !== true ? {} : { claim: { attemptBinding: attemptBinding.data,
      ...(typeof claim?.claimedAt === 'number' ? { claimedAt: claim.claimedAt } : {}) } }),
  };
}
