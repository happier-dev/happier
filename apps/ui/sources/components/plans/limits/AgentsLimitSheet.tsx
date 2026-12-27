import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';

import { alertComposerError } from '@/components/sessions/composer/alertComposerFailure';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { createAppSessionTranscriptActions } from '@/components/sessions/transcript/source/appSessionTranscriptActions';
import { formatPinLimit } from '@/components/plans/planSurfaceCopy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { projectSessionDisplayNameSource, useServerScopedMachineLabel, useSessionListRowsByServerId } from '@/sync/store/hooks';
import { t } from '@/text';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { getSessionSubtitle } from '@/utils/sessions/sessionUtils';

import { PLAN_LIMIT_SHEET_CHROME, PlanLimitSheetFrame, readPlanLimitName } from './PlanLimitSheetFrame';

type AgentsLimitSheetInput = Readonly<{
    /** The Session the Home refused to start. */
    address: SessionAddress;
    /** Its words, which wait for a place. */
    text: string;
    /** Sends those words again, once an agent stopped. */
    onPlaceFreed: () => void;
}>;

const selectAgentsLimit = (entry: AccountPlanEntry) => ({
    plan: readPlanLimitName(entry),
    limit: entry.data?.limits.concurrentInteractiveRuns ?? null,
    working: entry.data?.quota?.live?.concurrentAgents ?? null,
});

type SessionRows = Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;

/** The Account's own Sessions with a turn under way: the turns the Home counts. */
function selectWorkingSessions(rowsByServerId: SessionRows): SessionListRenderableSession[] {
    return Object.values(rowsByServerId).flatMap(rows => Object.values(rows))
        .filter(row => row.latestTurnStatus === 'in_progress' && row.owner === undefined);
}

const WorkingSessionRow = React.memo(function WorkingSessionRow({ session, serverId, stopping, onStopped }: Readonly<{
    session: SessionListRenderableSession;
    serverId: string;
    stopping: boolean;
    onStopped: (sessionId: string) => void;
}>) {
    const { theme } = useUnistyles();
    const machineId = resolveSessionMachineId(session.metadata);
    const machine = useServerScopedMachineLabel(serverId, machineId);
    const source = projectSessionDisplayNameSource(session, serverId);
    const stop = async () => {
        try {
            await createAppSessionTranscriptActions(session.id, serverId).abort();
            onStopped(session.id);
        } catch (error) { alertComposerError(error); }
    };
    return (
        <Item
            testID={`agents-limit-sheet.session:${session.id}`}
            mode="info"
            showChevron={false}
            icon={<SessionAgentCatalogIdentityIcon agentId={readSessionRowPresentationAgentId(session) ?? ''} machineId={machineId}
                serverId={serverId} color={theme.colors.text.primary} size={20} />}
            title={sessionDisplayTitle(source, serverId)}
            subtitle={[getSessionSubtitle(source, serverId), machine].filter(Boolean).join(' · ')}
            rightElement={<RoundButton testID={`agents-limit-sheet.stop:${session.id}`} size="small" display="secondary"
                title={t('common.stop')} loading={stopping} action={stop} />}
        />
    );
});

function AgentsLimitSheet({ address, text, onPlaceFreed, onClose, setChrome }: AgentsLimitSheetInput & CustomModalInjectedProps) {
    const { serverId } = address;
    const { plan, limit, working } = useAccountPlan(useShallow(selectAgentsLimit), { quota: true, serverId });
    const homes = React.useMemo(() => [serverId], [serverId]);
    const sessions = useSessionListRowsByServerId(homes, useShallow(selectWorkingSessions));
    useSessionContentDemand(sessions.map(({ id }) => ({ serverId, sessionId: id })), { tag: 'agentsLimit.hydrateWorkingSessions', hydrate: 'unsettled', contentDemand: 'list-display' });
    const [stoppedId, setStoppedId] = React.useState<string | null>(null);
    // The Home frees the place when it records the turn's end, which is what the row then says.
    const placeFreed = stoppedId !== null && !sessions.some(({ id }) => id === stoppedId);
    React.useEffect(() => {
        if (!placeFreed) return;
        onClose();
        onPlaceFreed();
    }, [placeFreed]);
    return (
        <PlanLimitSheetFrame
            testID="agents-limit-sheet"
            setChrome={setChrome}
            onClose={onClose}
            title={t('planLimit.agentsTitle')}
            lead={plan !== null && limit !== null && working !== null
                ? t('planLimit.agentsLead', { plan, limit: formatPinLimit(limit), working: formatPinLimit(working) }) : null}
            note={t('planLimit.startsWhenYouStop', { text })}
        >
            {sessions.map(session => (
                <WorkingSessionRow key={session.id} session={session} serverId={serverId} stopping={session.id === stoppedId} onStopped={setStoppedId} />
            ))}
        </PlanLimitSheetFrame>
    );
}

export function showAgentsLimitSheet(input: AgentsLimitSheetInput): void {
    Modal.show({ component: AgentsLimitSheet, props: input, chrome: PLAN_LIMIT_SHEET_CHROME, closeOnBackdrop: true });
}
