import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import {
  APPROVAL_PROFILE_ARTIFACT_KIND_V1, ArtifactTeamResourceKindV1Schema, CREW_ARTIFACT_KIND_V1,
  DESIGN_ARTIFACT_KINDS_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, PROMPT_DOC_ARTIFACT_KIND_V2, ROLE_ARTIFACT_KIND_V1,
  type ArtifactTeamResourceKindV1,
} from '../artifacts/artifactKindV1.js';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '../bots/templates/botTemplateV1.js';
import { PluginCollectionContractRefV1Schema, pluginCollectionContractKeyV1 } from '../plugins/data/collectionContractRefV1.js';
import { TeamRefInputV1Schema } from './team.js';

const fixedKinds = z.enum(['sessions', 'machines', 'machinePools', 'machinePresets', 'projectSources', 'discussions', 'savedSecrets', 'credentials']);
export const TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 = 'accountCollections';
/** Kind names a Home can count from the stored index, with the matching Team list selection. */
export const TEAM_EXACT_ARTIFACT_RESOURCE_KINDS_V1 = {
  documents: { teamResourceKind: 'prompts', kinds: [PROMPT_DOC_ARTIFACT_KIND_V2] },
  presets: { teamResourceKind: 'otherArtifacts', kinds: [LAUNCH_PROFILE_ARTIFACT_KIND_V1] },
  roles: { teamResourceKind: 'otherArtifacts', kinds: [ROLE_ARTIFACT_KIND_V1] },
  crews: { teamResourceKind: 'otherArtifacts', kinds: [CREW_ARTIFACT_KIND_V1] },
  approvalProfiles: { teamResourceKind: 'otherArtifacts', kinds: [APPROVAL_PROFILE_ARTIFACT_KIND_V1] },
  designs: { teamResourceKind: 'otherArtifacts', kinds: DESIGN_ARTIFACT_KINDS_V1 },
  botTemplates: { teamResourceKind: 'otherArtifacts', kinds: [BOT_TEMPLATE_ARTIFACT_KIND_V1] },
} as const;
export type TeamExactArtifactResourceKindV1 = keyof typeof TEAM_EXACT_ARTIFACT_RESOURCE_KINDS_V1;
export const TEAM_EXACT_ARTIFACT_RESOURCE_KIND_NAMES_V1 = Object.keys(TEAM_EXACT_ARTIFACT_RESOURCE_KINDS_V1) as readonly TeamExactArtifactResourceKindV1[];
/** The Home count and residual list use the same stored exact-kind classification. */
export function readIndexedTeamArtifactResourceKindV1(
  bucket: ArtifactTeamResourceKindV1,
  kindHint: string | null | undefined,
): TeamExactArtifactResourceKindV1 | null {
  if (kindHint == null) return null;
  return TEAM_EXACT_ARTIFACT_RESOURCE_KIND_NAMES_V1.find(kind => {
    const { teamResourceKind, kinds }: { teamResourceKind: ArtifactTeamResourceKindV1; kinds: readonly string[] } =
      TEAM_EXACT_ARTIFACT_RESOURCE_KINDS_V1[kind];
    return teamResourceKind === bucket && kinds.includes(kindHint);
  }) ?? null;
}

const namedKinds = z.enum([...fixedKinds.options, ...ArtifactTeamResourceKindV1Schema.options, ...TEAM_EXACT_ARTIFACT_RESOURCE_KIND_NAMES_V1]);
export const TeamShareableResourceKindV1Schema = z.enum([...namedKinds.options, TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1]);
export type TeamShareableResourceKindV1 = z.infer<typeof TeamShareableResourceKindV1Schema>;
export const TEAM_SHAREABLE_RESOURCE_KINDS_V1 = TeamShareableResourceKindV1Schema.options;
export const TeamSharedResourcesSummaryInputV1Schema = TeamRefInputV1Schema;
export type TeamSharedResourcesSummaryInputV1 = z.infer<typeof TeamSharedResourcesSummaryInputV1Schema>;

export const TeamSharedResourceCollectionRefV1Schema = lazyZodSchema(() => z.pick(PluginCollectionContractRefV1Schema, { pluginId: true, collectionId: true }));
export type TeamSharedResourceCollectionRefV1 = z.infer<typeof TeamSharedResourceCollectionRefV1Schema>;
const available = { status: z.literal('available'), count: z.number().check(z.int(), z.minimum(0)) };
// Reasons are the selected resource owner's existing code, carried unchanged.
const unavailable = { status: z.literal('unavailable'), count: z.null(), reason: z.string().check(z.minLength(1)) };
const collection = () => ({ kind: z.literal(TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1), collection: TeamSharedResourceCollectionRefV1Schema });
export const TeamSharedResourceSummaryRowV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: namedKinds, ...available }),
  z.strictObject({ kind: namedKinds, ...unavailable }),
  z.strictObject({ ...collection(), ...available }),
  z.strictObject({ ...collection(), ...unavailable }),
]));
export type TeamSharedResourceSummaryRowV1 = z.infer<typeof TeamSharedResourceSummaryRowV1Schema>;
export const TeamSharedResourcesSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: TeamRefInputV1Schema.shape.teamId, kinds: z.array(TeamSharedResourceSummaryRowV1Schema),
}));
export type TeamSharedResourcesSummaryV1 = z.infer<typeof TeamSharedResourcesSummaryV1Schema>;

export function teamSharedResourceSummaryRowKeyV1(row: Pick<TeamSharedResourceSummaryRowV1, 'kind'> & Readonly<{ collection?: TeamSharedResourceCollectionRefV1 }>): string {
  return row.kind === TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 && row.collection
    ? `${row.kind}\u0000${pluginCollectionContractKeyV1(row.collection)}` : row.kind;
}
