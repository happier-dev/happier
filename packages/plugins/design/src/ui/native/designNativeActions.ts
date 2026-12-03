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

/** New design: one press creates an Untitled Work (linked when a Project is given) and opens it in the Studio. */
export async function createAndOpenDesignWork(
  hostApi: PluginUiHostApi,
  link?: Readonly<{
    projectKey: string;
    projectSourceId?: string;
    launch: DesignStudioLaunch;
  }>,
): Promise<CreatedDesignWork> {
  const created = await hostApi.executeAction(DESIGN_ACTION_IDS.create, {
    title: UNTITLED_DESIGN,
    ...(link
      ? {
          projectKey: link.projectKey,
          ...(link.projectSourceId
            ? { projectSourceId: link.projectSourceId }
            : {}),
        }
      : {}),
  });
  if (isPluginActionApprovalRequestCreated(created))
    return { kind: 'approval' };
  if (!isRecord(created) || typeof created.artifactId !== 'string')
    throw new Error('Design work could not be created.');
  await openDesignStudio(
    hostApi,
    designStudioWorkPath(created.artifactId),
    link?.launch,
  );
  return { kind: 'opened' };
}
