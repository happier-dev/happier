import { buildDeploymentEnvironmentHrefV1, type DeploymentEnvironmentDestinationV1, type DeploymentEnvironmentTabV1 } from '@happier-dev/deployments';
import {
    DeploymentEnvironmentProposedServiceEditV1Schema,
    type DeploymentEnvironmentProposedServiceEditV1,
} from '@happier-dev/protocol/deployments/deploymentEnvironmentContentPatchV1';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import { getTempData, peekTempData, storeTempData } from '@/utils/sessions/tempDataStore';

/**
 * Where an Environment's Automations live: they close its Overview (pfc-redesign r4 dEnvOv KEEP, owner-approved 11-13).
 * The Environment page places them here and every link to them (Project defaults) opens here, so the two never disagree.
 */
export const ENVIRONMENT_AUTOMATIONS_DESTINATION: DeploymentEnvironmentDestinationV1 = { tab: 'overview', section: 'automations' };

/** The Store catalog condition for databases: Data → Add, a preview's database choice and Move's empty destination list open with it. */
export const DEPLOYMENT_DATABASE_CATALOG_FILTER: SettingsCollectionFilter = Object.freeze({
  category: Object.freeze({ include: ['database'], exclude: [] }),
});

/** The Services page: every app, database, domain and check this Account runs (formerly All deployments). */
export const SERVICES_ROUTE = '/projects/deployments';

/** One saved Check (an Automation's health trigger) as its own Services page; the details pane's Open as page. */
export const SERVICE_CHECK_ROUTE = '/projects/deployments/check';

export type ServiceCheckAddress = Readonly<{ automationId: string; triggerId: string; checkId?: string; serverId?: string;
    /** The shared Environment a colleague's check is read through; absent for the person's own check. */
    environmentId?: string }>;

export function buildServiceCheckHref(input: ServiceCheckAddress): `${typeof SERVICE_CHECK_ROUTE}?${string}` {
    const home = input.serverId === undefined ? '' : `&serverId=${encodeURIComponent(input.serverId)}`;
    const check = input.checkId === undefined ? '' : `&check=${encodeURIComponent(input.checkId)}`;
    const environment = input.environmentId === undefined ? '' : `&environment=${encodeURIComponent(input.environmentId)}`;
    return `${SERVICE_CHECK_ROUTE}?automation=${encodeURIComponent(input.automationId)}&trigger=${encodeURIComponent(input.triggerId)}${check}${environment}${home}`;
}

export function readServiceCheckRouteParams(params: Readonly<Record<string, string | string[] | undefined>>): ServiceCheckAddress | null {
    const automationId = params.automation;
    const triggerId = params.trigger;
    const checkId = params.check;
    if (typeof automationId !== 'string' || !automationId || typeof triggerId !== 'string' || !triggerId) return null;
    const environment = typeof params.environment === 'string' && params.environment ? { environmentId: params.environment } : {};
    const serverId = params.serverId;
    if (serverId !== undefined && (typeof serverId !== 'string' || !serverId.trim())) return null;
    const home = serverId === undefined ? {} : { serverId };
    if (checkId === undefined) return { automationId, triggerId, ...environment, ...home };
    return typeof checkId === 'string' && checkId ? { automationId, triggerId, checkId, ...environment, ...home } : null;
}

type DeploymentEnvironmentAddress = Readonly<{
    serverId: string; projectSourceId: string; environmentId: string; deploymentId?: string; tab?: DeploymentEnvironmentTabV1;
    /** An in-page section on the selected Environment tab. */
    section?: NonNullable<DeploymentEnvironmentDestinationV1['section']>;
    /** Open the incumbent native setup sheet for this exact Environment. */
    setup?: 'backups';
    /** One of the Environment's databases, opened in place like a receipt (P9). */
    database?: string;
    /** Open the existing Detach review for this target. */
    detachTargetLinkId?: string;
    /** Opaque in-memory draft ID for a proposed service definition edit scoped to this serverId + environmentId. */
    proposedServiceEditDraftId?: string;
    pluginPage?: Readonly<{ pluginId: string; localId: string; subPath?: string; view?: string | null }>;
}>;

const DEPLOYMENT_PROPOSED_SERVICE_EDIT_DRAFT_KIND = 'deployment.proposedServiceEdit.v1' as const;

type StoredDeploymentProposedServiceEditDraft = Readonly<{
    kind: typeof DEPLOYMENT_PROPOSED_SERVICE_EDIT_DRAFT_KIND;
    serverId: string;
    environmentId: string;
    proposedServiceEdit: DeploymentEnvironmentProposedServiceEditV1;
}>;

/** Store a private proposed service edit in scoped in-memory handoff state so its values never enter URLs. */
export function storeDeploymentProposedServiceEditDraft(input: Readonly<{
    serverId: string;
    environmentId: string;
    proposedServiceEdit: DeploymentEnvironmentProposedServiceEditV1;
}>): string {
    const proposedServiceEdit = DeploymentEnvironmentProposedServiceEditV1Schema.parse(input.proposedServiceEdit);
    return storeTempData({
        kind: DEPLOYMENT_PROPOSED_SERVICE_EDIT_DRAFT_KIND,
        serverId: input.serverId,
        environmentId: input.environmentId,
        proposedServiceEdit,
    } satisfies StoredDeploymentProposedServiceEditDraft);
}

/** Non-destructive scoped read so React render replays retain custody until explicitly dismissed or confirmed. */
export function readDeploymentProposedServiceEditDraft(input: Readonly<{
    draftId: string | null | undefined;
    serverId: string;
    environmentId: string;
}>): DeploymentEnvironmentProposedServiceEditV1 | null {
    if (typeof input.draftId !== 'string' || input.draftId.trim().length === 0) return null;
    const stored = peekTempData<StoredDeploymentProposedServiceEditDraft>(input.draftId);
    if (
        stored?.kind !== DEPLOYMENT_PROPOSED_SERVICE_EDIT_DRAFT_KIND
        || stored.serverId !== input.serverId
        || stored.environmentId !== input.environmentId
    ) {
        return null;
    }
    const parsed = DeploymentEnvironmentProposedServiceEditV1Schema.safeParse(stored.proposedServiceEdit);
    return parsed.success ? parsed.data : null;
}

/** Discard a proposed service edit draft once its Environment review is dismissed or navigation aborts. */
export function consumeDeploymentProposedServiceEditDraft(draftId: string | null | undefined): void {
    if (typeof draftId !== 'string' || draftId.trim().length === 0) return;
    getTempData(draftId);
}

/** Native Environment identity never needs a checkout/WorkspaceRef; `deploymentId` opens one of its receipts. */
export function deploymentEnvironmentRoute(input: DeploymentEnvironmentAddress) {
    return {
        pathname: '/deployments/[projectSourceId]' as const,
        params: {
            projectSourceId: input.projectSourceId,
            serverId: input.serverId,
            deploymentEnvironment: input.environmentId,
            ...(input.deploymentId ? { deployment: input.deploymentId } : {}),
            ...(input.tab ? { deploymentTab: input.tab } : {}),
            ...(input.section ? { deploymentSection: input.section } : {}),
            ...(input.setup ? { deploymentSetup: input.setup } : {}),
            ...(input.database ? { deploymentService: input.database } : {}),
            ...(input.detachTargetLinkId ? { deploymentDetachTarget: input.detachTargetLinkId } : {}),
            ...(input.proposedServiceEditDraftId ? { deploymentServiceEditDraftId: input.proposedServiceEditDraftId } : {}),
            ...(input.pluginPage ? {
                deploymentPlugin: input.pluginPage.pluginId,
                deploymentPluginPage: input.pluginPage.localId,
                ...(input.pluginPage.subPath ? { deploymentPluginPath: input.pluginPage.subPath } : {}),
                ...(input.pluginPage.view && input.pluginPage.view !== input.pluginPage.localId
                    ? { deploymentPluginView: input.pluginPage.view } : {}),
            } : {}),
        },
    };
}

/** `folder`: a folder on the Machine that runs it, sent as it is at each deploy (Deploy an app only; no route opens it). */
export type DeploymentNewDefinitionKind = 'compose' | 'image' | 'folder';

/** A Project's new-Environment draft, opened on a stored definition (Store → Apps' Paste a Compose file, Run an image). */
export function buildDeploymentNewDefinitionHref(input: Readonly<{ serverId: string; projectSourceId?: string; kind: DeploymentNewDefinitionKind;
    /** The Machine a "Deploy an app here" door already chose; the draft starts on it (as the repository draft does). */
    machineId?: string | null }>): `/deployments/${string}?${string}` {
    const machine = input.machineId ? `&deployMachine=${encodeURIComponent(input.machineId)}` : '';
    return `/deployments/${input.projectSourceId ? encodeURIComponent(input.projectSourceId) : 'new'}?serverId=${encodeURIComponent(input.serverId)}&newDefinition=${input.kind}${machine}`;
}

/**
 * The draft door's value for a Project's own repository; not a stored definition. Deploy an app hosts that draft in its
 * own dialog (journey-deploy D3); a link carrying it still opens the Project's draft.
 */
export const DEPLOYMENT_NEW_REPOSITORY_DRAFT = 'repository' as const;

/** A Project's own deployments page (its Environments), by its Source: the Services column's and the Projects tree's Project row. */
export function buildDeploymentProjectHref(input: Readonly<{ serverId: string; projectSourceId: string }>): string {
    return `/deployments/${encodeURIComponent(input.projectSourceId)}?serverId=${encodeURIComponent(input.serverId)}`;
}

/** The same address as a link path, for consumers that hold a path rather than a typed route. */
export function buildDeploymentEnvironmentHref(input: DeploymentEnvironmentAddress): `/deployments/${string}?${string}` {
    const { params } = deploymentEnvironmentRoute(input);
    const base = buildDeploymentEnvironmentHrefV1({
        serverId: params.serverId,
        projectSourceId: params.projectSourceId,
        environmentId: params.deploymentEnvironment,
        ...('deployment' in params ? { deploymentId: params.deployment! } : {}),
    });
    const search = ('deploymentTab' in params ? `&deploymentTab=${encodeURIComponent(params.deploymentTab!)}` : '')
        + ('deploymentSection' in params ? `&deploymentSection=${encodeURIComponent(params.deploymentSection!)}` : '')
        + ('deploymentSetup' in params ? `&deploymentSetup=${encodeURIComponent(params.deploymentSetup!)}` : '')
        + ('deploymentService' in params ? `&deploymentService=${encodeURIComponent(params.deploymentService!)}` : '')
        + ('deploymentDetachTarget' in params ? `&deploymentDetachTarget=${encodeURIComponent(params.deploymentDetachTarget!)}` : '')
        + ('deploymentServiceEditDraftId' in params ? `&deploymentServiceEditDraftId=${encodeURIComponent(params.deploymentServiceEditDraftId!)}` : '')
        + ('deploymentPlugin' in params ? `&deploymentPlugin=${encodeURIComponent(params.deploymentPlugin!)}&deploymentPluginPage=${encodeURIComponent(params.deploymentPluginPage!)}` : '')
        + ('deploymentPluginPath' in params ? `&deploymentPluginPath=${encodeURIComponent(params.deploymentPluginPath!)}` : '')
        + ('deploymentPluginView' in params ? `&deploymentPluginView=${encodeURIComponent(params.deploymentPluginView!)}` : '');
    return `${base}${search}`;
}
