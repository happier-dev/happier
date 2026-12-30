import { qualifiedPurposeKey } from '../connect/connectedAccountPurposeBindings.js';
import { withoutNamedConnectedAccountAlternatives, type QualifiedConnectedAccountPurposeV1 } from '../connect/connectedAccountPurposes.js';
import { listSavedSecretReferenceCarrierPathsV1 } from '../account/settings/savedSecretReferenceV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { LaunchProfileV2Schema, type LaunchProfileV2 } from '../profiles/v2/schema.js';
import { RoleArtifactV1Schema, type RoleArtifactV1 } from '../prompts/roles/roleArtifactV1.js';
import { readSessionCapabilityOverrideV1 } from '../reach/sessionCapabilitySelectionV1.js';
import type { SessionSetupBodyV1 } from '../sessions/creation/sessionSetupBodyV1.js';
import { CrewArtifactV1Schema, type CrewArtifactV1, type CrewRowV1 } from '../sessions/crews/crewArtifactV1.js';
import type { SetupNeedsV1 } from '../sessions/creation/setupNeedsV1.js';
import { z } from '../zodRuntimePolicy.js';
import {
  projectPortablePresetV1, projectPortableRoleV1, projectPortableSessionSetupV1, type PortableStartOmissionV1,
} from './portableStartArtifactsV1.js';

export const PortableCrewV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  crew: CrewArtifactV1Schema,
  roles: z.array(RoleArtifactV1Schema),
  presets: z.array(LaunchProfileV2Schema),
}).check(z.refine(isPortableCrewV1, 'Crew copy must be portable')));
export type PortableCrewV1 = z.infer<typeof PortableCrewV1Schema>;

type DeclaredAccountPurpose = Readonly<{ purpose: QualifiedConnectedAccountPurposeV1; exclusiveGroup?: string }>;

/**
 * Account purposes the portable setups use, for the author and recipient's scoped service catalogs.
 *
 * A setup records an account only once somebody chooses one; every other purpose its Agent declares means each
 * person's own account, except the alternatives of a chosen one. `connectedAccounts: null` uses none.
 */
export function readPortableCrewAccountPurposesV1({ crew, presets, roles }: PortableCrewV1,
  declaredBy: (agentTargetKey: string) => readonly DeclaredAccountPurpose[]): QualifiedConnectedAccountPurposeV1[] {
  const purposes = new Map<string, QualifiedConnectedAccountPurposeV1>();
  const rows = crew.lead ? [crew.lead, ...crew.members] : crew.members;
  const presetsById = new Map(presets.map(preset => [preset.id, preset]));
  const rolesById = new Map(roles.map((role, index) => [roleKey(index), role]));
  for (const { roleId, setup: rowSetup } of rows) {
    const setup = rowSetup?.kind === 'custom' ? rowSetup.setup
      : rowSetup?.kind === 'preset' ? presetsById.get(rowSetup.presetId) : undefined;
    if (setup?.connectedAccounts === null) continue;
    const chosen = new Map(setup?.connectedAccounts?.map(({ purpose }) => [qualifiedPurposeKey(purpose), purpose]));
    const agentTargetKey = setup?.preferredAgentTargetKey ?? (roleId ? rolesById.get(roleId)?.engine?.agentTargetKey : undefined);
    const declared = agentTargetKey ? declaredBy(agentTargetKey) : [];
    const used = withoutNamedConnectedAccountAlternatives(declared, entry => chosen.has(qualifiedPurposeKey(entry.purpose)));
    for (const purpose of [...chosen.values(), ...used.map(entry => entry.purpose)]) purposes.set(qualifiedPurposeKey(purpose), purpose);
  }
  return [...purposes.values()];
}

/** Inputs the author can publish. Missing entries never expose addresses in the copy. */
export type PortableCrewSourceReadsV1 = Readonly<{
  role: (id: string) => Promise<RoleArtifactV1 | null>;
  preset: (id: string) => Promise<Readonly<{ preset: LaunchProfileV2; hasSecretBindings: boolean }> | null>;
  crew: (id: string) => Promise<CrewArtifactV1 | null>;
}>;

/** Author preview only. These rows are excluded from the portable artifact. */
export type PortableCrewOmittedRoleRowV1 = Readonly<{
  beforeIndex: number;
  isLead: boolean;
  row: Pick<CrewRowV1, 'rowId' | 'as' | 'job' | 'parentRowId'>;
}>;

const roleKey = (index: number) => `role-${index + 1}`;
const presetKey = (index: number) => `preset-${index + 1}`;
const rowKey = (index: number) => `row-${index + 1}`;

function projectPreset(source: LaunchProfileV2, id: string, roleId: string | undefined) {
  return projectPortablePresetV1({ ...source, id, createdAt: 0, updatedAt: 0 }, roleId);
}

function projectRowSetup(row: CrewRowV1) {
  const setup = row.setup;
  if (setup?.kind !== 'custom') return { row, removed: [] };
  const projected = projectPortableSessionSetupV1(setup.setup);
  return { row: { ...row, setup: { kind: 'custom' as const, setup: projected.setup } }, removed: projected.removed };
}

function appendSetupNeeds<T extends { key: string }>(target: T[], incoming: readonly T[], scope: string) {
  for (const need of incoming) {
    if (target.some(existing => sameStrictJsonValue(existing, need, { omitUndefinedObjectMembers: true }))) continue;
    let key = need.key;
    while (target.some(existing => existing.key === key)) key = `${scope}/${key}`;
    target.push(key === need.key ? need : { ...need, key });
  }
}

/** The one author projection for Store publication and destination copy preparation. */
export async function projectPortableCrewV1(source: CrewArtifactV1, reads: PortableCrewSourceReadsV1) {
  const roles: RoleArtifactV1[] = [];
  const omittedRoleRows: PortableCrewOmittedRoleRowV1[] = [];
  const presets: LaunchProfileV2[] = [];
  const roleKeys = new Map<string, string | undefined>();
  const presetCopies = new Map<string, LaunchProfileV2 | undefined>();
  const crewReads = new Map<string, CrewArtifactV1 | null>();
  const includedCrewNeeds = new Set<string>();
  let needs: SetupNeedsV1 | undefined;
  const removed = new Set<PortableStartOmissionV1>();
  const mcpServerIds = new Set<string>();
  const note = (fields: readonly PortableStartOmissionV1[]) => fields.forEach(field => removed.add(field));
  let nextRowIndex = 0;

  function includeNeeds(source: SetupNeedsV1 | undefined, scope: string) {
    if (!source) return;
    needs ??= { connectedAccounts: [], mcpServers: [], software: [] };
    appendSetupNeeds(needs.connectedAccounts, source.connectedAccounts, scope);
    appendSetupNeeds(needs.mcpServers, source.mcpServers, scope);
    appendSetupNeeds(needs.software, source.software, scope);
  }
  includeNeeds(source.needs, 'crew');

  function includeMcpChoices(setup: SessionSetupBodyV1) {
    const selection = setup.capabilitySelection;
    if (!selection?.mcp) return;
    for (const id of selection.mcp.forceIncludeServerIds) {
      if (readSessionCapabilityOverrideV1(selection, 'mcp_server', id) === 'on') mcpServerIds.add(id);
    }
  }

  async function embedRole(id: string) {
    if (!roleKeys.has(id)) {
      const source = await reads.role(id);
      if (source) {
        const { role, removed } = projectPortableRoleV1(source);
        note(removed);
        roleKeys.set(id, roleKey(roles.length));
        roles.push(role);
      } else {
        removed.add('role');
        roleKeys.set(id, undefined);
      }
    }
    return roleKeys.get(id);
  }

  async function embedPreset(id: string) {
    if (!presetCopies.has(id)) {
      const source = await reads.preset(id);
      if (source) {
        const { startsAs } = source.preset;
        const roleId = startsAs?.kind === 'role' ? await embedRole(startsAs.roleId) : undefined;
        const { preset, removed: setupOmissions } = projectPreset(source.preset, presetKey(presets.length), roleId);
        note(setupOmissions);
        if (source.hasSecretBindings) removed.add('secrets');
        presets.push(preset);
        includeMcpChoices(source.preset);
        includeNeeds(preset.needs, preset.id);
        presetCopies.set(id, preset);
      } else {
        removed.add('preset');
        presetCopies.set(id, undefined);
      }
    }
    return presetCopies.get(id);
  }

  async function projectRow(authored: CrewRowV1, rowId: string, parentRowId: string | undefined, ancestry: ReadonlySet<string>): Promise<{ row: CrewRowV1 | null; branch: CrewRowV1[] }> {
    const { setup, roleId, parentRowId: _parent, ...fields } = authored;
    const base = { ...fields, rowId, ...(parentRowId ? { parentRowId } : {}) };
    if (setup?.kind === 'crew') {
      const { crewId } = setup;
      if (!ancestry.has(crewId)) {
        if (!crewReads.has(crewId)) crewReads.set(crewId, await reads.crew(crewId));
        const branch = crewReads.get(crewId);
        if (branch?.lead) {
          if (!includedCrewNeeds.has(crewId)) {
            includeNeeds(branch.needs, rowId);
            includedCrewNeeds.add(crewId);
          }
          const lead = await projectRow({
            ...branch.lead, label: authored.label ?? branch.name, job: authored.job, instructions: authored.instructions,
          }, rowId, parentRowId, ancestry);
          return { row: lead.row, branch: await projectMembers(branch.members, rowId, new Set([...ancestry, crewId])) };
        }
      }
      removed.add('crew');
    }

    const embeddedRole = roleId ? await embedRole(roleId) : undefined;
    // Unidentified rows are absent from this copy. Their setup grants no authority to copy a Preset.
    if (!embeddedRole && !authored.label) {
      if (roleId) {
        const isLead = authored === source.lead;
        omittedRoleRows.push({ beforeIndex: nextRowIndex - Number(!isLead), isLead,
          row: { rowId: `unavailable-${omittedRoleRows.length + 1}`, as: authored.as, job: authored.job,
            ...(parentRowId ? { parentRowId } : {}) } });
      }
      return { row: null, branch: [] };
    }
    const embeddedPreset = setup?.kind === 'preset' ? await embedPreset(setup.presetId) : undefined;
    const projected = projectRowSetup({
      ...base,
      ...(embeddedRole ? { roleId: embeddedRole } : { label: authored.label ?? '' }),
      ...(setup?.kind === 'custom' ? { setup } : embeddedPreset
        ? { setup: { kind: 'preset', presetId: embeddedPreset.id, presetName: embeddedPreset.name } }
        : {}),
    });
    note(projected.removed);
    if (setup?.kind === 'custom') includeMcpChoices(setup.setup);
    return { row: projected.row, branch: [] };
  }

  async function projectMembers(members: readonly CrewRowV1[], root: string | undefined, ancestry: ReadonlySet<string>): Promise<CrewRowV1[]> {
    const ids = new Map<string, string>();
    const rows: CrewRowV1[] = [];
    for (const member of members) {
      const parent = member.parentRowId ? ids.get(member.parentRowId) : root;
      if (member.parentRowId && !parent) continue;
      const rowId = rowKey(nextRowIndex++);
      const { row, branch } = await projectRow(member, rowId, parent, ancestry);
      if (!row) {
        nextRowIndex--;
        continue;
      }
      ids.set(member.rowId, rowId);
      rows.push(row, ...branch);
    }
    return rows;
  }

  const { lead: sourceLead, members: sourceMembers, needs: _needs, ...fields } = source;
  const ancestry = new Set<string>();
  const lead = sourceLead ? (await projectRow(sourceLead, rowKey(nextRowIndex), undefined, ancestry)).row : null;
  if (lead) nextRowIndex++;
  const members = await projectMembers(sourceMembers, undefined, ancestry);
  const copy: PortableCrewV1 = { v: 1, crew: { ...fields, ...(lead ? { lead } : {}), members, ...(needs ? { needs } : {}) }, roles, presets };
  // Only the author uses these choices to look up proposed needs in their Account catalog.
  return { copy, removed: [...removed], mcpServerIds: [...mcpServerIds], omittedRoleRows };
}

function isPortableCrewV1(copy: Readonly<{ crew: CrewArtifactV1; roles: RoleArtifactV1[]; presets: LaunchProfileV2[] }>): boolean {
  const { crew, roles, presets } = copy;
  const roleIds = new Set(roles.map((_, index) => roleKey(index)));
  const presetIds = new Set(presets.map((_, index) => presetKey(index)));
  const rows = crew.lead ? [crew.lead, ...crew.members] : crew.members;
  if (rows.some((row, index) => {
    const { setup, roleId } = row;
    return row.rowId !== rowKey(index) || (roleId !== undefined && !roleIds.has(roleId))
      || setup?.kind === 'crew' || (setup?.kind === 'preset' && !presetIds.has(setup.presetId))
      || projectRowSetup(row).removed.length > 0;
  })) return false;
  if (roles.some(role => projectPortableRoleV1(role).removed.length > 0)) return false;
  if (presets.some((preset, index) => {
    const roleId = preset.startsAs?.kind === 'role' ? preset.startsAs.roleId : undefined;
    return (roleId !== undefined && !roleIds.has(roleId))
      || !sameStrictJsonValue(preset, projectPreset(preset, presetKey(index), roleId).preset, { omitUndefinedObjectMembers: true });
  })) return false;
  return listSavedSecretReferenceCarrierPathsV1(copy).length === 0;
}

/** Publication admission and every copy open use the same portable-content rules as the author. */
export function readPortableCrewV1(raw: unknown): PortableCrewV1 | null {
  const parsed = PortableCrewV1Schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** One materializer for Store, bundled and plugin Crew drafts. */
export function materializePortableCrewV1(copy: PortableCrewV1, allocateId: () => string, now: number) {
  const roles = copy.roles.map((role, index) => [roleKey(index), { roleId: allocateId(), role }] as const);
  const rolesByKey = new Map(roles);
  const presets = copy.presets.map(preset => [preset.id, {
    ...preset, id: allocateId(), createdAt: now, updatedAt: now,
    ...(preset.startsAs?.kind === 'role'
      ? { startsAs: { kind: 'role' as const, roleId: rolesByKey.get(preset.startsAs.roleId)!.roleId } }
      : {}),
  }] as const);
  const presetsByKey = new Map(presets);
  const materializeRow = (row: CrewRowV1): CrewRowV1 => ({
    ...row,
    ...(row.roleId ? { roleId: rolesByKey.get(row.roleId)!.roleId } : {}),
    ...(row.setup?.kind === 'preset' ? { setup: { ...row.setup, presetId: presetsByKey.get(row.setup.presetId)!.id } } : {}),
  });
  return {
    crew: { ...copy.crew, ...(copy.crew.lead ? { lead: materializeRow(copy.crew.lead) } : {}), members: copy.crew.members.map(materializeRow) },
    roles: roles.map(([, role]) => role),
    presets: presets.map(([, preset]) => preset),
  };
}
