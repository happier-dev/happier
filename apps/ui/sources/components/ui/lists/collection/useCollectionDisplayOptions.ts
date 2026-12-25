import * as React from 'react';
import type { CollectionArtifactPresentation, CollectionLines, CollectionTableCardPresentation, CollectionWorkflowGrouping, CollectionWorkflowRunGrouping, SessionRowCustomLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import { useSettingActionFeedback, type DeclaredSettingsWrite } from '@/components/settings/shell/useSettingActionFeedback';
import type { Settings } from '@/sync/domains/settings/settings';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';

import { COLLECTION_DISPLAY_SETTING_ANCHOR, readSessionWorkDisplay, resolveSessionRowLayout } from './collectionDisplaySettings';
import { readSessionsCollectionGroupBy } from '@happier-dev/protocol/actions/settings/collectionDisplaySettingBinding';

const DISPLAY_KEYS = ['collectionDisplayPreferencesV1'] as const;
const readWorkflowPresentation = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflow?.presentation ?? 'table';

const readWorkflowGroupBy = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflow?.groupBy ?? 'source';
const readWorkflowLines = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflow?.lines ?? 2;
const readRunGroupBy = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflowRun?.groupBy ?? 'date';
const readRunLines = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflowRun?.lines ?? 2;
const SESSION_DISPLAY_KEYS = ['collectionDisplayPreferencesV1', 'sessionListLayoutV1', 'sessionListIdentityDisplay', 'sessionListStatusWords'] as const;
const readSessionGroupBy = (settings: Settings) => settings.sessionListLayoutV1;
const readWorkflowDetails = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflow?.details;
const readRunDetails = (settings: Settings) => settings.collectionDisplayPreferencesV1.workflowRun?.details;
const readArtifactPresentation = (settings: Settings) => settings.collectionDisplayPreferencesV1.artifact?.presentation;
const readParticipantPickerPresentation = (settings: Settings) =>
    settings.collectionDisplayPreferencesV1.participantPicker?.presentation;

export function useSessionRowDisplay() {
    const select = React.useMemo(() => {
        let previous: ReturnType<typeof readSessionWorkDisplay> | undefined;
        return (settings: Settings) => {
            previous = retainDeep(previous, readSessionWorkDisplay(settings));
            return previous;
        };
    }, []);
    const display = useSettingsSelector(select, SESSION_DISPLAY_KEYS, 'collection.display.sessionWork');
    const lanes = React.useMemo(() => resolveSessionRowLayout(display.rowLayout), [display.rowLayout]);
    return React.useMemo(() => ({ ...display, lanes }), [display, lanes]);
}

export type SessionRowDetailFields = Readonly<Record<
    'currentWork' | 'progress' | 'latestMessage' | 'project' | 'machine' | 'branch' | 'pullRequest' | 'changes', boolean>>;

export function projectSessionRowDetailFields(lanes: SessionRowCustomLayout): SessionRowDetailFields {
    const visible = new Set([...lanes.top, ...lanes.middle, ...lanes.bottom]);
    return {
        currentWork: visible.has('currentWork'), progress: visible.has('progress'),
        latestMessage: visible.has('latestMessage'), project: visible.has('project'),
        machine: visible.has('machine'), branch: visible.has('branch'),
        pullRequest: visible.has('pullRequest'), changes: visible.has('changes'),
    };
}

export function useSessionCollectionGroupBy(): Settings['sessionListLayoutV1'] {
    return useSettingsSelector(readSessionGroupBy, ['sessionListLayoutV1'], 'collection.display.sessionWork.groupBy');
}

export function useSessionsCollectionDisplayOptions() {
    const groupBy = useSettingsSelector(readSessionsCollectionGroupBy, DISPLAY_KEYS, 'collection.display.sessions.groupBy');
    const { setSetting } = useSettingActionFeedback();
    const setGroupBy = React.useCallback((groupBy: ReturnType<typeof readSessionsCollectionGroupBy>) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind: 'sessions', groupBy }, { confirmed: true }), [setSetting]);
    return { groupBy, setGroupBy };
}

function usePluginDetailOptions(kind: 'workflow' | 'workflowRun', setSetting: DeclaredSettingsWrite) {
    const details = useSettingsSelector(kind === 'workflow' ? readWorkflowDetails : readRunDetails, DISPLAY_KEYS,
        kind === 'workflow' ? 'collection.display.workflow.details' : 'collection.display.workflowRun.details');
    const setDetail = React.useCallback((id: string, enabled: boolean) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind, details: { [id]: enabled } }, { confirmed: true }), [kind, setSetting]);
    return { details, setDetail };
}

export function useCollectionDisplayOptions(kind: 'workflow', compact: boolean) {
    const preferredPresentation = useSettingsSelector(readWorkflowPresentation, DISPLAY_KEYS, 'collection.display.workflow');
    const groupBy = useSettingsSelector(readWorkflowGroupBy, DISPLAY_KEYS, 'collection.display.workflow.groupBy');
    const lines = useSettingsSelector(readWorkflowLines, DISPLAY_KEYS, 'collection.display.workflow.lines');
    const { setSetting } = useSettingActionFeedback();
    const setPresentation = React.useCallback((presentation: CollectionTableCardPresentation) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind, presentation }, { confirmed: true }), [kind, setSetting]);
    const setGroupBy = React.useCallback((groupBy: CollectionWorkflowGrouping) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind, groupBy }, { confirmed: true }), [kind, setSetting]);
    const setLines = React.useCallback((lines: CollectionLines) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind, lines }, { confirmed: true }), [kind, setSetting]);
    const pluginDetails = usePluginDetailOptions(kind, setSetting);
    return { preferredPresentation, presentation: compact ? 'list' as const : preferredPresentation, setPresentation, groupBy, setGroupBy, lines, setLines, ...pluginDetails };
}

export function useWorkflowRunDisplayOptions() {
    const groupBy = useSettingsSelector(readRunGroupBy, DISPLAY_KEYS, 'collection.display.workflowRun.groupBy');
    const lines = useSettingsSelector(readRunLines, DISPLAY_KEYS, 'collection.display.workflowRun.lines');
    const { setSetting } = useSettingActionFeedback();
    const setGroupBy = React.useCallback((groupBy: CollectionWorkflowRunGrouping) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind: 'workflowRun', groupBy }, { confirmed: true }), [setSetting]);
    const setLines = React.useCallback((lines: CollectionLines) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind: 'workflowRun', lines }, { confirmed: true }), [setSetting]);
    const pluginDetails = usePluginDetailOptions('workflowRun', setSetting);
    return { groupBy, lines, setGroupBy, setLines, ...pluginDetails };
}

export function useArtifactCollectionPresentation(defaultPresentation: CollectionArtifactPresentation) {
    const preferred = useSettingsSelector(readArtifactPresentation, DISPLAY_KEYS, 'collection.display.artifact');
    const { setSetting } = useSettingActionFeedback();
    const setPresentation = React.useCallback((presentation: CollectionArtifactPresentation) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind: 'artifact', presentation }, { confirmed: true }), [setSetting]);
    return [preferred ?? defaultPresentation, setPresentation] as const;
}

/**
 * The one agent picker's list or grid (F17): one Account setting for every host that draws the picker. Until the
 * person sets it, each host starts from its own default.
 */
export function useParticipantPickerPresentation(defaultPresentation: CollectionTableCardPresentation) {
    const presentation = useSettingsSelector(readParticipantPickerPresentation, DISPLAY_KEYS, 'collection.display.participantPicker') ?? defaultPresentation;
    const { setSetting } = useSettingActionFeedback();
    const setPresentation = React.useCallback((next: CollectionTableCardPresentation) =>
        setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind: 'participantPicker', presentation: next }, { confirmed: true }), [setSetting]);
    return [presentation, setPresentation] as const;
}
