import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { openAppServerKey } from './AppServerKey';
import { DeploymentFlagView } from './DeploymentFlagView';
import type { FlagCodeLine } from './FlagAbout';
import type { VersionVisitor } from './FlagWhy';
import { loadFlagCodeLines } from './loadFlagCodeLines';
import { openFlagWhy } from './openFlagWhy';
import { useDeploymentAudienceChoices, useDeploymentVersionExplanation, useDeploymentVersionHistory } from './useDeploymentVersionPrivateReads';

type Props = Omit<React.ComponentProps<typeof DeploymentFlagView>, 'groups' | 'groupsAgain' | 'onSetUpGroups' | 'history' | 'historyAgain' | 'code' | 'onWhy'> & Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
}>;

const notRead = (status: 'loading' | 'ready' | 'denied' | 'unavailable') => status === 'denied' || status === 'unavailable';

/** One flag with what only its own page needs: the app's groups, what happened, and the places in the code. */
export function DeploymentFlagPage({ lifetime, projectSourceId, ...view }: Props) {
    const { change, environmentId, nowMs } = view;
    const { key } = change;
    const version = change.environments.find((candidate) => candidate.environmentId === environmentId)!;
    const { revision } = version;
    const choices = useDeploymentAudienceChoices(lifetime, { environmentId, revision });
    const history = useDeploymentVersionHistory(lifetime, { environmentId, key, revision });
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
    return <DeploymentFlagView {...view} groups={choices.groups} history={history.items} code={code}
        {...(notRead(choices.status) ? { groupsAgain: choices.retry } : {})}
        {...(choices.status === 'ready' ? { onSetUpGroups: () => void openAppServerKey(lifetime, { id: environmentId, name: version.environmentName }) } : {})} {...(notRead(history.status) ? { historyAgain: history.retry } : {})}
        onWhy={() => openFlagWhy({ change, version, nowMs, groups: choices.groups, useExplanation })} />;
}
