import * as React from 'react';

import { deploymentVersionQuestionSubjectKey, readDeploymentVersionAnswer, readDeploymentVersionQuestion } from '@/components/inbox/deploymentVersionQuestionNoticeText';
import { readDeploymentVersionResult, type DeploymentVersionResultSubject } from '@/components/inbox/deploymentVersionResultNoticeText';
import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';

/** Opens the private titles of the flags and tests somebody asks about or that have an answer, once for each set of them. */
export function useDeploymentVersionQuestionSubjects(notices: readonly AccountNoticeArtifact[], serverId: string | null): ReadonlyMap<string, DeploymentVersionResultSubject> | null {
    const questions = React.useMemo(() => notices.flatMap(({ header }) => readDeploymentVersionQuestion(header) ?? readDeploymentVersionAnswer(header) ?? readDeploymentVersionResult(header) ?? []), [notices]);
    // Another round of the same test has its own answer.
    const key = questions.length === 0 ? null
        : JSON.stringify([...new Set(questions.map((question) => JSON.stringify([question.environment.projectSourceId, question.environment.environmentId, question.versionKey, 'round' in question ? question.round : null])))].sort());
    return useScopedSharingRead(key, serverId, async (scope, signal, _isCurrent, lifetime) => {
        const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
        const transport = createDeploymentReadTransport(lifetime);
        const [projects, environments] = await Promise.all([
            Promise.all([...new Set(questions.map(({ environment }) => environment.projectSourceId))]
                .map((projectSourceId) => transport.listVersionRows?.({ ...scope, projectSourceId }, { signal }))),
            Promise.all([...new Set(questions.map(({ environment }) => environment.environmentId))]
                .map((environmentId) => transport.readEnvironmentNames(scope, { environmentId }, { signal }))),
        ]);
        const tests = new Map(projects.flatMap((read) => read?.ok ? read.value.items.map(({ environment }) =>
            [deploymentVersionQuestionSubjectKey({ environment, versionKey: environment.key }), { choices: environment.choices, rounds: environment.countedRounds }] as const) : []));
        const titles = new Map(projects.flatMap((read) => read?.ok ? [
            ...read.value.items.map(({ title, environment }) => [deploymentVersionQuestionSubjectKey({ environment, versionKey: environment.key }), title] as const),
            ...(read.value.drafts ?? []).map((draft) => [deploymentVersionQuestionSubjectKey({ environment: draft, versionKey: draft.key }), draft.title] as const),
        ] : []));
        const names = new Map(environments.flatMap((read) => read.ok ? read.value.items.flatMap((row) => row.contentRedacted === true ? [] : [[row.id, row.name] as const]) : []));
        return new Map(questions.map((question) => {
            const subject = deploymentVersionQuestionSubjectKey(question);
            return [subject, { title: titles.get(subject)?.trim() || null, environmentName: names.get(question.environment.environmentId) ?? null, ...('round' in question ? tests.get(subject) : {}) }] as const;
        }));
    }).value;
}
