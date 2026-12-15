/**
 * Actions the native Design pages use to open Studio, create a Work or hand a source to a Session.
 */
import {
  isPluginError,
  isRecord,
  type JsonValue,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignPreferencesSchema } from '../../actions/designWorkBreakpoints.js';
import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { emptyWork } from '../../artifacts/designWorkCreation.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import type { DesignArtifactExecute } from '../designArtifactReads.js';
import { fileDesignArtifact } from '../designArtifactFolder.js';
import { designHandoffOutcome, designHandoffSession, readableDesignMessage } from '../designMessages.js';
import { DESIGN_STUDIO_ID } from '../designPage.js';
import {
  designStudioWorkPath,
  type DesignStudioLaunch,
} from '../designStudioRoutes.js';
import { designViewports } from '../editor/designWorkProjection.js';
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

export type RedesignSource = Readonly<{ kind: 'url'; url: URL }> | Readonly<{ kind: 'image' | 'window' }>;

export type RedesignHandoff = Readonly<{
  outcome: string;
  /** The Session that took the request, which the sheet then offers to open. */
  session?: Readonly<{ serverId: string; sessionId: string }>;
}>;

export async function handOffDesignRedesign(hostApi: PluginUiHostApi, source: RedesignSource): Promise<RedesignHandoff> {
  const settings = await hostApi.executeAction(DESIGN_ACTION_IDS.settings, {});
  const { redesignSessionId } = DesignPreferencesSchema.parse(isRecord(settings) ? settings.preferences : undefined);
  const destination = redesignSessionId
    ? { kind: 'existing' as const, session: redesignSessionId }
    : { kind: 'new' as const, seed: {} };
  const subject = source.kind === 'url' ? source.url.href : source.kind === 'image' ? 'this image' : 'this captured app window';
  const result = await hostApi.executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
    v: 1,
    sessionChoice: { kind: 'configured' },
    delivery: 'configured',
    defaults: { destination, delivery: 'compose' },
    input: { text: `Redesign ${subject} as frames in a new Design work.`,
      ...(source.kind === 'url' ? {} : { mediaSource: source.kind }) },
    idempotencyKey: `design-redesign:${globalThis.crypto.randomUUID()}`,
  });
  const session = designHandoffSession(result);
  return { outcome: designHandoffOutcome(result), ...(session ? { session } : {}) };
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
export type DesignCreateWorkOptions = Readonly<{ presetId?: DesignFramePresetId; folderId?: string }>;

export function createStarterDesignWork(presetId?: DesignFramePresetId): DesignWorkV1 {
  const preset = DESIGN_FRAME_PRESETS.find((candidate) => candidate.id === presetId);
  return {
    ...emptyWork,
    roots: ['page-1'],
    nodes: {
      'page-1': { kind: 'screen', title: 'Page 1', children: ['frame-1'] },
      'frame-1': { kind: 'frame', title: preset?.name ?? 'Frame 1', children: [] },
    },
    frames: {
      'frame-1': {
        frameId: 'frame-1',
        ...(preset ? { viewportId: preset.id } : {}),
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: { roots: [], nodes: {} },
      },
    },
    viewports: preset
      ? [{ id: preset.id, name: preset.name, width: preset.width, height: preset.height }]
      : [...designViewports(emptyWork)],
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
    title: UNTITLED_DESIGN,
    ...(project
      ? {
          projectKey: project.projectKey,
          ...(project.sourceId ? { projectSourceId: project.sourceId } : {}),
        }
      : {}),
    ...(work ? { work } : {}),
  });
  if (isPluginActionApprovalRequestCreated(created))
    return { kind: 'approval' };
  if (!isRecord(created) || typeof created.artifactId !== 'string')
    throw new Error('Design work could not be created.');
  if (options?.folderId !== undefined) {
    const warning = await fileDesignArtifact(hostApi, options.folderId, created.artifactId, new AbortController().signal);
    if (warning) void hostApi.notify(warning, { severity: 'warning' }).catch(() => undefined);
  }
  await openDesignStudio(
    hostApi,
    designStudioWorkPath(created.artifactId),
    launch,
  );
  return { kind: 'opened' };
}
