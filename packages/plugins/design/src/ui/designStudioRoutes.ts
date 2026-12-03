/**
 * The one route grammar for the Design Studio page (`design-studio`, hosted): the native Home and Project tab produce
 * these locations through `openSurface`, and the hosted page reads them back. Every Studio location is a page-local
 * sub-path, so Back, Forward and a restored page land on the same view.
 */
import { z } from 'zod/v4';

export type DesignProjectSystemFlow =
  | 'create'
  | 'create-repo'
  | 'registry'
  | 'registry-add';

export type DesignStudioRoute =
  | Readonly<{ kind: 'work'; artifactId: string }>
  | Readonly<{ kind: 'system'; artifactId: string }>
  | Readonly<{ kind: 'import' }>
  | Readonly<{ kind: 'project'; flow: DesignProjectSystemFlow }>;

const PROJECT_FLOWS: readonly DesignProjectSystemFlow[] = [
  'create',
  'create-repo',
  'registry',
  'registry-add',
];

export const designStudioWorkPath = (artifactId: string) =>
  `work/${encodeURIComponent(artifactId)}`;
export const designStudioSystemPath = (artifactId: string) =>
  `system/${encodeURIComponent(artifactId)}`;
export const DESIGN_STUDIO_IMPORT_PATH = 'import';
export const designStudioProjectPath = (flow: DesignProjectSystemFlow) =>
  `project/${flow}`;

export function readDesignStudioRoute(
  subPath: string | undefined,
): DesignStudioRoute | null {
  const [head, value, ...rest] = (subPath ?? '').split('/');
  if (rest.length) return null;
  if (head === 'work' && value)
    return { kind: 'work', artifactId: decodeURIComponent(value) };
  if (head === 'system' && value)
    return { kind: 'system', artifactId: decodeURIComponent(value) };
  if (head === DESIGN_STUDIO_IMPORT_PATH && value === undefined)
    return { kind: 'import' };
  const flow = PROJECT_FLOWS.find((candidate) => candidate === value);
  return head === 'project' && flow ? { kind: 'project', flow } : null;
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
  checkout: z
    .object({
      serverId: z.string().min(1),
      workspaceId: z.string().min(1),
      machineId: z.string().min(1),
      rootPath: z.string().min(1),
    })
    .optional(),
});
export type DesignStudioProject = z.infer<typeof DesignStudioProjectSchema>;

export const DesignStudioLaunchSchema = z.object({
  project: DesignStudioProjectSchema,
});
export type DesignStudioLaunch = z.infer<typeof DesignStudioLaunchSchema>;

export function readDesignStudioProject(
  launchInput: unknown,
): DesignStudioProject | undefined {
  const parsed = DesignStudioLaunchSchema.safeParse(launchInput);
  return parsed.success ? parsed.data.project : undefined;
}
