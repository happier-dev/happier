import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ArtifactOwnerV1Schema, type ArtifactOwnerV1 } from './artifactOwnerV1.js';

/**
 * The Project whose people may read this content, written in the content's own header. `owner` is left out when the
 * content belongs to the Project's owner anyway; a Team's Project names the Team, a member's deployment names the owner
 * that the Environment it opened named, and what a manager adds to somebody else's Project names that person.
 */
export const ArtifactProjectSourceV1Schema = lazyZodSchema(() => z.object({
  id: z.string().check(z.minLength(1)), owner: z.optional(ArtifactOwnerV1Schema),
}));
export type ArtifactProjectSourceV1 = z.infer<typeof ArtifactProjectSourceV1Schema>;

export function readArtifactProjectSourceV1(header: unknown): ArtifactProjectSourceV1 | null {
  if (!header || typeof header !== 'object') return null;
  return ArtifactProjectSourceV1Schema.safeParse(Reflect.get(header, 'projectSource')).data ?? null;
}

/** A save leaves the content where it belongs: it says nothing about the Project, the Environment or the deployment target,
 * or it names whose Project it is now. Content never moves into another Project. */
export function keepArtifactProjectSourceV1<H extends Readonly<Record<string, unknown>>>(previous: Readonly<Record<string, unknown>>, next: H): H {
  const { projectSource, environmentId, targetLinkArtifactId, secretMark, telemetryCollectorPin } = previous;
  const project = readArtifactProjectSourceV1(previous);
  const leaves = project && readArtifactProjectSourceV1(next)?.id !== project.id;
  return { ...(projectSource === undefined ? {} : { projectSource }), ...(environmentId === undefined ? {} : { environmentId }), ...(targetLinkArtifactId === undefined ? {} : { targetLinkArtifactId }),
    ...(secretMark === undefined ? {} : { secretMark }), ...(telemetryCollectorPin === undefined ? {} : { telemetryCollectorPin }), ...next,
    ...(leaves ? { projectSource } : {}) };
}

/** The entry for a Project's audience in its owner's record of shared Artifacts. The Home picks a Project's id, so the entry has a name no Artifact has. */
export const projectSourceShareIdV1 = (projectSourceId: string) => `project-source:${projectSourceId}`;
/** The entry for whose Project it is: the person's own Account, or the Team they gave it to. A later choice of the audience leaves it as it is. */
export const projectSourceOwnerShareIdV1 = (projectSourceId: string) => `project-source-owner:${projectSourceId}`;

/** Whether the record asks about a Project here and not about an item. */
export const isProjectShareIdV1 = (id: string) => [projectSourceShareIdV1(''), projectSourceOwnerShareIdV1('')].some(prefix => id.startsWith(prefix));

/** The header for content of a Project. A person is written as its owner only over content that a manager, the author, adds to it. */
export const nameArtifactProjectSourceV1 = <H extends Readonly<Record<string, unknown>>>(header: H, projectSourceId: string, owner: ArtifactOwnerV1, authorAccountId?: string) =>
  ({ ...header, projectSource: { id: projectSourceId,
    ...(owner.kind === 'team' || (authorAccountId && owner.accountId !== authorAccountId) ? { owner } : {}) } satisfies ArtifactProjectSourceV1 });
