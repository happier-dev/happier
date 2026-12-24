import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { parseSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { AcpCatalogDefinitionV1Schema, type AcpCatalogDefinitionV1 } from '../../acp/catalog/catalogSchemasV1.js';
import { listSelectedProviderSessionGrantsV1, SelectedProviderConnectionV1Schema, type selectProviderConnectionForActionV1 } from '../../providers/connections/selectedConnectionV1.js';
import type { SessionModelSelection } from '../../providers/selection/v2.js';
import { readSessionModelSelectionProviderConnectionId } from '../../providers/selection/v2.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { AiLaunchProfileV1Schema, isLaunchProfileV2, type AiLaunchProfile } from '../../profiles/read.js';
import { listSecretReferenceOverlayV1BindingNames, readLaunchValuesPresetIdV1, readSecretReferenceOverlayV1Reference,
  type AdmittedPresetSecretBindingsV1, type SavedSecretReferenceV1, type SecretReferenceOverlayV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN } from '../../profiles/environmentVariables.js';
import { listValueRefSecretIdsV1 } from '../../valueRefs/valueRefV1.js';

type ProfileEnvironmentVariable = Readonly<{ name: string; value: string; isSecret?: boolean | undefined }>;

function listProfileEnvironmentVariables(profile: AiLaunchProfile): readonly ProfileEnvironmentVariable[] {
  return isLaunchProfileV2(profile) ? profile.extraEnvironmentVariables : profile.environmentVariables;
}

/** A `${NAME}` reference names where a value comes from; only a literal is a secret value. */
function isLiteralSecret(variable: ProfileEnvironmentVariable): boolean {
  return (variable.isSecret ?? SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN.test(variable.name)) && variable.value !== '' && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/u.test(variable.value);
}

function isLiteralAgentSecret(name: string, value: AcpCatalogDefinitionV1['env'][string]): boolean {
  return SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)
    && (value.t === 'literal' ? value.v !== '' : value.t === 'template' && listValueRefSecretIdsV1(value).length === 0);
}

/** Facts of the requester's own catalog row. They address that Account, so they stay on its device. */
const PROFILE_SOURCE_FIELDS = ['artifactId', 'secretBindings', 'shared', 'viewOnly', 'revision', 'enabled',
  'promptStack', 'skillSeeds', 'profileRecordRevision'] as const satisfies readonly (keyof AiLaunchProfile)[];

/**
 * What a Session on another person's Machine can't read from its requester's Account: the selected custom
 * Agent's catalog entry, the selected launch profile and the selected Provider connection. None carries a
 * secret value; the connection names its keys by reference, and selected secrets reach the Session as its own grants.
 */
export const RestrictedSessionStartValuesV1Schema = lazyZodSchema(() => z.strictObject({
  agent: z.optional(AcpCatalogDefinitionV1Schema.check(z.refine(
    agent => Object.values(agent.env).every(value => listValueRefSecretIdsV1(value).length === 0),
    'Start values carry no Saved Secret reference'), z.refine(
    agent => !Object.entries(agent.env).some(([name, value]) => isLiteralAgentSecret(name, value)), 'Start values carry no secret value'))),
  launchProfile: z.optional(AiLaunchProfileV1Schema.check(
    z.refine(profile => PROFILE_SOURCE_FIELDS.every(field => profile[field] === undefined), 'Start values carry only the profile body'),
    z.refine(profile => !listProfileEnvironmentVariables(profile).some(isLiteralSecret), 'Start values carry no secret value'))),
  provider: z.optional(SelectedProviderConnectionV1Schema.check(
    z.refine(selected => selected.credentials === undefined, 'Start values carry no secret value'))),
}));
export type RestrictedSessionStartValuesV1 = Readonly<z.infer<typeof RestrictedSessionStartValuesV1Schema>>;

export type PreparedRestrictedSessionStartV1 = Readonly<{
  ok: true;
  startValues?: RestrictedSessionStartValuesV1;
  /** The complete secret selection of this start, with the defaults its profile and Agent name. */
  secretReferenceOverlay?: SecretReferenceOverlayV1;
}>;

function refuse(errorCode: string, error: string, details: Readonly<Record<string, unknown>>): ActionExecuteFailure {
  return { ok: false, errorCode, error, effectAttempted: false, details };
}

function refuseSavedSecret(name: string, reason: 'not_shareable' | 'unavailable' | 'literal' | 'conflict' | 'missing'): ActionExecuteFailure {
  const errors = {
    not_shareable: `The saved secret for '${name}' can't be sent to another person's Machine. Save it again in Saved Secrets, then select it.`,
    unavailable: `The saved secret for '${name}' is unavailable.`,
    literal: `'${name}' is a secret written as plain text. Use a saved secret for it to start on another person's Machine.`,
    conflict: `The preset and the Agent select different saved secrets for '${name}'.`,
    missing: `Select a saved secret for '${name}' to start on another person's Machine.`,
  };
  return refuse('saved_secret_unavailable', errors[reason], { name, reason });
}

/**
 * Prepares one start on another person's Machine, on the requester's device and before anything is created
 * or sealed. It reads a catalog only for a start that selected something from it.
 */
export async function prepareRestrictedSessionStartV1(input: Readonly<{
  spawnInput: Readonly<{
    agentTarget?: AgentExecutionTargetV1 | undefined;
    profileId?: string | null | undefined;
    secretReferenceOverlay?: SecretReferenceOverlayV1 | undefined;
    environmentVariables?: Readonly<Record<string, string>> | undefined;
    modelSelection?: SessionModelSelection | undefined;
  }>;
  /** The references this start was admitted with. They name the Preset when it is a Crew row's. */
  admittedPreset?: AdmittedPresetSecretBindingsV1 | undefined;
  readAgentDefinition(definitionId: string): Promise<AcpCatalogDefinitionV1 | null>;
  readLaunchProfile(profileId: string): Promise<AiLaunchProfile | null>;
  /** The requester's own connection as the addressed Machine may see it. */
  selectProviderConnection?(connectionId: string): Promise<ReturnType<typeof selectProviderConnectionForActionV1>>;
  /** One fresh observation of the selected Profile and Agent defaults. Unavailable resources are absent. */
  readSavedSecretRevisions(resourceIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
}>): Promise<PreparedRestrictedSessionStartV1 | ActionExecuteFailure> {
  const { spawnInput } = input;
  const bindings: Record<string, SavedSecretReferenceV1> = {};
  const overlay = spawnInput.secretReferenceOverlay;
  for (const name of overlay ? listSecretReferenceOverlayV1BindingNames(overlay) : []) {
    const reference = readSecretReferenceOverlayV1Reference(overlay!, name)!;
    if (reference.revision === undefined || parseSavedSecretRefV1(reference.ref).kind !== 'shared_resource') {
      return refuseSavedSecret(name, 'not_shareable');
    }
    bindings[name] = reference;
  }
  const defaults = new Map<string, { ref: string; resourceId: string }>();
  const selectDefault = (name: string, ref: string): ActionExecuteFailure | null => {
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind !== 'shared_resource') return refuseSavedSecret(name, 'not_shareable');
    defaults.set(name, { ref, resourceId: parsed.resourceId });
    return null;
  };

  let refusal: ActionExecuteFailure | null = null;
  let launchProfile: AiLaunchProfile | undefined;
  const profileId = readLaunchValuesPresetIdV1({ admittedPreset: input.admittedPreset, profileId: spawnInput.profileId });
  if (profileId) {
    const refuseProfile = (error: string) => refuse('profile_launch_unavailable', error, { profileId });
    const selected = await input.readLaunchProfile(profileId);
    if (!selected || selected.id !== profileId) return refuseProfile(`Preset '${profileId}' is unavailable.`);
    const libraryParts = [...(selected.promptStack?.length ? ['instructions'] : []), ...(selected.skillSeeds?.length ? ['skills'] : [])];
    if (libraryParts.length > 0) {
      return refuseProfile(`Preset '${selected.name}' adds ${libraryParts.join(' and ')} from your library, which another person's Machine can't read.`);
    }
    const literal = listProfileEnvironmentVariables(selected).find(isLiteralSecret);
    if (literal) return refuseSavedSecret(literal.name, 'literal');
    for (const requirement of selected.envVarRequirements ?? []) {
      const { name } = requirement;
      if ((requirement.kind ?? 'secret') !== 'secret' || Object.hasOwn(bindings, name) || defaults.has(name)) continue;
      const ref = selected.secretBindings?.[name];
      if (ref) {
        refusal = selectDefault(name, ref);
      } else if (requirement.required && !spawnInput.environmentVariables?.[name]) {
        refusal = refuseSavedSecret(name, 'missing');
      }
      if (refusal) break;
    }
    launchProfile = Object.fromEntries(Object.entries(selected).filter(([field]) =>
      !PROFILE_SOURCE_FIELDS.some(source => source === field))) as AiLaunchProfile;
  }

  let agent: AcpCatalogDefinitionV1 | undefined;
  const definitionId = spawnInput.agentTarget?.definitionId;
  // Read the selected Agent before the batch so a shared default is observed only once.
  // Earlier Profile defaults retain their refusal precedence over the Agent lookup.
  let agentReadFailure: { error: unknown } | undefined;
  if (definitionId && !refusal) {
    try {
      const definition = await input.readAgentDefinition(definitionId);
      if (!definition || definition.id !== definitionId) {
        refusal = refuse('ACP_CATALOG_UNAVAILABLE', 'The selected custom Agent is unavailable.', { definitionId });
      } else {
        const env: AcpCatalogDefinitionV1['env'] = {};
        for (const [name, value] of Object.entries(definition.env)) {
          if (isLiteralAgentSecret(name, value)) { refusal = refuseSavedSecret(name, 'literal'); break; }
          if (listValueRefSecretIdsV1(value).length === 0) { env[name] = value; continue; }
          // The grant arrives as the variable itself, so a secret inside a longer value has no carrier.
          if (value.t !== 'savedSecret') { refusal = refuseSavedSecret(name, 'not_shareable'); break; }
          const existingRef = Object.hasOwn(bindings, name) ? bindings[name]!.ref : defaults.get(name)?.ref;
          if (existingRef) {
            if (existingRef !== value.secretId) { refusal = refuseSavedSecret(name, 'conflict'); break; }
            continue;
          }
          refusal = selectDefault(name, value.secretId);
          if (refusal) break;
        }
        agent = { ...definition, env };
      }
    } catch (error) {
      agentReadFailure = { error };
    }
  }

  let provider: RestrictedSessionStartValuesV1['provider'];
  const model = spawnInput.modelSelection?.ref;
  const connectionId = spawnInput.modelSelection && readSessionModelSelectionProviderConnectionId(spawnInput.modelSelection);
  if (model && connectionId && !refusal && input.selectProviderConnection) {
    const selection = await input.selectProviderConnection(connectionId);
    if (!selection.ok) return refuse(selection.error.code, selection.error.code, selection.error);
    const selected = selection.selectedProviderConnection;
    // The Machine can't ask this person's Account which models it offered, so the picked one travels with it.
    const saved = selected.catalog.manualModelsByConnectionId[connectionId] ?? [];
    provider = { ...selected, catalog: { ...selected.catalog, manualModelsByConnectionId: {
      [connectionId]: saved.some(row => row.id === model.modelId) ? saved : [...saved, { id: model.modelId, addedAt: 0 }] } } };
    // Its key goes only where this person enabled it. Elsewhere the Machine refuses the start and says so.
    for (const { name, ref } of selected.catalog.machineGrants.length ? listSelectedProviderSessionGrantsV1(provider) : []) {
      refusal ??= selectDefault(name, ref);
    }
  }

  // A reviewed selection supplies the revision wherever the same resource is used.
  const reviewedRevisions = new Map<string, number>();
  for (const binding of Object.values(bindings)) {
    if (!reviewedRevisions.has(binding.ref)) reviewedRevisions.set(binding.ref, binding.revision!);
  }
  const unresolved = new Set<string>();
  for (const { ref, resourceId } of defaults.values()) {
    if (!reviewedRevisions.has(ref)) unresolved.add(resourceId);
  }
  const revisions = unresolved.size > 0 ? await input.readSavedSecretRevisions([...unresolved]) : null;
  for (const [name, { ref, resourceId }] of defaults) {
    const revision = reviewedRevisions.get(ref) ?? revisions?.get(resourceId);
    if (revision === undefined) return refuseSavedSecret(name, 'unavailable');
    bindings[name] = { ref, revision };
  }
  if (refusal) return refusal;
  if (agentReadFailure) throw agentReadFailure.error;

  return { ok: true,
    ...(agent || launchProfile || provider ? { startValues: RestrictedSessionStartValuesV1Schema.parse({
      ...(agent ? { agent } : {}), ...(launchProfile ? { launchProfile } : {}), ...(provider ? { provider } : {}) }) } : {}),
    ...(Object.keys(bindings).length > 0 ? { secretReferenceOverlay: { v: 1, bindings } } : {}) };
}
