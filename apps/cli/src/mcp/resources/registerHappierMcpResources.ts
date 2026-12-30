import type { ActionId, ActionSpec, ActionSurfaces } from '@happier-dev/protocol';
import type { VoiceActionTransport } from '@happier-dev/protocol/actions/actionSpecs';
import { listActionSpecsForCatalogSurface, serializeActionSpec } from '@happier-dev/protocol/actions/actionCatalog';
import { registerMcpWatchSubscriptions, type McpWatchOptions } from './watchSubscriptions';
import { MCP_WATCH_TOOL_NAME } from './watchToolName';

export const HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI = 'happier://action-specs/catalog';

const serializedCatalogEntryJsonBySurface = new Map<keyof ActionSurfaces, WeakMap<ActionSpec, string>>();

function readSerializedCatalogEntryJson(spec: ActionSpec, surface: keyof ActionSurfaces): string {
  let bySpec = serializedCatalogEntryJsonBySurface.get(surface);
  if (!bySpec) {
    bySpec = new WeakMap<ActionSpec, string>();
    serializedCatalogEntryJsonBySurface.set(surface, bySpec);
  }
  let json = bySpec.get(spec);
  if (json === undefined) {
    // Catalog discovery publishes compact ActionDefinitionSummaryV1 entries
    // matching action.spec.search; full schemas are fetched on demand via action.spec.get.
    json = JSON.stringify(serializeActionSpec(spec, {
      surface,
      includeOutputSchema: false,
      includeInputHints: false,
    }));
    bySpec.set(spec, json);
  }
  return json;
}

function areSpecListsEqual(
  left: readonly ActionSpec[] | null,
  right: readonly ActionSpec[],
): boolean {
  if (!left || left.length !== right.length) return false;
  for (let i = 0; i < right.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** Include the resource-backed tools registered by both MCP factories. */
export function listHappierMcpToolNames(actionToolNames: readonly string[]): string[] {
  return [MCP_WATCH_TOOL_NAME, ...actionToolNames];
}

type ResourceRegistrar = Readonly<{
  registerResource: (
    name: string,
    uri: string,
    config: Readonly<{
      title: string;
      description: string;
      mimeType: string;
    }>,
    readCallback: () => Promise<{
      contents: Array<{
        uri: string;
        mimeType: string;
        text: string;
      }>;
    }>,
  ) => void;
}>;

export function registerHappierMcpResources(
  server: ResourceRegistrar,
  opts?: Readonly<{
    surface?: keyof ActionSurfaces;
    voiceTransport?: VoiceActionTransport;
    isActionEnabled?: (id: ActionId) => boolean;
    watch?: McpWatchOptions;
  }>,
): void {
  // B8 closure note:
  // Resource publication is derived from first-party action specs.
  // Plugin-contributed MCP resource catalogs remain intentionally deferred for this wave.
  const isActionEnabled = opts?.isActionEnabled ?? ((_id: ActionId) => true);
  const surface = opts?.surface ?? 'agent';

  let cachedSpecs: readonly ActionSpec[] | null = null;
  let cachedCatalogText: string | null = null;

  server.registerResource(
    'happier_action_specs',
    HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI,
    {
      title: 'Happier Action Specs',
      description: 'JSON catalog of enabled Happier action specs available through the Happier MCP surface.',
      mimeType: 'application/json',
    },
    async () => {
      const enabledSpecs = listActionSpecsForCatalogSurface({
        surface,
        voiceTransport: opts?.voiceTransport ?? 'named_only',
        isActionEnabled,
      });
      if (!areSpecListsEqual(cachedSpecs, enabledSpecs) || cachedCatalogText === null) {
        const entries = new Array<string>(enabledSpecs.length);
        for (let i = 0; i < enabledSpecs.length; i += 1) {
          entries[i] = readSerializedCatalogEntryJson(enabledSpecs[i]!, surface);
        }
        cachedSpecs = enabledSpecs;
        cachedCatalogText = `{"actionSpecs":[${entries.join(',')}]}`;
      }
      return {
        contents: [
          {
            uri: HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI,
            mimeType: 'application/json',
            text: cachedCatalogText,
          },
        ],
      };
    },
  );
  if (opts?.watch) registerMcpWatchSubscriptions(opts.watch);
}
