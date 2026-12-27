import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    CREW_ARTIFACT_KIND_V1,
    DESIGN_ARTIFACT_KINDS_V1,
    LAUNCH_PROFILE_ARTIFACT_KIND_V1,
    PROMPT_BUNDLE_ARTIFACT_KIND_V2,
    PROMPT_DOC_ARTIFACT_KIND_V2,
    ROLE_ARTIFACT_KIND_V1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
    deriveArtifactCoarseKindV1,
    type ArtifactCoarseKindV1,
    type ArtifactTeamResourceKindV1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { TEAM_SHAREABLE_RESOURCE_KINDS_V1, type TeamShareableResourceKindV1 } from '@happier-dev/protocol/teams/teamShareableResourceKindV1';

import { PROJECT_SOURCES_ROUTE } from '@/components/projects/sources/projectSourceNavigation';
import { newCrewRoute } from '@/components/settings/crews/crewCollectionRoutes';
import { newProfileRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import { promptCollectionDraftHref } from '@/components/settings/prompts/collection/promptCollectionRoutes';
import { newRoleRoute } from '@/components/settings/roles/roleCollectionRoutes';
import { SKILLS_NEW_ROUTE } from '@/components/settings/skills/skillsCollectionModel';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { WORKFLOWS_NEW_ROUTE } from '@/components/workflows/workflowsRoutes';
import type { TranslationKeyNoParams } from '@/text';

type TeamSharedArtifactQuery = Readonly<{
    teamResourceKind: ArtifactTeamResourceKindV1;
    kinds?: readonly string[];
    openedCoarseKind?: ArtifactCoarseKindV1;
}>;

export type TeamSharedKindPresentation = Readonly<{
    icon: IconName;
    title: TranslationKeyNoParams;
    order: number;
    description?: TranslationKeyNoParams;
    artifact?: TeamSharedArtifactQuery;
    create?: Readonly<{ href: string }> | 'approvalProfile' | 'botTemplate' | 'designSystem';
    createTitle?: TranslationKeyNoParams;
    /**
     * Where this kind's existing share flow starts, offered as "Share a …" beside its list (lab L12-documents). A kind
     * whose records share only from their own Share menu has none, and shows no button (TEAM-SETUP ruling 11-20).
     */
    share?: Readonly<{ title: 'teams.newMembers.repositories.share'; href: string }>;
}>;

/**
 * How each kind the summary owner reports reads, on the overview and on its own list. Keyed by the owner's enum,
 * so a new kind fails to compile here rather than disappearing; the order is the lab's (people, compute, content).
 */
const SUMMARY_KINDS: Readonly<Record<TeamShareableResourceKindV1, TeamSharedKindPresentation>> = {
    sessions: { icon: 'chats-circle', title: 'teams.overview.shared.kinds.sessions', order: 0 },
    workflows: { icon: 'tree-structure', title: 'teams.overview.shared.kinds.workflows', order: 1,
        description: 'settingsPlugins.catalog.addsLine.workflows',
        artifact: { teamResourceKind: 'workflows', kinds: [WORKFLOW_DEFINITION_ARTIFACT_KIND_V1] },
        create: { href: WORKFLOWS_NEW_ROUTE } },
    discussions: { icon: 'chat-circle', title: 'teams.overview.shared.kinds.discussions', order: 2 },
    machines: { icon: 'hard-drives', title: 'teams.overview.shared.kinds.machines', order: 3 },
    machinePools: { icon: 'desktop', title: 'teams.overview.shared.kinds.machinePools', order: 4 },
    machinePresets: { icon: 'stack', title: 'teams.overview.shared.kinds.machinePresets', order: 5 },
    projectSources: {
        icon: 'git-branch', title: 'teams.overview.shared.kinds.projectSources', order: 6,
        // The Sources page shares a Source with a Team, as "What new members get" offers it.
        share: { title: 'teams.newMembers.repositories.share', href: PROJECT_SOURCES_ROUTE },
    },
    projectDocuments: { icon: 'file-text', title: 'teams.overview.shared.kinds.projectDocuments', order: 7,
        artifact: { teamResourceKind: 'projectDocuments' } },
    prompts: { icon: 'note', title: 'teams.overview.shared.kinds.prompts', order: 8,
        artifact: { teamResourceKind: 'prompts' } },
    reviews: { icon: 'list-checks', title: 'teams.overview.shared.kinds.reviews', order: 9,
        artifact: { teamResourceKind: 'reviews' } },
    otherArtifacts: { icon: 'files', title: 'teams.overview.shared.kinds.otherArtifacts', order: 10,
        artifact: { teamResourceKind: 'otherArtifacts' } },
    accountCollections: { icon: 'squares-four', title: 'teams.overview.shared.kinds.accountCollections', order: 11 },
    savedSecrets: { icon: 'key', title: 'teams.overview.shared.kinds.savedSecrets', order: 12 },
    credentials: { icon: 'link', title: 'teams.overview.shared.kinds.credentials', order: 13 },
};

const EXACT_KINDS = {
    documents: { icon: 'file-text', title: 'artifacts.browser.kinds.prompt', order: 14,
        description: 'promptLibrary.surface.promptsLinkDescription',
        artifact: { teamResourceKind: 'prompts', kinds: [PROMPT_DOC_ARTIFACT_KIND_V2] },
        create: { href: promptCollectionDraftHref('doc') } },
    presets: { icon: 'sliders-horizontal', title: 'profiles.title', order: 15, description: 'profiles.subtitle',
        artifact: { teamResourceKind: 'otherArtifacts', kinds: [LAUNCH_PROFILE_ARTIFACT_KIND_V1] },
        create: { href: newProfileRoute() } },
    roles: { icon: 'user-circle', title: 'roles.rail.label', order: 16, description: 'roles.settings.description',
        artifact: { teamResourceKind: 'otherArtifacts', kinds: [ROLE_ARTIFACT_KIND_V1] },
        create: { href: newRoleRoute() } },
    crews: { icon: 'users', title: 'crews.title', order: 17, description: 'crews.homeDescription',
        artifact: { teamResourceKind: 'otherArtifacts', kinds: [CREW_ARTIFACT_KIND_V1] },
        create: { href: newCrewRoute() } },
    approvalProfiles: { icon: 'list-checks', title: 'workflows.triggers.guided.profile.sectionTitle', order: 18,
        description: 'approvalProfilePage.sectionDescription',
        artifact: { teamResourceKind: 'otherArtifacts', kinds: [APPROVAL_PROFILE_ARTIFACT_KIND_V1] },
        create: 'approvalProfile' },
    skills: { icon: 'lightning', title: 'promptLibrary.skills', order: 19, description: 'promptLibrary.surface.skillsLinkDescription',
        artifact: { teamResourceKind: 'prompts', kinds: [PROMPT_BUNDLE_ARTIFACT_KIND_V2], openedCoarseKind: 'skill' },
        create: { href: SKILLS_NEW_ROUTE } },
    designs: { icon: 'palette', title: 'artifacts.browser.kindOne.design', order: 20,
        description: 'artifacts.browser.description',
        artifact: { teamResourceKind: 'otherArtifacts', kinds: DESIGN_ARTIFACT_KINDS_V1 },
        create: 'designSystem', createTitle: 'artifacts.browser.kindOne.designSystem' },
    botTemplates: { icon: 'robot', title: 'botTemplates.storeTitle', order: 21, description: 'botTemplates.storeDescription',
        artifact: { teamResourceKind: 'otherArtifacts', kinds: [BOT_TEMPLATE_ARTIFACT_KIND_V1] },
        create: 'botTemplate' },
} as const satisfies Readonly<Record<string, TeamSharedKindPresentation>>;

export type ExactTeamKind = keyof typeof EXACT_KINDS;
const EXACT_TEAM_KINDS = Object.keys(EXACT_KINDS) as readonly ExactTeamKind[];

/** One page of a kind's own list. The overview reads the same first page, so opening a list from it reads nothing again. */
export const TEAM_SHARED_PAGE_SIZE = 50;

/**
 * The exact kind (a Preset, a Role, a Skill) of a record in one of the Home's artifact buckets, or `null` when the
 * bucket's own list is its place: an ordinary Doc or file. A locked record keeps the kind the Home serves with it.
 */
export function readExactTeamSharedKind(
    bucket: ArtifactTeamResourceKindV1,
    row: Readonly<{ header: Readonly<Record<string, unknown>>; availability?: Readonly<{ kind: 'locked' }> }>,
): ExactTeamKind | null {
    const { header } = row;
    return EXACT_TEAM_KINDS.find((kind) => {
        const { teamResourceKind, kinds, openedCoarseKind }: TeamSharedArtifactQuery = EXACT_KINDS[kind].artifact;
        return teamResourceKind === bucket && kinds?.includes(String(header.kind)) === true
            // A locked bundle can't say which bundle it is; the Skills list shows it waiting.
            && (openedCoarseKind === undefined || row.availability !== undefined || deriveArtifactCoarseKindV1(header) === openedCoarseKind);
    }) ?? null;
}

export const TEAM_SHARED_KIND_PRESENTATION: Readonly<Record<TeamShareableResourceKindV1 | ExactTeamKind, TeamSharedKindPresentation>> = {
    ...SUMMARY_KINDS,
    ...EXACT_KINDS,
};

/** Kinds whose own list this Team page opens; Sessions and Credentials keep their shipped Team pages. */
export type TeamSharedListKind = Exclude<TeamShareableResourceKindV1, 'sessions' | 'credentials' | 'accountCollections'> | ExactTeamKind;

const PAGE_ELSEWHERE = new Set<TeamShareableResourceKindV1>(['sessions', 'credentials', 'accountCollections']);
export const TEAM_SHARED_LIST_KINDS = [
    ...TEAM_SHAREABLE_RESOURCE_KINDS_V1.filter(kind => !PAGE_ELSEWHERE.has(kind)),
    ...EXACT_TEAM_KINDS,
] as readonly TeamSharedListKind[];
const LIST_KINDS: ReadonlySet<string> = new Set(TEAM_SHARED_LIST_KINDS);

export function readTeamSharedListKind(value: string | undefined): TeamSharedListKind | null {
    return value !== undefined && LIST_KINDS.has(value) ? value as TeamSharedListKind : null;
}
