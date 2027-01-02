import * as React from 'react';

import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachineName } from '@/sync/store/hooks';
import { t } from '@/text';

import { openAppServerKey } from './AppServerKey';
import { DeploymentFlagView } from './DeploymentFlagView';
import type { FlagCodeLine } from './FlagAbout';
import type { VersionVisitor } from './FlagWhy';
import { guardReadingWords, guardTitle, guardTitles } from './flagGuards';
import { loadFlagCodeLines } from './loadFlagCodeLines';
import { openDeploymentOnlyUsPage } from './openDeploymentOnlyUsPage';
import { openFlagAgentSession } from './openFlagAgentSession';
import { openFlagWhy } from './openFlagWhy';
import { useDeploymentTestStartNumbers } from './useDeploymentTestStartNumbers';
import { useDeploymentAudienceChoices, useDeploymentVersionExplanation, useDeploymentVersionHistory } from './useDeploymentVersionPrivateReads';
import { useFlagUs } from './useFlagUs';
import { useShownPageChange } from './useShownPageChange';
import { changeTitle } from './versionWords';

type Props = Omit<React.ComponentProps<typeof DeploymentFlagView>, 'us' | 'groups' | 'groupsAgain' | 'onSetUpGroups' | 'history' | 'historyAgain' | 'code' | 'pageChange' | 'onWhy' | 'onOpenPage' | 'guarding' | 'numbersComputer' | 'onLookInto'> & Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    demand: DeploymentReadDemandV1;
    /** Insights counts what happens in this Environment. */
    counted: boolean;
    /** The computer that keeps this Environment's numbers, if one does. */
    collectorMachineId: string | null;
    /** Where the app is served now; null when nothing is live. */
    pageAddress: string | null;
}>;

const notRead = (status: 'loading' | 'ready' | 'denied' | 'unavailable') => status === 'denied' || status === 'unavailable';

/** One flag with what only its own page needs: the app's groups, what happened, and the places in the code. */
export function DeploymentFlagPage({ lifetime, projectSourceId, demand, counted, collectorMachineId, pageAddress, ...view }: Props) {
    const { change, environmentId, nowMs } = view;
    const { key } = change;
    const version = change.environments.find((candidate) => candidate.environmentId === environmentId)!;
    const { revision } = version;
    const visible = useLayoutPresentationActive();
    const shown = useShownPageChange(lifetime, { projectSourceId, change, version, onOpenApproval: view.onOpenApproval });
    const choices = useDeploymentAudienceChoices(lifetime, { environmentId, revision });
    const history = useDeploymentVersionHistory(lifetime, { environmentId, key, revision });
    const guards = version.supportsStepGuards === true && !shown;
    const read = useDeploymentTestStartNumbers(lifetime, { projectSourceId, environmentId }, guards && counted ? version : null, demand, undefined, choices.status === 'ready' ? choices.groups : null);
    const numbers = read.status === 'ready' ? read.numbers : read.status === 'loading' ? undefined : null;
    const computer = useServerScopedMachineName(lifetime.scope.serverId, collectorMachineId);
    const us = useFlagUs(lifetime, projectSourceId, visible);
    const [code, setCode] = React.useState<readonly FlagCodeLine[] | null>(null);
    React.useEffect(() => {
        let current = true;
        setCode(null);
        void loadFlagCodeLines(lifetime, { projectSourceId, keys: [key] }).then((lines) => { if (current) setCode(lines?.[key] ?? null); }, () => { if (current) setCode(null); });
        return () => { current = false; };
    }, [key, lifetime, projectSourceId]);
    const useExplanation = ({ personId, groupIds, path }: VersionVisitor) => {
        const { status, data, retry } = useDeploymentVersionExplanation(lifetime, { environmentId, key, path, ...(personId ? { personId } : {}), ...(groupIds.length > 0 ? { groupIds } : {}) });
        return { status: status === 'denied' ? 'unavailable' as const : status, value: data, retry };
    };
    const openPage = async (url: string) => {
        const opened = await openDeploymentOnlyUsPage(lifetime, { environmentId, url }).catch(() => false);
        if (!opened) Modal.alert(t('visitorVersions.openToLook'), t('visitorVersions.pageNotOpened'));
    };
    const lookInto = async () => {
        const worse = version.steps?.guards?.find(({ last }) => last?.judgment === 'worse')?.last, words = worse && guardReadingWords(worse);
        const flag = `${changeTitle(change)} (${key})`, environment = version.environmentName;
        const opened = await openFlagAgentSession(lifetime, { projectSourceId, prompt: worse && words
            ? t('visitorVersions.guardPrompt', { flag, environment, what: `${guardTitle(worse.measure, guardTitles(version, numbers))}: ${words}` }) : t('visitorVersions.guardGapPrompt', { flag, environment }) });
        if (opened.status === 'refused') Modal.alert(t('visitorVersions.guardLookInto'), t('visitorVersions.codeAway'));
    };
    return <DeploymentFlagView {...view} us={us} {...(guards ? { guarding: { counted, numbers } } : {})} {...(collectorMachineId ? { numbersComputer: computer } : {})} onLookInto={() => void lookInto()} {...(shown ? { pageChange: shown } : {})} groups={choices.groups} history={history.items} code={code}
        {...(notRead(choices.status) ? { groupsAgain: choices.retry } : {})}
        {...(choices.status === 'ready' ? { onSetUpGroups: () => void openAppServerKey(lifetime, { id: environmentId, name: version.environmentName }) } : {})} {...(notRead(history.status) ? { historyAgain: history.retry } : {})}
        {...(pageAddress ? { onOpenPage: () => void openPage(pageAddress) } : {})}
        onWhy={() => openFlagWhy({ change, version, nowMs, groups: choices.groups, useExplanation })} />;
}
