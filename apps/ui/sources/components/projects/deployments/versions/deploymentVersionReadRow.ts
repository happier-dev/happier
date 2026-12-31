import type { DeploymentVersionDraftV1, DeploymentVersionServingV1 } from '@happier-dev/protocol';
import type { DeploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { bindDeploymentVersionComparisonV1, projectDeploymentVersionAudiencesV1, type DeploymentVersionReadableItemV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { DeploymentVersionReadRowV1, DeploymentVersionSettledTestReadingV1, DeploymentVersionTestReadingV1 } from '@happier-dev/deployments';

import { countedMeasures } from './testReading';
import { versionForEverybody } from './versionForEverybody';
import { versionCodeIsId } from './versionWords';

/** A version an experiment made starts with its Run's ID. A person may well name the code like the version, and that name is worth reading. */
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-/;

const comparisonMeasures = ({ goal, furtherGoals, limits }: Pick<NonNullable<DeploymentVersionSettledTestReadingV1['operands']>, 'goal' | 'furtherGoals' | 'limits'>) =>
    [goal, ...furtherGoals, ...limits.map(({ measure }) => measure)];

export function projectDeploymentVersionReadRow(row: DeploymentVersionReadableItemV1, serving: DeploymentVersionServingV1,
    draft: DeploymentVersionDraftV1 | null, privateContentFailure?: DeploymentArtifactReadFailureV1, supportsSteps?: true, supportsStepGuards?: true): DeploymentVersionReadRowV1 {
    const { content: _content, serving: _serving, changedByName, keptOnPurpose, audience, offFor, latestPublication,
        countedClosePending, countedCloseRefusal, countedCloseUnavailable, countedPlan, countedResults, askedBy, testGroups, ...environment } = row;
    const { rules, versions, originalVersionId, test } = serving;
    const summaries = audience !== undefined && offFor !== undefined
        ? { audience, offFor } : projectDeploymentVersionAudiencesV1(serving, new Map());
    const plan = draft?.testReading;
    const measures = plan?.measures ?? {};
    const matchingPlan = plan && test && plan.allocationRevision === test.allocationRevision ? plan : undefined;
    const admitted = matchingPlan && test && test.newVisitorsUntilMs !== null && test.resultOnMs !== null
        ? bindDeploymentVersionComparisonV1(matchingPlan.comparison, {
            testId: test.id, round: test.round, allocationRevision: test.allocationRevision, startedAtMs: test.startedAtMs,
            newVisitorsUntilMs: test.newVisitorsUntilMs, resultOnMs: test.resultOnMs,
        })
        : undefined;
    const livePlan = test?.state === 'running' ? (
        matchingPlan ?? (countedPlan && { ...countedPlan, allocationRevision: countedPlan.comparison.allocationRevision })
    ) : undefined;
    const liveComparison = admitted ?? countedPlan?.comparison;
    const environmentPlan = test?.state === 'running' ? livePlan : plan;
    const settled = countedResults?.find(({ result }) =>
        test?.id === result.testId && test.round === result.round && test.allocationRevision === result.allocationRevision);
    const countedRounds = countedResults?.filter(({ interruptedPeriod, result }) =>
        !interruptedPeriod || result.versions.some(({ assigned }) => assigned > 0),
    ).map(({ choice, result, interruptedPeriod, mainGoal: savedGoal, operands: saved }): DeploymentVersionSettledTestReadingV1 => {
        const operands = saved ?? (admitted && admitted.testId === result.testId && admitted.round === result.round
            && admitted.allocationRevision === result.allocationRevision ? admitted : undefined);
        return { state: 'settled', choice, comparison: result,
            ...(interruptedPeriod ? { interruptedPeriod } : {}),
            ...(operands ? { operands: { ...operands, gaps: result.gaps } } : {}),
            measures: { ...countedMeasures(operands ? comparisonMeasures(operands) : savedGoal ? [savedGoal] : [], draft?.pageEvents),
                ...(plan?.allocationRevision === result.allocationRevision ? measures : {}) } };
    });
    const mainGoal = test?.state === 'finished' || test?.state === 'kept'
        ? plan?.allocationRevision === test.allocationRevision ? plan.comparison.goal : settled?.mainGoal
        : undefined;
    let reading: DeploymentVersionTestReadingV1 | undefined = countedRounds?.find(({ comparison }) =>
        comparison === settled?.result);
    if (!reading && !countedCloseUnavailable && !countedCloseRefusal && liveComparison && test?.state === 'running') {
        reading = { state: 'live', comparison: liveComparison,
            measures: { ...countedMeasures(comparisonMeasures(liveComparison), draft?.pageEvents), ...matchingPlan?.measures } };
    }
    const projectedTest = test && {
        ...test, state: test.state === 'finished' ? 'decide' as const : test.state,
        ...(testGroups ? { groups: testGroups } : {}),
        ...(reading ? { reading } : {}),
        ...(countedClosePending ? { countedClosePending } : {}),
        ...(countedCloseRefusal ? { countedCloseRefusal } : {}),
        ...(countedCloseUnavailable ? { countedCloseUnavailable } : {}),
    };
    const copy = new Map(draft?.choices.map(choice => [choice.id, choice]));
    return {
        title: draft?.title ?? null,
        sentence: draft?.sentence ?? null,
        environment: { ...environment, askedBy: askedBy ?? [], serving, off: rules.every(rule => rule.off), test: projectedTest,
            ...(supportsSteps ? { supportsSteps } : {}),
            ...(supportsStepGuards ? { supportsStepGuards } : {}),
            ...(draft?.links === undefined ? {} : { links: draft.links }),
            ...(privateContentFailure ? { privateContentFailure } : {}),
            ...(countedRounds ? { countedRounds } : {}),
            ...(draft?.pageAddress ? { pageAddress: draft.pageAddress } : {}),
            ...(draft?.pageEditor ? { pageEditor: draft.pageEditor } : {}),
            ...(environmentPlan ? { testReading: environmentPlan } : {}),
            ...(mainGoal ? { mainGoal } : {}),
            publishedAtMs: latestPublication?.publishedAtMs ?? null,
            changedByName: changedByName ?? null, keptOnPurpose: keptOnPurpose ?? false, oneVersionId: versionForEverybody(serving),
            ...summaries,
            choices: versions.map(({ id, value }) => {
                const choice = copy.get(id);
                return { id, original: id === originalVersionId, value, ...(versionCodeIsId({ id, value }) && (id === originalVersionId || RUN_ID.test(id)) ? { codeIsId: true } : {}), name: choice?.name || null,
                    sentence: choice?.sentence ?? null, picture: null };
            }),
            ...(draft?.pageEvents ? { pageEvents: draft.pageEvents } : {}),
        },
    };
}
