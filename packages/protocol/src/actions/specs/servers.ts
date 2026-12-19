import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { SERVERS_LIST_ACTION_ID_V1 } from '../actionIds.js';
import type { PreNormalizedActionSpec } from './definition.js';


export const ServersListInputSchema = lazyZodSchema(() => z.looseObject({
  limit: z.optional(z.number().check(z.int(), z.minimum(1))),
}));

function createServerDiscoveryActionSpecs() {
  return Object.freeze([
  {
    id: SERVERS_LIST_ACTION_ID_V1, returnsContent: 'none', executionPlacement: 'client', approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: [] },
    cli: { commands: [] },
    title: 'List servers',
    sideEffectClass: 'read',
    description: 'List servers configured in the client.',
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'listServers' },
    examples: {
      voice: { argsExample: '{"limit":50}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: false,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'List servers configured in the client.',
      title: 'List servers',
      fields: [{ path: 'limit', title: 'Limit', widget: 'text' }],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: ServersListInputSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SERVER_DISCOVERY_ACTION_SPECS: ReturnType<typeof createServerDiscoveryActionSpecs> = lazyActionSpecArray(createServerDiscoveryActionSpecs);

