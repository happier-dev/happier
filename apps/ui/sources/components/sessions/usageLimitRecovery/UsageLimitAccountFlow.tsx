import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';

import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { useSessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

import { UsageLimitWays } from './UsageLimitWays';
import { UsageLimitWentOn } from './UsageLimitWentOn';
import { readUsageLimitCrew } from './usageLimitCrew';
import { observeUsageLimitWentOn, readUsageLimitStandstill, type UsageLimitStandstill } from './usageLimitWentOn';
import { useUsageLimitAccountChange } from './useUsageLimitAccountChange';
import { watchUsageLimitLinkedTurn, type UsageLimitLinkedInput, type UsageLimitLinkedTurnResult } from './usageLimitLinkedTurn';

type Props = Readonly<{
    lead: Readonly<{ address: ActionSessionAddressV1; agentId: string | null; limited: boolean; interruptedAtMs: number | null }>;
    nowMs: number;
    /** Null when the provider gives no time. */
    resetAtMs: number | null;
    /** Absent where Happier can't wait here. A chat that already waits offers to keep waiting. */
    onWait?: () => void;
    /** Today's account chooser of this chat; absent where the person can't change its account. */
    onChooseOther?: () => void;
    /** Says when the result of an account change stands here, which names each helper itself. */
    onResultShown?: (shown: boolean) => void;
    /** The limit card, or null while this chat has none. While `deciding`, the window asks and the card only says why. */
    children: (onUseAnotherAccount: (() => void) | undefined, deciding: boolean) => React.ReactNode;
}>;

/**
 * The limit card's "Use another account" where helpers stand still beside the lead: a window above the card with both
 * ways, then what happened to each of them in the card's place. Without such helpers the button opens today's chooser.
 */
export function UsageLimitAccountFlow(props: Props) {
    const projection = useSessionWorkSources()?.projection;
    return projection && projection.sessions.length > 0 ? <CrewAccountFlow {...props} projection={projection} /> : inComposerColumn(props.children(props.onChooseOther, false));
}

function inComposerColumn(card: React.ReactNode) {
    return card ? <ComposerAuxiliaryFrame>{card}</ComposerAuxiliaryFrame> : null;
}

function CrewAccountFlow({ lead, nowMs, resetAtMs, onWait, onChooseOther, onResultShown, children, projection }: Props & Readonly<{ projection: WorkProjection }>) {
    const navigateToSession = useNavigateToSession();
    const cardRef = React.useRef<View>(null);
    const footRef = React.useRef<View>(null);
    const phone = isMobileLayoutWidth(useWindowWidth());
    const [open, setOpen] = React.useState(false);
    const turnIds = useStorage(useShallow(state => [lead.address.sessionId, ...projection.sessions.map(item => item.open.kind === 'session' ? item.open.sessionId : null)].map(sessionId =>
        sessionId === null ? null : (readSessionListRowForServerId(state.sessionListRowsByServerId, lead.address.serverId, sessionId) ?? state.sessions[sessionId])?.latestTurnId ?? null)));
    const turns = new Map(['lead', ...projection.sessions.map(item => item.key)].map((key, index) => [key, turnIds[index] ?? null]));
    const [before, setBefore] = React.useState<UsageLimitStandstill | null>(null);
    const { accounts, change, rows, account, close } = useUsageLimitAccountChange({ projection: open ? projection : null, lead });
    const resultShown = Boolean(rows && account && before);
    React.useEffect(() => {
        if (!resultShown) return;
        onResultShown?.(true);
        return () => onResultShown?.(false);
    }, [onResultShown, resultShown]);
    if (rows && account && before) {
        const again = (keys: readonly string[]) => {
            // A refused change is asked again; one that ran into a limit again has its whole recovery in its own chat.
            if (rows.some(row => row.changed === 'refused' && keys.includes(row.key))) { void change(account, keys); return; }
            const item = projection.sessions.find(session => keys.includes(session.key));
            if (item?.open.kind === 'session') navigateToSession(item.open.sessionId, { serverId: lead.address.serverId }); else close();
        };
        return <UsageLimitAccountResult rows={rows} projection={projection} turns={turns} before={before} lead={lead}
            account={account} onTryAgain={again} onClose={close} />;
    }
    const hasHeldHelpers = readUsageLimitCrew(projection, lead.agentId).held.length > 0;
    const card = children(hasHeldHelpers && onChooseOther ? () => setOpen(true) : onChooseOther, open);
    // The window takes the width of the card it belongs to and stands above it. A phone has no room for both ways there, so it covers the card.
    return inComposerColumn(card && <View ref={cardRef} collapsable={false}>
        {card}
        <View ref={footRef} collapsable={false} style={styles.foot} />
        <AgentInputContentPopover open={open} anchorRef={phone ? footRef : cardRef} anchor="row" maxHeightCap={null} fit="shift" onRequestClose={() => setOpen(false)}
            testID="session-usageLimit-window" header={{ title: t('stayInCharge.waysTitle'), placement: 'label' }}
            content={<View style={styles.ways}><UsageLimitWays projection={projection} leadAgentId={lead.agentId} nowMs={nowMs} resetAtMs={resetAtMs} accounts={accounts}
                onUseAccount={key => {
                    if (key === null) { setOpen(false); onChooseOther?.(); return; }
                    setBefore(readUsageLimitStandstill(projection, lead.interruptedAtMs, turns));
                    void change(key);
                    setOpen(false);
                }}
                onWait={onWait ? () => { setOpen(false); onWait(); } : undefined} /></View>} />
    </View>);
}

function UsageLimitAccountResult({ account, onTryAgain, onClose, ...input }: Parameters<typeof observeUsageLimitWentOn>[0] & Readonly<{
    account: string;
    onTryAgain: (keys: readonly string[]) => void;
    onClose: () => void;
}>) {
    const [linkedResults, setLinkedResults] = React.useState<ReadonlyMap<UsageLimitLinkedInput, UsageLimitLinkedTurnResult>>(() => new Map());
    const report = React.useCallback((linkedInput: UsageLimitLinkedInput, result: UsageLimitLinkedTurnResult) => {
        setLinkedResults(previous => new Map(previous).set(linkedInput, result));
    }, []);
    return <ComposerAuxiliaryFrame>
        {input.rows.map(row => row.linkedInput && <WatchLinkedTurn key={row.key} input={row.linkedInput} report={report} />)}
        <UsageLimitWentOn rows={observeUsageLimitWentOn({ ...input, linkedResults })} account={account} onTryAgain={onTryAgain} onClose={onClose} />
    </ComposerAuxiliaryFrame>;
}

function WatchLinkedTurn({ input, report }: Readonly<{
    input: UsageLimitLinkedInput;
    report: (input: UsageLimitLinkedInput, result: UsageLimitLinkedTurnResult) => void;
}>) {
    React.useEffect(() => watchUsageLimitLinkedTurn(input, result => report(input, result)), [input, report]);
    return null;
}

const styles = StyleSheet.create(theme => ({
    // The popover waits for an anchor higher than one point.
    foot: { height: 2, marginTop: -2 },
    ways: { padding: theme.space.s16 },
}));
