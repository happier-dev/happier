import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionListIdentityDisplay, SessionRowLayout, SessionRowLayoutSlot } from '@happier-dev/protocol/account/settings/accountSettings';
import { CollectionRowTitle, useTouchCompactRow } from '@/components/ui/lists/collection/CollectionRowContent';
import { resolveSessionRowLayout } from '@/components/ui/lists/collection/collectionDisplaySettings';
import type { IconName } from '@/components/ui/icons/Icon';
import { t, usePreferredLanguage } from '@/text';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resolveSessionListRowContext } from '@/sync/domains/session/listing/sessionListRowContext';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { resolveSessionListRowIdentityMetrics } from '../resolveSessionListDensityViewState';
import { SessionListIdentity } from '../SessionListIdentity';
import { projectSessionRowStatus, SessionRowLayoutBody } from './SessionRowLayoutBody';
import { SessionRowLineText } from './SessionRowLineText';

export const SESSION_ROW_SLOT_LABELS = {
    title: 'sessionRowLayout.slotTitle',
    status: 'sessionRowLayout.slotStatus',
    currentWork: 'settingsSession.sessionList.detailCurrentWork',
    progress: 'settingsSession.sessionList.detailProgress',
    project: 'settingsSession.sessionList.detailProject',
    machine: 'newSession.wizardSection.machine',
    branch: 'settingsSession.sessionList.detailBranch',
    engine: 'sessionRowLayout.slotEngine',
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

export const SessionRowLayoutPreview = React.memo(function SessionRowLayoutPreview({ layout, mark, words }: Readonly<{
    layout: SessionRowLayout;
    mark: SessionListIdentityDisplay;
    words: boolean;
}>) {
    usePreferredLanguage();
    const { theme } = useUnistyles();
    const touchCompact = useTouchCompactRow(true);
    const lanes = React.useMemo(() => resolveSessionRowLayout(layout), [layout]);
    const { identity } = resolveSessionListRowContext({
        facts: { serverId: null, project: null, machineId: null, workspaceId: null, path: null },
        identityDisplay: mark,
    });
    const identityMetrics = resolveSessionListRowIdentityMetrics({ density: 'minimal', readableNativePhoneMinimal: touchCompact });
    const status: WorkStatusPresentation = {
        state: 'thinking', bucket: 'working', tone: 'neutral', word: t('workStatus.buckets.working'),
        attentionType: null, glyph: 'refresh',
    };
    const { showWord, showMark } = projectSessionRowStatus(lanes, status, words, false);
    const text = (slot: keyof typeof SESSION_ROW_SLOT_LABELS) => <SessionRowLineText tone="quiet">{t(SESSION_ROW_SLOT_LABELS[slot])}</SessionRowLineText>;
    return <SessionRowLayoutBody layout={lanes} sidebar touchCompact={touchCompact} density="compact"
        identity={identity.leadingMark !== 'none' ? <SessionListIdentity
            session={PREVIEW_SESSION} display={identity.leadingMark === 'agent' ? 'agentLogo' : identity.leadingMark}
            serverId={null} connected color={theme.colors.text.secondary}
            avatarSize={identityMetrics.slotSize} agentLogoSize={identityMetrics.agentLogoSize}
            testID="session-row-layout-preview-mark"
        /> : null}
        title={<CollectionRowTitle density="compact" touchCompact={touchCompact}>{t('sessionRowLayout.previewTitle')}</CollectionRowTitle>}
        status={showWord || showMark ? <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {showWord ? <SessionRowLineText testID="session-row-layout-preview-status-word" tone="quiet">{status.word}</SessionRowLineText> : null}
            {showMark ? <WorkStatusRowMark status={status} testIDSuffix={`layout-preview-${layout.preset}`}
                animationEnabled={false} workingIndicator={PREVIEW_WORKING_INDICATOR} /> : null}
        </View> : null}
        parts={{ currentWork: text('currentWork'), progress: text('progress'), project: text('project'), machine: text('machine'),
            branch: text('branch'), engine: text('engine'), pullRequest: text('pullRequest'), changes: text('changes'),
            latestMessage: text('latestMessage'), tags: text('tags') }}
    />;
});
