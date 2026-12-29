import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

const id = z.string().check(z.minLength(1));

/**
 * Says that this entry was kept when an agent gave its work back. It lives in the
 * Artifact's private header, so it is sealed and opened with the entry itself.
 */
export const ArtifactReturnedV1Schema = lazyZodSchema(() => z.object({
  v: z.literal(1),
  at: z.int().check(z.nonnegative()),
  /** Who gave it back; `sessionId` is the Session a Run or Workflow worked for. */
  by: z.object({
    kind: z.enum(['session', 'execution_run', 'workflow_run']),
    id,
    sessionId: z.optional(id),
  }),
  /** The lead's Session, when there was one at the return. */
  forSessionId: z.optional(id),
}));
export type ArtifactReturnedV1 = z.infer<typeof ArtifactReturnedV1Schema>;

/** The version that was returned: every return creates its own entry, so it is always that entry's first one. */
export const ARTIFACT_RETURNED_BODY_VERSION_V1 = 1;

/** What the host that commits a report hands the publisher beside the file. Never part of an Action's input. */
export type ArtifactReturnPublicationV1 = Readonly<{
  returned: ArtifactReturnedV1;
  /** The admitted report. A retry or replay carries the same one and finds the same entry. */
  eventId: string;
  projectKey?: string;
}>;

/** Null for every entry that wasn't returned, or that this version can't read. */
export function readArtifactReturnedV1(header: Readonly<Record<string, unknown>>): ArtifactReturnedV1 | null {
  if (header.returned === undefined) return null;
  const returned = ArtifactReturnedV1Schema.safeParse(header.returned);
  return returned.success ? returned.data : null;
}
