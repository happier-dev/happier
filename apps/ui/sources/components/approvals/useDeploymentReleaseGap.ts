import * as React from 'react';
import { createTodoLinkedEvidenceReaderV1 } from '@happier-dev/protocol/actions/executor/taskLinkedEvidence';
import {
    DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';

import { createDeploymentReadTransport } from '@/components/projects/deployments/deploymentReadTransport';
import { changeTitle, versionName, versionTestRuns } from '@/components/projects/deployments/versions/versionWords';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

type Execute = (...args: Parameters<ReturnType<typeof createFrontDoorActionExecute>>) =>
    ReturnType<ReturnType<typeof createFrontDoorActionExecute>>;
type Input = Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    open: boolean;
    actionId: string;
    review: Readonly<{ environment?: { id: string } | string; revision?: DeploymentReviewRevisionV1 }>;
    /** A Deploy action whose existing entry point identifies the selection as an older release. */
    redeployToOlderRevision?: true;
}>;
type MissingVersion = Readonly<{ flagName: string; versionName: string; runningTest: boolean }>;
type Result = Readonly<{
    missing: readonly MissingVersion[];
    unknown: number;
    inventoryUnavailable?: true;
    /** Versions people see now, whose place in this release is still being read. */
    checking?: number;
    /** How many versions people see now were read. None: the release has nothing to say about flags. */
    checked?: number;
}>;

const defaultExecute = createFrontDoorActionExecute();
const inventoryUnavailable: Result = { missing: [], unknown: 0, inventoryUnavailable: true };

function readOnce<T>(reads: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
    const pending = reads.get(key);
    if (pending) return pending;
    const answer = read();
    reads.set(key, answer);
    return answer;
}

async function readReleaseGap(
    lifetime: ServerAccountScopeLifetime, environmentId: string | undefined, sha: string | undefined,
    execute: Execute, signal: AbortSignal, onChecking: (versions: number) => void,
): Promise<Result> {
    signal.throwIfAborted();
    if (!environmentId) return inventoryUnavailable;
    const transport = createDeploymentReadTransport(lifetime);
    const scope = lifetime.scope;
    const environment = await transport.readEnvironmentHeader(scope, environmentId, { signal });
    if (!environment.ok) return inventoryUnavailable;
    const { projectSourceId } = environment.value;
    const versions = await transport.listVersionRows({ ...scope, projectSourceId }, { signal });
    if (!versions.ok || versions.value.closedEnvironmentIds?.includes(environmentId)) return inventoryUnavailable;

    const { serverId, accountId } = scope;
    const evidence = createTodoLinkedEvidenceReaderV1((actionId, input, sessionId) => {
        signal.throwIfAborted();
        return execute(actionId, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, expectedAccountId: accountId, signal,
            ...(sessionId ? { defaultSessionId: sessionId, externalActionTarget: { kind: 'session', sessionId } } : {}),
        });
    });
    const merged = new Map<string, Promise<string | undefined>>();
    const comparisons = new Map<string, ReturnType<typeof evidence.compareCommit>>();
    const pending = versions.value.items.flatMap(({ title, environment }) => {
        if (environment.environmentId !== environmentId) return [];
        const runningShares = new Set(versionTestRuns(environment)
            ? environment.test?.shares.filter(share => share.percent > 0).map(share => share.versionId) : []);
        const shown = new Set(environment.serving.rules.filter(rule =>
            !rule.off && (rule.kind !== 'share' || rule.percent > 0)).map(rule => rule.versionId));
        const flagName = changeTitle({ title, key: environment.key });
        const choices = environment.choices.flatMap(choice => {
            if (choice.original || choice.value.kind !== 'branch') return [];
            const runningTest = runningShares.has(choice.id);
            if (!runningTest && !shown.has(choice.id)) return [];
            return [{ flagName, versionName: versionName(choice) || choice.value.name, runningTest }];
        });
        if (choices.length === 0) return [];
        const sessionId = environment.links?.session?.id;
        const url = environment.links?.pullRequest?.url;
        const relation = !sha || !sessionId || !url ? Promise.resolve(undefined) : (async () => {
            const mergeSha = await readOnce(merged, JSON.stringify([sessionId, url]), async () => {
                const pr = await evidence.readPullRequest({ sessionId, prRef: { url } });
                return pr?.state === 'merged' ? pr.mergeCommitSha : undefined;
            });
            if (!mergeSha) return undefined;
            return readOnce(comparisons, JSON.stringify([sessionId, mergeSha]), () =>
                evidence.compareCommit({ sessionId, baseOid: mergeSha, headOid: sha }));
        })().catch(() => undefined);
        return choices.map(async version => ({ relation: await relation, version }));
    });
    if (pending.length > 0) onChecking(pending.length);
    const answers = await Promise.all(pending);
    return {
        ...(answers.length > 0 ? { checked: answers.length } : {}),
        missing: answers.flatMap(answer => answer.relation === 'diverged' ? [answer.version] : []),
        unknown: answers.reduce((count, answer) => count + (answer.relation === undefined ? 1 : 0), 0),
    };
}

/** Putting back a release people already had. A Deploy says so only where its entry point knows the release is older. */
export function isReleaseGapAction(actionId: string, redeployToOlderRevision?: true): boolean {
    return actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1
        || (actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 && redeployToOlderRevision === true);
}

/** A read for open historical release reviews. Its result has no part in the approval decision. */
export function useDeploymentReleaseGap(input: Input, execute: Execute = defaultExecute): Result | null {
    const { open, lifetime, review, actionId, redeployToOlderRevision } = input;
    const historical = isReleaseGapAction(actionId, redeployToOlderRevision);
    const environmentId = typeof review.environment === 'string' ? review.environment : review.environment?.id;
    const sha = review.revision?.kind === 'repository' ? review.revision.sha : undefined;
    const target = React.useMemo(() =>
        open && historical && lifetime ? { lifetime, environmentId, sha, execute } : null,
    [open, historical, lifetime, environmentId, sha, execute]);
    const [settled, setSettled] = React.useState<{ target: NonNullable<typeof target>; result: Result }>();

    React.useEffect(() => {
        if (!target?.lifetime.isCurrent()) return;
        const request = new AbortController();
        const retirement = target.lifetime.onRetire(() => request.abort());
        void Promise.resolve().then(() =>
            readReleaseGap(target.lifetime, target.environmentId, target.sha, target.execute, request.signal,
                checking => { if (!request.signal.aborted) setSettled({ target, result: { missing: [], unknown: 0, checking } }); }),
        ).catch(() => inventoryUnavailable).then(result => {
            if (!request.signal.aborted) setSettled({ target, result });
        });
        return () => {
            request.abort();
            retirement.dispose();
        };
    }, [target]);

    return target?.lifetime.isCurrent() && settled?.target === target ? settled.result : null;
}
