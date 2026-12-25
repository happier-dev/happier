import type { MachinePluginStructuredMessageActionResult } from '@/sync/ops/machineContributionRegistryProjection';
import { vi } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { pluginMediaSourcePresentationId } from '@happier-dev/protocol/plugins/contributions/media-source';

import type { PluginMediaSourceHostContext } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import type { PluginSurfaceContributedActionTransport } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import {
  deleteServerFeaturesSnapshot,
  primeServerFeaturesSnapshot,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';

import { widgetInstalledPackage } from './pluginWidgetProjectionFixtures';

/**
 * A projected bundled GIF media source behind the real dispatch path. `execute` is the plugin action
 * transport (the system boundary): every search or acquire the picker or a posted GIF makes is one call.
 */
export function createGifMediaSourceFixture(
  options: Readonly<{ displayName?: string; withSource?: boolean; pluginId?: string; serverId?: string }> = {},
) {
  const pluginId = options.pluginId ?? 'acme.gifs';
  const serverIdentityId = 'srv_gif_fixture';
  const serverId = options.serverId ?? serverIdentityId;
  const machineId = 'gif-machine';
  const occurrenceId = 'gif-1';
  const sourceId = pluginMediaSourcePresentationId(pluginId, 'gifs');
  const executionOrigin = {
    serverIdentityId,
    sourceRef: {
      machineId,
      pluginId,
      sourceCustody: {
        kind: 'development' as const,
        registeredRootId: '/tmp/gif-fixture',
      },
    },
  };
  const action = {
    pluginId,
    occurrenceId,
    executionOrigin,
    title: 'GIFs',
    scopes: ['global'],
    surfaces: ['ui'],
    placementBindings: [],
    execution: { target: 'daemon' },
    dangerLevel: 'safe',
    available: true,
  };
  const withSource = options.withSource !== false;
  const daemon = normalizePluginUiProjection(
    PluginProjectionV2Schema.parse({
      v: 2,
      generation: 1,
      installedPackagesById: withSource
        ? {
            [pluginId]: {
              ...widgetInstalledPackage(
                pluginId,
                options.displayName ?? 'Gifly',
              ),
              source: { kind: 'bundled', locator: '/tmp/gif-fixture' },
              occurrenceId,
              executionOrigin,
            },
          }
        : {},
      actionsById: withSource
        ? {
            [`${pluginId}/search`]: { ...action, id: 'search' },
            [`${pluginId}/acquire`]: { ...action, id: 'acquire' },
          }
        : {},
      familiesById: {
        pluginUi: {
          family: 'pluginUi',
          entriesById: withSource
            ? {
                [sourceId]: {
                  id: sourceId,
                  pluginId,
                  occurrenceId,
                  contributionKind: 'mediaSource',
                  mediaSource: {
                    id: 'gifs',
                    kinds: ['gif'],
                    search: 'search',
                    acquire: 'acquire',
                  },
                },
              }
            : {},
        },
      },
    }),
  );
  const projection = unionPluginUiProjections(
    [
      {
        machineId,
        serverId,
        serverIdentityId,
        projection: daemon,
        phase: 'current',
        interactionEnabled: true,
      },
    ],
    new Map([[pluginId, executionOrigin]]),
  ).pluginUiProjection;
  const execute = vi.fn<PluginSurfaceContributedActionTransport>(
    async (_machineId, request): Promise<MachinePluginStructuredMessageActionResult> => {
      const input = request.input as { itemRef?: string };
      if (request.qualifiedActionId.endsWith('/acquire')) {
        return {
          supported: true,
          result: {
            ok: true,
            result: {
              kind: 'link',
              url: `https://media.example/${input.itemRef}.gif`,
              rights: { label: 'Example terms' },
              credit: null,
            },
          },
        };
      }
      return {
        supported: true,
        result: {
          ok: true,
          result: {
            kind: 'results',
            items: [
              {
                itemRef: 'party-parrot',
                label: 'Party parrot',
                previewUrl: 'https://media.example/party-parrot.gif',
              },
              {
                itemRef: 'ship-it',
                label: 'Ship it',
                previewUrl: 'https://media.example/ship-it.gif',
              },
            ],
          },
        },
      };
    },
  );
  const context: PluginMediaSourceHostContext = {
    readProjection: () => projection,
    scopedLaunchFacts: { serverId, machineId, interactionEnabled: true },
    execute,
  };
  /** The Home's built-in content services bit, which admits bundled media sources. */
  const publishBuiltInContentServices = (enabled: boolean) =>
    primeServerFeaturesSnapshot({
      serverId,
      snapshot: {
        status: 'ready',
        features: FeaturesResponseSchema.parse({
          features: {
            happierCloud: { builtInContentServices: { enabled } },
          },
        }),
      },
    });
  publishBuiltInContentServices(true);
  return {
    context,
    execute,
    sourceId,
    projection,
    serverId,
    machineId,
    publishBuiltInContentServices,
    cleanup: () => deleteServerFeaturesSnapshot({ serverId }),
  };
}
