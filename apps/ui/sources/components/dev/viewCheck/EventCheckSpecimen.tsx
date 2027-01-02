import * as React from 'react';
import { View } from 'react-native';

import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { MCP_EVENT_SOURCE_UNAVAILABLE } from '@happier-dev/protocol/mcp/protocol2026V1';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { formatAutomationTriggerObservationWarning } from '@/components/automations/list/automationListFormatting';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { CheckNothingToPick } from '@/components/workflows/checks/CheckNumberPickSheet';
import { CheckEventItems } from '@/components/workflows/checks/CheckEventRows';
import { CheckServiceGroup } from '@/components/workflows/checks/CheckSourceRows';
import { buildEventCheckWrite, readEventCheck, type EventWhen } from '@/components/workflows/checks/eventCheck';
import { EventCheckForm } from '@/components/workflows/checks/EventCheckSheet';
import { VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import type { WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { WorkflowTriggerRunHistoryContent } from '@/components/workflows/triggers/WorkflowTriggerRunHistory';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const HOUR = 3_600_000;
const COMPUTER = 'specimen';
const EVENT = { eventRef: { pluginId: 'specimen.mail', localId: 'message-arrived' }, title: 'A message arrives', machineId: COMPUTER };
const LISTED = [
    { ...EVENT, service: 'Mail' },
    { eventRef: { pluginId: 'specimen.errors', localId: 'issue-opened' }, title: 'A new issue appears', machineId: COMPUTER, service: 'Errors' },
    { eventRef: { pluginId: 'specimen.events', localId: 'kiln-done' }, title: 'The kiln has cooled down', machineId: COMPUTER, service: 'Workshop server' },
];
const WATCHER = { machineId: COMPUTER, pluginId: EVENT.eventRef.pluginId, materializationId: 'watcher' };
const CHOSEN: EventWhen = { kind: 'pluginEvent', value: { kind: 'pluginEvent', enabled: true, eventRef: EVENT.eventRef, sourceInstanceId: 'inbox', sourceContractVersion: 1,
    sourceConfig: { folder: 'Orders' }, displayLabel: 'Orders inbox', filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: WATCHER } } };
const WRITE = buildEventCheckWrite({ when: CHOSEN, enabled: true, project: { machineId: COMPUTER, directory: '~' },
    then: { kind: 'notifyMe', title: EVENT.title, message: 'From Orders inbox', channels: [] } });
if (!WRITE) throw new Error('event_check_specimen_write_unavailable');
const SAVED_WRITE = WRITE;

const SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse('00000000-0000-4000-8000-000000000001');

function savedCheck(enabled: boolean, gone: boolean) {
    const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'specimen', revision: 1, enabled, health: 'available', name: EVENT.title, target: SAVED_WRITE.target, project: SAVED_WRITE.project,
        triggers: [{ kind: 'pluginEvent', id: 'specimen', enabled, revision: 1, createdAt: 0, updatedAt: 0, eventRef: EVENT.eventRef,
            sourceSelectorId: SELECTOR_ID, sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: { ...WATCHER, machineInstallationId: 'specimen' } }, triggerDefinitionEnvelope: '{}', sourceCatalogStatus: null,
            sourceStatus: gone ? { automationId: 'specimen', triggerId: 'specimen', triggerRevision: 1, eventRef: EVENT.eventRef, sourceSelectorId: SELECTOR_ID,
                reporterMaterializationRef: WATCHER, reporterSourceCustody: { kind: 'development', registeredRootId: 'specimen' }, state: 'attention', code: MCP_EVENT_SOURCE_UNAVAILABLE,
                lastObservedAt: 0, lastDispositionAt: 0, nextRetryAt: null, observedCount: 3, admittedCount: 3, skippedCount: 0, revision: 1 } : null }] });
    const check = readEventCheck(set);
    if (!check) throw new Error('event_check_specimen_unreadable');
    return { set, check };
}

/** What a saved check told about lately. */
function historyRead(): WorkflowRunWindow {
    return { accountLifetime: null, serverId: 'specimen', status: 'loaded', failure: null, runIds: [], failureNewsRunIds: [], triggerDispositions: [], knownAt: Date.now(), hasMore: false,
        loadingMore: false, loadMoreFailed: false, retry: async () => undefined, loadMore: async () => undefined,
        rows: [2, 27, 51].map(hours => {
            const updatedAt = Date.now() - hours * HOUR;
            const at = new Date(updatedAt).toISOString();
            const summary = createWorkflowRunSummaryFixture({ id: `event-${hours}`, state: 'succeeded', createdAt: at, updatedAt: at, finishedAt: at });
            return { id: summary.id, revision: summary.revision, updatedAt, summary, metadata: null, automation: null };
        }) };
}

/** Dev-only: events of connected services: chosen (`event-pick`, `-no-match`, `-none`), filled in (`event`) and saved (`-saved`, `-paused`, `-watcher-off`, `-gone`). Nothing here is saved. */
function Window({ scene, ...modal }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const gutter = useFlowSheetGutterPx();
    const { setChrome } = modal;
    const picks = scene === 'event-pick' || scene === 'event-no-match' || scene === 'event-none';
    const existing = React.useMemo(() => picks || scene === 'event' ? undefined : savedCheck(scene !== 'event-paused', scene === 'event-gone'), [picks, scene]);
    const read = React.useMemo(historyRead, []);
    React.useEffect(() => { if (picks) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`) }); }, [picks, setChrome]);
    if (picks) return <View style={{ paddingHorizontal: gutter, paddingBottom: gutter, gap: 12 }}>
        {scene === 'event-none' ? <CheckNothingToPick query="" /> : <>
            <CompactSearchField value={scene === 'event-no-match' ? 'glaze' : ''} onChangeText={() => {}} placeholder={t(`${n}.pickSearch`)} />
            {scene === 'event-no-match' ? <CheckNothingToPick query="glaze" /> : <CheckServiceGroup shown><CheckEventItems events={LISTED} onPick={() => {}} /></CheckServiceGroup>}
        </>}
    </View>;
    const why = scene === 'event-watcher-off' ? t('workflows.triggers.activity.history.mcpWatcherOffline', { machine: 'Studio Mac' })
        : formatAutomationTriggerObservationWarning(existing?.check.trigger, existing?.set.enabled);
    return lifetime && <EventCheckForm {...modal} event={EVENT} existing={existing} lifetime={lifetime} source={existing ? { ...existing.check.when, displayLabel: 'Orders inbox' } : CHOSEN}
        history={existing ? <View>
            {why ? <SurfaceFreshnessLine tone="warning" reason={why} /> : null}
            <WorkflowTriggerRunHistoryContent automationId="specimen" triggerId="specimen" triggerName={EVENT.title} read={read} />
        </View> : null} />;
}

export function EventCheckSpecimen({ scene }: Readonly<{ scene: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Window, ...VIEW_CHECK_SHEET, props: { scene } });
        return () => Modal.hide(id);
    }, [scene]);
    return <View />;
}
