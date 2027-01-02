import {
    isPluginActionApprovalRequestCreated,
    type ActionApprovalRequestCreatedResult, type PluginActionInputById, type PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import { SEO_PLUGIN_ID } from './seoActionIds.js';
import { SEO_DEPLOY_IMPACT_LEARNING } from './workflow.js';

type LearningReadAction = 'artifact.list' | 'workflow.trigger.list' | 'workflow.run.list' | 'workflow.run.get';
type LearningRead<K extends LearningReadAction> = (
    input: PluginActionInputById[K], options: { signal: AbortSignal },
) => Promise<PluginActionResultById[K] | ActionApprovalRequestCreatedResult>;

type WrittenReview = { status: 'written'; artifactId: string; changedPages: number; insufficientSample: boolean };
export type HostedDeployLearningResult = { status: 'no_eligible_deploys'; artifactId?: string } | WrittenReview;

export const HOSTED_DEPLOY_LEARNING_WORKFLOW = `plugin:${SEO_PLUGIN_ID}/${SEO_DEPLOY_IMPACT_LEARNING}` as const;

type LearningSchedule = PluginActionResultById['workflow.trigger.list']['sets'][number];

export async function readHostedDeployLearningSchedules(
    siteIds: ReadonlySet<string>, readSchedules: LearningRead<'workflow.trigger.list'>, signal: AbortSignal,
): Promise<Array<{ siteId: string; set: LearningSchedule }>> {
    if (!siteIds.size) return [];
    const triggers = await readSchedules({ workflow: HOSTED_DEPLOY_LEARNING_WORKFLOW }, { signal });
    if (isPluginActionApprovalRequestCreated(triggers)) return [];
    return triggers.sets.flatMap(set => {
        const siteId = set.context?.inputs?.siteId;
        return 'hostedWorkflow' in set && set.hostedWorkflow === true && typeof siteId === 'string' && siteIds.has(siteId)
            ? [{ siteId, set }] : [];
    });
}

export async function readHostedDeployLearning(
    schedules: readonly Readonly<{ siteId: string; set: LearningSchedule }>[],
    read: Readonly<{
        listRuns: LearningRead<'workflow.run.list'>;
        getRun: LearningRead<'workflow.run.get'>;
        listArtifacts: LearningRead<'artifact.list'>;
    }>,
    signal: AbortSignal,
    machineArtifactBySite: ReadonlyMap<string, string | undefined>,
): Promise<ReadonlyMap<string, HostedDeployLearningResult>> {
    const options = { signal };
    const latestBySite = new Map<string, { id: string; finishedAt: string }>();
    await Promise.all(schedules.map(async ({ siteId, set }) => {
        const selection = {
            automationId: set.automationId, origin: 'automation' as const, states: ['succeeded' as const],
            order: 'finished_at' as const, limit: 1,
        };
        const page = await read.listRuns(selection, options);
        if (isPluginActionApprovalRequestCreated(page)) return;
        const run = page.runs[0];
        if (!run?.finishedAt || run.machineId !== null) return;
        const previous = latestBySite.get(siteId);
        if (!previous || run.finishedAt > previous.finishedAt || (run.finishedAt === previous.finishedAt && run.id > previous.id)) {
            latestBySite.set(siteId, { id: run.id, finishedAt: run.finishedAt });
        }
    }));
    const results = new Map<string, HostedDeployLearningResult>();
    const pendingRecencyCheck: Array<Readonly<{
        siteId: string;
        reviewCreatedAt: number;
        machineArtifactId: string;
        result: HostedDeployLearningResult;
    }>> = [];
    await Promise.all(Array.from(latestBySite, async ([siteId, run]) => {
        const detail = await read.getRun({ runId: run.id, includeUsage: false }, options);
        if (isPluginActionApprovalRequestCreated(detail)) return;
        const value = detail.result;
        if (!value || typeof value !== 'object' || !('status' in value)) return;
        const artifactId = 'artifactId' in value && typeof value.artifactId === 'string' ? value.artifactId : undefined;
        let candidate: HostedDeployLearningResult;
        let reviewCreatedAt: number;
        if (value.status === 'no_eligible_deploys') {
            results.set(siteId, { status: value.status });
            if (!artifactId || !('artifactCreatedAt' in value) || typeof value.artifactCreatedAt !== 'number') return;
            candidate = { status: value.status, artifactId };
            reviewCreatedAt = value.artifactCreatedAt;
        } else if (value.status === 'written' && artifactId
            && 'changedPages' in value && typeof value.changedPages === 'number'
            && 'insufficientSample' in value && typeof value.insufficientSample === 'boolean') {
            candidate = { status: value.status, artifactId, changedPages: value.changedPages, insufficientSample: value.insufficientSample };
            reviewCreatedAt = Date.parse(run.finishedAt);
        } else {
            return;
        }
        const machineArtifactId = machineArtifactBySite.get(siteId);
        if (machineArtifactId && machineArtifactId !== artifactId) {
            pendingRecencyCheck.push({ siteId, reviewCreatedAt, machineArtifactId, result: candidate });
        } else {
            results.set(siteId, candidate);
        }
    }));
    if (pendingRecencyCheck.length > 0) {
        const artifactIds = [...new Set(pendingRecencyCheck.map(item => item.machineArtifactId))];
        // Editing takeaways does not change when the review was produced.
        const headers = await read.listArtifacts({ artifactIds }, options);
        const createdAtByArtifactId = isPluginActionApprovalRequestCreated(headers)
            ? null
            : new Map(headers.items.map(artifact => [artifact.artifactId, artifact.createdAt]));
        for (const item of pendingRecencyCheck) {
            const machineCreatedAt = createdAtByArtifactId?.get(item.machineArtifactId);
            if (machineCreatedAt !== undefined && machineCreatedAt > item.reviewCreatedAt) continue;
            results.set(item.siteId, item.result);
        }
    }
    return results;
}
