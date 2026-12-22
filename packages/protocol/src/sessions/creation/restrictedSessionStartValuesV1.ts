import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { parseSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { AcpCatalogDefinitionV1Schema, type AcpCatalogDefinitionV1 } from '../../acp/catalog/catalogSchemasV1.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { AiLaunchProfileV1Schema, isLaunchProfileV2, type AiLaunchProfile } from '../../profiles/read.js';
import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference,
  type SavedSecretReferenceV1, type SecretReferenceOverlayV1 } from '../../profiles/secretReferenceOverlayV1.js';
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
 * Agent's catalog entry and the selected launch profile. Neither carries a secret value or a secret
 * reference; selected secrets reach the Session as its own grants.
 */
export const RestrictedSessionStartValuesV1Schema = lazyZodSchema(() => z.strictObject({
  agent: z.optional(AcpCatalogDefinitionV1Schema.check(z.refine(
    agent => Object.values(agent.env).every(value => listValueRefSecretIdsV1(value).length === 0),
    'Start values carry no Saved Secret reference'), z.refine(
    agent => !Object.entries(agent.env).some(([name, value]) => isLiteralAgentSecret(name, value)), 'Start values carry no secret value'))),
  launchProfile: z.optional(AiLaunchProfileV1Schema.check(
    z.refine(profile => PROFILE_SOURCE_FIELDS.every(field => profile[field] === undefined), 'Start values carry only the profile body'),
    z.refine(profile => !listProfileEnvironmentVariables(profile).some(isLiteralSecret), 'Start values carry no secret value'))),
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
    conflict: `The launch profile and the Agent select different saved secrets for '${name}'.`,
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
  }>;
  readAgentDefinition(definitionId: string): Promise<AcpCatalogDefinitionV1 | null>;
  readLaunchProfile(profileId: string): Promise<AiLaunchProfile | null>;
  /** The current revision of one of this Account's Saved Secret resources, or null when it can't be read. */
  readSavedSecretRevision(ref: string): Promise<number | null>;
  /** One fresh observation of the exact unresolved Profile defaults. Unavailable references are absent. */
  readSavedSecretRevisions?(resourceIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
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
  const selectDefault = async (name: string, ref: string, revisions?: ReadonlyMap<string, number>): Promise<ActionExecuteFailure | null> => {
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind !== 'shared_resource') return refuseSavedSecret(name, 'not_shareable');
    // One resource reaches a Session at one revision, so a reviewed selection of it decides.
    const revision = Object.values(bindings).find(selected => selected.ref === ref)?.revision
      ?? (revisions ? revisions.get(parsed.resourceId) ?? null : await input.readSavedSecretRevision(ref));
    if (revision === null) return refuseSavedSecret(name, 'unavailable');
    bindings[name] = { ref, revision };
    return null;
  };

  let launchProfile: AiLaunchProfile | undefined;
  if (spawnInput.profileId) {
    const profileId = spawnInput.profileId;
    const refuseProfile = (error: string) => refuse('profile_launch_unavailable', error, { profileId });
    const selected = await input.readLaunchProfile(profileId);
    if (!selected || selected.id !== profileId) return refuseProfile(`Launch profile '${profileId}' is unavailable.`);
    const libraryParts = [...(selected.promptStack?.length ? ['instructions'] : []), ...(selected.skillSeeds?.length ? ['skills'] : [])];
    if (libraryParts.length > 0) {
      return refuseProfile(`Launch profile '${selected.name}' adds ${libraryParts.join(' and ')} from your library, which another person's Machine can't read.`);
    }
    const literal = listProfileEnvironmentVariables(selected).find(isLiteralSecret);
    if (literal) return refuseSavedSecret(literal.name, 'literal');
    const defaults = new Map<string, { ref: string; resourceId: string }>();
    let profileRefusal: ActionExecuteFailure | undefined;
    for (const requirement of selected.envVarRequirements ?? []) {
      const { name } = requirement;
      if ((requirement.kind ?? 'secret') !== 'secret' || Object.hasOwn(bindings, name) || defaults.has(name)) continue;
      const ref = selected.secretBindings?.[name];
      if (ref) {
        const parsed = parseSavedSecretRefV1(ref);
        if (parsed.kind !== 'shared_resource') {
          profileRefusal = refuseSavedSecret(name, 'not_shareable');
          break;
        }
        defaults.set(name, { ref, resourceId: parsed.resourceId });
      } else if (requirement.required && !spawnInput.environmentVariables?.[name]) {
        profileRefusal = refuseSavedSecret(name, 'missing');
        break;
      }
    }
    const reviewedRefs = new Set(Object.values(bindings).map(binding => binding.ref));
    const unresolved = new Set([...defaults.values()].filter(({ ref }) => !reviewedRefs.has(ref)).map(({ resourceId }) => resourceId));
    const revisions = unresolved.size > 1 ? await input.readSavedSecretRevisions?.([...unresolved]) : undefined;
    // Report the first failing requirement in Profile order, including a withdrawal before a later missing selection.
    for (const [name, { ref }] of defaults) {
      const refusal = await selectDefault(name, ref, revisions);
      if (refusal) return refusal;
    }
    if (profileRefusal) return profileRefusal;
    launchProfile = Object.fromEntries(Object.entries(selected).filter(([field]) =>
      !PROFILE_SOURCE_FIELDS.some(source => source === field))) as AiLaunchProfile;
  }

  let agent: AcpCatalogDefinitionV1 | undefined;
  const definitionId = spawnInput.agentTarget?.definitionId;
  if (definitionId) {
    const refuseAgent = (error: string) => refuse('ACP_CATALOG_UNAVAILABLE', error, { definitionId });
    const definition = await input.readAgentDefinition(definitionId);
    if (!definition || definition.id !== definitionId) return refuseAgent('The selected custom Agent is unavailable.');
    const env: AcpCatalogDefinitionV1['env'] = {};
    for (const [name, value] of Object.entries(definition.env)) {
      if (isLiteralAgentSecret(name, value)) return refuseSavedSecret(name, 'literal');
      const refs = listValueRefSecretIdsV1(value);
      if (refs.length === 0) { env[name] = value; continue; }
      // The grant arrives as the variable itself, so a secret inside a longer value has no carrier.
      if (value.t !== 'savedSecret') return refuseSavedSecret(name, 'not_shareable');
      if (Object.hasOwn(bindings, name)) {
        if (bindings[name]!.ref !== value.secretId) return refuseSavedSecret(name, 'conflict');
        continue;
      }
      const refusal = await selectDefault(name, value.secretId);
      if (refusal) return refusal;
    }
    agent = { ...definition, env };
  }

  return { ok: true,
    ...(agent || launchProfile ? { startValues: RestrictedSessionStartValuesV1Schema.parse({
      ...(agent ? { agent } : {}), ...(launchProfile ? { launchProfile } : {}) }) } : {}),
    ...(Object.keys(bindings).length > 0 ? { secretReferenceOverlay: { v: 1, bindings } } : {}) };
}
