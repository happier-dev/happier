import { createReducer } from '@happier-dev/session-core/reducer';
import { vi } from 'vitest';

import { createTranscriptMeasurementReconciler } from '@/components/sessions/transcript/measurement/transcriptMeasurementReconciler';
import { buildTranscriptRowShellSignature } from '@/components/sessions/transcript/measurement/transcriptRowShellSignature';
import { settingsDefaults } from '@/sync/domains/settings/settings';

import type { TranscriptItemRendererDeps } from './useTranscriptRowHost';

export function createRendererProps(overrides?: Partial<TranscriptItemRendererDeps['props']>): TranscriptItemRendererDeps['props'] {
    return {
        sessionId: 's1',
        sessionSurfaceKey: 'surface-s1',
        sessionActive: true,
        sessionThinking: false,
        sessionWorking: false,
        groupingMode: 'linear',
        items: [],
        maxTurnEntriesPerListItem: 1,
        transcriptNavigationEntries: [],
        transcriptMarkers: { newDividerAfterSeq: null, viewerScope: null, turnEnds: [] },
        onRailHistoryDemandChange: vi.fn(),
        eventEmphasisByMessageId: {},
        hostWakeCountByMessageId: {},
        committedMessagesCount: 0,
        latestCommittedActivityKey: null,
        isLoaded: true,
        forkMessageMetadataById: null,
        metadata: null,
        interaction: {
            canSendMessages: true,
            canApprovePermissions: true,
        },
        approvalRequests: [],
        messagePins: [],
        onToggleMessagePin: vi.fn(),
        onEditPendingMessage: vi.fn(),
        onDismissExternalSessionOperation: vi.fn(),
        onDismissPluginTranscriptActivity: vi.fn(),
        onOpenPluginTranscriptActivityAction: vi.fn(),
        onCheckAgainExternalSessionOperation: null,
        onExternalSessionOperationActionResult: vi.fn(),
        externalSessionOperationOwnerTarget: null,
        forkCommon: { ...settingsDefaults, executionRunsEnabled: false, agentSwitchingEnabled: false, sessionForkSupportSource: null },
        messageDisplayCommon: { ...settingsDefaults, workspacePath: null, debugInformationEnabled: false },
        toolChromeCommon: settingsDefaults,
        toolRouteCommon: { reducerState: createReducer() },
        rollbackActionsByMessageId: {},
        messagesById: {},
        messageIdsOldestFirst: [],
        activeThinkingMessageId: null,
        forkedTranscriptEnabled: false,
        ...overrides,
    };
}

export function createRendererDeps(props: TranscriptItemRendererDeps['props']): TranscriptItemRendererDeps {
    const items: readonly never[] = [];
    return {
        buildRowShellSignature: (item) => buildTranscriptRowShellSignature({
            item, activeThinkingMessageId: null, expandedToolCallsAnchorMessageIds: new Set(),
            forkMessageMetadataById: props.forkMessageMetadataById, getMessageById: () => null,
            getMessageRevisionById: () => 1, groupingMode: 'linear', latestCommittedActivityKey: null, resolveThinkingExpanded: () => false, resolveSuggestedRepliesAnswered: () => false,
            sessionActive: props.sessionActive, widthBucket: 'w', fontScaleKey: 'default',
        }),
        expandedToolCallsAnchorMessageIds: new Set<string>(),
        getMessageById: vi.fn(() => null),
        getMessageRevisionById: vi.fn(() => 1),
        handleRowLayoutMutation: vi.fn(),
        handleRowShellMeasured: vi.fn(),
        listData: items,
        measurementReconciler: createTranscriptMeasurementReconciler(),
        props,
        resolveRunRowTrailingGapPx: vi.fn(() => null),
        resolveThinkingExpanded: vi.fn(() => false),
        returnFocusToTranscriptViewport: vi.fn(),
        resolveToolCallMessagesForIds: vi.fn(() => []),
        setThinkingExpanded: vi.fn(),
        setToolCallsGroupExpanded: vi.fn(),
        toolRouteCommon: props.toolRouteCommon,
    };
}
