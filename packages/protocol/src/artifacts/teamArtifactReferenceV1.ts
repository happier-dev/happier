import { getBuiltInApprovalProfileV1, parseApprovalProfileIdV1 } from '../actions/approvalProfiles.js';
import { parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { getBuiltInBackendProfile } from '../profiles/builtInBackendProfiles.js';
import { sameStrictJsonValue } from '../json/sameStrictJsonValue.js';
import type { LaunchProfileV2 } from '../profiles/v2/schema.js';
import { readBuiltInSessionPreset } from '../profiles/visibilityV1.js';
import { BUILT_IN_ROLES_V1 } from '../prompts/roles/builtInRolesV1.js';
import type { RoleArtifactV1, RoleEngineV1 } from '../prompts/roles/roleArtifactV1.js';
import type { RoleInstructionsV1 } from '../prompts/roles/roleInstructionsV1.js';
import type { SessionSetupBodyV1 } from '../sessions/creation/sessionSetupBodyV1.js';
import type { CrewArtifactV1, CrewRowV1 } from '../sessions/crews/crewArtifactV1.js';
import type { SessionInitialTriggerV1 } from '../workflows/triggers/workflowTriggerActionsV1.js';
import { parseWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import { workflowChildLists, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStepSelectionV1 } from '../workflows/workflowV1.js';
import type { ArtifactActionResultV1 } from './artifactActionsV1.js';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, CREW_ARTIFACT_KIND_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, PROMPT_BUNDLE_ARTIFACT_KIND_V2,
  PROMPT_DOC_ARTIFACT_KIND_V2, ROLE_ARTIFACT_KIND_V1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from './artifactKindV1.js';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from './artifactListPageV1.js';
import { isPersonalTarget } from './portableStartArtifactsV1.js';

type Path = readonly (string | number)[];
export type TeamReferenceKindV1 = 'role' | 'preset' | 'crew' | 'workflow' | 'prompt' | 'skill' | 'approvalProfile' | 'agent' | 'model'
  | 'account' | 'environmentVariable' | 'savedSecret' | 'teamCredential' | 'session';
/** A choice in an item that may exist only for its author. `document` is what it names; without one the choice itself is personal. */
export type TeamArtifactReferenceV1 = Readonly<{ path: Path; what: TeamReferenceKindV1; title?: string; repair?: ReferenceRepair; document?: Readonly<{ id: string; kind: string; serverId?: string; forStart?: true }> }>;
type ReferenceEdit = 'prompt' | 'presetSetup' | 'crewSetup' | 'crewRole' | 'secretBinding';
type ReferenceRepair = Readonly<{ omit: Path; edit?: ReferenceEdit }>;
type ReferenceDetail = Readonly<{ id?: string; kind?: string; title?: string; repair?: ReferenceRepair; serverId?: string; forStart?: true }>;
type Add = (path: Path, what: TeamReferenceKindV1, detail?: ReferenceDetail) => void;

function addRole(add: Add, path: Path, roleId: string | null | undefined, repair?: ReferenceRepair) {
  if (roleId && !Object.hasOwn(BUILT_IN_ROLES_V1, roleId) && !roleId.startsWith('plugin:')) add(path, 'role', { id: roleId, kind: ROLE_ARTIFACT_KIND_V1, repair });
}
function addApprovalProfile(add: Add, path: Path, reference: string | null | undefined) {
  const id = parseApprovalProfileIdV1(reference).profileId;
  if (id && !getBuiltInApprovalProfileV1(id)) add(path, 'approvalProfile', { id, kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1 });
}
function addPreset(add: Add, path: Path, id: string | null | undefined, repair?: ReferenceRepair, title?: string) {
  if (id && !readBuiltInSessionPreset(id) && !getBuiltInBackendProfile(id)) add(path, 'preset', { id, kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, repair, title });
}
function addWorkflow(add: Add, path: Path, ref: string, omit: Path) {
  const parsed = parseWorkflowDefinitionRefV1(ref);
  if (parsed?.kind === 'artifact') add(path, 'workflow', { id: parsed.artifactId, kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, repair: { omit } });
}
function addAgentTargetKey(add: Add, path: Path, key: string | undefined) {
  if (key && isPersonalTarget(key)) add(path, 'agent');
}
function addModel(add: Add, path: Path, ref: NonNullable<WorkflowStepSelectionV1['modelSelection']>['ref'] | undefined, teamId: string) {
  if (!ref) return;
  if (isPersonalTarget(ref.agentTargetKey) || ('source' in ref ? ref.source === 'account_provider_connection' || ref.source === 'team_resource' && ref.teamId !== teamId
    : ref.providerConnectionId !== null)) add(path, 'model');
}
function addEngine(add: Add, path: Path, engine: RoleEngineV1 | undefined) {
  if (engine && isPersonalTarget(engine.agentTargetKey)) {
    add([...path, 'agentTargetKey'], 'agent', { repair: { omit: path } });
  }
  if (engine?.providerConnectionId) add([...path, 'providerConnectionId'], 'model');
}
function addInstructions(add: Add, path: Path, instructions: RoleInstructionsV1) {
  instructions.forEach((entry, index) => {
    if (entry.kind === 'reference') add([...path, index, 'ref'], entry.ref.kind === 'doc' ? 'prompt' : 'skill', {
      id: entry.ref.artifactId, kind: entry.ref.kind === 'doc' ? PROMPT_DOC_ARTIFACT_KIND_V2 : PROMPT_BUNDLE_ARTIFACT_KIND_V2,
      repair: { omit: [...path, index], edit: 'prompt' }, serverId: entry.ref.serverId,
    });
  });
}
function addAutomations(add: Add, path: Path, automations: readonly SessionInitialTriggerV1[] | undefined, teamId: string) {
  automations?.forEach(({ target, approvalProfileId }, index) => {
    addApprovalProfile(add, [...path, index, 'approvalProfileId'], approvalProfileId);
    if (target.kind === 'inline') addWorkflowDefinition(add, [...path, index, 'target', 'definition'], target.definition, teamId);
    else addWorkflow(add, [...path, index, 'target', 'ref'], target.ref, [...path, index]);
  });
}

function addSessionSetup(add: Add, path: Path, setup: SessionSetupBodyV1, teamId: string) {
  addAgentTargetKey(add, [...path, 'preferredAgentTargetKey'], setup.preferredAgentTargetKey);
  for (const field of ['defaultPermissionModeByTargetKey', 'defaultPersistenceModeByTargetKey'] as const) {
    for (const key of Object.keys(setup[field])) addAgentTargetKey(add, [...path, field, key], key);
  }
  addModel(add, [...path, 'preferredModelSelection'], setup.preferredModelSelection?.ref, teamId);
  addApprovalProfile(add, [...path, 'approvalProfileId'], setup.approvalProfileId);
  setup.connectedAccounts?.forEach(({ choice }, index) => {
    // 'own' is each person's own default account, so it works for every member.
    if (choice.account === 'personal') add([...path, 'connectedAccounts', index, 'choice'], 'account', { repair: { omit: [...path, 'connectedAccounts', index] } });
  });
}

function addStepSelection(add: Add, path: Path, value: WorkflowStepSelectionV1, inlineRoles: ReadonlySet<string>, teamId: string) {
  if (!value.roleId || !inlineRoles.has(value.roleId)) addRole(add, [...path, 'roleId'], value.roleId);
  addPreset(add, [...path, 'profileId'], value.profileId);
  addApprovalProfile(add, [...path, 'approvalProfileId'], value.approvalProfileId);
  if (value.agentTarget?.definitionId !== undefined) add([...path, 'agentTarget'], 'agent');
  addModel(add, [...path, 'modelSelection'], value.modelSelection?.ref, teamId);
  for (const [serviceId, binding] of Object.entries(value.connectedServices?.bindingsByServiceId ?? {})) {
    if (binding.source === 'connected') add([...path, 'connectedServices', 'bindingsByServiceId', serviceId], 'account');
  }
  for (const name of Object.keys(value.environmentVariables ?? {})) {
    add([...path, 'environmentVariables', name], 'environmentVariable', { title: name });
  }
  value.teamCredentialBindings?.forEach((binding, index) => {
    if (binding.resourceId !== null && binding.teamId !== teamId) add([...path, 'teamCredentialBindings', index], 'teamCredential');
  });
  const overlay = [...path, 'secretReferenceOverlay'];
  for (const [name, binding] of Object.entries(value.secretReferenceOverlay?.bindings ?? {})) {
    if (parseSavedSecretRefV1(binding.ref).kind === 'personal') {
      add([...overlay, 'bindings', name], 'savedSecret', { title: name, repair: { omit: overlay, edit: 'secretBinding' } });
    }
  }
  if (value.conversation?.kind === 'existing_session') add([...path, 'conversation'], 'session');
}

function addWorkflowDefinition(add: Add, path: Path, definition: Pick<WorkflowDefinitionV1, 'defaults' | 'roles' | 'blocks' | 'onRunFailure' | 'alwaysAtEnd'>,
  teamId: string) {
  const inlineRoles = new Set(definition.roles?.flatMap(role => 'instructions' in role ? [role.roleId] : []));
  addStepSelection(add, [...path, 'defaults'], definition.defaults, inlineRoles, teamId);
  definition.roles?.forEach((role, index) => {
    const at = [...path, 'roles', index];
    if ('instructions' in role) addInstructions(add, [...at, 'instructions'], role.instructions);
    else addRole(add, [...at, 'roleId'], role.roleId, { omit: at });
    addEngine(add, [...at, 'engine'], role.engine);
  });
  const visit = (block: WorkflowBlock, at: Path) => {
    if ('execution' in block && block.execution) addStepSelection(add, [...at, 'execution'], block.execution, inlineRoles, teamId);
    if (block.kind === 'workflow') addWorkflow(add, [...at, 'workflowRef'], block.workflowRef, at);
    if (block.kind === 'loop' && block.repetition.kind === 'evaluate') visit(block.repetition.evaluator, [...at, 'repetition', 'evaluator']);
    for (const list of workflowChildLists(block)) list.blocks.forEach((child, index) => visit(child, [...at, ...list.path, index]));
  };
  for (const root of ['blocks', 'onRunFailure', 'alwaysAtEnd'] as const) {
    definition[root]?.forEach((block, index) => visit(block, [...path, root, index]));
  }
}

function collect(run: (add: Add) => void): TeamArtifactReferenceV1[] {
  const references: TeamArtifactReferenceV1[] = [];
  run((path, what, { id, kind, title, repair, serverId, forStart }: ReferenceDetail = {}) => {
    const document = id && kind ? { id, kind, ...(serverId === undefined ? {} : { serverId }), ...(forStart ? { forStart } : {}) } : undefined;
    references.push({ path, what, ...(title ? { title } : {}), ...(repair ? { repair } : {}), ...(document ? { document } : {}) });
  });
  return references;
}

export const collectWorkflowTeamReferencesV1 = (definition: WorkflowDefinitionV1, teamId: string) =>
  collect(add => addWorkflowDefinition(add, [], definition, teamId));
/** Review only choices introduced by this save, even when an existing choice moves to another field. */
export function collectAddedWorkflowTeamReferencesV1(
  saved: WorkflowDefinitionV1, next: WorkflowDefinitionV1, teamId: string, serverId?: string,
): TeamArtifactReferenceV1[] {
  const identity = (definition: WorkflowDefinitionV1, { document, path, what, title }: TeamArtifactReferenceV1) => {
    if (document) return { key: JSON.stringify([document.kind, document.id, document.serverId ?? serverId]), value: null };
    // Personal selections without an Artifact id are compared by their selected value.
    const value = path.reduce<unknown>((current, segment) =>
      current !== null && typeof current === 'object' && Object.hasOwn(current, segment)
        ? (current as Readonly<Record<string | number, unknown>>)[segment] : undefined, definition);
    return { key: JSON.stringify([what, title]), value };
  };
  const existing = new Map<string, unknown[]>();
  for (const reference of collectWorkflowTeamReferencesV1(saved, teamId)) {
    const { key, value } = identity(saved, reference);
    const values = existing.get(key);
    if (values) values.push(value);
    else existing.set(key, [value]);
  }
  return collectWorkflowTeamReferencesV1(next, teamId).filter(reference => {
    const { key, value } = identity(next, reference);
    return !existing.get(key)?.some(previous => sameStrictJsonValue(previous, value, { omitUndefinedObjectMembers: true }));
  });
}
export const collectRoleTeamReferencesV1 = (role: RoleArtifactV1, teamId: string) => collect(add => {
  addEngine(add, ['engine'], role.engine);
  addInstructions(add, ['instructions'], role.instructions);
  addAutomations(add, ['automations'], role.automations, teamId);
});
export const collectPresetTeamReferencesV1 = (preset: LaunchProfileV2, teamId: string) => collect(add => {
  addSessionSetup(add, [], preset, teamId);
  for (const key of Object.keys(preset.compatibilityByTargetKey)) addAgentTargetKey(add, ['compatibilityByTargetKey', key], key);
  preset.extraEnvironmentVariables.forEach((variable, index) => {
    add(['extraEnvironmentVariables', index], 'environmentVariable', { title: variable.name });
  });
  if (preset.startsAs?.kind === 'role') addRole(add, ['startsAs', 'roleId'], preset.startsAs.roleId, { omit: ['startsAs'] });
  if (preset.startsAs?.kind === 'crew') add(['startsAs', 'crewId'], 'crew', { id: preset.startsAs.crewId, kind: CREW_ARTIFACT_KIND_V1, forStart: true, repair: { omit: ['startsAs'] } });
  addAutomations(add, ['automations'], preset.automations, teamId);
});
export const collectCrewTeamReferencesV1 = (crew: CrewArtifactV1, teamId: string) => collect(add => {
  const row = ({ roleId, setup }: CrewRowV1, path: Path) => {
    addRole(add, [...path, 'roleId'], roleId, { omit: [...path, 'roleId'], edit: 'crewRole' });
    if (setup?.kind === 'preset') addPreset(add, [...path, 'setup'], setup.presetId, { omit: [...path, 'setup'], edit: 'presetSetup' }, setup.presetName);
    if (setup?.kind === 'crew') add([...path, 'setup'], 'crew', { id: setup.crewId, kind: CREW_ARTIFACT_KIND_V1, forStart: true,
      title: setup.crewName, repair: { omit: [...path, 'setup'], edit: 'crewSetup' } });
    if (setup?.kind === 'custom') addSessionSetup(add, [...path, 'setup', 'setup'], setup.setup, teamId);
  };
  if (crew.lead) row(crew.lead, ['lead']);
  crew.members.forEach((member, index) => row(member, ['members', index]));
});

type TeamReferenceRow = Pick<ArtifactActionResultV1<'artifact.list'>['items'][number],
  'artifactId' | 'availability' | 'sharedWithTeamScope'> & Readonly<{ header: Readonly<Record<string, unknown>> }>;

export type TeamReferenceChoice = Readonly<{ id: string; title: string }>;
export type UnreadableTeamReferenceV1 = TeamArtifactReferenceV1 & Readonly<{ replacements: readonly TeamReferenceChoice[] }>;

type ListTeamDocumentsV1 = (options: Readonly<{ sharedWithTeamId?: string; kinds: string[]; limit: number; cursor?: string }>)
  => Promise<Readonly<{ items: readonly TeamReferenceRow[]; nextCursor?: string }>>;

type ProjectedTeamReferenceChoice = TeamReferenceChoice & Readonly<{ kind: string; canStart: boolean }>;

function readChoice({ artifactId, header }: TeamReferenceRow): ProjectedTeamReferenceChoice | null {
  const id = header.kind === LAUNCH_PROFILE_ARTIFACT_KIND_V1 ? header.profileId : artifactId;
  if (typeof header.kind !== 'string' || typeof id !== 'string') return null;
  const title = [header.title, header.name].find(value => typeof value === 'string');
  return { kind: header.kind, id, title: typeof title === 'string' && title ? title : id,
    canStart: header.kind !== CREW_ARTIFACT_KIND_V1 || header.startable === true };
}

/** Project the whole-Team rows this maker can open from the Home’s Team-scoped Artifact list. */
export function readTeamArtifactReferenceChoiceV1(row: TeamReferenceRow): ReturnType<typeof readChoice> {
  return row.availability || (row.sharedWithTeamScope !== 'team' && row.sharedWithTeamScope !== 'team_and_group') ? null : readChoice(row);
}

/** Review one Team draft using the Home’s existing Artifact list. */
export async function reviewTeamArtifactReferencesV1(input: Readonly<{
  teamId: string;
  serverId?: string;
  references: readonly TeamArtifactReferenceV1[];
  list: ListTeamDocumentsV1;
}>): Promise<UnreadableTeamReferenceV1[]> {
  const { teamId, serverId, references, list } = input;
  const documentKey = ({ kind, id, serverId: referencedHome }: NonNullable<TeamArtifactReferenceV1['document']>) =>
    JSON.stringify([kind, id, referencedHome ?? serverId]);
  const pending = new Set(references.flatMap(({ document }) => document ? [documentKey(document)] : []));
  // Stops at the page that answers: `visit` returns true once nothing is missing.
  const visitRows = async (kinds: string[], sharedWithTeamId: string | undefined, visit: (row: TeamReferenceRow) => boolean) => {
    let cursor: string | undefined;
    if (kinds.length > 0) do {
      const page = await list({ kinds, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ...(sharedWithTeamId ? { sharedWithTeamId } : {}), ...(cursor ? { cursor } : {}) });
      if (page.items.some(visit)) return;
      cursor = page.nextCursor;
    } while (cursor);
  };
  const choices = new Map<string, Map<string, ProjectedTeamReferenceChoice>>();
  await visitRows([...new Set(references.flatMap(({ document }) => document ? [document.kind] : []))], teamId, row => {
    const choice = readTeamArtifactReferenceChoiceV1(row);
    if (!choice) return false;
    const { kind, id } = choice;
    let byKind = choices.get(kind);
    if (!byKind) choices.set(kind, byKind = new Map());
    byKind.set(id, choice);
    pending.delete(documentKey(choice));
    return pending.size === 0;
  });
  const unreadable = references.flatMap((reference): UnreadableTeamReferenceV1[] => {
    const { document } = reference;
    const available = document ? choices.get(document.kind) : undefined;
    if (document && !pending.has(documentKey(document))) return [];
    const replacements = [...available?.values() ?? []].flatMap(({ id, title, canStart }) =>
      document?.forStart && !canStart ? [] : [{ id, title }]);
    return [{ ...reference, replacements }];
  });
  // Name what the maker is asked about from their own list.
  const unnamed = new Map(unreadable.flatMap(({ document, title }) => document && !title ? [[document.id, document.kind] as const] : []));
  const names = new Map<string, string>();
  await visitRows([...new Set(unnamed.values())], undefined, row => {
    const own = readChoice(row);
    if (own && own.title !== own.id && unnamed.get(own.id) === own.kind) {
      names.set(own.id, own.title);
      unnamed.delete(own.id);
    }
    return unnamed.size === 0;
  });
  return unreadable.map(reference => {
    const title = reference.title ?? (reference.document && names.get(reference.document.id));
    return title ? { ...reference, title } : reference;
  });
}

/**
 * Changes the content offered by the maker. The kind still validates its own candidate before create.
 * A Crew row that loses its Role is titled by what it is: the Team never reads the name of a Role it can't open.
 */
export function applyTeamArtifactReferenceChoicesV1<T>(
  body: T, references: readonly UnreadableTeamReferenceV1[], selections: readonly (TeamReferenceChoice | null)[],
  rowTitles: Readonly<Record<CrewRowV1['as'], string>>,
): unknown {
  let next: unknown = body;
  // Resolve replacements first. Remove descendants before parents and siblings in reverse order to preserve array indices.
  for (const [index, reference] of references.entries()) {
    const choice = selections[index];
    if (choice) next = replaceAt(next, reference.path, current => {
      if (reference.repair?.edit === 'prompt' && typeof current === 'object' && current !== null && 'kind' in current) {
        return { kind: current.kind, artifactId: choice.id };
      }
      if (reference.repair?.edit === 'presetSetup') return { kind: 'preset', presetId: choice.id, presetName: choice.title };
      if (reference.repair?.edit === 'crewSetup') return { kind: 'crew', crewId: choice.id, crewName: choice.title };
      return choice.id;
    });
  }
  const omissions = references.filter((_, index) => selections[index] === null).reverse()
    .sort((a, b) => (b.repair?.omit ?? b.path).length - (a.repair?.omit ?? a.path).length);
  for (const reference of omissions) {
    if (reference.repair?.edit === 'crewRole') {
      next = replaceAt(next, reference.path.slice(0, -1), current => {
        if (typeof current !== 'object' || current === null || !('roleId' in current)) return current;
        const { roleId: _removed, ...row } = current;
        return { ...row, label: 'label' in row && row.label ? row.label
          : rowTitles['as' in row && row.as === 'subagent' ? 'subagent' : 'session'] };
      });
    } else if (reference.repair?.edit === 'secretBinding') {
      next = replaceAt(next, reference.repair.omit, current => {
        if (typeof current !== 'object' || current === null || !('bindings' in current)
          || typeof current.bindings !== 'object' || current.bindings === null) return current;
        const bindings: Record<string, unknown> = { ...current.bindings };
        delete bindings[String(reference.path.at(-1))];
        return Object.keys(bindings).length ? { ...current, bindings } : OMIT;
      });
    } else {
      next = replaceAt(next, reference.repair?.omit ?? reference.path, () => OMIT);
    }
  }
  return next;
}

const OMIT = Symbol('omit reference');
function replaceAt(
  value: unknown, path: Path, replace: (value: unknown) => unknown,
): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return replace(value);
  if (Array.isArray(value) && typeof key === 'number' && key in value) {
    const items: unknown[] = value.slice();
    const item = replaceAt(items[key], rest, replace);
    if (item === OMIT) items.splice(key, 1);
    else items[key] = item;
    return items;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.hasOwn(value, key)) return value;
  const object: Record<string | number, unknown> = { ...value };
  const entry = replaceAt(object[key], rest, replace);
  if (entry === OMIT) delete object[key];
  else object[key] = entry;
  return object;
}
