import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

export { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';

/** The hosted Studio page: the canvas (`work/<id>`), the Soul preview (`system/<id>`) and the flows that end in one. */
export const DESIGN_STUDIO_ID = 'design-studio';

export type DesignProjectSystemFlow =
  | 'create'
  | 'create-repo'
  | 'registry'
  | 'registry-add';

export type DesignHomeSystemFlow = Extract<DesignProjectSystemFlow, 'create' | 'registry'>;

export type PublishedDesignSystemScope = Readonly<{
  projectSourceId: string;
  revision: Readonly<{ bodyVersion: number }>;
}>;

export type DesignStudioBuiltLocation = Readonly<{
  number: number;
  viewId?: string;
  serverId: string;
}>;

export type DesignStudioCommentRef = Readonly<{
  kind?: 'discussion';
  discussion: Readonly<{ serverId: string; discussionId: string }>;
  messageId: string;
}>;

export type DesignStudioRepoLocation = Readonly<{
  workspaceId: string;
  machineId: string;
  path: string;
}>;

export function designStudioWorkPath(artifactId: string, built?: DesignStudioBuiltLocation): string {
  const path = `work/${encodeURIComponent(artifactId)}`;
  if (!built) return path;
  const view = built.viewId === undefined ? '' : `/${encodeURIComponent(built.viewId)}`;
  return `${path}/built/${built.number}/${encodeURIComponent(built.serverId)}${view}`;
}

export const designStudioRepoWorkPath = ({ workspaceId, machineId, path }: DesignStudioRepoLocation) =>
  // The file path stays plain segments: the host decodes a location, so an escaped slash would not survive a reload.
  `repo-work/${encodeURIComponent(workspaceId)}/${encodeURIComponent(machineId)}/${path}`;

export function designStudioSystemPath(artifactId: string, scope?: PublishedDesignSystemScope) {
  const path = `system/${encodeURIComponent(artifactId)}`;
  return scope ? `${path}/${encodeURIComponent(scope.projectSourceId)}/${scope.revision.bodyVersion}` : path;
}

export function designStudioSystemCommentPath(artifactId: string, comment: DesignStudioCommentRef) {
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
