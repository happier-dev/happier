import type { AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { t } from '@/text';

/** What the reader's own rights open for one question: the flag's private title and the Environment's name. */
export type DeploymentVersionQuestionSubject = Readonly<{ title: string | null; environmentName: string | null }>;

/** The flag or test somebody asks about, and who that is. */
export function readDeploymentVersionQuestion(header: AccountNoticeArtifactHeaderV1) {
    const { page } = header;
    return page && 'kind' in page && page.page === 'deployment_version_question' ? page : null;
}

export function readDeploymentVersionAnswer(header: AccountNoticeArtifactHeaderV1) {
    const { page } = header;
    return page && 'kind' in page && page.page === 'deployment_version_answer' ? page : null;
}

export function deploymentVersionQuestionSubjectKey(question: Readonly<{ environment: Readonly<{ environmentId: string }>; versionKey: string }>): string {
    return JSON.stringify([question.environment.environmentId, question.versionKey]);
}

/** The question in the reader's language. The Home stores no private title, so without a readable one its key stands there. */
export function deploymentVersionQuestionNoticeText(header: AccountNoticeArtifactHeaderV1, people: ReadonlyMap<string, string> | null | undefined,
    subjects: ReadonlyMap<string, DeploymentVersionQuestionSubject> | null | undefined): Readonly<{ title: string; body: string }> | null {
    const question = readDeploymentVersionQuestion(header);
    if (!question) return null;
    const name = people?.get(sharePrincipalKey({ kind: 'account', accountId: question.askerAccountId }));
    const subject = subjects?.get(deploymentVersionQuestionSubjectKey(question));
    const change = subject?.title ?? question.versionKey;
    return {
        title: name ? t('visitorVersions.questionNotice', { name, change }) : t('visitorVersions.questionNoticeUnnamed', { change }),
        body: subject?.environmentName ? t('visitorVersions.questionNoticeBody', { environment: subject.environmentName }) : t('visitorVersions.questionNoticeBodyHere'),
    };
}

export function deploymentVersionAnswerNoticeText(header: AccountNoticeArtifactHeaderV1, people: ReadonlyMap<string, string> | null | undefined,
    subjects: ReadonlyMap<string, DeploymentVersionQuestionSubject> | null | undefined): Readonly<{ title: string; body: string }> | null {
    const answer = readDeploymentVersionAnswer(header);
    if (!answer) return null;
    const name = people?.get(sharePrincipalKey({ kind: 'account', accountId: answer.deciderAccountId }));
    const subject = subjects?.get(deploymentVersionQuestionSubjectKey(answer));
    const change = subject?.title ?? answer.versionKey;
    return {
        title: name ? t('visitorVersions.decidedNotice', { name, change }) : t('visitorVersions.decidedNoticeUnnamed', { change }),
        body: joinHappierFacts(t('visitorVersions.decidedNoticeBody'), subject?.environmentName),
    };
}
