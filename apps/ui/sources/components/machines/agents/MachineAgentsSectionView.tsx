import * as React from 'react';
import { View } from 'react-native';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';

import type { MachineAgent, MachineAgentSignInSession } from '@/agents/machineAgents/machineAgentTypes';
import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { resolveMachineAgentStatus, splitMachineAgents, type MachineAgentRowAction } from './machineAgentPresentation';
import { formatMachineAgentStatus } from './machineAgentCopy';
import { MachineAgentRow } from './MachineAgentRow';

/** The "Add an agent" list shows this many before "Show all" (lab M1: five, then 14 more). */
const ADD_LIST_PREVIEW = 5;

export type MachineAgentsSectionViewProps = Readonly<{
    agents: readonly MachineAgent[];
    status: MachineAgentsSnapshot['status'];
    lastCheckedAt: number | null;
    failure?: MachineAgentsSnapshot['failure'];
    machineName: string;
    renderMark: (agent: MachineAgent) => React.ReactNode;
    sessionFor: (agent: MachineAgent) => MachineAgentSignInSession | null;
    renderForm: (agent: MachineAgent) => React.ReactNode;
    expandedAgentIds: ReadonlySet<string>;
    onExpandedChange: (agentId: string, expanded: boolean) => void;
    onAction: (agent: MachineAgent, action: MachineAgentRowAction) => void;
    onCheckAgain: () => void;
    canManage?: boolean;
    /** A page whose own header already says "Agents" hosts the section without repeating its title. Default: titled. */
    titled?: boolean;
    /** A host's "Find a tool": only agents whose name contains it are listed (case-insensitive). */
    query?: string;
    /** Tells a host how many agents are installed here once that is known (its filter chip's count). */
    onInstalledCountChange?: (count: number | null) => void;
    testID: string;
}>;

function matchesQuery(agent: MachineAgent, query: string): boolean {
    return query.length === 0 || agent.title.toLocaleLowerCase().includes(query);
}


/**
 * The machine's Agents (lab M1): one row per installed agent — its state in one line and one action —
 * then "Add an agent" with what isn't installed but runs on this machine. Any row opens in place into the
 * setup form (M2). An offline machine shows what it last reported, without row actions, and keeps the section's
 * one Check again: an inventory that could not be read is recoverable from where it is said.
 */
export const MachineAgentsSectionView = React.memo(function MachineAgentsSectionView(props: MachineAgentsSectionViewProps) {
    // The open forms that a finished check found not installed: these are setups, and they keep their place to the end.
    const [setupKeys, setSetupKeys] = React.useState<ReadonlySet<string>>(() => new Set());
    const openSetupKeys = new Set(props.agents.flatMap((agent) => {
        const key = buildMachineAgentInventoryKey(agent);
        const startsSetup = !agent.installed && agent.state !== 'checking' && agent.state !== 'unknown';
        return props.expandedAgentIds.has(key) && (startsSetup || setupKeys.has(key)) ? [key] : [];
    }));
    if (openSetupKeys.size !== setupKeys.size || [...openSetupKeys].some((key) => !setupKeys.has(key))) setSetupKeys(openSetupKeys);
    const isInOpenSetup = (agent: MachineAgent) => openSetupKeys.has(buildMachineAgentInventoryKey(agent));
    const { installed: allInstalled, available: listed, anyInstalled } = splitMachineAgents(props.agents, isInOpenSetup);
    const query = props.query?.trim().toLocaleLowerCase() ?? '';
    const installed = allInstalled.filter((agent) => matchesQuery(agent, query));
    // Only a finished check makes an agent one "to add"; a row still checking (or unreadable) may turn out installed
    // and would jump groups when its answer lands. An open setup never disappears.
    const addable = listed.filter((agent) => isInOpenSetup(agent) || (agent.state !== 'checking' && agent.state !== 'unknown'));
    const available = addable.filter((agent) => matchesQuery(agent, query));
    const [showAll, setShowAll] = React.useState(false);
    // "Add an agent" is the section's head action; what could be added opens beneath the agents (lab b4).
    const [addOpen, setAddOpen] = React.useState(false);
    const shownAvailable = showAll ? available : available.slice(0, ADD_LIST_PREVIEW);
    const row = (agent: MachineAgent, index: number, list: readonly MachineAgent[]) => (
        <MachineAgentRow
            key={buildMachineAgentInventoryKey(agent)}
            testID={`${props.testID}.${buildMachineAgentInventoryKey(agent)}`}
            agent={agent}
            mark={props.renderMark(agent)}
            session={props.sessionFor(agent)}
            onAction={(action) => props.onAction(agent, action)}
            form={agent.stale ? undefined : props.renderForm(agent)}
            expanded={props.expandedAgentIds.has(buildMachineAgentInventoryKey(agent))}
            onExpandedChange={(expanded) => props.onExpandedChange(buildMachineAgentInventoryKey(agent), expanded)}
            showDivider={index < list.length - 1}
            canManage={props.canManage}
            // The section's one offline line says it; rows keep what they last reported.
            machineOfflineSaid={props.status === 'offline'}
            inventoryStatus={props.status}
        />
    );
    // "No agent here" is a claim about a finished check. Descriptor-only rows (still checking, or the machine could not
    // answer) say nothing about installation, so they keep the section on its checking / unavailable lines.
    const unresolved = !anyInstalled && (
        (props.status === 'offline' && props.lastCheckedAt === null)
        || props.agents.some((agent) => agent.state === 'checking' || agent.state === 'unknown')
    );
    const checking = (props.status === 'loading' && props.agents.length === 0) || (unresolved && props.status === 'loading');
    // A check that is not running and has no answer (an error, or a machine that never answered) is said with its retry.
    const unreadable = !anyInstalled && (props.status === 'error' || (unresolved && (props.status === 'ready' || props.status === 'idle')));
    // An offline machine that never reported its agents has nothing retained: it says so with its Check again,
    // never a "this is what it last reported" line over an empty body.
    const offlineCold = props.status === 'offline' && unresolved;
    const installedCount = unresolved || checking || unreadable || offlineCold ? null : allInstalled.length;
    const { onInstalledCountChange } = props;
    React.useEffect(() => { onInstalledCountChange?.(installedCount); }, [onInstalledCountChange, installedCount]);
    const canAdd = addable.length > 0 && props.status !== 'offline';
    // Rows that are being checked already say "Checking…" each; a spinner in the section head would say it a second time
    // (and, on a phone, drop onto its own line under the description). The head's Check again returns once they settle.
    const rowsSayChecking = props.status === 'loading' && installed.some((agent) => agent.state === 'checking');
    // The list of what could be added is open when asked for, while nothing is installed yet (the first agent), while one
    // of its agents is being set up (its form keeps its place), or while a search finds only agents to add.
    const addShown = canAdd && available.length > 0 && (addOpen || !anyInstalled
        || available.some((agent) => props.expandedAgentIds.has(buildMachineAgentInventoryKey(agent)))
        || (query.length > 0 && installed.length === 0));
    if (query.length > 0 && installed.length === 0 && available.length === 0) return null;
    return (
        <View testID={props.testID}>
            <ItemGroup
                title={props.titled === false ? undefined : t('machineAgents.sectionTitle')}
                titleAccessory={props.titled === false || installedCount === null ? undefined : (
                    <ManagedSectionCount testID={`${props.testID}.count`} count={installedCount} />
                )}
                description={props.titled === false ? undefined : t('machineAgents.sectionDescription')}
                descriptionPlacement="inline"
                action={canAdd && anyInstalled ? (
                    <SectionActionButton
                        testID={`${props.testID}.add`}
                        icon={addOpen ? 'caret-up' : 'plus'}
                        title={t('machineAgents.addTitle')}
                        onPress={() => setAddOpen((open) => !open)}
                    />
                ) : unreadable || checking || offlineCold || rowsSayChecking ? undefined : (
                    <RoundButton
                        testID={`${props.testID}.checkAgain`}
                        size="small"
                        display="inverted"
                        title={t('machineAgents.checkAgain')}
                        loading={props.status === 'loading' && props.agents.length > 0}
                        onPress={props.onCheckAgain}
                    />
                )}
            >
                {offlineCold ? (
                    <SurfaceStateCard
                        testID={`${props.testID}.offline`}
                        size="line"
                        kind="unavailable"
                        title={t('machineAgents.offlineUnknown')}
                        action={{ label: t('machineAgents.checkAgain'), onPress: props.onCheckAgain }}
                    />
                ) : props.status === 'offline' ? (
                    <SurfaceFreshnessLine
                        testID={`${props.testID}.offline`}
                        asOf={props.lastCheckedAt}
                        reason={t('machineAgents.offlineNote', { machine: props.machineName })}
                    />
                ) : null}
                {checking ? (
                    <SurfaceStateCard testID={`${props.testID}.loading`} size="line" kind="loading" title={t('machineAgents.checking')} />
                ) : unreadable ? (
                    <SurfaceStateCard
                        testID={`${props.testID}.error`}
                        size="line"
                        kind={props.status === 'error' ? 'error' : 'unavailable'}
                        title={formatMachineAgentStatus(resolveMachineAgentStatus(null, undefined, props.status, props.failure))}
                        action={{ label: t('machineAgents.checkAgain'), onPress: props.onCheckAgain }}
                    />
                ) : unresolved ? null : !anyInstalled ? (
                    <SurfaceStateCard testID={`${props.testID}.empty`} size="line" kind="empty" title={t('machineAgents.emptyInstalled')} />
                ) : installed.map(row)}
            </ItemGroup>
            {addShown ? (
                <ItemGroup
                    title={t('machineAgents.addTitle')}
                    description={t('machineAgents.addMore', { count: available.length })}
                    action={available.length > ADD_LIST_PREVIEW ? (
                        <RoundButton
                            testID={`${props.testID}.showAll`}
                            size="small"
                            display="inverted"
                            title={showAll ? t('machineAgents.showFewer') : t('machineAgents.showAll')}
                            onPress={() => setShowAll((value) => !value)}
                        />
                    ) : undefined}
                >
                    {shownAvailable.map(row)}
                </ItemGroup>
            ) : null}
        </View>
    );
});
