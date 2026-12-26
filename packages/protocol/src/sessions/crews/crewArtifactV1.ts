import { CREW_ARTIFACT_KIND_V1 } from '../../artifacts/artifactKindV1.js';
import type { ArtifactSharingKindAdapterV1, ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import { BackendTargetKeyV2Schema } from '../../backends/targets/backendTargetRefV2.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SECTION_AND_CREW_ICON_TOKENS_V1 } from '../../plugins/contributions/ui/tokens.js';
import { z } from '../../zodRuntimePolicy.js';
import { RegistryCopyLineageV1Schema, StorePublishedAsV1Schema } from '../../registries/registryCopyLineageSchemasV1.js';
import { SessionSetupBodyV1Schema } from '../creation/sessionSetupBodyV1.js';
import { SetupNeedsV1Schema } from '../creation/setupNeedsV1.js';

const rowId = z.string().check(z.trim(), z.minLength(1));
const crewIcon = z.optional(z.enum(SECTION_AND_CREW_ICON_TOKENS_V1));

const CrewRosterMarkV1Schema = lazyZodSchema(() => z.strictObject({
  label: z.optional(rowId),
  roleId: z.optional(rowId),
  setup: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('custom'), agentTargetKey: BackendTargetKeyV2Schema }),
    z.strictObject({ kind: z.literal('preset'), presetId: rowId }),
    z.strictObject({ kind: z.literal('crew'), crewId: rowId }),
  ])),
}));
export type CrewRosterMarkV1 = z.infer<typeof CrewRosterMarkV1Schema>;

export const CrewStoreCopyV1Schema = lazyZodSchema(() => z.strictObject({
  lineage: RegistryCopyLineageV1Schema,
  title: z.optional(z.string()),
  publisherName: z.optional(z.string()),
}));
export type CrewStoreCopyV1 = z.infer<typeof CrewStoreCopyV1Schema>;

/** Display data in an opened Artifact header, independent of the caller's access. */
export const CrewArtifactHeaderV1Schema = lazyZodSchema(() => z.object({
  kind: z.literal(CREW_ARTIFACT_KIND_V1),
  v: z.literal(1),
  title: z.string(),
  description: z.optional(z.string()),
  icon: crewIcon,
  startable: z.boolean(),
  storeCopy: z.optional(CrewStoreCopyV1Schema),
  publishedAs: z.optional(StorePublishedAsV1Schema),
  marks: z.array(CrewRosterMarkV1Schema),
}));

export function isCrewArtifactHeaderV1(header: Readonly<Record<string, unknown>> | undefined): boolean {
  return header?.kind === CREW_ARTIFACT_KIND_V1;
}

/** Prepare the edit against the writer's existing Artifact read, retaining Store provenance. */
export function prepareCrewArtifactUpdateV1(input: Readonly<{
  current: Readonly<Record<string, unknown>>;
  authored: Readonly<Record<string, unknown>>;
}>) {
  if (!isCrewArtifactHeaderV1(input.current)) {
    return { ok: false, errorCode: 'crew_not_found', error: 'crew_not_found' } as const;
  }
  const metadata = CrewArtifactHeaderV1Schema.safeParse(input.current).data;
  return { ok: true, header: {
    ...input.authored,
    ...(metadata?.storeCopy ? { storeCopy: metadata.storeCopy } : {}),
    ...(metadata?.publishedAs ? { publishedAs: metadata.publishedAs } : {}),
  } } as const;
}

export const CrewRowSetupV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('custom'), setup: SessionSetupBodyV1Schema }),
  z.strictObject({ kind: z.literal('preset'), presetId: rowId, presetName: rowId }),
  z.strictObject({ kind: z.literal('crew'), crewId: rowId, crewName: rowId }),
]));

export const CrewRowPresetUnavailableV1Schema = lazyZodSchema(() => z.object({
  code: z.literal('target_unavailable'),
  reason: z.literal('profile_unavailable'),
  presetId: rowId,
  presetName: rowId,
}));

const rowFields = {
  parentRowId: z.optional(rowId),
  roleId: z.optional(rowId),
  label: z.optional(rowId),
  as: z.enum(['session', 'subagent']),
  job: z.string(),
  instructions: z.optional(z.string()),
  setup: z.optional(CrewRowSetupV1Schema),
};

const rowChecks = [
  z.refine<z.output<ReturnType<typeof readRowFields>>>(row => row.roleId !== undefined || row.label !== undefined, {
    path: ['label'], message: 'A row without a Role needs a label',
  }),
  z.refine<z.output<ReturnType<typeof readRowFields>>>(row => row.as === 'session' || row.setup?.kind !== 'crew', {
    path: ['setup'], message: 'Only a Session row can lead a Crew',
  }),
];

function readRowFields() { return z.strictObject(rowFields); }

export const CrewRowV1Schema = lazyZodSchema(() => z.strictObject({ ...rowFields, rowId }).check(...rowChecks));
export const CrewRowDraftV1Schema = lazyZodSchema(() => z.strictObject({ ...rowFields, rowId: z.optional(rowId) }).check(...rowChecks));
export type CrewRowV1 = z.infer<typeof CrewRowV1Schema>;

/** Removes the title captured for display on a Session snapshot. */
export function readAuthoredCrewRowV1({ title: _title, ...row }: CrewRowV1 & { title?: string }): CrewRowV1 {
  return row;
}

export function areSameAuthoredCrewRowsV1(left: CrewRowV1, right: CrewRowV1): boolean {
  return sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
}

/** Authored and live rosters obey the same parent order and membership rules. */
export function findCrewRosterIssuesV1(rows: readonly CrewRowV1[], reservedLeadId?: string) {
  const issues: Array<{ path: [number, 'rowId' | 'parentRowId']; message: string }> = [];
  const parents = new Map<string, CrewRowV1>();
  for (const [index, row] of rows.entries()) {
    if (row.rowId === reservedLeadId || parents.has(row.rowId)) {
      issues.push({ path: [index, 'rowId'], message: 'Crew row identifiers must be unique' });
    }
    if (row.parentRowId !== undefined) {
      const parent = parents.get(row.parentRowId);
      if (parent?.as !== 'session' || parent.setup?.kind === 'crew') {
        issues.push({
          path: [index, 'parentRowId'],
          message: 'A parent must be an earlier Session row without a referenced Crew',
        });
      }
    }
    parents.set(row.rowId, row);
  }
  return issues;
}

export const CrewArtifactV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1)),
  description: z.optional(z.string()),
  icon: crewIcon,
  lead: z.optional(CrewRowV1Schema),
  members: z.array(CrewRowV1Schema),
  needs: z.optional(SetupNeedsV1Schema),
}).check(z.superRefine(({ lead, members }, context) => {
  if (lead && (lead.as !== 'session' || lead.parentRowId !== undefined || lead.setup?.kind === 'crew')) {
    context.addIssue({ code: 'custom', path: ['lead'], message: 'The Crew lead is the root Session' });
  }
  for (const issue of findCrewRosterIssuesV1(members, lead?.rowId)) {
    context.addIssue({ code: 'custom', path: ['members', ...issue.path], message: issue.message });
  }
})));
export type CrewArtifactV1 = z.infer<typeof CrewArtifactV1Schema>;

export function buildCrewRosterMarkV1({ label, roleId, setup }: CrewRowV1): CrewRosterMarkV1 {
  const mark = setup?.kind === 'preset' ? { kind: setup.kind, presetId: setup.presetId }
    : setup?.kind === 'crew' ? { kind: setup.kind, crewId: setup.crewId }
      : setup?.setup.preferredAgentTargetKey ? { kind: setup.kind, agentTargetKey: setup.setup.preferredAgentTargetKey }
        : undefined;
  return {
    ...(label === undefined ? {} : { label }),
    ...(roleId === undefined ? {} : { roleId }),
    ...(mark === undefined ? {} : { setup: mark }),
  };
}

export function buildCrewArtifactHeaderV1(crew: CrewArtifactV1) {
  const rows = crew.lead ? [crew.lead, ...crew.members] : crew.members;
  return {
    kind: CREW_ARTIFACT_KIND_V1,
    v: 1,
    title: crew.name,
    startable: crew.lead !== undefined,
    marks: rows.map(buildCrewRosterMarkV1),
    ...(crew.description !== undefined ? { description: crew.description } : {}),
    ...(crew.icon !== undefined ? { icon: crew.icon } : {}),
  } as const;
}

export function readCrewArtifactV1(resource: Pick<ArtifactSharingResourceV1, 'header' | 'body'>): CrewArtifactV1 | null {
  if (resource.header.kind !== CREW_ARTIFACT_KIND_V1 || typeof resource.body !== 'string') return null;
  try {
    const parsed = createStoredReadSchema(CrewArtifactV1Schema).safeParse(JSON.parse(resource.body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const crewArtifactSharingAdapterV1 = {
  kind: CREW_ARTIFACT_KIND_V1,
  canShare: (resource: ArtifactSharingResourceV1) => readCrewArtifactV1(resource) !== null,
} as const satisfies ArtifactSharingKindAdapterV1;
