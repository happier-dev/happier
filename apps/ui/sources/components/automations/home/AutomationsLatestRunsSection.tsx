import * as React from 'react';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { formatAutomationRunStateLabel } from '@/components/automations/list/automationListFormatting';
import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import type { HubSectionProps } from '@/components/hub/hubSectionProps';
import { HOME_WIDGET_BODY_ROWS, WidgetFrame, type WidgetFrameBody, type WidgetFrameFooter } from '@/components/widgets/frame/WidgetFrame';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { workStatusGlyphColor, workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { WORKFLOWS_NEW_ROUTE } from '@/components/workflows/workflowsRoutes';
import { useAutomationsSupport } from '@/hooks/server/useAutomationsSupport';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { EMPTY_STORAGE_SCOPE, type StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import type { AutomationDefinition } from '@/sync/domains/automations/automationTypes';
import { retainAutomationCatalogDemand } from '@/sync/domains/automations/automationReadDemand';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

import {
    automationRunStatusTone,
    projectLatestAutomationRuns,
    type LatestAutomationRunRow,
    type LatestAutomationRunTone,
} from './latestAutomationRuns';

const AUTOMATIONS_ROUTE = '/automations';

type VisibleAutomationsSlice = Readonly<{
    hasAny: boolean;
    automations: readonly AutomationDefinition[];
}>;

const EMPTY_AUTOMATION_DEFINITIONS: readonly AutomationDefinition[] = Object.freeze([]);
const EMPTY_VISIBLE_AUTOMATIONS: VisibleAutomationsSlice = Object.freeze({
    hasAny: false,
    automations: EMPTY_AUTOMATION_DEFINITIONS,
});
const EMPTY_IDS_AUTOMATIONS_SCOPE: StorageSubscriptionScope = Object.freeze({
    isDataReady: true,
    automations: true,
});

function useVisibleAutomationDefinitions(
    automationIds: readonly string[],
    presented: boolean,
): VisibleAutomationsSlice {
    const previousRef = React.useRef<VisibleAutomationsSlice>(EMPTY_VISIBLE_AUTOMATIONS);
    const idsKey = automationIds.join('\u0000');
    const scope = React.useMemo<StorageSubscriptionScope>(() => {
        if (!presented) return EMPTY_STORAGE_SCOPE;
        if (idsKey.length === 0) return EMPTY_IDS_AUTOMATIONS_SCOPE;
        return {
            isDataReady: true,
            automations: idsKey.split('\u0000'),
        };
    }, [idsKey, presented]);
    const selector = React.useMemo(() => {
        const ids = idsKey.length === 0 ? [] : idsKey.split('\u0000');
        return (state: StorageState): VisibleAutomationsSlice => {
            if (!presented) return previousRef.current;
            const byId = state.isDataReady === false ? undefined : state.automations;
            if (!byId) {
                const next = EMPTY_VISIBLE_AUTOMATIONS;
                previousRef.current = next;
                return next;
            }
            const prev = previousRef.current;
            if (ids.length === 0) {
                const hasAny = Object.keys(byId).length > 0;
                if (prev.hasAny === hasAny && prev.automations.length === 0) return prev;
                const next: VisibleAutomationsSlice = { hasAny, automations: EMPTY_AUTOMATION_DEFINITIONS };
                previousRef.current = next;
                return next;
            }
            const nextDefinitions: AutomationDefinition[] = [];
            for (const id of ids) {
                const definition = byId[id];
                if (definition) nextDefinitions.push(definition);
            }
            const hasAny = nextDefinitions.length > 0;
            if (
                prev.hasAny === hasAny
                && prev.automations.length === nextDefinitions.length
                && prev.automations.every((item, index) => {
                    const candidate = nextDefinitions[index]!;
                    return item.id === candidate.id
                        && item.name === candidate.name
                        && item.targetType === candidate.targetType;
                })
            ) {
                return prev;
            }
            const next: VisibleAutomationsSlice = { hasAny, automations: nextDefinitions };
            previousRef.current = next;
            return next;
        };
    }, [idsKey, presented]);
    return useStorage(selector, scope);
}

/**
 * Nothing has run yet: the scene, what will appear, and, before any workflow exists, the one way to make
 * the first. No size: the widget frame's state step sizes and centres it. The `/dev/home` showcase draws it too.
 */
export function latestRunsEmptyBody(onNewWorkflow?: () => void): WidgetFrameBody {
    return {
        kind: 'empty',
        scene: 'noAutomations',
        title: t('homeWidgets.latestRunsEmptyTitle'),
        reason: t('homeWidgets.latestRunsEmptyReason'),
        ...(onNewWorkflow ? { action: { label: t('workflows.newWorkflow'), onPress: onNewWorkflow } } : {}),
    };
}

export const AutomationsLatestRunsSection = React.memo(function AutomationsLatestRunsSection(props: HubSectionProps) {
    const support = useAutomationsSupport();
    if (!support.enabled) return null;
    return <AutomationsLatestRunsWidget {...props} />;
});

function AutomationsLatestRunsWidget(props: HubSectionProps) {
    const router = useRouter();
    const presented = useLayoutPresentationActive();
    const lifetime = useActiveServerAccountScopeLifetime(presented);
    const runWindow = useWorkflowRunWindow('automationLatest', { demanded: presented });
    const visibleRuns = React.useMemo(
        () => runWindow.rows.flatMap(row => row.automation ? [row.automation] : []).slice(0, HOME_WIDGET_BODY_ROWS),
        [runWindow.rows],
    );
    const visibleAutomationIds = React.useMemo(
        () => [...new Set(visibleRuns.map((run) => run.automationId))],
        [visibleRuns],
    );
    const automationSlice = useVisibleAutomationDefinitions(visibleAutomationIds, presented);
    const triggerSets = useHeldWorkflowTriggerSets(visibleAutomationIds, presented ? lifetime : null);
    const rows = React.useMemo(() => projectLatestAutomationRuns({
        automations: automationSlice.automations,
        runs: visibleRuns,
        triggerSets,
        count: HOME_WIDGET_BODY_ROWS,
    }), [automationSlice.automations, triggerSets, visibleRuns]);

    const [definitions, setDefinitions] = React.useState<'loading' | 'loaded' | 'failed'>('loading');
    const [retryRevision, retryDefinitions] = React.useReducer((revision: number) => revision + 1, 0);
    const lastRetryRevisionRef = React.useRef(0);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const release = retainAutomationCatalogDemand(lifetime);
        let current = true;
        const forceRefresh = retryRevision !== lastRetryRevisionRef.current;
        lastRetryRevisionRef.current = retryRevision;
        void (forceRefresh ? sync.refreshAutomations() : sync.ensureAutomationsRead()).then(
            () => { if (current) setDefinitions('loaded'); },
            () => { if (current) setDefinitions('failed'); },
        );
        return () => { current = false; release(); };
    }, [lifetime, retryRevision]);
    const retryRuns = runWindow.retry;
    const refresh = React.useCallback(() => {
        retryDefinitions();
        retryRuns();
    }, [retryRuns]);
    const failed = definitions === 'failed' || runWindow.status === 'failed';

    const openAutomations = React.useCallback(() => {
        router.push(AUTOMATIONS_ROUTE as never);
    }, [router]);
    const openNewWorkflow = React.useCallback(() => {
        router.push(WORKFLOWS_NEW_ROUTE as never);
    }, [router]);
    const openRun = React.useCallback((row: LatestAutomationRunRow) => {
        router.push(createWorkflowRunRoute({
            kind: 'occurrence',
            automationId: row.run.automationId,
            runId: row.run.id,
        }, getActiveServerAccountScope()?.serverId) as never);
    }, [router]);

    const hasRows = rows.length > 0;
    // Before the first workflow there is nothing to open: the card's one action is making one.
    const noWorkflows = !automationSlice.hasAny && !hasRows;
    let body: WidgetFrameBody;
    if (hasRows) {
        body = {
            kind: 'content',
            children: rows.map((row) => <LatestRunRow key={row.run.id} row={row} onOpen={openRun} />),
        };
    } else if (failed) {
        body = {
            kind: 'error',
            title: t('homeWidgets.latestRunsErrorTitle'),
            reason: t('homeWidgets.latestRunsErrorReason'),
            action: { label: t('common.retry'), onPress: refresh },
            diagnosticCode: 'home_automations_read_failed',
        };
    } else if (runWindow.knownAt === null || (definitions === 'loading' && !automationSlice.hasAny)) {
        // First load only. Automations this device already knows, or an answered read that found none,
        // answer at once; the refresh behind them (each return to Home) never puts a known answer back into a skeleton.
        body = { kind: 'loading', accessibilityLabel: t('homeWidgets.latestRunsLoading') };
    } else {
        body = latestRunsEmptyBody(noWorkflows ? openNewWorkflow : undefined);
    }
    const destination = t('navigation.automations');
    const footer: WidgetFrameFooter | null = hasRows && failed
        ? { kind: 'refreshFailed', reason: t('homeWidgets.refreshFailed'), onRetry: refresh }
        : noWorkflows ? null
        : { kind: 'open', label: t('homeWidgets.open', { destination }), onPress: openAutomations };

    return (
        <WidgetFrame
            testID="home-automations"
            frameStyle={props.frameStyle ?? 'card'}
            placement="home"
            fill
            mark="timer"
            // Title only, so it shares one header height with the cards beside it; once there are runs the
            // footer's Open Workflows names where they come from.
            title={t('homeWidgets.latestRunsTitle')}
            meta={hasRows && runWindow.knownAt !== null ? <SurfaceAsOfLabel testID="home-automations.asOf" at={runWindow.knownAt} /> : null}
            menu={props.menu}
            body={body}
            // On Home the card holds its declared room, as the widgets beside it do (owner 24(2)). Unplaced, the
            // Runs it has size it; the four-row room is held only until the first answer.
            {...(props.widgetPresentation ? { widgetPresentation: props.widgetPresentation } : {})}
            {...(hasRows ? { rows: rows.length } : {})}
            footer={footer}
        />
    );
}

const TONE_ICON: Readonly<Record<Exclude<LatestAutomationRunTone, 'active'>, IconName>> = Object.freeze({
    succeeded: 'check-circle',
    failed: 'x-circle',
    attention: 'warning-circle',
    neutral: 'minus-circle',
});

/** One run row (status glyph in its work status tone, a failed or to-look-at line in that tone, when it ran in the meta column); the `/dev/home` fixture draws it too. */
export const LatestRunRow = React.memo(function LatestRunRow(props: Readonly<{
    row: LatestAutomationRunRow;
    onOpen: (row: LatestAutomationRunRow) => void;
}>) {
    const { theme } = useUnistyles();
    const { row, onOpen } = props;
    const handlePress = React.useCallback(() => onOpen(row), [onOpen, row]);
    // The shared status vocabulary: done is quiet ink, failure rose, a Run to look at the attention amber.
    const statusTone = automationRunStatusTone(row.tone);
    const toneColor = workStatusGlyphColor(theme.colors, statusTone);
    return (
        <Item
            testID={`home-automations.run.${row.run.id}`}
            title={row.automationName ?? t('common.unavailable')}
            titleLines={1}
            subtitle={formatAutomationRunStateLabel(row.run)}
            subtitleLines={1}
            // When it ran is the row's meta: the shared right-aligned tabular column.
            detail={formatShortRelativeTime(row.at)}
            {...(statusTone !== 'neutral' ? { subtitleStyle: workStatusWordStyle(statusTone) } : {})}
            icon={row.tone === 'active'
                ? <ActivitySpinner size={ICON_SIZE.sm} color={toneColor} />
                : <Icon name={TONE_ICON[row.tone]} size={ICON_SIZE.sm} color={toneColor} />}
            // A widget's rows are a compact list's rows.
            density="compact"
            showChevron={false}
            onPress={handlePress}
        />
    );
});
