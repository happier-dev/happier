import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { isKnownUnavailableDefaultTarget } from '@/agents/backendCatalog/defaultSessionTarget';
import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { resolveNewParticipantLaunchMachines, resolveNewParticipantPlace } from '@/sync/domains/discussions/resolveNewParticipantPlace';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getStorage, useMachineListForServer } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

import type { GiveTo } from './giveOwnTasks';
import type { SelectedWorkStopLead } from './selectedWorkStop';

/** As narrow as the lab's menu: its two sentences wrap. */
const MENU_WIDTH_PX = 262;

type GiveMenuProps = Readonly<{
    lead: SelectedWorkStopLead;
    applies: number;
    total: number;
    /** The Agents that have these pieces now, so that the same one again reads as a new one. */
    holderAgentIds: ReadonlySet<string>;
    onGive: (to: GiveTo) => void;
}>;

/** "Give to…": the button, and on demand who can go on with the chosen pieces. */
export function WorkGiveVerb(props: GiveMenuProps & Readonly<{ busy: boolean; disabled: boolean }>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const anchor = React.useRef<View | null>(null);
    const { applies, total } = props;
    return (
        <View ref={anchor} collapsable={false}>
            <RoundButton testID="work-selection-give" size="small" display="secondary" title={t('stepIn.pieces.give')}
                accessibilityLabel={applies < total ? t('stepIn.coverage', { what: t('stepIn.pieces.give'), applies, total }) : undefined}
                leading={<Icon name="arrow-elbow-down-right" size={14} color={theme.colors.text.secondary} />}
                trailing={applies < total ? <Text variant="meta" style={styles.quiet}>{applies}</Text> : undefined}
                loading={props.busy} disabled={props.disabled} onPress={() => setOpen(true)} />
            {open ? <GiveMenu {...props} anchor={anchor} onClose={() => setOpen(false)} /> : null}
        </View>
    );
}

/** The new agent starts where the lead works, so everything that is there is there for it too. */
function GiveMenu({ lead, applies, total, holderAgentIds, onGive, anchor, onClose }: GiveMenuProps & Readonly<{ anchor: React.RefObject<View | null>; onClose: () => void }>) {
    const scope = React.useMemo(() => ({ serverId: lead.serverId, accountId: lead.expectedAccountId }), [lead.expectedAccountId, lead.serverId]);
    const machines = useMachineListForServer(scope.serverId, true, true, 'launch');
    const place = React.useMemo(() => {
        const session = selectHomeQualifiedSession(getStorage().getState(), lead.sessionId, scope.serverId, getActiveServerSnapshot().serverId);
        const home = session ? readSessionOwnerMetadataView(session) : null;
        const found = resolveNewParticipantPlace({ scope, launchMachines: resolveNewParticipantLaunchMachines(scope, machines),
            preferredMachineId: home?.machineId, preferredDirectory: home?.path });
        const machine = machines?.find(({ id }) => id === home?.machineId);
        return { machineId: home?.machineId, directory: found?.machineId === home?.machineId ? found?.directory : undefined,
            ready: found !== null && found.machineId === home?.machineId && found.ready,
            away: found?.machineId === home?.machineId && found?.unavailableReason
                ? found.unavailableReason : machine ? t('session.transcriptNavigation.machineOffline', { machine: getMachineSentenceName(machine) }) : t('newSession.machineUnavailableStatus') };
    }, [lead.sessionId, machines, scope]);
    const { machineId, directory } = place;
    const { agents } = useMachineAgents({ serverId: scope.serverId, machineId, load: place.ready });
    const { entries } = useRoleEngineCatalog(scope.serverId, scope);
    // Somebody else first, then the same one again.
    const choices = place.ready && machineId && directory ? entries.flatMap(entry => {
        const agentTarget = resolveAgentExecutionTargetForBackendTarget({ backendTarget: entry.backendTarget });
        return agentTarget && !isKnownUnavailableDefaultTarget(agents, entry.backendTargetKey) ? [{ entry, to: { agentTarget, machineId, directory } }] : [];
    }).sort((a, b) => Number(holderAgentIds.has(a.entry.agentId)) - Number(holderAgentIds.has(b.entry.agentId))) : [];
    const phone = useDeviceType() === 'phone';
    const title = applies === total ? t('stepIn.pieces.giveTitle', { count: total }) : t('stepIn.pieces.giveSome', { count: applies, total });
    return (
        <DropdownMenu testID="work-give-menu" open onOpenChange={next => { if (!next) onClose(); }} popoverAnchorRef={anchor} matchTriggerWidth={false} minWidth={phone ? undefined : MENU_WIDTH_PX} maxWidthCap={phone ? undefined : MENU_WIDTH_PX}
            placement="top" gap={6} popoverAccessibilityLabel={title} popoverPhonePresentation="sheet" popoverSheetSubtitle={t('stepIn.pieces.giveLine')}
            // On a phone the sheet itself has both lines.
            header={phone ? undefined : <View style={styles.header}>
                <Text variant="body" emphasis="semiBold">{title}</Text>
                <Text variant="meta" style={styles.quiet}>{t('stepIn.pieces.giveLine')}</Text>
            </View>}
            emptyLabel={machines === null ? t('common.loading') : place.away}
            items={choices.map(({ entry }) => ({
                id: entry.backendTargetKey, testID: `work-give-to:${entry.backendTargetKey}`, title: entry.title,
                subtitle: holderAgentIds.has(entry.agentId) ? t('stepIn.pieces.giveFresh') : undefined,
                icon: <AgentCatalogIdentityIcon entry={entry.agentCatalogEntry} machineId={null} serverId={scope.serverId} current size={ICON_SIZE.md} />,
            }))}
            onSelect={id => {
                const chosen = choices.find(({ entry }) => entry.backendTargetKey === id);
                onClose();
                if (chosen) onGive(chosen.to);
            }} />
    );
}

const styles = StyleSheet.create(theme => ({
    header: { gap: theme.space.s2, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s10, paddingBottom: theme.space.s8, maxWidth: MENU_WIDTH_PX },
    quiet: { color: theme.colors.text.secondary },
}));
