/**
 * Actions the native Design pages use to open Studio, create a Work or hand a source to a Session.
 */
import {
  isPluginError,
  isRecord,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignPreferencesSchema } from '../../actions/designWorkBreakpoints.js';
import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { emptyWork } from '../../artifacts/designWorkCreation.js';
import { DESIGN_STARTER_FRAME_ID, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import type { DesignArtifactExecute } from '../designArtifactReads.js';
import { fileDesignArtifact } from '../designArtifactFolder.js';
import type { DesignTeamOwner } from '../designArtifactWrites.js';
import { designHandoffDefaults } from '../designWorkIntents.js';
import { designActionFailureWords, readDesignHandoff, readableDesignMessage, type DesignHandoff } from '../designMessages.js';
import {
  designStudioWorkPath,
  openDesignStudio,
  type DesignStudioLaunch,
} from '../designStudioRoutes.js';
import { untitledDesign } from './designCatalog.js';
import { say } from '../designText.js';

/** Why something failed: the host's words for a refused Action, else its own sentence or the screen's. */
export async function errorText(hostApi: Partial<PluginUiHostApi>, error: unknown, fallback: string, signal = new AbortController().signal) {
  const words = isPluginError(error) ? await designActionFailureWords(hostApi, error, signal).catch(() => undefined) : undefined;
  if (words) return words;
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

export type RedesignSource = Readonly<{ kind: 'url'; url: URL }> | Readonly<{ kind: 'image' | 'window' }>;

export type RedesignHandoff = DesignHandoff;

export async function handOffDesignRedesign(hostApi: PluginUiHostApi, source: RedesignSource): Promise<RedesignHandoff> {
  const settings = await hostApi.executeAction(DESIGN_ACTION_IDS.settings, {});
  const { redesignSessionId } = DesignPreferencesSchema.parse(isRecord(settings) ? settings.preferences : undefined);
  const subject = source.kind === 'url' ? source.url.href : source.kind === 'image' ? 'this image' : 'this captured app window';
  const result = await hostApi.executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
    v: 1,
    sessionChoice: { kind: 'configured' },
    delivery: 'configured',
    defaults: designHandoffDefaults(redesignSessionId),
    input: { text: `Redesign ${subject} as frames in a new Design work.`,
      ...(source.kind === 'url' ? {} : { mediaSource: source.kind }) },
    idempotencyKey: `design-redesign:${globalThis.crypto.randomUUID()}`,
  });
  return readDesignHandoff(result);
}

export type CreatedDesignWork =
  | Readonly<{ kind: 'opened' }>
  | Readonly<{ kind: 'approval' }>
  | Readonly<{ kind: 'openFailed'; error: unknown; retryOpen: () => Promise<CreatedDesignWork> }>;

export type DesignFramePresetId = (typeof DESIGN_FRAME_PRESETS)[number]['id'];
export type DesignCreateWorkOptions = Readonly<{ presetId?: DesignFramePresetId; folderId?: string; owner?: DesignTeamOwner }>;

/** One frame drawn at every size of the Work, so a design started for one format can go out in the others too. */
export function createStarterDesignWork(presetId?: DesignFramePresetId): DesignWorkV1 {
  const preset = DESIGN_FRAME_PRESETS.find((candidate) => candidate.id === presetId);
  return {
    ...emptyWork,
    roots: ['page-1'],
    nodes: {
      'page-1': { kind: 'screen', title: say('plugins.design.ui.page1', 'Page 1'), children: [DESIGN_STARTER_FRAME_ID] },
      [DESIGN_STARTER_FRAME_ID]: { kind: 'frame', title: say('plugins.design.ui.frame1', 'Frame 1'), children: [] },
    },
    frames: {
      [DESIGN_STARTER_FRAME_ID]: {
        frameId: DESIGN_STARTER_FRAME_ID,
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: { roots: [], nodes: {} },
      },
    },
    ...(preset ? { viewports: [{ id: preset.id, name: preset.name, width: preset.width, height: preset.height }] } : {}),
  };
}

/** New design: creates an Untitled Work (seeded with the selected format when the starter supplies one, linked when the launch names a Project) and opens it in the Studio. */
export async function createAndOpenDesignWork(
  hostApi: PluginUiHostApi,
  launch?: DesignStudioLaunch,
  options?: DesignCreateWorkOptions,
): Promise<CreatedDesignWork> {
  const project = launch?.project;
  const work = options ? createStarterDesignWork(options.presetId) : undefined;
  const created = await hostApi.executeAction(DESIGN_ACTION_IDS.create, {
    title: untitledDesign(),
    ...(project
      ? {
          projectKey: project.projectKey,
          ...(project.sourceId ? { projectSourceId: project.sourceId } : {}),
        }
      : {}),
    ...(work ? { work } : {}),
    ...(options?.owner ? { owner: options.owner } : {}),
  });
  if (isPluginActionApprovalRequestCreated(created))
    return { kind: 'approval' };
  if (!isRecord(created) || typeof created.artifactId !== 'string')
    throw new Error(say('plugins.design.ui.designWorkCouldNotBeCreated', 'Design work could not be created.'));
  if (options?.folderId !== undefined) {
    const warning = await fileDesignArtifact(hostApi, options.folderId, created.artifactId, new AbortController().signal);
    if (warning) void hostApi.notify(warning, { severity: 'warning' }).catch(() => undefined);
  }
  const path = designStudioWorkPath(created.artifactId);
  const open = async (): Promise<CreatedDesignWork> => {
    try {
      await openDesignStudio(hostApi, path, launch);
      return { kind: 'opened' };
    } catch (error) {
      return { kind: 'openFailed', error, retryOpen: open };
    }
  };
  return open();
}
