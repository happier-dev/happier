import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { HOME_WIDGET_BODY_ROWS } from '@/components/widgets/frame/WidgetFrame';
import { findMorningBrief, isMorningBriefOn, isMorningBriefToday } from '@/components/workflows/brief/morningBrief';
import { describeMorningBrief, WhileYouWereAway } from '@/components/workflows/brief/MorningBriefView';
import { useMorningBrief } from '@/components/workflows/brief/useMorningBrief';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useHasHomeArrived } from './homeArrival';

const ACCOUNT_ALL: WorkflowTriggerListRequestV1 = { scope: 'account_all' };
const AUTOMATIONS = { automations: true } as const;

/**
 * The person's own brief on Home, after what needs them: as itself on the day it was made, one line afterwards. Reads
 * nothing for an Account without automations, and nothing before Home stands.
 */
export function HomeMorningBrief() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const arrived = useHasHomeArrived();
    const presented = useLayoutPresentationActive();
    const lifetime = useActiveServerAccountScopeLifetime();
    const automated = useStorage(state => Object.keys(state.automations).length > 0, AUTOMATIONS);
    const demanded = arrived && presented && automated;
    const { sets } = useWorkflowTriggerSets(automated ? ACCOUNT_ALL : null, undefined, { demanded });
    const saved = React.useMemo(() => findMorningBrief(sets), [sets]);
    const schedule = saved && isMorningBriefOn(saved) ? saved : null;
    const { rows } = useWorkflowRunWindow(`trigger:${schedule?.trigger.id ?? ''}`, { enabled: schedule !== null, demanded });
    const runId = rows.find(row => row.summary?.state === 'succeeded')?.id ?? null;
    const { brief } = useMorningBrief({ runId, lifetime });
    if (!brief || !lifetime) return null;
    const now = Date.now();
    const { serverId } = lifetime.scope;
    const open = () => router.push(createWorkflowRunRoute(brief.runId, serverId) as never);
    if (isMorningBriefToday(brief, now)) return <WhileYouWereAway testID="home.brief" brief={brief} serverId={serverId} now={now} limit={HOME_WIDGET_BODY_ROWS} onOpen={open} />;
    return <ItemGroup><Item testID="home.brief.earlier" leftElement={<Icon name="sun" size={20} color={theme.colors.text.secondary} />}
        title={t('morningBrief.name')} subtitle={describeMorningBrief(brief, now)} onPress={open} /></ItemGroup>;
}
