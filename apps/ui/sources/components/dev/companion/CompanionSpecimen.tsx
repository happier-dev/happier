import { projectSessionTaskProgressV1, type SessionWorkDisplayItemV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { OverviewSpecimen } from './OverviewSpecimen';
import { SessionCompanionItemFrame } from '@/components/sessions/companion/SessionCompanionItemFrame';
import { SessionAgentPlanCard, type SessionAgentPlanActivity } from '@/components/sessions/companion/plan/SessionAgentPlanCard';
import { projectSessionAgentPlan } from '@/components/sessions/companion/plan/sessionAgentPlan';
import { SessionCompanionAddControl } from '@/components/sessions/companion/picker/SessionCompanionAddControl';
import { CompanionWidgetAddPopover } from '@/components/widgets/add/CompanionWidgetAddPopover';
import { SessionSummaryCard } from '@/components/sessions/companion/summary/SessionSummaryCard';
import type { SessionSummaryCardModel } from '@/components/sessions/companion/summary/sessionSummaryProjection';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { createSessionSurfaceNoteDocumentV1, type SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board';

import { projectSessionBoard } from '@/sync/domains/session/board';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import { t } from '@/text';

/**
 * Dev-only fixtures for the Companion column (lab `companion`, frames CA/CX/CP/CS): the real
 * Summary hero, Plan item, item frames and Add to Companion picker on the lab's session, so the
 * build can be paired against the lab without a live session on the dev account.
 */

/** The waiting ask; the card draws it through the shared prompt card when a live Session backs it. */
const ASK: SessionPendingRequest = {
    id: 'specimen-ask',
    kind: 'permission',
    tool: 'Bash',
    arguments: { command: 'yarn test:ui' },
    createdAt: Date.now() - 134_000,
};

const PLANTasks: readonly SessionWorkDisplayItemV1[] = [
    { id: 'p1', title: 'Find why the modal remounts', status: 'complete', kind: 'todo' },
    { id: 'p2', title: 'Key the modal by route', status: 'complete', kind: 'todo' },
    { id: 'p3', title: 'Add a resize test at 3 widths', status: 'complete', kind: 'todo' },
    { id: 'p4', title: 'Run the full UI suite', status: 'active', kind: 'todo' },
    { id: 'p5', title: 'Push and open the PR', status: 'pending', kind: 'todo' },
];
const PLAN = projectSessionAgentPlan(PLANTasks, projectSessionTaskProgressV1(PLANTasks));

function model(overrides: Partial<SessionSummaryCardModel> = {}): SessionSummaryCardModel {
    return {
        scope: 'exact',
        title: 'Fix settings modal remount',
        agentLabel: 'Claude',
        agentId: 'claude',
        status: { state: 'permission_required', statusText: 'Permission required', quiet: false },
        stale: false,
        availability: 'complete',
        encryption: 'plain',
        identityDestination: 'sessionInfo',
        rows: [],
        needsYou: { request: ASK, moreCount: 0 },
        sinceMs: ASK.createdAt ?? null,
        nowLine: 'Run the full UI suite',
        statusProgress: { done: 3, total: 5, complete: false, dim: false },
        plan: PLAN,
        facts: [
            { kind: 'runningWork', count: 2, destination: 'workTab' },
            { kind: 'changes', count: 14, destination: 'git' },
            { kind: 'context', percent: 62, stale: false, destination: 'usage' },
        ],
        ...overrides,
    };
}

const NOOP = (): void => {};
const DESTINATIONS = { workTab: NOOP, git: NOOP, usage: NOOP, approvals: NOOP };
const ITEM_ACTIONS = [
    { id: 'move-down', title: t('common.moveDown'), icon: 'arrow-down' as const, onPress: NOOP },
    { id: 'remove', title: t('sessionBoard.companion.actions.removeFromCompanion'), icon: 'x' as const, onPress: NOOP },
];

function boardItem(title: string, source: SessionSurfaceItemV1['source']) {
    const value: SessionSurfaceItemV1 = { v: 1, title, frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source };
    return { revision: 'r1', outcome: { status: 'ready' as const, value } };
}

const BOARD = projectSessionBoard({
    layout: undefined,
    items: new Map([
        ['note', boardItem('Open question', { kind: 'declarative', document: createSessionSurfaceNoteDocumentV1('Does the phone sheet need the same key?') })],
        ['relay', boardItem('Relay retries, last 90 min', { kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<main></main>'), requestedCapabilities: {} })],
        ['conv', boardItem('External conversations', { kind: 'widget', instance: { v: 1, id: 'conv',
            definition: { kind: 'installed', surface: { pluginId: 'happier.channels', localId: 'conversations' } }, bindings: {} } })],
    ]),
    capabilities: { readTranscript: true, editSessionRecords: true },
    freshness: 'fresh',
    reachability: 'reachable',
    loading: 'idle',
    incomplete: false,
});

const REFS = [
    { kind: 'builtin' as const, id: 'session_summary' as const },
    { kind: 'builtin' as const, id: 'agent_plan' as const },
    { kind: 'widget' as const, widgetId: 'relay' },
    { kind: 'widget' as const, widgetId: 'conv' },
];

const stylesheet = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.inset },
    pageContent: { padding: theme.space.s24, gap: theme.space.s24, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
    frame: { gap: theme.space.s8 },
    caption: {  ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.tertiary },
    rail: {
        width: 390,
        minHeight: 720,
        backgroundColor: theme.colors.surface.base,
        borderStartWidth: 1,
        borderStartColor: theme.colors.border.default,
    },
    phone: { width: 390, minHeight: 760, backgroundColor: theme.colors.surface.base },
    railHeader: { paddingStart: theme.space.s12, paddingTop: theme.space.s10, paddingBottom: theme.space.s2 },
    railTitle: {  ...Typography.variant('heading'), color: theme.colors.text.primary },
    column: { paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s12 },
}));

function PlanItem(props: Readonly<{ activity: SessionAgentPlanActivity }>) {
    return (
        <SessionCompanionItemFrame label="Plan" actions={ITEM_ACTIONS} testID="specimen-plan">
            {(accessory) => (
                <SessionAgentPlanCard plan={PLAN} agentLabel="Claude" activity={props.activity} headerAccessory={accessory} testID="specimen-plan-card" />
            )}
        </SessionCompanionItemFrame>
    );
}

function Column(props: Readonly<{ summary: SessionSummaryCardModel; activity: SessionAgentPlanActivity; phone?: boolean; add?: boolean }>) {
    const styles = stylesheet;
    return (
        <View style={props.phone ? styles.phone : styles.rail}>
            {props.phone ? null : (
                <View style={styles.railHeader}>
                    <Text style={styles.railTitle}>{t('sessionBoard.companion.title')}</Text>
                </View>
            )}
            <View style={styles.column}>
                <SessionCompanionItemFrame label="Session summary" actions={ITEM_ACTIONS} testID="specimen-summary">
                    {(accessory) => (
                        <SessionSummaryCard
                            model={props.summary}
                            density="comfortable"
                            destinations={DESTINATIONS}
                            machineName="MacBook Pro"
                            headerAccessory={accessory}
                            presentation="full"
                            testID="specimen-summary-card"
                        />
                    )}
                </SessionCompanionItemFrame>
                <PlanItem activity={props.activity} />
                {props.add === false ? null : (
                    <SessionCompanionAddControl
                        binding={{ refs: REFS, snapshot: BOARD, pluginProjection: null, addItem: NOOP }}
                        variant="row"
                        testID="specimen-add"
                    />
                )}
            </View>
        </View>
    );
}

function PickerFrame() {
    const anchorRef = React.useRef<View | null>(null);
    const [open, setOpen] = React.useState(false);
    // Open after layout so the popover anchors to the measured row, as a click would.
    React.useEffect(() => {
        const id = setTimeout(() => setOpen(true), 300);
        return () => clearTimeout(id);
    }, []);
    return (
        <View style={stylesheet.rail}>
            <View style={{ flex: 1 }} />
            <View ref={anchorRef} style={{ height: 34, marginHorizontal: 12, marginBottom: 12 }} />
            <CompanionWidgetAddPopover
                open={open}
                anchorRef={anchorRef}
                placement="top"
                source={{ refs: REFS, snapshot: BOARD, pluginProjection: null, addItem: NOOP }}
                onRequestClose={NOOP}
                testID="specimen-picker"
            />
        </View>
    );
}

function StatesFrame() {
    return (
        <View style={[stylesheet.rail, { padding: 12, gap: 16 }]}>
            <SurfaceStateSizeProvider size="pane">
                <SurfaceStateCard
                    kind="empty"
                    title={t('sessionBoard.companion.empty.title')}
                    reason={t('sessionBoard.companion.empty.reason')}
                    note={t('sessionBoard.companion.empty.note')}
                    action={{ label: t('sessionBoard.companion.actions.addSummary'), onPress: NOOP }}
                    secondaryAction={{ label: t('sessionCompanion.picker.chooseWidget'), onPress: NOOP }}
                />
            </SurfaceStateSizeProvider>
            <SessionSummaryCard
                model={model({
                    stale: true,
                    status: { state: 'disconnected', statusText: 'Disconnected', quiet: false },
                    needsYou: null,
                })}
                density="comfortable"
                machineName="MacBook Pro"
                presentation="full"
                testID="specimen-offline"
            />
            <SurfaceStateCard
                size="line"
                kind="unavailable"
                title={t('sessionBoard.item.removed.title')}
                reason={t('sessionBoard.item.removed.reason')}
                action={{ label: t('sessionBoard.companion.actions.removeFromCompanion'), onPress: NOOP }}
            />
        </View>
    );
}

export function CompanionSpecimen(props: Readonly<{ only: string | null; phone: boolean }>) {
    useUnistyles();
    const frames: Record<string, React.ReactNode> = {
        CA: <Column summary={model()} activity="held" phone={props.phone} />,
        CX: <Column summary={model({ needsYou: null, status: { state: 'thinking', statusText: 'Working', quiet: false }, sinceMs: Date.now() - 12_000 })} activity="working" phone={props.phone} />,
        CP: <PickerFrame />,
        CS: <StatesFrame />,
        OV: <OverviewSpecimen summary={model({ needsYou: null })} phone={props.phone} />,
    };
    const ids = props.only ? [props.only] : Object.keys(frames);
    return (
        <ScrollView style={stylesheet.page} contentContainerStyle={stylesheet.pageContent}>
            {ids.map((id) => (
                <View key={id} style={stylesheet.frame} testID={`companion-specimen-${id}`}>
                    {props.only ? null : <Text style={stylesheet.caption}>{id}</Text>}
                    {frames[id] ?? null}
                </View>
            ))}
        </ScrollView>
    );
}
