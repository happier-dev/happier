/**
 * The one route grammar for the Design Studio page (`design-studio`, hosted): the native Home and Project tab produce
 * these locations through `openSurface`, and the hosted page reads them back. Every Studio location is a page-local
 * sub-path, so Back, Forward and a restored page land on the same view.
 */
import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { DiscussionMessageRefV1Schema, type WorkspaceAddressV1 } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1, ArtifactRevisionV1Schema, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

import { DesignRepoRefSchema, type DesignRepoRef } from '../actions/designRepoContracts.js';
import { DesignEvidenceV1Schema, type DesignEvidenceV1 } from '../sources/designEvidenceV1.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignPanelVisitorTestSchema } from '../workflows/designPanelVisitorTest.js';
import { DESIGN_STUDIO_ID } from './designPage.js';
import type { DesignOwnerSelection, DesignTeamOwner } from './designArtifactWrites.js';

export type DesignProjectSystemFlow =
  | 'create'
  | 'create-repo'
  | 'registry'
  | 'registry-add';

export type DesignHomeSystemFlow = Extract<DesignProjectSystemFlow, 'create' | 'registry'>;

export type PublishedDesignSystemScope = Readonly<{
  projectSourceId: string;
  revision: Pick<ArtifactRevisionV1, 'bodyVersion'>;
}>;

type DesignStudioBuiltLocation = DesignStudioBuilt & Readonly<{ serverId: string }>;

export type DesignStudioRoute =
  | Readonly<{ kind: 'work'; artifactId: string; built?: DesignStudioBuiltLocation }>
  | Readonly<{ kind: 'repo-work'; ref: DesignRepoRef }>
  | Readonly<{ kind: 'system'; artifactId: string; scope?: PublishedDesignSystemScope; comment?: DesignStudioProposal }>
  | Readonly<{ kind: 'import' }>
  | Readonly<{ kind: 'systems'; flow: DesignHomeSystemFlow }>
  | Readonly<{ kind: 'project'; flow: DesignProjectSystemFlow }>;

const PROJECT_FLOWS: readonly DesignProjectSystemFlow[] = [
  'create',
  'create-repo',
  'registry',
  'registry-add',
];

export function openDesignStudio(
  hostApi: Pick<PluginUiHostApi, 'openSurface'>,
  subPath: string,
  launch?: DesignStudioLaunch,
  signal?: AbortSignal,
) {
  return hostApi.openSurface(DESIGN_STUDIO_ID, launch as JsonValue | undefined, { subPath, ...(signal ? { signal } : {}) });
}

export function designStudioWorkPath(artifactId: string, built?: DesignStudioBuiltLocation): string {
  const path = `work/${encodeURIComponent(artifactId)}`;
  if (!built) return path;
  const view = built.viewId === undefined ? '' : `/${encodeURIComponent(built.viewId)}`;
  return `${path}/built/${built.number}/${encodeURIComponent(built.serverId)}${view}`;
}
export const designStudioRepoWorkPath = ({ workspaceId, machineId, path }: DesignRepoRef) =>
  // The file path stays plain segments: the host decodes a location, so an escaped slash would not survive a reload.
  `repo-work/${encodeURIComponent(workspaceId)}/${encodeURIComponent(machineId)}/${path}`;
export function designStudioSystemPath(artifactId: string, scope?: PublishedDesignSystemScope) {
  const path = `system/${encodeURIComponent(artifactId)}`;
  return scope ? `${path}/${encodeURIComponent(scope.projectSourceId)}/${scope.revision.bodyVersion}` : path;
}
export function designStudioSystemCommentPath(artifactId: string, comment: DesignStudioProposal) {
  return [designStudioSystemPath(artifactId), 'comment', ...[
    comment.discussion.serverId, comment.discussion.discussionId, comment.messageId,
  ].map(encodeURIComponent)].join('/');
}
export function resolveDesignStudioArtifactPath(kind: unknown, artifactId: string, built?: DesignStudioBuiltLocation): string | null {
  if (kind === DESIGN_WORK_ARTIFACT_KIND_V1) return designStudioWorkPath(artifactId, built);
  if (kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) return designStudioSystemPath(artifactId);
  return null;
}
export const DESIGN_STUDIO_IMPORT_PATH = 'import';
export const designStudioProjectPath = (flow: DesignProjectSystemFlow) =>
  `project/${flow}`;
export const designStudioSystemsPath = (flow: DesignHomeSystemFlow) =>
  `systems/${flow}`;

export function readDesignStudioRoute(
  subPath: string | undefined,
): DesignStudioRoute | null {
  const [head, value, ...rest] = (subPath ?? '').split('/');
  if (head === 'repo-work' && value && rest.length >= 2) {
    try {
      return readDesignStudioWorkspaceFile({
        workspaceId: decodeURIComponent(value),
        machineId: decodeURIComponent(rest[0]!),
        path: rest.slice(1).join('/'),
      });
    } catch {
      return null;
    }
  }
  if (head === 'system' && value) {
    try {
      const artifactId = decodeURIComponent(value);
      if (!rest.length) return { kind: 'system', artifactId };
      if (rest[0] === 'comment' && rest.length === 4) {
        const [serverId, discussionId, messageId] = rest.slice(1).map(decodeURIComponent);
        const comment = DiscussionMessageRefV1Schema.safeParse({ kind: 'discussion', discussion: { serverId, discussionId }, messageId });
        return comment.success ? { kind: 'system', artifactId, comment: comment.data } : null;
      }
      const [encodedSourceId, encodedBodyVersion] = rest;
      if (rest.length !== 2 || !encodedSourceId || !encodedBodyVersion || !/^\d+$/u.test(encodedBodyVersion)) return null;
      const bodyVersion = ArtifactRevisionV1Schema.shape.bodyVersion.safeParse(Number(encodedBodyVersion));
      if (!bodyVersion.success) return null;
      return {
        kind: 'system', artifactId,
        scope: { projectSourceId: decodeURIComponent(encodedSourceId), revision: { bodyVersion: bodyVersion.data } },
      };
    } catch {
      return null;
    }
  }
  if (head === 'work' && value) {
    try {
      const artifactId = decodeURIComponent(value);
      if (!rest.length) return { kind: 'work', artifactId };
      const [kind, number, home, view] = rest;
      if (kind !== 'built' || !number || !/^[1-9]\d*$/u.test(number) || !home || rest.length > 4 || view === '') return null;
      const built = DesignStudioBuiltSchema.safeParse({
        number: Number(number), ...(view === undefined ? {} : { viewId: decodeURIComponent(view) }),
      });
      return built.success ? { kind: 'work', artifactId, built: { ...built.data, serverId: decodeURIComponent(home) } } : null;
    } catch {
      return null;
    }
  }
  if (rest.length) return null;
  if (head === DESIGN_STUDIO_IMPORT_PATH && value === undefined)
    return { kind: 'import' };
  if (head === 'systems' && (value === 'create' || value === 'registry'))
    return { kind: 'systems', flow: value };
  const flow = PROJECT_FLOWS.find((candidate) => candidate === value);
  return head === 'project' && flow ? { kind: 'project', flow } : null;
}

export function readDesignStudioWorkspaceFile(workspaceFile: unknown): Extract<DesignStudioRoute, { kind: 'repo-work' }> | null {
  if (!workspaceFile || typeof workspaceFile !== 'object') return null;
  const parsed = DesignRepoRefSchema.safeParse({ ...workspaceFile, kind: 'repo' });
  return parsed.success ? { kind: 'repo-work', ref: parsed.data } : null;
}

/**
 * The Project a Studio location was opened for. The Project tab passes what its own surface target says, so the
 * Studio reads a Project-linked Work through its Project Source and saves a design system to that Project. The
 * server still authorizes each read and write; these are the tab's facts, not grants.
 */
export const DesignStudioProjectSchema = z.object({
  projectKey: z.string().min(1),
  name: z.string().min(1),
  sourceId: z.string().min(1).optional(),
  /** A Team owns the Source, so what is saved to the Project is for its members too. */
  team: z.literal(true).optional(),
  checkout: z
    .object({
      serverId: z.string().min(1),
      workspaceId: z.string().min(1),
      machineId: z.string().min(1),
      rootPath: z.string().min(1),
      machineName: z.optional(z.string().min(1)),
    })
    .optional(),
});
export type DesignStudioProject = z.infer<typeof DesignStudioProjectSchema>;

export function designStudioProjectCheckoutAddress(
  { projectKey, checkout }: Pick<DesignStudioProject, 'projectKey' | 'checkout'>,
): { projectKey: string; workspace: WorkspaceAddressV1 } | undefined {
  if (!checkout) return undefined;
  const { serverId, workspaceId, machineId, rootPath } = checkout;
  return { projectKey, workspace: { serverId, workspaceId, machineId, rootPath } };
}

/** The draft and destination from Social’s Design visual. The destination suggests the first frame size. */
const DesignSocialDraftSchema = z.object({
  text: z.string().min(1).optional(),
  draftId: z.string().min(1).optional(),
  network: z.string().min(1).optional(),
});
export type DesignSocialDraft = z.infer<typeof DesignSocialDraftSchema>;

/** The saved proposal a chat row opens for review. */
export type DesignStudioProposal = z.infer<typeof DiscussionMessageRefV1Schema>;

/** What Home, the Project tab, Social and a chat's proposal row open the Studio with; each fact is read on its own, so one bad one drops only itself. */
export type DesignStudioStarter = 'figma' | 'assets';
const DesignStudioVisitorImprovementSchema = z.strictObject({
  sessionId: designId,
  revision: ArtifactRevisionV1Schema,
  frameId: designId,
  visitorTest: DesignPanelVisitorTestSchema,
});
export type DesignStudioVisitorImprovement = z.infer<typeof DesignStudioVisitorImprovementSchema>;

export type DesignStudioLaunch = Readonly<{
  visitorImprovement?: DesignStudioVisitorImprovement;
  project?: DesignStudioProject;
  owner?: DesignTeamOwner;
  ownerLabel?: string;
  socialDraft?: DesignSocialDraft;
  repoEvidence?: DesignEvidenceV1;
  starter?: DesignStudioStarter;
  systemTab?: 'components';
  proposal?: DesignStudioProposal;
  /** One saved build of the opened design, at one size. */
  built?: DesignStudioBuilt;
}>;

function launchField(launchInput: unknown, key: keyof DesignStudioLaunch): unknown {
  return typeof launchInput === 'object' && launchInput !== null
    ? (launchInput as Record<string, unknown>)[key]
    : undefined;
}

export function readDesignStudioVisitorImprovement(launchInput: unknown): DesignStudioVisitorImprovement | undefined {
  return DesignStudioVisitorImprovementSchema.safeParse(launchField(launchInput, 'visitorImprovement')).data;
}

export function readDesignStudioOwner(launchInput: unknown): DesignOwnerSelection | undefined {
  const owner = ArtifactActionInputSchemasV1['artifact.create'].def.options[0].shape.owner
    .safeParse(launchField(launchInput, 'owner')).data;
  const label = launchField(launchInput, 'ownerLabel');
  return owner?.kind === 'team' && typeof label === 'string' && label.trim() ? { owner, label } : undefined;
}

export function readDesignStudioProject(
  launchInput: unknown,
): DesignStudioProject | undefined {
  const parsed = DesignStudioProjectSchema.safeParse(launchField(launchInput, 'project'));
  return parsed.success ? parsed.data : undefined;
}

export function readDesignStudioProposal(
  launchInput: unknown,
): DesignStudioProposal | undefined {
  return DiscussionMessageRefV1Schema.safeParse(launchField(launchInput, 'proposal')).data;
}

const DesignStudioBuiltSchema = z.object({ number: z.number().int().positive(), viewId: z.string().optional() });
export type DesignStudioBuilt = z.infer<typeof DesignStudioBuiltSchema>;
export function readDesignStudioBuilt(launchInput: unknown): DesignStudioBuilt | undefined {
  return DesignStudioBuiltSchema.safeParse(launchField(launchInput, 'built')).data;
}

export function readDesignSocialDraft(
  launchInput: unknown,
): DesignSocialDraft | undefined {
  const parsed = DesignSocialDraftSchema.safeParse(launchField(launchInput, 'socialDraft'));
  return parsed.success ? parsed.data : undefined;
}

export function readDesignRepoEvidence(
  launchInput: unknown,
): DesignEvidenceV1 | undefined {
  const parsed = DesignEvidenceV1Schema.safeParse(launchField(launchInput, 'repoEvidence'));
  return parsed.success && parsed.data.source === 'repo' ? parsed.data : undefined;
}

export function readDesignStudioSystemTab(launchInput: unknown): DesignStudioLaunch['systemTab'] {
  return launchField(launchInput, 'systemTab') === 'components' ? 'components' : undefined;
}

export function readDesignStudioStarter(
  launchInput: unknown,
): DesignStudioStarter | undefined {
  const raw = launchField(launchInput, 'starter');
  return raw === 'figma' || raw === 'assets' ? raw : undefined;
}
