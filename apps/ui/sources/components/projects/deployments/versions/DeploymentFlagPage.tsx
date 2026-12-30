import * as React from 'react';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { openAppServerKey } from './AppServerKey';
import { DeploymentFlagView } from './DeploymentFlagView';
import type { FlagCodeLine } from './FlagAbout';
import type { VersionVisitor } from './FlagWhy';
import { loadFlagCodeLines } from './loadFlagCodeLines';
import { openDeploymentOnlyUsPage } from './openDeploymentOnlyUsPage';
import { openFlagWhy } from './openFlagWhy';
import { useDeploymentAudienceChoices, useDeploymentVersionExplanation, useDeploymentVersionHistory } from './useDeploymentVersionPrivateReads';
import { useFlagUs } from './useFlagUs';
import { useShownPageChange } from './useShownPageChange';

type Props = Omit<React.ComponentProps<typeof DeploymentFlagView>, 'us' | 'groups' | 'groupsAgain' | 'onSetUpGroups' | 'history' | 'historyAgain' | 'code' | 'pageChange' | 'onWhy' | 'onOpenPage'> & Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    /** Where the app is served now; null when nothing is live. */
    pageAddress: string | null;
}>;

const notRead = (status: 'loading' | 'ready' | 'denied' | 'unavailable') => status === 'denied' || status === 'unavailable';

/** One flag with what only its own page needs: the app's groups, what happened, and the places in the code. */
export function DeploymentFlagPage({ lifetime, projectSourceId, pageAddress, ...view }: Props) {
    const { change, environmentId, nowMs } = view;
    const { key } = change;
    const version = change.environments.find((candidate) => candidate.environmentId === environmentId)!;
    const { revision } = version;
    const visible = useLayoutPresentationActive();
    const shown = useShownPageChange(lifetime, { projectSourceId, change, version, visible, onOpenApproval: view.onOpenApproval });
    const seen = React.useMemo(() => shown ? { ...change, environments: change.environments.map((candidate) => candidate === version ? shown.version : candidate) } : change, [change, shown, version]);
    const choices = useDeploymentAudienceChoices(lifetime, { environmentId, revision });
    const history = useDeploymentVersionHistory(lifetime, { environmentId, key, revision });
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
    return <DeploymentFlagView {...view} us={us} change={seen} {...(shown ? { pageChange: shown.page } : {})} groups={choices.groups} history={history.items} code={code}
        {...(notRead(choices.status) ? { groupsAgain: choices.retry } : {})}
        {...(choices.status === 'ready' ? { onSetUpGroups: () => void openAppServerKey(lifetime, { id: environmentId, name: version.environmentName }) } : {})} {...(notRead(history.status) ? { historyAgain: history.retry } : {})}
        {...(pageAddress ? { onOpenPage: () => void openPage(pageAddress) } : {})}
        onWhy={() => openFlagWhy({ change, version, nowMs, groups: choices.groups, useExplanation })} />;
}
