import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../../../json/strictJsonValue.js';
import { actionInputServerId, type PreNormalizedActionSpec } from '../definition.js';
import { MachinePresenceReadInputV1Schema, MachinePresenceReadResultV1Schema } from '../../../machines/machineAccessV1.js';
import { MACHINE_DETAIL_ACTION_ID_V1, MACHINE_LIST_ACTION_ID_V1 } from '../../actionIds.js';


export const MachinesListInputSchema = lazyZodSchema(() => z.strictObject({
  serverId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  sharedWithTeamId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  limit: z.optional(z.number().check(z.int(), z.minimum(1))),
  refresh: z.optional(z.boolean()),
}));

export const MachineDetailInputSchema = lazyZodSchema(() => z.strictObject({
  serverId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));

export const MachineDetailResultSchema = lazyZodSchema(() => z.strictObject({
  status: z.literal('ready'),
  machineId: z.string(),
  host: z.optional(z.string()),
  username: z.optional(z.string()),
  homeDir: z.optional(z.string()),
  platform: z.optional(z.string()),
  arch: z.optional(z.string()),
  lastSeenAt: z.nullable(z.number()),
  metadataVersion: z.number(),
}));

export function projectMachineDetail(machine: Readonly<{
  id: string;
  activeAt?: number | null;
  metadataVersion: number;
  metadata: Readonly<{ host?: string; username?: string; homeDir?: string; platform?: string; arch?: string }> | null;
}>): z.infer<typeof MachineDetailResultSchema> {
  const { host, username, homeDir, platform, arch } = machine.metadata ?? {};
  return {
    status: 'ready', machineId: machine.id, lastSeenAt: machine.activeAt ?? null, metadataVersion: machine.metadataVersion,
    ...(host ? { host } : {}),
    ...(username ? { username } : {}),
    ...(homeDir ? { homeDir } : {}),
    ...(platform ? { platform } : {}),
    ...(arch ? { arch } : {}),
  };
}

function createMachineDiscoveryActionSpecs() {
  return Object.freeze([
  {
    id: MACHINE_DETAIL_ACTION_ID_V1, executionPlacement: 'account', approval: { result: 'required' },
    title: 'Read Machine details', description: 'Read the published details of one exact Machine visible to the current Account.',
    safety: 'safe', sideEffectClass: 'read', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'machines_detail' },
    inputSchema: MachineDetailInputSchema, outputSchema: MachineDetailResultSchema,
    invocationServerIdForInput: actionInputServerId(MachineDetailInputSchema, input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: ['machines', 'detail'], visibility: 'canonical' }] },
    inputHints: { description: 'See details about the selected Machine that are available to your Account.', fields: [{ path: 'serverId', title: 'Home ID', widget: 'text' },
      { path: 'machineId', title: 'Machine ID', widget: 'text', required: true }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'machines.presence.read', executionPlacement: 'account', approval: { result: 'required' },
    title: 'Read Machine presence transitions', description: 'Read the latest committed offline and online occurrences through current Machine access.',
    safety: 'safe', sideEffectClass: 'read', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'machines_presence_read' },
    serverTransport: { method: 'GET', path: '/v1/machines/:machineId/presence' },
    inputSchema: MachinePresenceReadInputV1Schema, outputSchema: MachinePresenceReadResultV1Schema,
    inputHints: { description: 'See when the Machine was most recently observed online or offline.', fields: [{ path: 'serverId', title: 'Home ID', widget: 'text', required: true },
      { path: 'machineId', title: 'Machine ID', widget: 'text', required: true }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: MACHINE_LIST_ACTION_ID_V1, toolExposure: { mcp: 'direct' }, returnsContent: 'none', executionPlacement: 'account', approval: {result: 'required'},
    title: 'List machines',
    sideEffectClass: 'read',
    retrySafe: true,
    description: 'List the computers (machines) the person can use on this Home, and whether each is connected. Includes shared ones with their role and resource mode; offline and pending ones remain visible.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'listMachines', mcpToolName: 'machines_list' },
    examples: {
      voice: { argsExample: '{}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'List the computers (machines) the person can use on this Home, and whether each is connected. Offline and pending ones remain visible.',
      title: 'List machines',
      fields: [{ path: 'serverId', title: 'Home ID', widget: 'text' }, { path: 'limit', title: 'Limit', widget: 'text' },
        { path: 'refresh', title: 'Refresh machine inventory', widget: 'boolean' }],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: MachinesListInputSchema,
    cli: {
      acceptsServerId: true,
      commands: [{ path: ['machines', 'list'], visibility: 'canonical' }],
    },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const MACHINE_DISCOVERY_ACTION_SPECS: ReturnType<typeof createMachineDiscoveryActionSpecs> = lazyActionSpecArray(createMachineDiscoveryActionSpecs);

