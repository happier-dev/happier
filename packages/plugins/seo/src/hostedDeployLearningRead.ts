import {
    isPluginActionApprovalRequestCreated,
    type ActionApprovalRequestCreatedResult, type PluginActionInputById, type PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import { SEO_PLUGIN_ID } from './seoActionIds.js';
import { SEO_DEPLOY_IMPACT_LEARNING } from './workflow.js';

type LearningReadAction = 'artifact.list' | 'workflow.trigger.list' | 'workflow.run.list' | 'workflow.run.get';
type LearningRead = <K extends LearningReadAction>(
    action: K, input: PluginActionInputById[K], options: { signal: AbortSignal },
) => Promise<PluginActionResultById[K] | ActionApprovalRequestCreatedResult>;

export type HostedDeployLearningResult =
    | { status: 'no_eligible_deploys' }
    | { status: 'written'; artifactId: string; changedPages: number; insufficientSample: boolean };

export const HOSTED_DEPLOY_LEARNING_WORKFLOW = `plugin:${SEO_PLUGIN_ID}/${SEO_DEPLOY_IMPACT_LEARNING}` as const;

type LearningSchedule = PluginActionResultById['workflow.trigger.list']['sets'][number];

export async function readHostedDeployLearningSchedules(siteIds: ReadonlySet<string>, read: LearningRead, signal: AbortSignal) {
    if (!siteIds.size) return [];
    const triggers = await read('workflow.trigger.list', { workflow: HOSTED_DEPLOY_LEARNING_WORKFLOW }, { signal });
    if (isPluginActionApprovalRequestCreated(triggers)) return [];
    return triggers.sets.flatMap(set => {
        const siteId = set.context?.inputs?.siteId;
        return 'hostedWorkflow' in set && set.hostedWorkflow === true && typeof siteId === 'string' && siteIds.has(siteId)
            ? [{ siteId, set }] : [];
    });
}

export async function readHostedDeployLearning(
    schedules: readonly Readonly<{ siteId: string; set: LearningSchedule }>[], read: LearningRead, signal: AbortSignal,
    machineArtifactBySite: ReadonlyMap<string, string | undefined>,
): Promise<ReadonlyMap<string, HostedDeployLearningResult>> {
    const options = { signal };
    const latestBySite = new Map<string, { id: string; finishedAt: string }>();
    await Promise.all(schedules.map(async ({ siteId, set }) => {
        const page = await read('workflow.run.list', { automationId: set.automationId, origin: 'automation', states: ['succeeded'], limit: 1 }, options);
        if (isPluginActionApprovalRequestCreated(page)) return;
        const run = page.runs[0];
        if (!run?.finishedAt || run.machineId !== null) return;
        const previous = latestBySite.get(siteId);
        if (!previous || run.finishedAt > previous.finishedAt || (run.finishedAt === previous.finishedAt && run.id > previous.id)) {
            latestBySite.set(siteId, { id: run.id, finishedAt: run.finishedAt });
        }
    }));
    const results = new Map<string, HostedDeployLearningResult>();
    await Promise.all(Array.from(latestBySite, async ([siteId, run]) => {
        const detail = await read('workflow.run.get', { runId: run.id, includeUsage: false }, options);
        if (isPluginActionApprovalRequestCreated(detail)) return;
        const value = detail.result;
        if (!value || typeof value !== 'object' || !('status' in value)) return;
        if (value.status === 'no_eligible_deploys') {
            results.set(siteId, { status: value.status });
        } else if (value.status === 'written' && 'artifactId' in value && typeof value.artifactId === 'string'
            && 'changedPages' in value && typeof value.changedPages === 'number'
            && 'insufficientSample' in value && typeof value.insufficientSample === 'boolean') {
            const machineArtifactId = machineArtifactBySite.get(siteId);
            if (machineArtifactId && machineArtifactId !== value.artifactId) {
                // Editing takeaways does not change when the review was produced.
                const headers = await read('artifact.list', { artifactIds: [machineArtifactId] }, options);
                if (!isPluginActionApprovalRequestCreated(headers) && headers.items.some(artifact =>
                    artifact.artifactId === machineArtifactId && artifact.createdAt > Date.parse(run.finishedAt))) return;
            }
            results.set(siteId, { status: value.status, artifactId: value.artifactId,
                changedPages: value.changedPages, insufficientSample: value.insufficientSample });
        }
    }));
    return results;
}
