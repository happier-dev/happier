import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { LaunchProfilePublishInputV1Schema, LaunchProfilePublishOutputV1Schema } from '../../launchProfiles/publishLaunchProfile.js';
import {
  PROFILE_ACTION_INPUT_SCHEMAS_V1 as inputs, PROFILE_ACTION_OUTPUT_SCHEMAS_V1 as outputs,
  type ProfileActionIdV1,
} from '../../profiles/profileActionsV1.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { readRecord } from '../../inputs/inputRecords.js';
/** Shared observations expose outcome/identity, never private definitions or credential mappings. */
function projectProfileObservation(input: unknown): unknown {
  const value = readRecord(input);
  const profile = readRecord(value.profile);
  return {
    ...(typeof value.status === 'string' ? { status: value.status } : {}),
    ...(typeof value.id === 'string' || value.id === null ? { id: value.id }
      : typeof profile.id === 'string' ? { id: profile.id } : {}),
    ...(typeof value.revision === 'number' ? { revision: value.revision } : {}),
    ...(typeof value.complete === 'boolean' ? { complete: value.complete } : {}),
  };
}

type ProfileActionSpec<TId extends ProfileActionIdV1> = PreNormalizedActionSpec & Readonly<{
  id: TId;
  inputSchema: (typeof inputs)[TId];
  outputSchema: (typeof outputs)[TId];
}>;

function profileSpec<TId extends ProfileActionIdV1>(id: TId, title: string, summary: string, options: Readonly<{
  danger?: boolean; read?: boolean; placement?: 'account' | 'machine' | 'client'; voice?: boolean;
}>): ProfileActionSpec<TId> {
  const client = options.placement === 'client';
  const toolName = id.replaceAll('.', '_');
  return {
    id, approval: { result: 'required' }, title, safety: options.danger ? 'danger' as const : 'safe' as const,
    ...(id === 'session_presets.delete' || id === 'session_presets.legacy.convert' || id === 'session_presets.legacy.resolve_conflict'
      ? { approvalPolicy: { uiConfirmation: 'policy' as const } } : {}),
    sideEffectClass: options.read ? 'read' as const : 'write' as const,
    requiredAuthority: 'account_automation' as const,
    executionPlacement: options.placement ?? 'account', placements: [],
    surfaces: { ui: true, cli: !client, agent: true, mcp: !client, voice: options.voice ?? false, rpc: !client },
    ...(!client ? {
      bindings: { rpcMethod: id, mcpToolName: toolName, ...(options.voice ? { voiceClientToolName: toolName } : {}) },
    } : {}),
    inputSchema: inputs[id], outputSchema: outputs[id],
    projectObservationInput: projectProfileObservation, projectObservationOutput: projectProfileObservation,
    // Profile content is private: the authenticated approval reviews the exact saved definition,
    // while shared observers continue receiving only the identity/outcome projection above.
    approvalPresentation: { summary: () => null, projectInput: input => input },
    inputHints: { description: summary, fields: [] },
    ...(!client ? { cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' as const }],
    } } : {}),
  } satisfies ProfileActionSpec<TId>;
}

function createProfileActionSpecsV1() {
  return [
  profileSpec('session_presets.read', 'Read session preset',
    'See one session preset and what it sets for the sessions it starts.', { read: true, voice: true }),
  profileSpec('session_presets.search', 'Search session presets',
    'Find session presets by name.', { read: true, voice: true }),
  profileSpec('session_presets.select', 'Select session preset',
    'Choose the session preset new sessions start with.', {}),
  profileSpec('session_presets.create', 'Create session preset',
    'Add a session preset: a saved setup of agent, environment and permissions for starting sessions.', {}),
  profileSpec('session_presets.edit', 'Open session preset editor',
    'Open a session preset in its editor.', { placement: 'client' }),
  profileSpec('session_presets.save', 'Save session preset',
    'Save changes to a session preset.', {}),
  profileSpec('session_presets.duplicate', 'Duplicate session preset',
    'Make a copy of a session preset to adjust.', {}),
  profileSpec('session_presets.enabled.set', 'Turn session preset on or off',
    'Show or hide a session preset where sessions are started, without deleting it.', {}),
  profileSpec('session_presets.favorite.set', 'Favorite session preset',
    'Keep a session preset at the top of the list, or stop doing so.', {}),
  profileSpec('session_presets.delete', 'Delete session preset',
    'Remove a session preset. Sessions already started with it keep running.', { danger: true }),
  profileSpec('session_presets.secrets.select', 'Select session preset secret',
    'Choose which saved secret a session preset uses for one of its values.', { danger: true }),
  profileSpec('session_presets.legacy.preview', 'Preview profile from an earlier version',
    'See what a profile from an earlier version of Happier would become as a session preset, without changing anything.', { read: true, placement: 'machine' }),
  profileSpec('session_presets.legacy.convert', 'Convert profile from an earlier version',
    'Turn a profile from an earlier version of Happier into a session preset.', { danger: true, placement: 'machine' }),
  profileSpec('session_presets.legacy.resolve_conflict', 'Resolve profile conversion conflict',
    'Choose what to keep when a converted profile clashes with a session preset you already have.', { danger: true, placement: 'machine' }),
  profileSpec('session_presets.draft.discard', 'Discard session preset draft',
    'Throw away unsaved changes to a session preset.', { placement: 'client' }),
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const PROFILE_ACTION_SPECS_V1: ReturnType<typeof createProfileActionSpecsV1> = lazyActionSpecArray(createProfileActionSpecsV1);


function createProfilePublicationActionSpecs() {
  return Object.freeze([
  {
    id: 'session_presets.publish', executionPlacement: 'account', approval: {result: 'required'}, title: 'Publish session preset', safety: 'danger',
    placements: [], bindings: { rpcMethod: 'session_presets.publish', mcpToolName: 'session_presets_publish' },
    requiredAuthority: 'account_automation', sideEffectClass: 'write',
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: true },
    inputSchema: LaunchProfilePublishInputV1Schema, outputSchema: LaunchProfilePublishOutputV1Schema,
    inputHints: { description: 'Make a session preset ready to share with a Team. Its secrets stay with you.', title: 'Publish session preset', fields: [
      { path: 'presetId', title: 'Session preset id', widget: 'text', required: true },
    ] },
    cli: { acceptsServerId: true, commands: [{ path: ['session_presets', 'publish'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const PROFILE_PUBLICATION_ACTION_SPECS: ReturnType<typeof createProfilePublicationActionSpecs> = lazyActionSpecArray(createProfilePublicationActionSpecs);

