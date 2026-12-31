import type { AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { DeploymentVersionChoiceView, DeploymentVersionView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { testDayWords } from '@/components/projects/deployments/versions/testNow';
import { testAnswer } from '@/components/projects/deployments/versions/testReading';
import { t } from '@/text';

import { deploymentVersionQuestionSubjectKey, type DeploymentVersionQuestionSubject } from './deploymentVersionQuestionNoticeText';

/** What the finished rounds of a test brought back, as the reader's own rights open it. */
export type DeploymentVersionResultSubject = DeploymentVersionQuestionSubject & Readonly<{
    choices?: readonly DeploymentVersionChoiceView[];
    rounds?: DeploymentVersionView['countedRounds'];
}>;

/** The test this message is about, its round, and whether it warns before the end. */
export function readDeploymentVersionResult(header: AccountNoticeArtifactHeaderV1) {
    const { page, source } = header;
    if (source.kind !== 'host' || source.topic !== 'deployment_version_result' || !page || !('kind' in page) || page.page !== 'deployment_version_result') return null;
    return { ...page, warning: source.warning ?? null };
}

/** The Home stores neither the private title nor a number: both are read here, and its key stands for a title nobody may read. */
export function deploymentVersionResultNoticeText(header: AccountNoticeArtifactHeaderV1,
    subjects: ReadonlyMap<string, DeploymentVersionResultSubject> | null | undefined): Readonly<{ title: string; body: string }> | null {
    const result = readDeploymentVersionResult(header);
    if (!result) return null;
    const subject = subjects?.get(deploymentVersionQuestionSubjectKey(result));
    const change = subject?.title ?? result.versionKey;
    const place = subject?.environmentName ?? null;
    if (result.warning === 'worse') return { title: t('visitorVersions.resultNoticeWorse', { change }), body: joinHappierFacts(t('visitorVersions.resultNoticeWorseBody'), place) };
    if (result.warning === 'few') return { title: t('visitorVersions.resultNoticeFew', { change }), body: joinHappierFacts(t('visitorVersions.resultNoticeFewBody'), place) };
    if (result.warning === 'stepGuardRestored') return { title: t('visitorVersions.guardNotice', { change }), body: joinHappierFacts(t('visitorVersions.guardNoticeBody'), place) };
    const round = subject?.rounds?.find(({ comparison }) => comparison.round === result.round);
    const answer = round && subject?.choices ? testAnswer(round, subject.choices, testDayWords) : null;
    return { title: t('visitorVersions.resultNotice', { change }), body: joinHappierFacts(answer?.title ?? t('visitorVersions.resultNoticeOver'), place) };
}
