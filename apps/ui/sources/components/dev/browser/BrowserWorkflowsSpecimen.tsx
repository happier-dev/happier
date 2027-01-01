import { presentBrowserBridgeStatus } from '@/components/browser/tabGroups/useBrowserBridgeStatus';
import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { WORK_SPENDING_LIMIT_REACHED_V1, type AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';

import { BrowserTargetSwitcher, type BrowserTargetChoice } from '@/components/browser/surfaces/BrowserTargetSwitcher';
import { SessionRunningProgramsPill, type SessionRunningProgramItem } from '@/components/sessions/localServices/SessionRunningProgramsPill';
import { WorkflowTriggerRunHistoryContent } from '@/components/workflows/triggers/WorkflowTriggerRunHistory';
import { WorkspaceWorktreeListSection } from '@/components/workspaces/scm/worktrees/WorkspaceWorktreeListSection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';

const NOOP = () => {};

const NOW_MS = Date.UTC(2026, 3, 15, 9, 42, 0);

const DISPOSITIONS: readonly AutomationTriggerDispositionEntryV1[] = [
    {
        v: 1,
        id: 'disp-ran-1',
        triggerId: 'trig-invoices',
        automationId: 'auto-invoices',
        disposition: 'admitted_ran',
        observedAt: NOW_MS,
        runId: 'run-0415',
        reasonCode: 'admitted',
        contentLocked: false,
        payloadExcerpt: 'invoice-0415.pdf · Yes, invoice · moved after you approved',
    },
    {
        v: 1,
        id: 'disp-filter-1',
        triggerId: 'trig-invoices',
        automationId: 'auto-invoices',
        disposition: 'filter_rejected',
        observedAt: NOW_MS - 12 * 60_000,
        reasonCode: 'name_mismatch',
        filterRuleIndex: 0,
        contentLocked: false,
        payloadExcerpt: 'notes-meeting.txt · Name doesn’t match *.pdf',
    },
    {
        v: 1,
        id: 'disp-fail-1',
        triggerId: 'trig-invoices',
        automationId: 'auto-invoices',
        disposition: 'failed',
        observedAt: NOW_MS - 30 * 60_000,
        runId: 'run-0414',
        reasonCode: 'destination_missing',
        contentLocked: false,
        payloadExcerpt: 'receipt-scan.pdf · Move failed · ~/Documents/Invoices/2026 doesn’t exist',
    },
    {
        v: 1,
        id: 'disp-nomatch-1',
        triggerId: 'trig-invoices',
        automationId: 'auto-invoices',
        disposition: 'no_matching_event',
        observedAt: NOW_MS - 87 * 60_000,
        reasonCode: 'observed',
        contentLocked: false,
        payloadExcerpt: 'Folder changed · 3 files renamed in Invoices · none arrived',
    },
    {
        v: 1,
        id: 'disp-gap-1',
        triggerId: 'trig-invoices',
        automationId: 'auto-invoices',
        disposition: 'source_unavailable',
        observedAt: NOW_MS - 117 * 60_000,
        reasonCode: 'machine_offline',
        contentLocked: false,
        payloadExcerpt: 'MacBook Pro offline · 02:10–07:45 · files that arrived then weren’t observed',
    },
    {
        v: 1,
        id: 'disp-locked-1',
        triggerId: 'trig-invoices',
        automationId: 'auto-invoices',
        disposition: 'admitted_ran',
        observedAt: NOW_MS - 24 * 60 * 60_000,
        reasonCode: 'admitted',
        contentLocked: true,
    },
];

const HISTORY_WINDOW: WorkflowRunWindow = {
    accountLifetime: null,
    serverId: null,
    status: 'loaded',
    failure: null,
    rows: [],
    runIds: [],
    failureNewsRunIds: [],
    triggerDispositions: DISPOSITIONS,
    knownAt: NOW_MS,
    hasMore: false,
    loadingMore: false,
    loadMoreFailed: false,
    retry: async () => undefined,
    loadMore: async () => undefined,
};

const LIMIT_LIFETIME: ServerAccountScopeLifetime = {
    scope: { serverId: 'specimen', accountId: 'specimen' }, isCurrent: () => true, onRetire: () => ({ dispose: NOOP }),
};
const LIMIT_TRIGGER = { kind: 'schedule' } as const;

/** A daily schedule whose monthly limit held back its newest time. */
const LIMIT_HISTORY_WINDOW: WorkflowRunWindow = {
    ...HISTORY_WINDOW,
    accountLifetime: LIMIT_LIFETIME,
    serverId: LIMIT_LIFETIME.scope.serverId,
    triggerDispositions: [],
    rows: (['skipped', 'succeeded', 'succeeded'] as const).map((state, day) => {
        const updatedAt = Date.now() - day * 24 * 60 * 60_000 - 5 * 60_000;
        const at = new Date(updatedAt).toISOString();
        return workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
            // No result to open: the rows say only when they ran.
            id: `limit-${day}`, state, workflowCustodyState: null, createdAt: at, updatedAt: at, finishedAt: at,
            ...(state === 'skipped' ? { errorCode: WORK_SPENDING_LIMIT_REACHED_V1 } : {}),
        }), { kind: 'available', value: { title: 'Daily report' } });
    }),
};

const RUNNING_PROGRAMS: readonly SessionRunningProgramItem[] = [
    {
        id: 'prog-vite',
        name: 'vite dev',
        command: 'pnpm dev',
        pid: 48213,
        uptimeMs: 12 * 60_000,
        status: 'running',
        ports: [5173],
        previewUrl: 'http://127.0.0.1:5173',
    },
    {
        id: 'prog-postgres',
        name: 'postgres',
        command: 'postgres -D .pgdata',
        pid: 47990,
        uptimeMs: 41 * 60_000,
        status: 'running',
        ports: [5432],
    },
];

const ERROR_PROGRAMS: readonly SessionRunningProgramItem[] = [
    RUNNING_PROGRAMS[0],
    {
        id: 'prog-postgres-err',
        name: 'postgres',
        command: 'postgres -D .pgdata',
        pid: 47990,
        uptimeMs: 41 * 60_000,
        status: 'exited_error',
        exitCode: 1,
        ports: [5432],
    },
];

const WORKTREES = [
    {
        path: '/Users/dev/code/acme-console',
        branch: 'main',
        isCurrent: true,
        isMain: true,
    },
    {
        path: '/Users/dev/code/acme-console-auth-fix',
        branch: 'fix/sso-redirect-loop',
        isCurrent: false,
        isMain: false,
        mergedByPatchId: true,
    },
    {
        path: '/Users/dev/code/acme-console-billing',
        branch: 'feat/invoice-export',
        isCurrent: false,
        isMain: false,
    },
] as const;

/** Its rows read their Runs from the store, as History does. */
function LimitHistory() {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        storage.getState().upsertWorkflowRuns(LIMIT_HISTORY_WINDOW.rows, LIMIT_LIFETIME.scope);
        setReady(true);
    }, []);
    return ready ? <WorkflowTriggerRunHistoryContent automationId="auto-invoices" triggerId="trig-invoices" triggerName="Daily report"
        trigger={LIMIT_TRIGGER} accountLifetime={LIMIT_LIFETIME} read={LIMIT_HISTORY_WINDOW} /> : null;
}

export function BrowserWorkflowsSpecimen() {
    const params = useLocalSearchParams<{ scene?: string; open?: string }>();
    const scene = typeof params.scene === 'string' ? params.scene : 'all';
    const openByDefault = params.open !== '0';

    const [selectedTarget, setSelectedTarget] = React.useState<BrowserTargetChoice>('userBrowser');
    const [pillOpen, setPillOpen] = React.useState(openByDefault && scene === 'session');
    const [selectedRootPath, setSelectedRootPath] = React.useState<string>(WORKTREES[0].path);

    const show = (key: string) => scene === 'all' || scene === key;

    return (
        <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
            {show('browser') ? (
                <View style={styles.section} testID="dev-scene-browser">
                    <Text style={styles.heading}>Scene 1 · Browser target switcher</Text>
                    <View style={styles.surface}>
                        <BrowserTargetSwitcher
                            selectedTarget={selectedTarget}
                            extensionConnected={true}
                            extensionAutomationAvailable={true}
                            bridgePresentation={presentBrowserBridgeStatus('connected')}
                            group={{ title: 'happier · Auth refactor', tabCount: 3, color: 'blue' }}
                            session={{ id: 'session_auth', title: 'Auth refactor' }}
                            machineName="MacBook Pro"
                            onSelectTarget={setSelectedTarget}
                            testID="dev-browser-switcher-connected"
                        />
                    </View>
                    <View style={styles.surface}>
                        <BrowserTargetSwitcher
                            selectedTarget="managed"
                            extensionConnected={false}
                            extensionAutomationAvailable={false}
                            bridgePresentation={presentBrowserBridgeStatus('not_installed', null, NOOP)}
                            onSelectTarget={NOOP}
                            testID="dev-browser-switcher-disconnected"
                        />
                    </View>
                </View>
            ) : null}

            {show('history') ? (
                <View style={styles.section} testID="dev-scene-history">
                    <Text style={styles.heading}>Scene 2 · Trigger history dispositions</Text>
                    <View style={styles.surface}>
                        <WorkflowTriggerRunHistoryContent
                            automationId="auto-invoices"
                            triggerId="trig-invoices"
                            triggerName="File new invoices"
                            read={HISTORY_WINDOW}
                        />
                    </View>
                </View>
            ) : null}

            {show('history-limit') ? (
                <View style={styles.section} testID="dev-scene-history-limit">
                    <Text style={styles.heading}>Scene 2 · A time its monthly limit held back</Text>
                    <View style={styles.surface}>
                        <LimitHistory />
                    </View>
                </View>
            ) : null}

            {show('session') ? (
                <View style={styles.section} testID="dev-scene-session">
                    <Text style={styles.heading}>Scene 3 · Running programs</Text>
                    <View style={styles.headerRow}>
                        <View style={styles.headerTitleBlock}>
                            <Text style={styles.sessionTitle}>Investigate failed deploy #918</Text>
                            <Text style={styles.sessionMeta}>MacBook Pro · ~/code/acme-console</Text>
                        </View>
                        <SessionRunningProgramsPill
                            programs={RUNNING_PROGRAMS}
                            connectionState="connected"
                            open={pillOpen}
                            onOpenChange={setPillOpen}
                            onOpenPreview={NOOP}
                            onStop={NOOP}
                            onRestart={NOOP}
                            testID="dev-session-programs-pill"
                        />
                    </View>
                    <View style={styles.pillRow}>
                        <SessionRunningProgramsPill
                            programs={ERROR_PROGRAMS}
                            connectionState="connected"
                            onOpenPreview={NOOP}
                            onShowOutput={NOOP}
                            onRestart={NOOP}
                            onStop={NOOP}
                            testID="dev-session-programs-error"
                        />
                        <SessionRunningProgramsPill
                            programs={RUNNING_PROGRAMS}
                            connectionState="disconnected"
                            lastSeenAt={Date.now() - 4 * 60_000}
                            onOpenPreview={NOOP}
                            onStop={NOOP}
                            testID="dev-session-programs-offline"
                        />
                    </View>
                </View>
            ) : null}

            {show('worktrees') ? (
                <View style={styles.section} testID="dev-scene-worktrees">
                    <Text style={styles.heading}>Worktrees · mergedByPatchId</Text>
                    <ItemList>
                        <WorkspaceWorktreeListSection
                            worktrees={WORKTREES}
                            selectedRootPath={selectedRootPath}
                            onSelectRootPath={setSelectedRootPath}
                        />
                    </ItemList>
                </View>
            ) : null}
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    screen: {
        flex: 1,
        backgroundColor: theme.colors.surface.base,
    },
    content: {
        padding: theme.space.s20,
        gap: theme.space.s24,
        maxWidth: 920,
        width: '100%',
        alignSelf: 'center',
    },
    section: {
        gap: theme.space.s12,
    },
    heading: {
        ...Typography.variant('heading', 'semiBold'),
        color: theme.colors.text.primary,
    },
    surface: {
        padding: theme.space.s12,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
    },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: theme.space.s12,
        padding: theme.space.s12,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
    },
    headerTitleBlock: {
        gap: theme.space.s2,
        flexShrink: 1,
    },
    sessionTitle: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    sessionMeta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    pillRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s10,
    },
}));
