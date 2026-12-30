import { ForgeCiActionResultSchemasV1, GITHUB_PROJECT_READ_ACTIONS_V1, GithubOverviewTargetResultV1Schema,
    type ForgeCiRunV1 } from '@happier-dev/triage-protocol/ci/v1';
import { ForgeReleaseActionResultSchemasV1 } from '@happier-dev/triage-protocol/releases/v1';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { sameScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import { createHomeWidgetDecisionOffer, createHomeWidgetGithubRoute } from '@/activity/actions/homeWidgetActionOffer';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { HomeWidgetSubject, HomeWidgetTemplateData } from './homeWidgetData';

type Project = Readonly<{ key: string; workspaceRefId: string; title: string; repository: ScmHostingRepositoryIdentityV1 | null }>;
type GithubPin = Readonly<{ kind: 'ci' | 'release'; repository: ScmHostingRepositoryIdentityV1; subject: HomeWidgetSubject;
    scope: ServerAccountScope; workspaceRefId: string }>;
type Status = Extract<HomeWidgetTemplateData, { template: 'status' }>;
type Invoke = (localId: typeof GITHUB_PROJECT_READ_ACTIONS_V1[keyof typeof GITHUB_PROJECT_READ_ACTIONS_V1], input: unknown) => Promise<unknown>;

const statusData = (status: Status['status'], since = 0, detail = ''): Status => ({ template: 'status', status, since, detail });

export function projectGithubHomeWidgetPins(scope: ServerAccountScope, projects: readonly Project[],
    privacy: HomeWidgetSubject['privacy'], labels: Readonly<Record<GithubPin['kind'], string>>): readonly GithubPin[] {
    return projects.flatMap(project => {
        const repository = project.repository;
        if (repository?.kind !== 'github') return [];
        const pin = (kind: GithubPin['kind']): GithubPin => ({
            kind, repository, scope, workspaceRefId: project.workspaceRefId,
            subject: {
                ...(kind === 'ci' && privacy === 'include_preview' && { openRoute: createHomeWidgetGithubRoute(scope, project.workspaceRefId) }),
                kind: 'status', id: activityItemInstanceKey(scope, JSON.stringify(['status', 'github', project.key, kind])),
                title: privacy === 'status_only' ? labels[kind] : project.title || labels[kind],
                subtitle: labels[kind], source: labels[kind], glyph: kind === 'ci' ? 'checkmark.circle' : 'arrow.triangle.branch',
                recency: 0, state: 'stale', privacy, unit: { kind: 'count' },
                window: { start: 0, end: 0, label: '' }, data: statusData('unknown'),
            },
        });
        return [pin('ci'), pin('release')];
    });
}

function runStatus(run: ForgeCiRunV1): Status['status'] {
    const { phase, outcome, outcomeBucket } = run.state;
    if (phase === 'waiting' || outcome === 'action_required') return 'waiting';
    if (phase === 'queued' || phase === 'running') return 'running';
    if (outcome === 'success') return 'ok';
    return outcomeBucket === 'failed' ? 'failed' : 'unknown';
}

function runTime(run: ForgeCiRunV1): number {
    return run.updatedAtMs ?? run.completedAtMs ?? run.startedAtMs ?? run.createdAtMs ?? 0;
}

function failed(pin: GithubPin, failure?: TriageSourceFailureV1): HomeWidgetSubject {
    return { ...pin.subject, state: failure?.class === 'permission' || failure?.class === 'authentication' ? 'noAccess' : 'unreachable' };
}

/** Both Status pins go through the same published provider Actions as the Project's GitHub Overview. */
export async function readGithubHomeWidgetSnapshot(pin: GithubPin, invoke: Invoke): Promise<HomeWidgetSubject> {
    const subject = pin.subject;
    const { repository } = pin;
    if (pin.kind === 'release') {
        const result = ForgeReleaseActionResultSchemasV1.readLatestRelease.parse(
            await invoke(GITHUB_PROJECT_READ_ACTIONS_V1.readLatestRelease, { repository }));
        if (result.kind !== 'value') return failed(pin, result.kind === 'unavailable' ? result.failure : undefined);
        const release = result.value;
        if (!release) return { ...subject, state: 'empty' };
        const recency = Date.parse(release.publishedAt ?? release.createdAt) || 0;
        return { ...subject, state: 'ok', recency, data: statusData('ok', recency,
            subject.privacy === 'status_only' ? '' : release.tagName) };
    }

    const target = GithubOverviewTargetResultV1Schema.parse(
        await invoke(GITHUB_PROJECT_READ_ACTIONS_V1.resolveDefaultTarget, { repository }));
    if (target.kind === 'unavailable') return failed(pin, target.failure);
    if (!sameScmHostingRepositoryIdentity(repository, target.value.repository)) return failed(pin);
    const { branch, headSha } = target.value;
    const readRepository = target.value.canonicalRepository ?? repository;
    const [current, recent] = await Promise.all([
        invoke(GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, { repository: readRepository, filters: { branch, headSha } })
            .then(value => ForgeCiActionResultSchemasV1.listRuns.parse(value)),
        invoke(GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, { repository: readRepository, filters: { branch } })
            .then(value => ForgeCiActionResultSchemasV1.listRuns.safeParse(value), () => undefined),
    ]);
    if (current.kind !== 'value') return failed(pin, current.kind === 'unavailable' ? current.failure : undefined);
    const runs = current.value.rows;
    const complete = current.value.continuation === null && current.value.incomplete === null
        && current.value.omittedRowCount === 0 && !current.value.projectionTruncated;
    const failedRuns = complete && subject.privacy === 'include_preview'
        ? runs.filter(({ state }) => state.phase === 'completed' && state.outcomeBucket === 'failed') : [];
    const failedRun = failedRuns.length === 1 ? failedRuns[0] : undefined;
    const retry = failedRun && sameScmHostingRepositoryIdentity(readRepository, failedRun.ref.repository)
        ? createHomeWidgetDecisionOffer(subject.id, pin.scope, { kind: 'ciRetry', workspaceRefId: pin.workspaceRefId,
            input: { repository: readRepository, runId: failedRun.ref.runId, attempt: failedRun.currentAttempt?.attemptId } }) : undefined;
    const statuses = runs.map(runStatus);
    const status = statuses.includes('failed') ? 'failed' : statuses.includes('waiting') ? 'waiting'
        : statuses.includes('running') ? 'running' : complete && statuses.length > 0
            && statuses.every(value => value === 'ok') ? 'ok' : 'unknown';
    const recency = runs.reduce((latest, run) => Math.max(latest, runTime(run)), 0);
    const history = recent?.success && recent.data.kind === 'value' ? recent.data.value.rows.map(run => {
        const state = runStatus(run);
        return { t: runTime(run), state: state === 'ok' || state === 'failed' || state === 'running' ? state : 'none' as const };
    }).reverse() : undefined;
    return { ...subject, state: runs.length > 0 ? 'ok' : complete ? 'empty' : 'stale', recency,
        ...(retry ? { actionOffers: [retry] } : {}),
        data: { ...statusData(status, recency, subject.privacy === 'status_only' ? '' : branch), history } };
}
