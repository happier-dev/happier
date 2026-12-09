/**
 * The native Design pages' only verbs that leave the page: open a Studio location (`openSurface` on the hosted
 * `design-studio` page) and create an Untitled Work through `work/create`. Home and the Project tab call these; they
 * never route to the Studio or create a Work another way.
 */
import {
  isPluginError,
  isRecord,
  type JsonValue,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import type { DesignArtifactExecute } from '../designArtifactReads.js';
import { readableDesignMessage } from '../designMessages.js';
import { DESIGN_STUDIO_ID } from '../designPage.js';
import {
  designStudioWorkPath,
  type DesignStudioLaunch,
} from '../designStudioRoutes.js';
import { UNTITLED_DESIGN } from './designCatalog.js';

export function errorText(error: unknown, fallback: string) {
  const message = isPluginError(error)
    ? error.data.message
    : error instanceof Error
      ? error.message
      : undefined;
  return readableDesignMessage(message) ?? fallback;
}

/** The host's Action runner in the shape the Design read owners take. */
export function designExecute(hostApi: PluginUiHostApi): DesignArtifactExecute {
  return (actionId, input, options) =>
    hostApi.executeAction(actionId, input, options);
}

export function openDesignStudio(
  hostApi: PluginUiHostApi,
  subPath: string,
  launch?: DesignStudioLaunch,
) {
  return hostApi.openSurface(
    DESIGN_STUDIO_ID,
    launch as JsonValue | undefined,
    { subPath },
  );
}

export type CreatedDesignWork =
  | Readonly<{ kind: 'opened' }>
  | Readonly<{ kind: 'approval' }>;

export type DesignFramePresetId = (typeof DESIGN_FRAME_PRESETS)[number]['id'];

export function createPresetDesignWork(presetId: DesignFramePresetId): DesignWorkV1 | undefined {
  const preset = DESIGN_FRAME_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) return undefined;
  return {
    v: 1,
    kind: 'design_work.v1',
    roots: ['page-1'],
    nodes: {
      'page-1': { kind: 'screen', title: 'Page 1', children: ['frame-1'] },
      'frame-1': { kind: 'frame', title: preset.name, children: [] },
    },
    frames: {
      'frame-1': {
        frameId: 'frame-1',
        viewportId: preset.id,
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: { roots: [], nodes: {} },
      },
    },
    viewports: [
      { id: preset.id, name: preset.name, width: preset.width, height: preset.height },
    ],
    themeModes: [],
    assets: [],
  };
}

/** New design: creates an Untitled Work (seeded with a preset viewport when chosen, linked when the launch names a Project) and opens it in the Studio. */
export async function createAndOpenDesignWork(
  hostApi: PluginUiHostApi,
  launch?: DesignStudioLaunch,
  options?: Readonly<{ presetId?: DesignFramePresetId }>,
): Promise<CreatedDesignWork> {
  const project = launch?.project;
  const presetWork = options?.presetId ? createPresetDesignWork(options.presetId) : undefined;
  const created = await hostApi.executeAction(DESIGN_ACTION_IDS.create, {
    title: UNTITLED_DESIGN,
    ...(project
      ? {
          projectKey: project.projectKey,
          ...(project.sourceId ? { projectSourceId: project.sourceId } : {}),
        }
      : {}),
    ...(presetWork ? { work: presetWork } : {}),
  });
  if (isPluginActionApprovalRequestCreated(created))
    return { kind: 'approval' };
  if (!isRecord(created) || typeof created.artifactId !== 'string')
    throw new Error('Design work could not be created.');
  await openDesignStudio(
    hostApi,
    designStudioWorkPath(created.artifactId),
    launch,
  );
  return { kind: 'opened' };
}
