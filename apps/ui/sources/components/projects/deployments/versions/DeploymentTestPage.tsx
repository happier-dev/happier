import * as React from 'react';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolvePublicShareApplicationUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { Modal } from '@/modal';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';

import { buildDeploymentInsightsHref, deploymentInsightsPath } from '../deploymentInsightsNavigation';
import { DeploymentTestView } from './DeploymentTestView';
import type { DeploymentVersionActions } from './deploymentVersionViews';
import { openTestTell } from './openTestTell';
import { useDeploymentVersionNoticePreferences } from './useDeploymentVersionPrivateReads';
import { changeTitle, versionTestRuns } from './versionWords';
import { askAgentForEvent } from './useAddEvent';
import { openChangeShares } from './openChangeShares';
import { countedMeasures, measureOf, measureTitleOf } from './testReading';
import { useDeploymentAnotherRound } from './useDeploymentAnotherRound';
import { useDeploymentTestGoalCheck } from './useDeploymentTestGoalCheck';
import { useDeploymentTestLinks } from './useDeploymentTestLinks';
import { useDeploymentTestNumbers } from './useDeploymentTestNumbers';
import { presentPageEditorOpening } from './presentPageEditorOpening';
import { useShownPageChange } from './useShownPageChange';
import { useTestNextStep } from './useTestNextStep';

/** One test, with where it was made and the link that shows it to somebody else. What comes next before it starts stands on the draft's and the flag's page. */
export function DeploymentTestPage({ lifetime, projectSourceId, demand, round, ...view }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    demand: DeploymentReadDemandV1;
    /** An earlier round of this test is open. */
    round?: number;
    actions: DeploymentVersionActions;
}> & Omit<React.ComponentProps<typeof DeploymentTestView>, 'actions' | 'links' | 'onPage' | 'onShare' | 'onChangeShares' | 'check' | 'onTellMe' | 'anotherRound' | 'told' | 'onAskAboutEvent' | 'behind' | 'behindNotKept'>) {
    const { scope } = lifetime;
    const { environmentId } = view.version;
    const { key } = view.change;
    const copy = useClipboardWrite(scope);
    const share = React.useCallback(async () => {
        const at = { id: environmentId, projectSourceId };
        const path = round === undefined ? deploymentInsightsPath(at, 'tests', key) : deploymentInsightsPath(at, 'tests', key, round);
        const link = resolvePublicShareApplicationUrl(buildDeploymentInsightsHref({ serverId: scope.serverId, projectSourceId, environmentId }, path), scope.serverId);
        const copied = link !== null && await copy(link);
        publishPresentationNotice({ key: 'visitorVersions.share', severity: copied ? 'info' : 'error', message: t(copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLinkFailed') });
    }, [copy, environmentId, key, projectSourceId, round, scope]);
    const address = { projectSourceId, environmentId };
    const links = useDeploymentTestLinks(lifetime, address, view.version, demand);
    const { reading = null, readOnly = false } = view;
    const canStart = Boolean(view.onStart) && !readOnly && !versionTestRuns(view.version);
    const nextStep = useTestNextStep(lifetime, address, canStart ? view.version : null, demand, view.onStart);
    const behind = useDeploymentTestNumbers(lifetime, projectSourceId, view.version, reading, demand);
    const saved = view.version.test?.reading;
    const goal = reading?.comparison.goals.find((candidate) => candidate.purpose === 'main');
    const decided = view.version.test?.state === 'kept' && !readOnly;
    const check = useDeploymentTestGoalCheck(lifetime, view.version, reading && goal ? measureOf(reading, goal.id).title : null, decided && demand.visible);
    const { test, testReading } = view.version;
    const testId = test && !readOnly && view.counted && (test.state === 'running' || test.state === 'lastVisitors') ? test.id : null;
    const notices = useDeploymentVersionNoticePreferences(lifetime, React.useMemo(() => testId === null ? null : { environmentId, key, testId }, [environmentId, key, testId]));
    const openTell = () => {
        const filter = testReading?.comparison.goal.step?.propertyFilter;
        if (notices.code === 'counted_filter_requires_plaintext') {
            Modal.alert(t('visitorVersions.tellMe'), t('visitorVersions.filterReadable', { condition: filter ? `${filter.key}: ${String(filter.value)}` : t('visitorVersions.goal') }));
        } else if (notices.status === 'denied') {
            Modal.alert(t('visitorVersions.tellMe'), t('visitorVersions.noRight', { environment: view.version.environmentName }));
        } else {
            openTestTell({ environmentName: view.version.environmentName, choices: notices.choices, resultOnMs: test?.resultOnMs ?? null, save: notices.save,
                limits: testReading ? testReading.comparison.limits.map(({ measure }) => measureTitleOf({ ...countedMeasures([measure], view.version.pageEvents), ...testReading.measures }, measure.id))
                    : reading ? reading.comparison.limits.map(({ id }) => measureOf(reading, id).title) : [] });
        }
    };
    const askAboutEvent = (measureId: string) => {
        if (!reading) return;
        const { title } = measureOf(reading, measureId), plan = testReading?.comparison;
        const name = plan && [plan.goal, ...plan.furtherGoals, ...plan.limits.map(({ measure }) => measure)].find(({ id }) => id === measureId)?.step?.event;
        void askAgentForEvent(lifetime, projectSourceId, t('visitorVersions.unversionedPrompt', { event: name && name !== title ? `${title} (${name})` : title, test: changeTitle(view.change) }));
    };
    const roundFrom = useDeploymentAnotherRound({ lifetime, address, version: view.version });
    const anotherRound = (versionId: string) => {
        const from = roundFrom(versionId);
        if (from.kind === null) return null;
        if (from.kind === 'livePage') return async () => presentPageEditorOpening(await from.open(), view.onOpenApproval);
        return async () => {
            const opened = await from.open();
            if ('ok' in opened && opened.ok) return;
            if ('errorCode' in opened) return alertActionExecutionFailure(opened, { title: t('visitorVersions.designNotOpened') });
            // A design from before each version kept its drawing and its Session is improved from the design itself.
            const byHand = 'kind' in opened && (opened.reason === 'design_frame_unavailable' || opened.reason === 'design_session_unavailable');
            Modal.alert(t('visitorVersions.designNotOpened'), t(byHand ? 'visitorVersions.roundByHand' : 'visitorVersions.tryLater'));
        };
    };
    // A test the Home doesn't count, or an older Home, has nothing to tell.
    const tells = notices.status === 'ready' || notices.status === 'denied' || notices.code === 'counted_filter_requires_plaintext';
    const shown = useShownPageChange(lifetime, { projectSourceId, change: view.change, version: view.version, onOpenApproval: view.onOpenApproval });
    return <DeploymentTestView {...view} onStart={nextStep.start} {...(shown ? { onPage: shown } : {})} {...(behind ? { behind } : {})} behindNotKept={saved?.state === 'settled' && !saved.operands} links={links} {...(readOnly || round !== undefined ? {} : { anotherRound })} check={check} onTellMe={testId !== null && tells ? openTell : undefined} told={notices.choices !== null && Object.values(notices.choices).some(Boolean)} onShare={() => void share()} onAskAboutEvent={askAboutEvent}
        onChangeShares={() => openChangeShares({ change: view.change, version: view.version, reading, actions: view.actions, onOpenApproval: view.onOpenApproval })} />;
}
