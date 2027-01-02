import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PetChooseInputV1Schema, PetChooseResultV1Schema } from '../../pets/selection.js';
import { PetImportInputV1Schema, PetImportResultV1Schema } from '../../pets/importActionV1.js';
import { AccountPetDeleteRequestV1Schema, AccountPetDeleteResponseV1Schema } from '../../pets/accountLibrary.js';
import { PET_IMPORT_ACTION_ID_V1, PET_DELETE_ACTION_ID_V1 } from '../actionIdsPetsV1.js';
import { AccountHomeContinuationInputV1Schema, AccountHomeContinuationResultV1Schema } from '../accountHomeContinuationV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { CURRENT_UI_CONTEXT_READ_ACTION_ID, CURRENT_UI_CONTEXT_REVEAL_ACTION_ID } from '../actionIds.js';
import { CurrentUiContextReadResultV1Schema } from '../../plugins/ui/currentUiContext.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { EmptyObjectSchema, OptionalSessionIdInputSchema } from './common.js';
import type { PreNormalizedActionSpec } from './definition.js';


export const CurrentUiContextReadInputSchema = lazyZodSchema(() => z.strictObject({
  includeRevealTargets: z.optional(z.boolean()),
}));
export type CurrentUiContextReadInput = z.infer<typeof CurrentUiContextReadInputSchema>;

/** Semantic effects stay behind the handle; mounted host commands may accept command-owned JSON input. */
export const CurrentUiContextCommandInvokeInputSchema = lazyZodSchema(() => z.strictObject({
  commandId: z.string().check(z.trim(), z.minLength(1)),
  input: z.optional(StrictJsonValueSchema),
}));
export type CurrentUiContextCommandInvokeInput = z.infer<typeof CurrentUiContextCommandInvokeInputSchema>;

export const CurrentUiContextCommandInvokeOutputSchema = lazyZodSchema(() => z.strictObject({
  commandTitle: z.optional(z.string().check(z.minLength(1))),
  value: StrictJsonValueSchema,
}));
export type CurrentUiContextCommandInvokeOutput = z.infer<typeof CurrentUiContextCommandInvokeOutputSchema>;

/** Exactly one: a control the current screen already shows, or a setting named by its `settings.list` anchor. */
export const CurrentUiContextRevealInputSchema = lazyZodSchema(() => z.strictObject({
  targetId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  settingAnchor: z.optional(z.string().check(z.trim(), z.minLength(1))),
}).check(z.refine(input => (input.targetId === undefined) !== (input.settingAnchor === undefined))));
export type CurrentUiContextRevealInput = z.infer<typeof CurrentUiContextRevealInputSchema>;

function createUiContextActionSpecs() {
  return Object.freeze([
  {
    id: 'ui.voice_global.reset', approval: {result: 'none'},
    titleKey: "commandPalette.commands.resetVoiceAgentTitle",
    title: 'Reset voice agent',
    sideEffectClass: 'write',
    safety: 'danger',
    executionPlacement: 'client',
    requiredAuthority: 'account_automation',
    placements: ['voice_panel', 'command_palette', 'slash_command'],
    slash: { tokens: ['/h.voice.reset'] },
    bindings: { voiceClientToolName: 'resetGlobalVoiceAgent', mcpToolName: 'ui_voice_global_reset' },
    inputHints: {
      title: 'Reset voice agent',
      description: 'Reset the global voice agent state (clears the current voice conversation).',
      fields: [],
    },
    examples: {
      voice: { argsExample: '{}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: false,
      rpc: false,
      },
    outputSchema: StrictJsonValueSchema,
    inputSchema: EmptyObjectSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: PET_IMPORT_ACTION_ID_V1, title: 'Add to my pets',
    description: 'Import a pet package from a Machine or a Store registry into the Account pet library. Returns the Account pet identity for choosing a companion or Bot face.',
    approval: { result: 'required' },
    approvalPolicy: { uiConfirmation: 'direct', agentDefault: 'authority', requiredSurfaces: ['agent', 'plugin', 'api'], directSurfaces: ['mcp'] },
    safety: 'safe', sideEffectClass: 'write', executionPlacement: 'client', requiredAuthority: 'account_automation',
    placements: [], bindings: { mcpToolName: 'pet_import' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    cli: { acceptsServerId: true, commands: [] }, inputHints: { description: 'Add a pet from a Machine or the Store to your Account’s pet library.', fields: [] },
    inputSchema: PetImportInputV1Schema, outputSchema: PetImportResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: PET_DELETE_ACTION_ID_V1, title: 'Remove from my pets',
    description: 'Remove one imported pet from the Account library. Its source package stays on the Machine or registry.',
    approval: { result: 'required' },
    approvalPolicy: { uiConfirmation: 'direct', agentDefault: 'authority', requiredSurfaces: ['agent', 'mcp', 'plugin', 'api'] },
    safety: 'danger', sideEffectClass: 'write', executionPlacement: 'client', requiredAuthority: 'account_automation',
    placements: [], bindings: { mcpToolName: 'pet_delete' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    cli: { acceptsServerId: true, commands: [] }, inputHints: { description: 'Remove a pet from your Account’s library. The source package stays available.', fields: [] },
    inputSchema: AccountPetDeleteRequestV1Schema, outputSchema: AccountPetDeleteResponseV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'ui.pet.choose', approval: { result: 'optional', flow: 'deferred' },
    titleKey: "commandPalette.pets.chooseTitle",
    title: 'Choose pet',
    description: 'Choose an Account pet and inherit it on this device, set a device pet override, or open pet settings with empty input.',
    safety: 'safe',
    sideEffectClass: 'write',
    executionPlacement: 'client',
    requiredAuthority: 'account_automation',
    bindings: { mcpToolName: 'ui_pet_choose' },
    placements: ['slash_command'],
    slash: { tokens: ['/pet', '/h.pet'] },
    inputHints: {
      title: 'Choose pet',
      description: 'Provide petRef for the Account default or deviceOverride for this answering device. Empty input opens pet settings.',
      fields: [],
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: false,
      rpc: false,
    },
    outputSchema: PetChooseResultV1Schema,
    inputSchema: PetChooseInputV1Schema,
    // Empty input is the chooser navigation; a typed selection reads from the spec description.
    approvalPresentation: { summary: (input: unknown) => (
      input !== null && typeof input === 'object' && Object.keys(input).length === 0 ? 'Open pet settings.' : null
    ) },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'ui.voice_agent.teleport', executionPlacement: 'client', approval: {result: 'optional',flow: 'deferred'},
    title: 'Teleport voice agent to Session root',
    sideEffectClass: 'write',
    description: 'Move the daemon-backed voice agent into the current or specified session root.',
    safety: 'safe',
    requiredAuthority: 'account_automation',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'teleportVoiceAgentToSessionRoot', mcpToolName: 'ui_voice_agent_teleport' },
    inputHints: {
      title: 'Teleport voice agent',
      description: 'Teleport the active voice agent into a session root. Defaults to the current action session when omitted.',
      fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' }],
    },
    examples: {
      voice: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: false,
      rpc: false,
      },
    outputSchema: StrictJsonValueSchema,
    inputSchema: OptionalSessionIdInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: CURRENT_UI_CONTEXT_READ_ACTION_ID, executionPlacement: 'client', approval: {result: 'required'},
    title: 'Read current UI context',
    description: 'Read the current local UI navigation context and its complete opaque command inventory.',
    sideEffectClass: 'read',
    safety: 'safe',
    placements: [],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'readCurrentUiContext', mcpToolName: 'read_current_ui_context' },
    cli: { commands: [{ path: ['ui', 'current-context', 'read'], visibility: 'canonical' }], acceptsServerId: true },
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
      title: 'Read current UI context',
      description: 'Returns the current navigation and opaque command descriptors. Request reveal targets when the answering App supports them.',
      fields: [{ path: 'includeRevealTargets', title: 'Include reveal targets', widget: 'boolean' }],
    },
    outputSchema: CurrentUiContextReadResultV1Schema,
    inputSchema: CurrentUiContextReadInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'account.home_continuation.invoke', executionPlacement: 'client', approval: {result: 'required'},
    sessionAllowedOutcome: false,
    title: 'Continue Home connection',
    description: 'Request an exact mounted authenticated Account continuation: choose a Home, retry, refresh, stop waiting, relink or open the enrolled Home. A human in that Account decides; key, credential and QR acquisition remain human-only.',
    requiredAuthority: 'present_user', safety: 'safe', sideEffectClass: 'write', placements: [],
    bindings: { mcpToolName: 'account_home_continuation_invoke' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: false, rpc: false },
    inputHints: { title: 'Continue Home connection', fields: [
      { path: 'operation', title: 'Continuation step', widget: 'text', required: true },
      { path: 'commandId', title: 'Current mounted command', widget: 'text', required: true },
      { path: 'homeServerIdentityId', title: 'Chosen Home identity (choose only)', widget: 'text' },
    ] },
    inputSchema: AccountHomeContinuationInputV1Schema,
    outputSchema: AccountHomeContinuationResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'ui.current_context.command.invoke', executionPlacement: 'client', approval: {result: 'required'},
    title: 'Invoke current UI command',
    description: 'Invoke one currently available opaque command from the local current UI context. If the result is `denied`, the person declined the confirmation: report that and do not invoke it again unless they ask.',
    sideEffectClass: 'external',
    safety: 'safe',
    placements: [],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'invokeCurrentUiCommand', mcpToolName: 'invoke_current_ui_command' },
    cli: { commands: [{ path: ['ui', 'current-context', 'command', 'invoke'], positionals: ['commandId'], visibility: 'canonical' }], acceptsServerId: true },
    examples: {
      voice: { argsExample: '{"commandId":"current-ui:1:0"}' },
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
      title: 'Invoke current UI command',
      description: 'Use only an opaque command id returned by readCurrentUiContext. Supply optional JSON input only as described by that mounted command.',
      fields: [
        { path: 'commandId', title: 'Opaque command id', widget: 'text', required: true },
        { path: 'input', title: 'Command input', widget: 'json' },
      ],
    },
    outputSchema: CurrentUiContextCommandInvokeOutputSchema,
    inputSchema: CurrentUiContextCommandInvokeInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: CURRENT_UI_CONTEXT_REVEAL_ACTION_ID, executionPlacement: 'client', approval: { result: 'required' },
    title: 'Reveal current UI target',
    description: 'Show the person a control without pressing or changing it. Use targetId for a control on this screen, or a setting anchor from settings.list to open its page. An opening result means the page is on its way. The setting is highlighted when it arrives.',
    safety: 'safe',
    sideEffectClass: 'write',
    placements: [],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'revealCurrentUiTarget', mcpToolName: 'reveal_current_ui_target' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: false, rpc: false },
    inputHints: { fields: [
      { path: 'targetId', title: 'Opaque reveal target id', widget: 'text' },
      { path: 'settingAnchor', title: 'Setting anchor from settings.list', widget: 'text' },
    ] },
    inputSchema: CurrentUiContextRevealInputSchema,
    outputSchema: lazyZodSchema(() => z.union([z.strictObject({ revealed: z.literal(true) }), z.strictObject({ opening: z.literal(true) })])),
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const UI_CONTEXT_ACTION_SPECS: ReturnType<typeof createUiContextActionSpecs> = lazyActionSpecArray(createUiContextActionSpecs);

