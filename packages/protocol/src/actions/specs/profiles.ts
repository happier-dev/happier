import { ARTIFACT_OWNER_INPUT_HINT } from './artifactOwnerInputHint.js';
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
  danger?: boolean; read?: boolean; placement?: 'account' | 'machine' | 'client'; voice?: boolean; titleKey?: string;
}>): ProfileActionSpec<TId> {
  const client = options.placement === 'client';
  const toolName = id.replaceAll('.', '_');
  return {
    id, approval: { result: 'required' }, title, ...(options.titleKey ? { titleKey: options.titleKey } : {}), safety: options.danger ? 'danger' as const : 'safe' as const,
    ...(id === 'launch_profiles.delete' || id === 'launch_profiles.legacy.convert' || id === 'launch_profiles.legacy.resolve_conflict'
      ? { approvalPolicy: { uiConfirmation: 'policy' as const } } : {}),
    sideEffectClass: options.read ? 'read' as const : 'write' as const, changesAccount: !options.read,
    // A saved profile carries the literal environment values a person entered.
    ...(options.read ? { returnsContent: id === 'launch_profiles.read' ? 'environment_values' as const : 'none' as const } : {}),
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
    // An explicit field would hide the rest of the definition from its approval, so the owner is described here.
    inputHints: { description: id === 'launch_profiles.create' ? `${summary} owner: ${ARTIFACT_OWNER_INPUT_HINT.description}` : summary, fields: [] },
    ...(!client ? { cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' as const }],
    } } : {}),
  } satisfies ProfileActionSpec<TId>;
}

function createProfileActionSpecsV1() {
  return [
  profileSpec('launch_profiles.read', 'Read preset',
    'See one preset and what it sets for the sessions it starts.', { read: true, voice: true }),
  profileSpec('launch_profiles.search', 'Search presets',
    'Find presets by name.', { titleKey: 'profilesPage.searchPlaceholder', read: true, voice: true }),
  profileSpec('launch_profiles.select', 'Select preset',
    'Choose the preset new sessions start with.', {}),
  profileSpec('launch_profiles.create', 'Create preset',
    'Add a preset: a saved setup of agent, environment and permissions for starting sessions.', {}),
  profileSpec('launch_profiles.edit', 'Open preset editor',
    'Open a preset in its editor.', { placement: 'client' }),
  profileSpec('launch_profiles.save', 'Save preset',
    'Save changes to a preset.', {}),
  profileSpec('launch_profiles.duplicate', 'Duplicate preset',
    'Make a copy of a preset to adjust.', {}),
  profileSpec('launch_profiles.enabled.set', 'Turn preset on or off',
    'Show or hide a preset where sessions are started, without deleting it.', {}),
  profileSpec('launch_profiles.favorite.set', 'Favorite preset',
    'Keep a preset at the top of the list, or stop doing so.', {}),
  profileSpec('launch_profiles.delete', 'Delete preset',
    'Remove a preset. Sessions already started with it keep running.', { danger: true }),
  profileSpec('launch_profiles.secrets.select', 'Select preset secret',
    'Choose which saved secret a preset uses for one of its values.', { danger: true }),
  profileSpec('launch_profiles.legacy.preview', 'Preview profile from an earlier version',
    'See what a profile from an earlier version of Happier would become as a preset, without changing anything.', { read: true, placement: 'machine' }),
  profileSpec('launch_profiles.legacy.convert', 'Convert profile from an earlier version',
    'Turn a profile from an earlier version of Happier into a preset.', { danger: true, placement: 'machine' }),
  profileSpec('launch_profiles.legacy.resolve_conflict', 'Resolve profile conversion conflict',
    'Choose what to keep when a converted profile clashes with a preset you already have.', { danger: true, placement: 'machine' }),
  profileSpec('launch_profiles.draft.discard', 'Discard preset draft',
    'Throw away unsaved changes to a preset.', { placement: 'client' }),
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const PROFILE_ACTION_SPECS_V1: ReturnType<typeof createProfileActionSpecsV1> = lazyActionSpecArray(createProfileActionSpecsV1);


function createProfilePublicationActionSpecs() {
  return Object.freeze([
  {
    id: 'launch_profiles.publish', executionPlacement: 'account', approval: {result: 'required'}, title: 'Publish preset', safety: 'danger',
    placements: [], bindings: { rpcMethod: 'launch_profiles.publish', mcpToolName: 'launch_profiles_publish' },
    requiredAuthority: 'account_automation', sideEffectClass: 'write', changesAccount: true,
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: true },
    inputSchema: LaunchProfilePublishInputV1Schema, outputSchema: LaunchProfilePublishOutputV1Schema,
    inputHints: { description: 'Make a preset ready to share with a Team. Its secrets stay with you.', title: 'Publish preset', fields: [
      { path: 'profileId', title: 'Preset id', widget: 'text', required: true },
    ] },
    cli: { acceptsServerId: true, commands: [{ path: ['launch_profiles', 'publish'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const PROFILE_PUBLICATION_ACTION_SPECS: ReturnType<typeof createProfilePublicationActionSpecs> = lazyActionSpecArray(createProfilePublicationActionSpecs);

