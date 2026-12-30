import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionListIdentityDisplay, SessionRowLayout, SessionRowLayoutSlot } from '@happier-dev/protocol/account/settings/accountSettings';
import { CollectionRowTitle, useTouchCompactRow } from '@/components/ui/lists/collection/CollectionRowContent';
import { resolveSessionRowLayout } from '@/components/ui/lists/collection/collectionDisplaySettings';
import type { IconName } from '@/components/ui/icons/Icon';
import { t, usePreferredLanguage } from '@/text';
import { useLocalSetting } from '@/sync/domains/state/storage';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resolveSessionListRowContext } from '@/sync/domains/session/listing/sessionListRowContext';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusRowMark } from '@/components/work/status/workStatusRowMarkModel';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { resolveSessionListRowIdentityMetrics } from '../resolveSessionListDensityViewState';
import { SessionListIdentity } from '../SessionListIdentity';
import { projectSessionRowStatus, SessionRowLayoutBody } from './SessionRowLayoutBody';
import { SessionRowLineText } from './SessionRowLineText';
import { SessionRowProgressChip } from './SessionRowReportsChip';
import { SessionRowChangesStat, SessionRowPullRequestChip } from './SessionRowScmDetails';
import type { SessionRowPreviewSample, SessionRowSamplePartSlot } from './sessionRowPreviewSamples';

export const SESSION_ROW_SLOT_LABELS = {
    title: 'sessionRowLayout.slotTitle',
    status: 'sessionRowLayout.slotStatus',
    currentWork: 'settingsSession.sessionList.detailCurrentWork',
    progress: 'settingsSession.sessionList.detailProgress',
    project: 'settingsSession.sessionList.detailProject',
    machine: 'newSession.wizardSection.machine',
    branch: 'settingsSession.sessionList.detailBranch',
    engine: 'sessionRowLayout.slotEngine',
    agents: 'sessionRowLayout.slotAgents',
    pullRequest: 'files.sourceControlOperations.update.pullRequest.title',
    changes: 'settingsSession.sessionList.detailChanges',
    latestMessage: 'settingsSession.sessionList.detailLatestMessage',
    tags: 'settingsSession.sessionList.tagsTitle',
    spacer: 'sessionRowLayout.slotSpacer',
} as const satisfies Record<SessionRowLayoutSlot, string>;

/** The glyph that leads each slot's chip in the layout editor: a line reads by icon before word. */
export const SESSION_ROW_SLOT_ICONS = {
    title: 'text-t',
    status: 'clock',
    currentWork: 'pulse',
    progress: 'list-checks',
    project: 'folder',
    machine: 'laptop',
    branch: 'git-branch',
    engine: 'cpu',
    agents: 'robot',
    pullRequest: 'git-pull-request',
    changes: 'git-diff',
    latestMessage: 'chat-circle',
    tags: 'tag',
    spacer: 'arrows-left-right',
} as const satisfies Record<SessionRowLayoutSlot, IconName>;

const PREVIEW_SESSION: SessionListRenderableSession = {
    id: 'layout-preview', seq: 0, createdAt: 0, updatedAt: 0, active: true, activeAt: 0,
    metadataVersion: 0, agentStateVersion: 0, metadata: null, thinking: true, thinkingAt: 0,
};

const PREVIEW_WORKING_INDICATOR = {
    style: 'spinner',
    loading: {
        style: localSettingsDefaults.loadingIndicatorStyle,
        speed: localSettingsDefaults.loadingIndicatorSpeed,
        pause: localSettingsDefaults.loadingIndicatorPause,
    },
} as const;

/**
 * The real row at static props. Without a sample it names each slot (a layout picker's tile pictures where things go);
 * with one it draws that Session's own values, the way the list will.
 */
export const SessionRowLayoutPreview = React.memo(function SessionRowLayoutPreview({ layout, mark, words, sample, phone = false }: Readonly<{
    layout: SessionRowLayout;
    mark: SessionListIdentityDisplay;
    words: boolean;
    sample?: SessionRowPreviewSample;
    /** Draw the row as a phone's list does: at the readable touch size, not the sidebar's. */
    phone?: boolean;
}>) {
    usePreferredLanguage();
    const uiFontScale = useLocalSetting('uiFontScale');
    const textScale = typeof uiFontScale === 'number' ? uiFontScale : undefined;
    const { theme } = useUnistyles();
    const touchCompact = useTouchCompactRow(true) || phone;
    const lanes = React.useMemo(() => resolveSessionRowLayout(layout), [layout]);
    const { identity } = resolveSessionListRowContext({
        facts: { serverId: null, project: null, machineId: null, workspaceId: null, path: null },
        identityDisplay: mark,
    });
    const identityMetrics = resolveSessionListRowIdentityMetrics({ density: 'minimal', readableNativePhoneMinimal: touchCompact });
    const status: WorkStatusPresentation = sample?.status ?? {
        state: 'thinking', bucket: 'working', tone: 'neutral', word: t('workStatus.buckets.working'),
        attentionType: null, glyph: 'refresh',
    };
    const { showWord, showMark } = projectSessionRowStatus(lanes, status, words, false);
    // A calm row gives the status slot to its age; one that needs the person shows it beside the dot.
    const statusMark = resolveWorkStatusRowMark(status);
    const showAge = sample?.age !== undefined && (statusMark === 'none' || (statusMark === 'attention' && !showWord)) && lanes.statusForm !== 'hideAge';
    const labelOf = (slot: keyof typeof SESSION_ROW_SLOT_LABELS) => <SessionRowLineText tone="quiet">{t(SESSION_ROW_SLOT_LABELS[slot])}</SessionRowLineText>;
    const part = (slot: SessionRowSamplePartSlot) => {
        if (!sample) return labelOf(slot);
        const value = sample.parts[slot];
        return value ? <SessionRowLineText tone={slot === 'currentWork' ? 'secondary' : 'quiet'} icon={value.icon}>{value.text}</SessionRowLineText> : null;
    };
    // The count, pull request and changes are the list's own chips, drawn from the sample's typed values.
    const progress = !sample ? labelOf('progress') : sample.progress ? <SessionRowProgressChip sessionId={PREVIEW_SESSION.id} progress={sample.progress} /> : null;
    const pullRequest = !sample ? labelOf('pullRequest') : sample.pullRequest ? <SessionRowPullRequestChip pullRequest={sample.pullRequest} /> : null;
    const changes = !sample ? labelOf('changes') : sample.changes ? <SessionRowChangesStat changes={sample.changes} /> : null;
    return <SessionRowLayoutBody layout={lanes} sidebar={!phone} touchCompact={touchCompact} density="compact" textScale={textScale}
        identity={identity.leadingMark !== 'none' ? <SessionListIdentity
            session={PREVIEW_SESSION} display={identity.leadingMark === 'agent' ? 'agentLogo' : identity.leadingMark}
            serverId={null} connected color={theme.colors.text.secondary}
            avatarSize={identityMetrics.slotSize} agentLogoSize={identityMetrics.agentLogoSize}
            testID="session-row-layout-preview-mark"
        /> : null}
        title={<CollectionRowTitle textScale={textScale} density="compact" touchCompact={touchCompact}>{sample?.title ?? t('sessionRowLayout.previewTitle')}</CollectionRowTitle>}
        status={showWord || showMark || showAge ? <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {showWord ? <SessionRowLineText testID="session-row-layout-preview-status-word" tone="quiet">{status.word}</SessionRowLineText> : null}
            {showMark ? <WorkStatusRowMark status={status} testIDSuffix={`layout-preview-${layout.preset}`}
                animationEnabled={false} workingIndicator={PREVIEW_WORKING_INDICATOR} /> : null}
            {showAge ? <SessionRowLineText tone="quiet">{sample.age!}</SessionRowLineText> : null}
        </View> : null}
        parts={{ currentWork: part('currentWork'), progress, project: part('project'), machine: part('machine'),
            branch: part('branch'), engine: part('engine'), agents: part('agents'), pullRequest, changes,
            latestMessage: part('latestMessage'), tags: part('tags') }}
    />;
});
