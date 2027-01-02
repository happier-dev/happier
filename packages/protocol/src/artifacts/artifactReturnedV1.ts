import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

const id = z.string().check(z.minLength(1));

/** One check its maker ran on a result, in the maker's own words. It never means that somebody else looked at it. */
export const ReturnedCheckV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1)),
  outcome: z.enum(['passed', 'failed', 'skipped']),
}));
export type ReturnedCheckV1 = z.infer<typeof ReturnedCheckV1Schema>;

/**
 * Identifies who kept the entry and when. It lives in the readers' version details.
 */
export const ArtifactReturnedV1Schema = lazyZodSchema(() => z.object({
  v: z.literal(1),
  at: z.int().check(z.nonnegative()),
  /** A Run or Workflow can name its Session. An Account names the source Session. */
  by: z.discriminatedUnion('kind', [
    z.object({ kind: z.enum(['session', 'execution_run', 'workflow_run']), id, sessionId: z.optional(id) }),
    z.object({ kind: z.literal('account'), id, sessionId: id }),
  ]),
  /** The lead's Session, when there was one at the return. */
  forSessionId: z.optional(id),
  /** The version that came back, when a report named an entry that already existed. Read it with `readReturnedBodyVersionV1`. */
  bodyVersion: z.optional(z.int().check(z.positive())),
  source: z.optional(z.object({ itemId: id, revision: id })),
}));
export type ArtifactReturnedV1 = z.infer<typeof ArtifactReturnedV1Schema>;

/** A returned file creates its own entry, so what came back is that entry's first version. */
export const ARTIFACT_RETURNED_BODY_VERSION_V1 = 1;

/** The version that came back. Lists open it, whatever was saved since. */
export function readReturnedBodyVersionV1(returned: Pick<ArtifactReturnedV1, 'bodyVersion'>): number {
  return returned.bodyVersion ?? ARTIFACT_RETURNED_BODY_VERSION_V1;
}

export function readReturnedSessionIdV1(returned: Pick<ArtifactReturnedV1, 'by'>): string | undefined {
  return returned.by.kind === 'session' ? returned.by.id : returned.by.sessionId;
}

/** Select returned work from the version details opened by the requester. */
export function matchesReturnedResultSelectionV1(returned: ArtifactReturnedV1, selection: Readonly<{
  sessionIds?: ReadonlySet<string>;
  since?: number;
  includeAccount?: true;
}>): boolean {
  if (returned.by.kind === 'account' && !selection.includeAccount) return false;
  if (selection.since !== undefined && returned.at < selection.since) return false;
  const sessionIds = selection.sessionIds;
  if (sessionIds === undefined) return true;
  const makingSessionId = readReturnedSessionIdV1(returned);
  return (returned.forSessionId !== undefined && sessionIds.has(returned.forSessionId))
    || (makingSessionId !== undefined && sessionIds.has(makingSessionId));
}

/** What the host that commits a report hands the publisher beside the file. Never part of an Action's input. */
export type ArtifactReturnPublicationV1 = Readonly<{
  returned: ArtifactReturnedV1;
  /** The admitted report. A retry or replay carries the same one and finds the same entry. */
  eventId: string;
  /** Where the output stands in that report. The entry's id comes from it, never from the file's name. */
  outputIndex: number;
  /** Masked workspace-relative path for stored metadata. The file lookup uses the admitted raw path. */
  fileSourcePath?: string;
  projectKey?: string;
}>;

/** Null for every entry that wasn't returned, or that this version can't read. */
export function readArtifactReturnedV1(details?: Readonly<{ returned?: unknown }> | null): ArtifactReturnedV1 | null {
  if (details?.returned === undefined) return null;
  const returned = ArtifactReturnedV1Schema.safeParse(details.returned);
  return returned.success ? returned.data : null;
}
