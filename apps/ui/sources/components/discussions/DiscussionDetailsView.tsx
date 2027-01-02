import { buildTriageEntryRouteSegmentV1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1,
    TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { PluginDetailsActionNavigationContext, usePaneRegionPluginSurfaceOpener } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { Modal } from '@/modal';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { DiscussionPhonePageStrip } from '@/components/navigation/mobile/chrome/bars/DiscussionCockpitTabBar';
import * as React from 'react';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureTitle } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { endDiscussionPointerSentence, discussionMessageReferencesRun, projectDiscussionMessageReferences } from './discussionTimelineProjection';
import { projectDiscussionMessageLabels, EMPTY_DISCUSSION_MESSAGE_LABELS, type DiscussionMessageLabelProjection } from './discussionTimelineProjection';
import { prepareDiscussionContentForPassage, readDiscussionContentPassage } from './discussionComposerDocument';
import type { DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { Platform, ScrollView, View, type LayoutChangeEvent, type ViewToken } from 'react-native';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { useSessionViewContentBottomSpacing } from '@/components/sessions/shell/view/useSessionViewContentBottomSpacing';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierThreadMessage } from '@happier-dev/plugin-ui/components';
import {
    type DiscussionOpenedMessageV1,
    type DiscussionOpenedSummaryV1,
    type DiscussionDetailsResultV1,
} from '@happier-dev/protocol/discussions/actions';
import { isDiscussionDocEditProposalContentV1, isDiscussionTaskChangeRequestV1, readDiscussionAttachmentPayloadsV1, readDiscussionMentionedParticipantIdsV1,
    readDiscussionMessagePartsV1, type DiscussionMessagePartV1 } from '@happier-dev/protocol/discussions/content';
import { selectCurrentDocEditProposalsV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { readTaskDiscussionTitle, useDiscussionTaskSources } from './useDiscussionTaskSources';
import { readDiscussionReturnedEditions, readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { DiscussionDetailsTarget, DiscussionHomeAddress } from './discussionDetailsTarget';
import { buildDiscussionPaneScopeId, useCarryDraftPane } from './discussionPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { requestRegisteredSessionComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab, createExecutionRunDetailsTab } from '@/components/sessions/runs/launcher/executionRunLauncherModel';
import { SessionDraftConflictResolution } from '@/components/sessions/drafts/SessionDraftConflictResolution';
import { useSessionAwareness } from '@/sync/domains/session/awareness/useSessionAwareness';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { isSessionWriteKnownDenied } from '@/utils/sessions/deriveTranscriptInteraction';
import { SelectMessageButton } from '@/components/sessions/transcript/messageSelection/SelectMessageButton';
import { useCoarsePrimaryPointer, useRowActionHoverHost } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import { shouldShowTranscriptRowActions } from '@/components/sessions/transcript/transcriptRowActionVisibility';
import { RowActionRevealSlot } from '@/components/ui/lists/RowActionRevealSlot';
import { TranscriptMessageSelectionProvider } from '@/components/sessions/transcript/messageSelection/TranscriptMessageSelectionContext';
import { TranscriptSelectionToolbar, type TranscriptSelectionToolbarAction, type TranscriptSelectionToolbarMessage } from '@/components/sessions/transcript/messageSelection/TranscriptSelectionToolbar';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { PaneHeaderLineView } from '@/components/appShell/panes/PaneHeader';
import { PaneHeaderScrollScope } from '@/components/appShell/panes/paneHeaderScroll';
import { TranscriptListShell, type TranscriptListShellRef } from '@/components/sessions/transcript/viewport/shell/TranscriptListShell';
import { OlderLoadContinuationBanner } from '@/components/sessions/transcript/OlderLoadContinuationOverlay';
import { TRANSCRIPT_TOP_GUTTER_PX } from '@/components/sessions/transcript/_constants';
import { resolveTranscriptListShellEdgeSlots } from '@/components/sessions/transcript/viewport/shell/transcriptListShellEdgeSlots';
import type { TranscriptListShellFrame } from '@/components/sessions/transcript/viewport/shell/transcriptListShellCapabilities';
import { resolveConversationTranscriptListShellFrame } from '@/components/sessions/transcript/viewport/shell/transcriptListShellCapabilities';
import { Text, TextInput } from '@/components/ui/text/Text';
import { DiscussionMessageContent, DiscussionReturnedEditions } from './DiscussionMessageContent';
import { useDiscussionHistoryPagination } from './useDiscussionHistoryPagination';
import { AskedRequestForm } from '@/components/questions/askSomebody/AskedRequestForm';
import type { AskedRequest } from '@/components/questions/askSomebody/askedRequest';
import { discussionAskedReplies, readOpenedAskedRequest } from '@/sync/domains/discussions/discussionAskedRequests';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';
import type { PopoverRenderProps } from '@/components/ui/popover';
import { ReplyQuote } from '@/components/ui/text/ReplyQuote';
import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import { readPublicReviewQuote } from '@/components/artifacts/docPassageMargin';
import { ArtifactPassageQuote } from '@/components/artifacts/ArtifactPassageQuote';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { ArtifactEditProposal, type AdmittedDocRead } from '@/components/artifacts/ArtifactEditProposal';
import { docProposalSelections } from '@/components/artifacts/docProposalSelection';
import { createArtifactActionsClient, type ArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { buildDiscussionRouteHref, buildDiscussionStorageRouteHref } from './discussionRoutes';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { DiscussionSpeakerFace } from '@/components/discussions/DiscussionSpeakerFace';
import { AvatarStack } from '@/components/ui/avatar/AvatarStack';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { DetailsTabHeader, type DetailsTabHeaderMetaFact } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { artifactViewRoute } from '@/components/artifacts/artifactBrowserModel';
import { getStorage, selectSessionDisplayNameSource, useActiveServerAccountScope, useSessionDisplayNameProjections, useDiscussionRequesterApprovals, type SessionDisplayNameSource } from '@/sync/domains/state/storage';
import { ApprovalRequesterThreadCard } from '@/components/approvals/ApprovalRequesterThreadCard';
import { DiscussionGuestPassOnCard, GuestFace, GuestMark, GuestPassOnDestinations } from './DiscussionGuestPassOn';
import { DiscussionSessionAnswerCard, DiscussionWaitingApprovalCard, DiscussionWaitingApprovalNotice } from './DiscussionWaitingApprovalCard';
import { useWaitingSessionAnswer } from './useWaitingSessionAnswer';
import { DiscussionParticipantRequestLine } from '@/components/discussions/DiscussionParticipantRequestLine';
import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useLentHeaderMenuRows } from '@/components/navigation/stackHeaderActions';
import { useClosedReviewArtifactId } from './useClosedReviewArtifactId';
import { useDiscussionSettings } from './useDiscussionSettings';
import { buildDiscussionCheckInMenuAction } from './discussionCheckInMenu';
import { describeStoppedMember, describeWaitingDefault, discussionDefaultResponderChoices, discussionRecipientKey, useDiscussionRecipientSelection, type DiscussionAnswerChoice } from './useDiscussionRecipientSelection';
import { DiscussionPatternCapturePanel, readPatternCaptureMessageText, type DiscussionPatternCaptureMessage } from './DiscussionPatternCapturePanel';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { resolveAccountActorAvatar } from '@/sync/domains/account/accountActorPresentation';
import { readComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SaveMemoryDecisionSheet } from '@/components/memory/SaveMemoryDecisionSheet';
import { seedMemoryDecisionFromMessage } from '@/components/memory/memoryDecisionSeed';
import { DiscussionMessageMenu, type DiscussionMessageMenuItemId } from './DiscussionMessageMenu';
import { MessageReactionPills, useMessageReactionToggle, useMessageReactorSelection, useResolvedReactionAssetUris, type MessageReactionChange } from '@/components/sessions/transcript/reactions/MessageReactions';
import { MessageQuickReactionPopover, MessageReactionPickerPopover, MessageReactorListPopover, type MessageReactorPresentation } from '@/components/sessions/transcript/reactions/MessageReactionPopovers';
import { resolveMessageReactorPresentation } from '@/components/sessions/transcript/reactions/messageReactorPresentation';
import { DISCUSSION_QUICK_REACTIONS } from '@/components/expressions/quickReactions';
import { DiscussionCheckInBanner } from './DiscussionCheckInBanner';
import { DiscussionEarlierAnswer, readDiscussionEarlierAnswer } from './DiscussionEarlierAnswer';
import { DiscussionReplySendToSession } from './DiscussionReplySendToSession';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { stripMarkdown } from '@/utils/sessions/messageUtils';
import { useSessionExecutionRunLaunchability } from '@/hooks/session/useSessionExecutionRunLaunchability';
import { useSessionAgentActivityRoster } from '@/hooks/session/useSessionAgentActivity';
import { useSessionRunListUnanswered } from '@/hooks/session/useSessionRunningExecutionRuns';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { randomUUID } from '@/platform/randomUUID';
import { createDiscussionClient, type DiscussionClientOutcome, type DiscussionExecutableParticipantInviteOutcome } from '@/sync/api/discussions/discussionActions';
import { prepareDiscussionParticipantMentions } from './prepareDiscussionParticipantMentions';
import type { DiscussionComposerPresentation, DiscussionComposerValue } from './DiscussionComposer';
import type { DiscussionComposerCrewGroup } from './DiscussionComposerCrew';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import {
    useServerCredentialAccountScopeBindings,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { resolveWorkspaceDestinationEntityItem } from '@/components/appShell/workspace/workspaceEntitySource';
import { type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useIsSessionSurfaceVisible } from '@/sync/domains/session/sessionSurfaceVisibility';
import { createDiscussionVisibleReadController } from '@/sync/domains/discussions/discussionVisibleReadController';
import { useDiscussionHumanPresence } from '@/sync/domains/session/humanPresence/useSessionHumanPresence';
import { registerDiscussionHumanPresence } from '@/sync/domains/session/humanPresence/sessionHumanPresenceRuntime';
import { useMachineListForServer, useSetting } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isForeignMachineRestricted } from '@/sync/domains/machines/canManageMachine';
import { appendSessionDraftText } from '@/components/sessions/composer/sessionDraftAppendAction';
import { selectDiscussionHistory, type DiscussionRepository, type DiscussionRepositoryMutation } from '@/sync/ops/discussions/discussionRepository';
import { captureDiscussionGuestPassOn, describeDiscussionGuestReply, prepareDiscussionGuestPassOn, useDiscussionGuestComposer, type DiscussionGuestPassOnDraft } from './discussionGuestReply';
import { useDiscussionPost } from './useDiscussionPost';
import { useDiscussionComposerSnapshot } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { DiscussionHeldDraft } from './DiscussionHeldDraft';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { describeDiscussionAudience, useDiscussionReviewedAudience, type DiscussionReviewedAudience } from './discussionAudience';
import { DiscussionAudienceLine } from './DiscussionAudienceLine';
import { resolveAccountActorPresentation, resolveAccountActorWrittenName } from '@/sync/domains/account/accountActorPresentation';
import { formatSessionPresenceViewerNames } from '@/components/sessions/collaboration/sessionPresenceNames';
import { STALE_PRESENCE_OPACITY } from '@/components/sessions/collaboration/SessionViewerFacepile';
import { useOptionalTranscriptSelectionRow } from '@/components/sessions/transcript/messageSelection/TranscriptMessageSelectionContext';
import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { pageTitleTypography } from '@/components/ui/layout/pageTitleTypography';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Typography } from '@/constants/Typography';
import type { SessionHumanPresenceViewer } from '@/sync/domains/session/humanPresence/sessionHumanPresenceStore';
import { useDeviceType } from '@/utils/platform/responsive';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useDiscussionSessionLabelProjection, useDiscussionSessionAgentIdProjection } from './discussionSessionLabel';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { formatShortRelativeTimeAt, readShortRelativeTimeRefreshAtMs } from '@/utils/time/formatShortRelativeTime';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { DiscussionAgentActivityReference } from '@/components/discussions/DiscussionAgentActivityReference';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { DiscussionWorkflowRoundRow, DiscussionWorkflowRunEndRow, DiscussionWorkflowRunRow } from '@/components/discussions/DiscussionWorkflowRunRow';
import { useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import { useDiscussionWork } from './useDiscussionWork';
import { DiscussionCrewInvitationLine } from './DiscussionCrewInvitationLine';
import { projectDiscussionCrewInvitations } from './projectDiscussionCrewInvitations';
import { useDiscussionCrewGroups } from './useDiscussionCrewGroups';
import { DiscussionWorkGroups } from './DiscussionWorkGroups';
import { DiscussionMadeTaskLine, DiscussionTaskResult } from './DiscussionTaskResult';
import { useDiscussionRunChips } from '@/components/discussions/useDiscussionRunChips';
import { answeredWithoutLaterDiscussionMessages, buildDiscussionTimelineItems, placeDiscussionCrewInvitations, placeDiscussionMadeTasks, projectDiscussionWorkflowRounds, resolveReadableVisibleDiscussionSeqs, resolveDiscussionMessageAuthorLabel, resolveDiscussionMessageSpeakerLabel, readDiscussionExternalSource, readDiscussionForwardedGuest, readDiscussionPublicGuest, readDiscussionQuotedAnswer, resolveDiscussionOutwardReply, resolveDiscussionReplyAttributionLine, resolveDiscussionReplyOutcome, resolveDiscussionReplyPresentation, resolveDiscussionWorkflowAttribution, readDiscussionWorkflowResultDetail, startsDiscussionMessageGroup, type DiscussionTimelineItem, type DiscussionTimelineWithItemActivity, placeDiscussionRequesterApprovals, placeItemDiscussionActivity } from '@/components/discussions/discussionTimelineProjection';
import { DiscussionWorkflowInvocationRetry, DiscussionWorkflowResult } from '@/components/discussions/DiscussionWorkflowResult';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useDiscussionParticipantProfiles } from './useDiscussionParticipantProfiles';
import { joinList } from '@/utils/text/joinList';
import { formatAccountDisplayName, resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useDiscussionParticipantManagement } from './useDiscussionParticipantManagement';
import { presentLockedArtifact } from '@/components/artifacts/presentLockedArtifact';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { DiscussionDraftRecipientV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { discussionParticipantSessionId, labelDiscussionModelParticipant, resolveDiscussionParticipantPresentation, resolveDiscussionParticipantPresentations } from './discussionParticipantPresentation';
import { isSelectableDiscussionMessage, prepareDiscussionSelectionHandoff, projectWorkflowRunPublishedAnswerIds } from '@/components/discussions/prepareDiscussionSelectionHandoff';
import { sendDiscussionSelectionToSession } from '@/components/discussions/sendDiscussionSelectionToSession';
import { DiscussionComposer } from '@/components/discussions/DiscussionComposer';
import { FindComposerSlotHost, FindComposerSlotProvider } from '@/components/ui/find/FindComposerSlot';
import { DiscussionProposalDocRead, LOADING_PROPOSAL_DOC, type ReportProposalDocRead } from '@/components/discussions/DiscussionProposalDocRead';
import { discussionFailureLabel, itemDiscussionSendRecoveryLabel, isPlainItemDiscussion, missingParticipantsLabel } from '@/components/discussions/discussionFailureLabel';
import { DiscussionMessageAttachments, type DiscussionAttachmentReader } from '@/components/discussions/DiscussionMessageAttachments';
import { DiscussionDeliveryNotice } from './DiscussionDeliveryNotice';
import { AgentContentView } from '@/components/sessions/transcript/AgentContentView';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { useOnScreen } from '@/components/ui/presentation/useOnScreen';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { ComposerKeyboardScrollInset } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardScrollInset';
import { DiscussionPhoneDetailsPresentedContext, useDiscussionRightSidebarHosted, usePublishDiscussionRightSidebarPanels, type DiscussionRightSidebarPanels } from './discussionRightSidebarPanels';
import { DiscussionDetailsPanel, type DiscussionDefaultResponderSetting } from './DiscussionDetailsPanel';
import type { DiscussionStorageSource } from '@/components/storage/discussion/DiscussionStorage';
import type { DiscussionStorageMessage } from '@/components/storage/discussion/discussionStorageMessages';
import { requestLocalDraftComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createDiscussionPassageBadge, createDiscussionReplyBadge } from './discussionComposerContextItems';
import { discussionDraftFocusKey, offerGuestPassOn, useDiscussionDraft, useDiscussionDraftComposerValue, useDiscussionDraftHasText, useDiscussionGuestPassOnDraft } from './useDiscussionDraft';
import { useDiscussionRepository as useRepository, useNewDiscussionCreate } from './useNewDiscussionCreate';
import { formatDiscussionPresenceLine } from '@/components/discussions/discussionPresenceLine';
import { answerPolicyLabel } from './discussionAnswerPolicyLabels';
import { collectDiscussionRosterPeopleAccountIds, DiscussionAgentsPanel, DiscussionParticipantsPanel, DiscussionParticipantsPopover, DiscussionRosterFaces, formatDiscussionRosterLine, ParticipantAgentMark, summarizeDiscussionRoster, type DiscussionShareRef } from '@/components/discussions/DiscussionParticipantsPopover';
import { readDiscussionAnchorArtifactIdV1 } from '@happier-dev/protocol/discussions/artifactCommentRecipientsV1';
import { discussionAllowsDefaultResponderV1 } from '@happier-dev/protocol/discussions/settings';
import { discussionParticipantCanAnswerV1, DiscussionRoomReplyPolicyV1Schema } from '@happier-dev/protocol/discussions/participants';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { DiscussionInviteButton, DiscussionParticipantOperationLine, type DiscussionInviteHandle } from '@/components/discussions/DiscussionInviteSheet';
import { carryDraftDiscussionAgents, readCrewDraftLaunch, useDraftDiscussionAgents, useInviteDraftDiscussionAgents } from './draftDiscussionAgents';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { useDiscussionListRows } from '@/sync/ops/discussions/useDiscussionListRows';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';


/** The thread's face column (the shared thread message's 28-point face slot). */
const SPEAKER_FACE_PX = 28;
/** On an item's page a comment stands on the page's own edge, in the page's text size. */
const ITEM_SPEAKER_FACE_PX = 24;
const NO_REACTIONS: NonNullable<DiscussionOpenedMessageV1['reactions']> = [];
const NO_REACTIONS_PILLS: ReturnType<typeof useMessageReactionToggle>['pills'] = [];
/** `HappierThreadMessage`'s selection edge (its left border), which offsets the face column. */
const THREAD_ROW_SELECTION_EDGE_PX = 2;
/** The floating selection bar's distance to the thread's edges, kept once more above it as end room. */
const SELECTION_BAR_GAP = 12;
const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0, minWidth: 0 },
    input: { minHeight: 46, borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: 14, paddingHorizontal: 14, paddingVertical: theme.space.s10, backgroundColor: theme.colors.surface.inset, color: theme.colors.text.primary, fontSize: 16, fontWeight: '600' },
    presenceRow: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: theme.space.s8, minWidth: 0 },
    loadingRows: { width: '100%', alignSelf: 'center', paddingHorizontal: theme.space.s16 },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    messages: { flex: 1, minHeight: 0 },
    pageThread: { minWidth: 0 },
    // The list's edge slot lays its content in a row; the thread's lines stand in a full-width column on its centre.
    threadEdge: { width: '100%' },
    // The thread's first item stands the transcript's top gutter clear of the header band, as a Session's does.
    threadFirst: { paddingTop: TRANSCRIPT_TOP_GUTTER_PX },
    // A thread that could not be read has no list to host its state: it sits in the middle of the column, header and composer kept.
    readFailure: { flex: 1, justifyContent: 'center' },
    // A speaker mark stands on its own in the avatar's square (identity marks take no tile).
    // Who speaks is one line: a long Session title gives way, the Agent's name and the time stay whole.
    attributionLine: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8, width: '100%', minWidth: 0 },
    messageAuthor: {  color: theme.colors.text.primary, flexShrink: 1, ...Typography.variant('label', 'semiBold') },
    attributionFact: { flexShrink: 0 },
    // A body reads at the Session transcript's step (one reading size across conversations).
    messageText: { ...Typography.default(), color: theme.colors.text.primary },
    // The row's face column is wider than the face here, so the gap gives the difference back to the words.
    itemComment: { marginLeft: -THREAD_ROW_SELECTION_EDGE_PX, paddingHorizontal: 0, paddingTop: theme.space.s8,
        paddingBottom: theme.space.s8, gap: ITEM_SPEAKER_FACE_PX + theme.space.s10 - SPEAKER_FACE_PX },
    // A step of the item reads as the page's other steps: their mark, their text edge.
    itemStep: { marginLeft: -THREAD_ROW_SELECTION_EDGE_PX, paddingHorizontal: 0, paddingTop: theme.space.s4, paddingBottom: theme.space.s4, gap: 0 },
    itemFace: { alignSelf: 'flex-start' },
    itemStepMark: { width: 18, alignItems: 'center' },
    itemText: { fontSize: 13, lineHeight: 18 },
    reference: { width: '100%', alignSelf: 'center', paddingRight: theme.space.s16, paddingTop: theme.space.s6 },
    referenceBeforeSpeaker: { paddingBottom: theme.space.s12 },
    selectionToolbar: { position: 'absolute', left: SELECTION_BAR_GAP, right: SELECTION_BAR_GAP, bottom: SELECTION_BAR_GAP },
    meta: {  color: theme.colors.text.secondary, ...Typography.variant('meta') },
    timestamp: {  color: theme.colors.text.tertiary, ...Typography.variant('meta'), fontVariant: ['tabular-nums'] },
    selectAffordance: { alignSelf: 'center' },
    // The phone ⋯, or a Task result's actions, close the speaker line, on its baseline row, without widening it.
    attributionMenu: { marginLeft: 'auto', marginVertical: -6 },
    continuationMenu: { position: 'absolute', top: -4, right: 0, opacity: 0 },
    rowActions: { flexDirection: 'row', alignItems: 'center' },
    savedDecision: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    stateLine: { width: '100%', alignSelf: 'center', paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8 },
    // A line about the conversation (needs your approval, a participant's request, who left) starts at the
    // messages' text, past the face column and the row's selection edge, as the lab's request card does (T2-A).
    // A phone gives a line about the thread its whole width, from the faces on.
    threadFaceLine: { paddingLeft: theme.space.s16 + THREAD_ROW_SELECTION_EDGE_PX },
    threadTextLine: { paddingLeft: theme.space.s16 + THREAD_ROW_SELECTION_EDGE_PX + SPEAKER_FACE_PX + theme.space.s10 },
    deliveryStatus: { color: theme.colors.text.secondary, fontSize: 12 },
    error: { color: theme.colors.text.destructive },
    retry: { alignSelf: 'flex-start', justifyContent: 'center' },
    audienceReview: { gap: theme.space.s8, paddingTop: theme.space.s4 },
    audienceReviewActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    retryText: { color: theme.colors.accent.blue, fontWeight: '600' },
    fieldHint: { color: theme.colors.text.destructive },
    composerNote: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s20 },
    outcomeFailed: { color: theme.colors.text.destructive },
    quotedAnswer: { borderLeftWidth: 2, borderLeftColor: theme.colors.border.default, paddingHorizontal: theme.space.s8, gap: theme.space.s2, minWidth: 0 },
    askedRequest: { gap: theme.space.s8, minWidth: 0 },
    outcomeLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: theme.space.s8 },
    outcomeText: { flexShrink: 1 },
    /** The mark stands on the middle of its line's first row. */
    stepMark: { height: 20, justifyContent: 'center' },
    stepText: { color: theme.colors.text.secondary },
    // The new page's name field is the header's title, at the title's own step, with no field chrome.
    titleInput: { flex: 1, minWidth: 0, padding: 0, color: theme.colors.text.primary, ...Typography.variant('heading', 'semiBold') },
    // A phone header takes the large title step; the name field follows it.
    titleInputLarge: { ...pageTitleTypography() },
    newNotice: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s8, ...Typography.variant('meta') },
    newBody: { flex: 1, minHeight: 0, justifyContent: 'center' },
    // The first message sits where the thread will show it: at the foot, above the composer.
    newBodySent: { justifyContent: 'flex-end' },
}));
const VIEWABILITY = Object.freeze({ itemVisiblePercentThreshold: 1 });
const NO_MENU_ITEMS: readonly never[] = Object.freeze([]);
const NO_MESSAGE_IDS: readonly string[] = Object.freeze([]);
const NO_DOCUMENT: DiscussionComposerValue = { text: '', mentions: [] };
const NO_CONTEXT_ITEMS: readonly ReturnType<typeof createDiscussionPassageBadge>[] = Object.freeze([]);
const DiscussionReactorResolverContext = React.createContext<((accountId: string) => MessageReactorPresentation) | null>(null);
const NO_VIEWERS: readonly SessionHumanPresenceViewer[] = Object.freeze([]);
const PRESENCE_FACE_LIMIT = 3;
/** Retained last-known presence is quieter than live presence (the facepile's own de-emphasis). */
const STALE_PRESENCE_FACE_OPACITY = STALE_PRESENCE_OPACITY;
/** Tasks opens its own draft; a Discussion only hands over what was said. */
const makeDiscussionTaskAction = { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'tasks/open-create-v1' } as const;
/** Pending rows render locally but have no committed message reference or selection authority. */
type ItemActivity = import('@happier-dev/plugin-ui/components').AnchoredDiscussionThreadProps['itemActivity'];
type DisplayTimelineItem = DiscussionTimelineWithItemActivity<DiscussionDisplayMessage, NonNullable<ItemActivity>['rows'][number]>;

type DiscussionDisplayMessage = Omit<DiscussionOpenedMessageV1, 'messageRef'> & Readonly<{ messageRef?: DiscussionOpenedMessageV1['messageRef'] }>;

function isSameDocPassage(left: DocPassageRefV1, right: DocPassageRefV1): boolean {
    return left.ref.artifactId === right.ref.artifactId
        && left.revision.headerVersion === right.revision.headerVersion
        && left.revision.bodyVersion === right.revision.bodyVersion
        && left.range.start === right.range.start && left.range.end === right.range.end;
}

const NO_STOPPED_MEMBERS: ReadonlyMap<string, string> = new Map();

function isCommittedDisplayMessage(message: DiscussionDisplayMessage): message is DiscussionOpenedMessageV1 {
    return message.messageRef !== undefined;
}

function discussionLifecycleFailureLabel(
    outcome: Exclude<DiscussionClientOutcome<DiscussionDetailsResultV1> | DiscussionExecutableParticipantInviteOutcome, { kind: 'succeeded' }>,
    operation: 'rename' | 'archive' | 'restore' | 'invite',
): string {
    if (outcome.kind === 'approval_request_created') return t('approvals.status.open');
    if (outcome.kind === 'checking') return t(operation === 'invite'
        ? 'session.collaboration.discussion.manage.checking' : 'session.collaboration.discussion.deliveryUnknown');
    return resolveActionExecutionErrorMessage(outcome, discussionFailureLabel(outcome.errorCode), { safeToRetry: true });
}

function mutationStatusLabel(mutation: DiscussionRepositoryMutation, options?: { plainItemReply?: boolean; discussionInSession?: boolean; taskCommentServerId?: string }): string | null {
    if (mutation.status === 'observed_success') return null;
    if (mutation.status === 'outcome_unknown' || mutation.status === 'failed')
        return itemDiscussionSendRecoveryLabel(mutation, options) ?? resolveActionExecutionErrorMessage(mutation, discussionFailureLabel(mutation.errorCode), {
            discussionInSession: options?.discussionInSession,
            safeToRetry: true,
            outcomeUnknownMessage: discussionFailureLabel('outcome_unknown'),
        });
    if (mutation.status === 'approval_pending') return t('approvals.status.open');
    if (mutation.status === 'sending') return t('session.planOutput.sending');
    return t('session.collaboration.discussion.checking');
}

/**
 * Sending and checking are on their way, not outcomes: they take the time's place beside the name, so the
 * message already stands in its final form and nothing moves when it is confirmed. Outcomes that need the
 * person (refused, unknown, waiting for approval) keep their own line with its recovery.
 */
function isTransientMutationStatus(mutation: Pick<DiscussionRepositoryMutation, 'status'>): boolean {
    return mutation.status !== 'observed_success' && mutation.status !== 'outcome_unknown'
        && mutation.status !== 'failed' && mutation.status !== 'approval_pending';
}

/**
 * A message the person just sent rises into its place once; reduced motion shows it at once. A style
 * animation, not a layout one: the thread's virtualized list measures the row at its real size from the start.
 */
function SentMessageRise(props: Readonly<{ rises: boolean; children: React.ReactNode }>) {
    const reducedMotion = useReducedMotionPreference();
    // Decided at mount: a confirmed row keeps its mount (same key), so it never rises twice.
    const [rises] = React.useState(() => props.rises && !reducedMotion);
    const progress = useSharedValue(rises ? 0 : 1);
    React.useEffect(() => {
        if (!rises) return;
        progress.value = withTiming(1, { duration: motionTokens.sentMessage.riseMs, easing: reanimatedMotionTokens.easing.standard });
    }, [progress, rises]);
    const risePx = motionTokens.sentMessage.risePx;
    const style = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ translateY: (1 - progress.value) * risePx }],
    }));
    return rises ? <Animated.View style={style}>{props.children}</Animated.View> : <>{props.children}</>;
}

function textOf(
    message: Pick<DiscussionOpenedMessageV1, 'content' | 'producerV1'>,
    resolveAccountLabel: (accountId: string) => string | null = () => null,
    resolveSessionLabel: (sessionId: string) => string | null = () => null,
): string {
    if (!message.content) return t('session.collaboration.discussion.contentUnavailable');
    // A Task's result is quoted and picked by what it says; its card already names the Task.
    const content = 'parts' in message.content && readDiscussionReturnedTask(message)
        ? readDiscussionReturnedTaskWords(message.content) : message.content;
    return projectDiscussionMessageReferences(content, { account: resolveAccountLabel, session: resolveSessionLabel }).readableText;
}


export function DiscussionDetailsView(props: Readonly<{
    target: DiscussionDetailsTarget;
    /** True only while this Details surface is the one actually on screen (active tab, focused route). */
    active: boolean;
    /**
     * The host is itself the visible surface (the standalone mobile Discussion route),
     * so `active` alone states visibility. A Session-hosted Details pane leaves this
     * unset: it is visible only while its Session surface is.
     */
    standaloneSurface?: boolean;
    /** Visibility belongs to the actual hosting Session pane, never the optional anchor. */
    hostSessionAddress?: SessionAddress;
    /** Leaves this conversation surface (the phone route goes back); Details closes its own tab. */
    onClose?: () => void;
    onCreated?: (discussion: DiscussionOpenedSummaryV1, passageRoot?: DiscussionMessageRefV1) => void;
    onOpened?: (discussion: DiscussionOpenedSummaryV1) => void;
    /** One of the person's own posts was committed and observed here (an embedding host resets its mode). */
    onMessagePosted?: () => void;
    /** An embedding host's seat for the composer (an item's Activity draws it as a flat document card). */
    composerPresentation?: DiscussionComposerPresentation;
    /** This thread belongs to the scrolling item page. */
    itemThread?: boolean;
    itemActivity?: ItemActivity;
    /** Already-fetched summary (e.g. from `list({ anchorTask })`) so opening skips a redundant `client.get`. */
    initialSummary?: DiscussionOpenedSummaryV1;
}>): React.ReactElement | null {
    const requestedServerIds = React.useMemo(() => [props.target.address.serverId], [props.target.address.serverId]);
    const bindings = useServerCredentialAccountScopeBindings(requestedServerIds);
    const binding = React.useMemo(() => [...bindings.values()][0] ?? null, [bindings]);
    // The binding resolves local profile aliases to the authenticated Home. Pass that same
    // identity to every repository/navigation consumer; the repository stays exact-scope only.
    const target = React.useMemo(() => binding
        ? { ...props.target, address: { serverId: binding.scope.serverId } }
        : props.target, [binding?.scope.serverId, props.target]);
    const creationOrigin = React.useRef<Readonly<{ target: Extract<DiscussionDetailsTarget, { kind: 'new' }>; discussionId: string | null }> | null>(null);
    if (target.kind === 'new') {
        if (creationOrigin.current?.target.address.serverId !== target.address.serverId || creationOrigin.current.target.draftId !== target.draftId) {
            creationOrigin.current = { target, discussionId: null };
        }
    } else if (creationOrigin.current?.discussionId !== target.discussionId) creationOrigin.current = null;
    const availability = useSessionCollaborationAvailabilityState(props.target.address.serverId);
    const enabled = useFeatureEnabled('sessions.conversations', { scopeKind: 'spawn', serverId: props.target.address.serverId });
    const phoneChrome = useDiscussionPhoneChrome(props.standaloneSurface === true);
    if (availability === 'loading') {
        return <>{props.itemActivity?.fallback}<DiscussionPhoneChrome enabled={phoneChrome} onBack={props.onClose}><SurfaceStateCard
            testID="session-discussion-details-loading"
            kind="loading"
            title={t('common.loading')}
        /></DiscussionPhoneChrome></>;
    }
    if (!enabled || availability !== 'available' || !binding) {
        if (props.composerPresentation?.externalComment) return <>{props.itemActivity?.fallback}{props.composerPresentation.externalComment.fallback}</>;
        return <>{props.itemActivity?.fallback}<DiscussionPhoneChrome enabled={phoneChrome} onBack={props.onClose}><SurfaceStateCard
            testID="session-discussion-details-empty-state"
            kind="unavailable"
            title={t('sessionConversation.discussion.unavailableTitle')}
            reason={t('session.collaboration.discussion.unavailable')}
        /></DiscussionPhoneChrome></>;
    }
    const origin = creationOrigin.current;
    const identity = JSON.stringify([binding.scope.serverId, binding.scope.accountId,
        origin ? ['draft', origin.target.draftId ?? null] : ['discussion', target.kind === 'discussion' ? target.discussionId : null]]);
    return origin
        ? <CreatingDiscussion key={identity} {...props} target={target} draftTarget={origin.target}
            scope={binding.scope} accountLifetime={binding} standaloneSurface={props.standaloneSurface === true}
            onCreated={(discussion, passageRoot) => {
                creationOrigin.current = { target: origin.target, discussionId: discussion.id };
                props.onCreated?.(discussion, passageRoot);
            }} />
        : target.kind === 'discussion' ? <Discussion key={identity} {...props} target={target} scope={binding.scope}
            accountLifetime={binding} standaloneSurface={props.standaloneSurface === true} /> : null;
}

/**
 * The composer binds its own draft text, so a keystroke renders the composer and never the Discussion page
 * around it (the page reads the same draft with `composer: false`).
 */
function DiscussionDraftComposer(props: Omit<React.ComponentProps<typeof DiscussionComposer>, 'value'>) {
    const value = useDiscussionDraftComposerValue({ scope: props.scope, address: props.draftAddress, accountLifetime: props.accountLifetime });
    return <DiscussionComposer {...props} value={value} />;
}

type DiscussionSurfacePresentation = Readonly<{
    header: React.ReactNode;
    content: React.ReactNode;
    banners: React.ReactNode;
    composer: React.ComponentProps<typeof DiscussionDraftComposer> | null;
    /** A draft's rail panels (F11): the rail stands beside the draft, so the first send does not move the layout. */
    panels?: DiscussionRightSidebarPanels;
}>;

/** One frame and editor seat for the draft and its confirmed thread. */
function DiscussionSurfaceFrame(props: DiscussionSurfacePresentation & Readonly<{
    dataKey: string;
    eligibleMessageIds: readonly string[];
    beforeSurface?: React.ReactNode;
    drafting?: boolean;
    itemThread?: boolean;
}>) {
    // The composer takes a Session composer's seat (its bottom gap at this width), so a Discussion and a Session
    // put their editor in one place and Docked New's folded pill clears both (QA-RERUN-1113 F6).
    const windowWidth = useWindowWidth();
    const [width, setWidth] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.trunc(event.nativeEvent.layout.width);
        if (next > 0) setWidth((current) => (current === next ? current : next));
    }, []);
    const composerBottomGap = useSessionViewContentBottomSpacing(width ?? windowWidth);
    // An item's comment to its source replaces the internal thread; an answer to a link's guest is written under it.
    const externalComment = props.composer?.audienceChoice?.mode === 'external';
    const composer = <>
        {externalComment ? null : props.banners}
        {props.composer ? <FindComposerSlotHost composer={<DiscussionDraftComposer key="editor" {...props.composer} />} /> : null}
    </>;
    // The composer sits in the screen's composer slot, as a Session's does: a phone's collapsed selection bar (and an
    // open Find) folds it away there without unmounting it (owner 12-02).
    return <TranscriptMessageSelectionProvider sessionId={props.dataKey} eligibleMessageIdsInOrder={props.eligibleMessageIds} unavailableSelection="retain">
        <FindComposerSlotProvider>
        {props.beforeSurface}
        <FloatingChromeClearedFrame style={props.itemThread ? styles.pageThread : styles.root} enabled={!props.itemThread && Platform.OS === 'web' && !isMobileLayoutWidth(windowWidth)} testID={props.drafting ? 'session-discussion-new-details' : 'session-discussion-details'} onLayout={onLayout}>
            <PaneHeaderScrollScope>
                {externalComment ? null : props.header}
                {props.itemThread ? <>{externalComment ? null : props.content}{composer}</>
                    : <AgentContentView bottomInsetPx={externalComment ? 0 : composerBottomGap}
                        content={externalComment ? null : props.content} input={composer} />}
            </PaneHeaderScrollScope>
        </FloatingChromeClearedFrame>
        </FindComposerSlotProvider>
    </TranscriptMessageSelectionProvider>;
}

function DiscussionPageMessage({ id, onVisible, children }: Readonly<{
    id: string;
    onVisible: (id: string, visible: boolean) => void;
    children: React.ReactNode;
}>) {
    const row = React.useRef<View>(null);
    const scroller = useOptionalPluginUiScrollActivityTracker();
    const seen = useOnScreen(row);
    React.useEffect(() => {
        if (!scroller || !seen) return;
        onVisible(id, true);
        return () => onVisible(id, false);
    }, [id, onVisible, scroller, seen]);
    return <View ref={row} collapsable={false}>{children}</View>;
}

/** Creation stays mounted through its local draft cleanup; confirmation activates the same thread surface. */
function CreatingDiscussion(props: Omit<DiscussionSurfaceProps, 'draftPresentation'> & Readonly<{
    accountLifetime: ServerCredentialAccountScopeBinding;
    draftTarget: Extract<DiscussionDetailsTarget, { kind: 'new' }>;
    onCreated?: (discussion: DiscussionOpenedSummaryV1, passageRoot?: DiscussionMessageRefV1) => void;
}>) {
    const [created, setCreated] = React.useState<DiscussionOpenedSummaryV1 | null>(null);
    const carryDraftPane = useCarryDraftPane(props.draftTarget.draftId);
    const create = useNewDiscussionCreate({ scope: props.scope, address: props.draftTarget.address,
        accountLifetime: props.accountLifetime, draftId: props.draftTarget.draftId, anchor: props.draftTarget.anchor,
        onCreated: (discussion, passageRoot) => {
            carryDraftPane(discussion.id);
            carryDraftDiscussionAgents(props.scope, props.draftTarget.draftId, discussion.id);
            setCreated(discussion);
            props.onCreated?.(discussion, passageRoot);
        } });
    const draftPresentation = useNewDiscussionPresentation({ target: props.draftTarget, scope: props.scope,
        accountLifetime: props.accountLifetime, create, standaloneSurface: props.standaloneSurface, onClose: props.onClose });
    const target: DiscussionDetailsTarget = props.target.kind === 'discussion' ? props.target
        : created ? { kind: 'discussion', address: props.draftTarget.address, discussionId: created.id } : props.draftTarget;
    const [repository, discussionClient] = useRepository(props.scope, target.address, props.accountLifetime,
        target.kind === 'discussion' ? target.discussionId : undefined, props.active);
    return <DiscussionDetailsContentView {...props} target={target} repository={repository}
        discussionClient={discussionClient} draftPresentation={target.kind === 'new' ? draftPresentation : undefined} />;
}

function useNewDiscussionPresentation(props: Readonly<{ target: Extract<DiscussionDetailsTarget, { kind: 'new' }>; scope: ServerAccountScope; accountLifetime: ServerCredentialAccountScopeBinding; create: ReturnType<typeof useNewDiscussionCreate>; standaloneSurface: boolean; onClose?: () => void }>): DiscussionSurfacePresentation {
    const transcriptTextStyle = useTranscriptMarkdownTextStyle();
    const { theme } = useUnistyles();
    const contentWidth = useLayoutMaxWidthStyle();
    // The first message is the viewer's own: the same byline owner the thread uses once it is confirmed.
    const viewerProfile = useShareViewerProfile(props.scope);
    const viewerByline = resolveAccountActorPresentation({ v: 1, serverId: props.scope.serverId, accountId: props.scope.accountId, profile: viewerProfile }, props.scope);
    // The one create path for a new Discussion, shared with a Doc's inline comment.
    const { draftAddress, draft, mutation, accessRevoked, sourceRefused, createDisabled, composerDisabled, createUnavailableLabel,
        titleRequired, setTitleRequired, dismissRefusal, submit, retry } = props.create;
    const phone = useSurfaceStateSize() === 'phone';
    const invited = draft.participants;
    const agents = useDraftDiscussionAgents(props.scope, props.target.draftId);
    const newAgents = React.useMemo(() => agents.agents.map(({ selection }) => selection), [agents.agents]);
    const ownAgentLabels = useExecutableParticipantLabels(newAgents, props.scope.serverId);
    const newAgentLabels = [...ownAgentLabels, ...agents.queuedAgents.flatMap(agent => readCrewDraftLaunch(agent)?.display.name ?? [])];
    const roomBot = invited.find(participant => participant.kind === 'session' && participant.answerPolicy !== undefined);
    const roomPolicy = roomBot?.kind === 'session' ? roomBot.answerPolicy : undefined;
    const invitedFaces = React.useMemo(() => ({
        accountIds: [props.scope.accountId, ...invited.flatMap((participant) => participant.kind === 'account' ? [participant.accountId] : [])],
        agents: [...invited.flatMap((participant) => participant.kind === 'session' ? ['session' as const] : []), ...agents.queuedAgents.map(() => 'model' as const)],
    }), [agents.queuedAgents, invited, props.scope.accountId]);
    const invitedSessionAddresses = React.useMemo(() => invited.flatMap((participant) => participant.kind === 'session'
        ? [{ serverId: props.scope.serverId, sessionId: participant.sessionId }] : []), [invited, props.scope.serverId]);
    const invitedSessionTitles = useSessionDisplayNameProjections(invitedSessionAddresses, useDiscussionSessionLabelProjection());
    const invitedProfiles = useDiscussionParticipantProfiles({ scope: props.scope, accountLifetime: props.accountLifetime,
        roster: null, accountIds: invitedFaces.accountIds, enabled: invited.length > 0 });
    // Names, not counts, say who the empty page is waiting for (lab T2-ST "Ana and Checkout UI retry states are invited").
    const invitedAgentNames = [...invitedSessionTitles, ...newAgentLabels].map((title) => title ?? t('session.collaboration.discussion.participants.session'));
    const invitedPeopleNames = invitedFaces.accountIds.slice(1).map((accountId) => resolveAccountDisplayName({
        profile: invitedProfiles.accounts.get(accountId)?.profile, accountId, viewerAccountId: props.scope.accountId }).name);
    const invitedNames = [...invitedPeopleNames, ...invitedAgentNames];
    const rosterLine = formatDiscussionRosterLine({ peopleCount: invitedFaces.accountIds.length, agentCount: invitedFaces.agents.length, inherited: false, viewerIsOwner: true });
    const composerInvited = React.useMemo(() => ({ participants: invited, accounts: invitedProfiles.accounts }), [invited, invitedProfiles.accounts]);
    // The passage being commented on is the composer's context badge, as a Session's carried context is.
    const newRouter = useRouter();
    const { passage: draftPassage, setPassage: setDraftPassage } = draft;
    const contextItems = React.useMemo(() => draftPassage || sourceRefused ? [createDiscussionPassageBadge({
        passage: sourceRefused ? null : draftPassage,
        onOpen: draftPassage ? () => newRouter.push(artifactViewRoute(draftPassage.ref.artifactId, { serverId: draftPassage.ref.serverId }) as Href) : undefined,
        onRemove: () => setDraftPassage(null),
    })] : NO_CONTEXT_ITEMS, [draftPassage, newRouter, setDraftPassage, sourceRefused]);
    const createFailure = mutation && !isTransientMutationStatus(mutation)
        ? mutationStatusLabel(mutation, {
            discussionInSession: props.target.anchor?.kind === 'session',
            ...(props.target.anchor?.kind === 'task' ? { taskCommentServerId: props.scope.serverId } : {}),
        }) : null;
    const createRetryable = mutation?.status === 'outcome_unknown'
        || (mutation?.status === 'failed' && mutation.recovery !== 'dismiss');
    if (accessRevoked) return { header: null, content: <SurfaceStateCard
        testID="session-discussion-details-empty-state" kind="denied"
        title={t('sessionConversation.discussion.revokedTitle')} reason={t('sessionConversation.discussion.revokedReason')} />,
        banners: null, composer: null };
    // Lab T2-ST "New Discussion": the name is the header's own title, who is here and who reads it sit on its
    // line, the page says how addressing works, and the composer starts the conversation.
    return { header: (
        <DetailsTabHeader
            navigation={phone && props.standaloneSurface && props.onClose ? { onBack: props.onClose, includeTopInset: true, backTestID: "session-discussion-back" } : undefined}
            testID="session-discussion-new-header"
            title=""
            columnMaxWidthPx={contentWidth.maxWidth}
            titleControl={<TextInput testID="session-discussion-title" style={[styles.titleInput, phone ? styles.titleInputLarge : null]} value={draft.title} onChangeText={(title) => { draft.setTitle(title); if (title.trim()) setTitleRequired(false); }} placeholder={t('session.collaboration.discussion.newPage.namePlaceholder')} accessibilityLabel={t('session.collaboration.discussion.titlePlaceholder')} aria-invalid={titleRequired} autoFocus />}
            body={<PaneHeaderLineView testID="session-discussion-new-roster" line={{ segments: [
                rosterLine,
                { text: t('session.collaboration.discussion.participants.invitedOnly'), icon: 'lock' },
            ] }} />}
            actions={<View style={styles.headerActions}>
                <DiscussionInviteButton scope={props.scope} accountLifetime={props.accountLifetime}
                    draft={{ participants: invited, onChange: draft.setParticipants, accounts: invitedProfiles.accounts, agents }} />
            </View>}
            notice={titleRequired ? <Text testID="session-discussion-title-required" accessibilityLiveRegion="polite" style={[styles.fieldHint, styles.newNotice]}>{t('session.collaboration.discussion.titleRequired')}</Text> : undefined}
        />
        ), content: (<View style={[styles.newBody, mutation?.content ? styles.newBodySent : null]}>
            {roomPolicy && !mutation?.content && props.target.anchor?.kind !== 'doc' ? <SegmentedTabBar
                testIDPrefix="discussion-room-reply-policy" compact
                activeTabId={roomPolicy}
                tabs={DiscussionRoomReplyPolicyV1Schema.options.map(id => ({ id, label: answerPolicyLabel(id) }))}
                onSelectTab={answerPolicy => draft.setParticipants(invited.map(participant =>
                    participant.kind === 'session' && participant.answerPolicy ? { ...participant, answerPolicy } : participant))}
            /> : null}
            {mutation?.content ? <SentMessageRise rises><HappierThreadMessage startsGroup space={theme.space} selectionColors={theme.colors.state.active} style={contentWidth}
                face={<View testID={`session-discussion-message-face-person-${mutation.messageLocalId ?? mutation.localId}`}><Avatar id={viewerByline.avatar.id} imageUrl={viewerByline.avatar.imageUrl ?? null} size={SPEAKER_FACE_PX} /></View>}
                attribution={<>
                    <Text style={styles.messageAuthor}>{viewerByline.name}</Text>
                    {isTransientMutationStatus(mutation) ? <Text testID={`session-discussion-message-status-${mutation.messageLocalId}`} accessibilityLiveRegion="polite" style={styles.timestamp}>{mutationStatusLabel(mutation)}</Text> : null}
                </>}>
                <DiscussionMessageContent message={{ id: mutation.messageLocalId ?? mutation.localId, content: mutation.content }} serverId={props.scope.serverId} textStyle={[styles.messageText, transcriptTextStyle]} profile="transcript"
                    resolveAccountLabel={(accountId) => invitedPeopleNames[invitedFaces.accountIds.indexOf(accountId) - 1] ?? null}
                    resolveSessionLabel={(sessionId) => invitedAgentNames[invitedSessionAddresses.findIndex((address) => address.sessionId === sessionId)] ?? null} />
                {/* Creation recovery lives in the composer seat below, so the draft and its next action stay together. */}
            </HappierThreadMessage></SentMessageRise>
                : <EmptyState testID="session-discussion-new-empty" layout="centered" iconName="chats-circle"
                    title={invitedNames.length
                        ? t('session.collaboration.discussion.newPage.invitedTitle', { names: joinList(invitedNames), count: invitedNames.length })
                        : t('session.collaboration.discussion.newPage.emptyTitle')}
                    subtitle={t('session.collaboration.discussion.newPage.emptyBody')} />}
        </View>), banners: <>
        {draft.conflict ? <SessionDraftConflictResolution scope={props.scope} address={draftAddress} conflict={draft.conflict} /> : null}
        {createUnavailableLabel ? <View style={styles.stateLine}><SurfaceStateCard size="line" kind="warning" title={createUnavailableLabel} /></View> : null}
        {createFailure ? <View style={styles.stateLine}>
            <SurfaceStateCard
                testID="session-discussion-create-failure"
                size="line"
                kind={mutation?.status === 'approval_pending' ? 'warning' : 'error'}
                title={createFailure}
                diagnosticCode={mutation?.errorCode}
                diagnosticDetail={mutation?.errorCode && mutation.failureCause
                    ? formatActionFailureDetails({ code: mutation.errorCode, failureCause: mutation.failureCause })
                    : undefined}
                action={createRetryable
                    ? { testID: 'session-discussion-create-retry', label: t('session.collaboration.discussion.retry'), onPress: retry }
                    : mutation?.status === 'failed' && mutation.recovery === 'dismiss'
                        ? { testID: 'session-discussion-mutation-dismiss', label: t(mutation.heldComposer ? 'common.remove' : 'session.collaboration.discussion.dismiss'), onPress: dismissRefusal }
                        : undefined}
            />
        </View> : null}
        </>, composer: { scope: props.scope, accountLifetime: props.accountLifetime, address: props.target.address,
            availability: 'available', disabled: composerDisabled, isSendDisabled: createDisabled,
            expressionMediaDelivery: props.create.expressionMediaDelivery,
            isSending: mutation?.status === 'sending' || mutation?.status === 'checking',
            onSend: (content, attachments) => void submit(content, attachments),
            onChange: draft.setComposer, draftAddress, invited: composerInvited, contextItems,
            note: props.create.commentStorageNotice ? <Text variant="meta" style={styles.composerNote}>{props.create.commentStorageNotice}</Text> : undefined },
        // What each rail tab holds before the first message: who is invited, that agents join when
        // mentioned, and that the Discussion's own actions come once it starts.
        panels: {
            // Invite stays the header's one control; the panel says who is in and who reads it.
            discussionParticipants: <EmptyState testID="session-discussion-draft-people" layout="inline"
                title={rosterLine} subtitle={t('session.collaboration.discussion.participants.privateNote')} />,
            // The invited agents, from the same draft membership as the header's count (F11).
            discussionAgents: <EmptyState testID="session-discussion-draft-agents" layout="inline"
                title={invitedAgentNames.length
                    ? t('session.collaboration.discussion.newPage.invitedTitle', { names: joinList(invitedAgentNames), count: invitedAgentNames.length })
                    : t('session.collaboration.discussion.participants.noAgents')}
                subtitle={t('session.collaboration.discussion.composer.mentionHint')} />,
            discussionDetails: <EmptyState testID="session-discussion-draft-details" layout="inline"
                title={t('session.collaboration.discussion.draftDetails')} />,
        },
    };
}

/** The thread's visual top and bottom slots, placed for the list's data order by the transcript's edge-slot owner. */
function transcriptEdgeSlotProps(frame: TranscriptListShellFrame, itemThread: boolean, visualTop: React.ReactNode, visualBottom: React.ReactNode) {
    if (itemThread) return { header: visualTop, footer: visualBottom };
    const slots = resolveTranscriptListShellEdgeSlots({ frame, visualTopNode: visualTop, visualBottomNode: visualBottom });
    return { header: slots.listHeaderNode, footer: slots.listFooterNode };
}

type DiscussionProps = Readonly<{ itemThread?: boolean; itemActivity?: ItemActivity; target: Extract<DiscussionDetailsTarget, { kind: 'discussion' }>; scope: ServerAccountScope; accountLifetime: ServerAccountScopeLifetime; active: boolean; standaloneSurface: boolean; hostSessionAddress?: SessionAddress; onClose?: () => void; onOpened?: (discussion: DiscussionOpenedSummaryV1) => void; onMessagePosted?: () => void; composerPresentation?: DiscussionComposerPresentation; initialSummary?: DiscussionOpenedSummaryV1 }>;
type DiscussionSurfaceProps = Omit<DiscussionProps, 'target'> & Readonly<{ target: DiscussionDetailsTarget; draftPresentation?: DiscussionSurfacePresentation }>;
type DiscussionSource = Readonly<{
    scope: ServerAccountScope;
    address: SessionAddress;
    contentPending: boolean;
    canLaunchExecutionRuns: boolean;
    canSendToSession: boolean;
    activity: Pick<ReturnType<typeof useSessionAgentActivityRoster>, 'subagents' | 'readExecutionRunEntry'>;
}>;
function readOwnSessionMachineId(source: SessionDisplayNameSource | null): string | null {
    return source && isSessionAccessOwner(source.access, source.accessLevel)
        ? getSessionWorkContextParts(source, source.serverId).machineId : null;
}
function readArchivedSession(source: SessionDisplayNameSource | null): string | null {
    return source?.archivedAt == null ? null : 'archived';
}
/** Source navigation has archive eligibility in addition to ordinary title readability. */
function readableDiscussionAnchorTitle(source: SessionDisplayNameSource | null): string | null {
    return source?.archivedAt == null ? readableSessionDisplayTitle(source) : null;
}
function DiscussionHeldGuestPassOn({ scope, discussionId, present }: Readonly<{
    scope: ServerAccountScope;
    discussionId: string;
    present: (words: string | null) => React.ReactElement;
}>) {
    const { selection } = useDiscussionGuestPassOnDraft(scope, discussionId);
    return present(selection?.words ?? null);
}

/**
 * A thread that could not be read says so in its own words (the same ones whether the page or only the messages are
 * missing), with the one way out: Try again. Revoked access has its own state, and Loading none.
 */
export function threadReadFailureCard(
    thread: Readonly<{ status: string; errorCode: string | null }>,
    action: Readonly<{ label: string; onPress: () => void }>,
) {
    if (thread.status === 'offline') {
        return { kind: 'unavailable', title: t('sessionConversation.discussion.offlineTitle'),
            reason: t('sessionConversation.discussion.offlineReason'), action } as const;
    }
    if (thread.status === 'locked') {
        return { kind: 'error', title: t('sessionConversation.discussion.lockedTitle'),
            reason: t('sessionConversation.discussion.lockedReason'), action, diagnosticCode: thread.errorCode ?? 'locked' } as const;
    }
    const failure = { code: thread.errorCode };
    return { kind: 'error', title: resolveActionExecutionFailureTitle(failure, t('sessionConversation.discussion.errorTitle')),
        reason: resolveActionExecutionErrorMessage(failure, t('sessionConversation.discussion.errorReason'), { safeToRetry: true }), action, diagnosticCode: thread.errorCode ?? null } as const;
}
const NO_SOURCE_SUBAGENTS: ReturnType<typeof useSessionAgentActivityRoster>['subagents'] = Object.freeze([]);
const readNoSourceExecutionRunEntry: ReturnType<typeof useSessionAgentActivityRoster>['readExecutionRunEntry'] = () => null;
type ProposalDocObservation = Readonly<{ client: ArtifactActionsClient; read: AdmittedDocRead }>;

/**
 * Source-only subscriptions mount only when the resource actually has a Session anchor. A memoized leaf: it
 * renders for its own subscriptions, never because publishing its source re-rendered the parent (that loop
 * re-published a fresh source on every render of a Session-anchored Discussion).
 */
const DiscussionSourceObserver = React.memo(function DiscussionSourceObserver(props: Readonly<{ scope: ServerAccountScope; accountLifetime: ServerAccountScopeLifetime; address: SessionAddress;
    onChange: (source: DiscussionSource | null) => void }>) {
    // A cold anchor is not a denied source. The shared scoped owner acquires and retains
    // current metadata without reading messages or borrowing another Home/Account's Session.
    const shellSession = useSessionViewShellSession(props.address.sessionId, props.address.serverId);
    const { session, contentPending } = useSessionAwareness(props.address.sessionId, props.address.serverId, shellSession ?? undefined,
        { accountLifetime: props.accountLifetime });
    // Historical Runs cannot make a backend launchable. No message says that a conversation was started from it,
    // so only the Session's own roster below can.
    const { canLaunchExecutionRuns } = useSessionExecutionRunLaunchability(props.address.sessionId, session, props.address.serverId,
        { observeRunHistory: false });
    const { subagents, readExecutionRunEntry } = useSessionAgentActivityRoster({ sessionId: props.address.sessionId, serverId: props.address.serverId });
    const executionRunsEnabled = useFeatureEnabled('execution.runs', { scopeKind: 'spawn', serverId: props.address.serverId });
    const runListUnanswered = useSessionRunListUnanswered({ sessionId: props.address.sessionId, serverId: props.address.serverId,
        enabled: executionRunsEnabled && session !== null && session.metadataProjection !== 'displayOnly' });
    React.useEffect(() => {
        // With its computer away the Session's transcript, kept by the Home, still names the conversations started here.
        if (!runListUnanswered) return;
        void sync.refreshSessionMessages(props.address.sessionId, { serverId: props.address.serverId, awaitQueue: false });
    }, [props.address, runListUnanswered]);
    const activity = React.useMemo(() => ({ subagents, readExecutionRunEntry }), [readExecutionRunEntry, subagents]);
    const canSendToSession = session != null && !isSessionWriteKnownDenied(session);
    React.useEffect(() => {
        props.onChange({ scope: props.scope, address: props.address, contentPending, canLaunchExecutionRuns, canSendToSession, activity });
        return () => props.onChange(null);
    }, [activity, contentPending, canLaunchExecutionRuns, canSendToSession, props.address, props.onChange, props.scope]);
    return null;
});

function Discussion(props: Omit<DiscussionProps, 'accountLifetime'> & Readonly<{ accountLifetime: ServerCredentialAccountScopeBinding }>) {
    const [repository, discussionClient] = useRepository(props.scope, props.target.address, props.accountLifetime, props.target.discussionId, props.active);
    return <DiscussionDetailsContentView {...props} repository={repository} discussionClient={discussionClient} />;
}

const selectDiscussionDetailsOpen = (scope: PaneScopeState | null) => scope?.details.isOpen === true
    || (scope?.right.isOpen === true && scope.right.activeTabId === 'discussionDetails');
const selectNoDetailsDemand = () => false;

/** The admitted Discussion page shared by route hosts and local product previews. */
export function DiscussionDetailsContentView(props: DiscussionSurfaceProps & Readonly<{
    repository: DiscussionRepository;
    discussionClient: ReturnType<typeof createDiscussionClient>;
}>) {
    const { repository, discussionClient } = props;
    const discussionId = props.target.kind === 'discussion' ? props.target.discussionId : null;
    const attachmentReader = React.useMemo<DiscussionAttachmentReader | null>(() => discussionId ? ({ repository, client: discussionClient,
        discussionId }) : null, [discussionClient, discussionId, repository]);
    const snapshot = useDiscussionComposerSnapshot(repository, discussionId, true);
    const { thread } = snapshot;
    const railHosted = useDiscussionRightSidebarHosted();
    const pane = useAppPaneScope(useDestinationPaneScopeId(props.hostSessionAddress
        ? createSessionPaneScopeId(props.hostSessionAddress.sessionId, props.hostSessionAddress.serverId)
        : buildDiscussionPaneScopeId(props.target.kind === 'discussion' ? props.target : { draftId: props.target.draftId })), railHosted ? selectDiscussionDetailsOpen : selectNoDetailsDemand);
    const phoneDetailsPresented = React.useContext(DiscussionPhoneDetailsPresentedContext);
    const detailsOpen = pane.scopeState === true;
    const summary = thread?.summary ?? (props.initialSummary?.id === discussionId ? props.initialSummary : undefined);
    const hasMessageRunReference = React.useMemo(() =>
        thread?.messages.some(discussionMessageReferencesRun) === true, [thread?.messages]);
    const runDataDemanded = detailsOpen || phoneDetailsPresented || summary?.roundOutcomeV1 != null
        || discussionMessageReferencesRun(summary?.latestMessage) || discussionMessageReferencesRun(summary?.firstMessage)
        || hasMessageRunReference;
    const anchor = thread?.status === 'revoked' ? null : thread?.summary?.anchor;
    const anchorSessionId = anchor?.kind === 'session' ? anchor.sessionId : null;
    const sourceAddress = React.useMemo(() => anchorSessionId
        ? { serverId: props.target.address.serverId, sessionId: anchorSessionId }
        : null, [anchorSessionId, props.target.address.serverId]);
    const [observedSource, setObservedSource] = React.useState<DiscussionSource | null>(null);
    const source = props.active && sourceAddress && observedSource?.scope.serverId === props.scope.serverId
        && observedSource.scope.accountId === props.scope.accountId && observedSource.address.serverId === sourceAddress.serverId
        && observedSource.address.sessionId === sourceAddress.sessionId ? observedSource : null;
    return <>
        {props.active && sourceAddress ? <DiscussionSourceObserver scope={props.scope} accountLifetime={props.accountLifetime} address={sourceAddress}
            onChange={setObservedSource} /> : null}
        <DiscussionContent {...props} repository={repository} snapshot={snapshot} source={source} attachmentReader={attachmentReader}
            pane={pane} railHosted={railHosted} detailsPresented={detailsOpen || phoneDetailsPresented}
            runDataDemanded={runDataDemanded} phoneDetailsPresented={phoneDetailsPresented} />
    </>;
}

function DiscussionContent(props: DiscussionSurfaceProps & Readonly<{
    repository: DiscussionRepository;
    discussionClient: ReturnType<typeof createDiscussionClient>;
    snapshot: ReturnType<typeof useDiscussionComposerSnapshot>;
    source: DiscussionSource | null;
    attachmentReader: DiscussionAttachmentReader | null;
    pane: Pick<ReturnType<typeof useAppPaneScope>, 'scopeId' | 'openDetailsTab' | 'closeDetails'>;
    railHosted: boolean;
    detailsPresented: boolean;
    runDataDemanded: boolean;
    phoneDetailsPresented: boolean;
}>) {
    const discussionId = props.target.kind === 'discussion' ? props.target.discussionId : null;
    const routeMessageId = props.target.kind === 'discussion' ? props.target.messageId : undefined;
    const linkedTarget = React.useMemo(() => ({ discussionId, messageId: routeMessageId }), [discussionId, routeMessageId]);
    const [exitedLinkedTarget, setExitedLinkedTarget] = React.useState<typeof linkedTarget | null>(null);
    const returnedToNewest = linkedTarget === exitedLinkedTarget;
    const messageId = returnedToNewest ? undefined : routeMessageId;
    const drafting = props.target.kind === 'new';
    const router = useRouter();
    const device = useDeviceType();
    const { theme } = useUnistyles();
    const { repository, snapshot, attachmentReader } = props;
    const { thread, accessRevoked, sourceRefused } = snapshot;
    const discussion = thread?.summary ?? null;
    const hostViewed = useHostActivelyViewed();
    const layoutPresented = useLayoutPresentationActive();
    const surfaceVisible = useIsSessionSurfaceVisible(props.standaloneSurface ? null : props.hostSessionAddress);
    const { pane, railHosted } = props;
    const presenceTarget = React.useMemo(() => discussionId ? ({ serverId: props.target.address.serverId, discussionId }) : null, [props.target.address.serverId, discussionId]);
    // Data stays active for a covering phone panel. Seen/presentation work also
    // requires the layout owner to say the retained thread is actually shown.
    const internalComposer = props.composerPresentation?.externalComment === undefined;
    const threadViewed = internalComposer && !drafting && props.active && hostViewed && layoutPresented && (props.standaloneSurface || surfaceVisible);
    // The covering Participants panel still consumes live room presence; its
    // data demand is distinct from reading messages in the hidden thread.
    const presenceEligible = internalComposer && !drafting && props.active && hostViewed && (props.standaloneSurface || surfaceVisible) && !accessRevoked;
    const presence = useDiscussionHumanPresence(presenceEligible ? presenceTarget : null, props.accountLifetime);
    React.useEffect(() => presenceEligible && presenceTarget ? registerDiscussionHumanPresence(presenceTarget, props.accountLifetime) : undefined, [presenceEligible, presenceTarget, props.accountLifetime]);
    // The one presence-name owner, as in the facepile and Viewing now: a retained
    // last-known observation keeps its names, says so, and makes no typing claim.
    const presenceStale = presence.status === 'stale';
    const presentViewers = presence.viewers.length === 0 || (presence.status !== 'live' && !presenceStale)
        ? NO_VIEWERS
        : presence.viewers;
    const presenceLabel = React.useMemo(
        () => formatDiscussionPresenceLine(presentViewers, { stale: presenceStale }),
        [presenceStale, presentViewers],
    );
    const presenceFact = presenceLabel ? [{ key: 'presence', text: presenceLabel }] : [];
    const threadColumn = useLayoutMaxWidthStyle();
    const phoneThread = useDeviceType() === 'phone';
    const transcriptBulkCopyFormat = useSetting('transcriptBulkCopyFormat');
    const sendTemplate = useSetting('transcriptMessageSendToSessionTemplate');
    const draftId = props.target.kind === 'new' ? props.target.draftId : undefined;
    const draftAddress = React.useMemo(() => discussionId === null
        ? { kind: 'newDiscussion' as const, ...(draftId ? { draftId } : {}) }
        : { kind: 'discussion' as const, discussionId }, [discussionId, draftId]);
    // Only a reader who can no longer post sees the kept words on the page itself; otherwise the composer holds them.
    const draft = useDiscussionDraft({ scope: props.scope, address: draftAddress, accountLifetime: props.accountLifetime,
        composer: accessRevoked || discussion?.capabilities.postMessages === false });
    // A discussion opened from a link, an Activity item or a mention carries no title yet, so
    // its Details tab shows the generic label. Report the opened summary through the same
    // channel creation uses; the tab owner replaces the tab under its existing key.
    const onOpenedRef = React.useRef(props.onOpened);
    onOpenedRef.current = props.onOpened;
    const openedTitle = discussion?.title ?? null;
    React.useEffect(() => {
        if (!discussion || !openedTitle) return;
        onOpenedRef.current?.(discussion);
        // The summary identity that matters here is the discussion and its current title.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [discussion?.id, openedTitle]);
    const messages = thread?.messages ?? [];
    const messageById = React.useMemo(() => new Map(messages.map(message => [message.id, message])), [messages]);
    const isAnswered = React.useMemo(() => discussionAskedReplies(messages, props.scope.accountId), [messages, props.scope.accountId]);
    const openQuotedMessage = React.useCallback((messageId: string) => {
        router.push(buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: props.target.address.serverId },
            discussionId: discussionId!, messageId } }) as Href);
    }, [props.target.address.serverId, discussionId, router]);
    // A quoted passage opens its Doc there (owner 11-15 C7): this Discussion is that passage's thread when it is
    // anchored to the same Doc, so the Doc marks the passage and brings its card beside it.
    const discussionAnchor = discussion?.anchor;
    const openQuotedPassage = React.useCallback((passage: DocPassageRefV1) => {
        const { artifactId, serverId } = passage.ref;
        const thread = discussionId && discussionAnchor?.kind === 'doc'
            && discussionAnchor.doc.ref.artifactId === artifactId && discussionAnchor.doc.ref.serverId === serverId
            ? discussionId : undefined;
        router.push(artifactViewRoute(artifactId, { serverId, thread }) as Href);
    }, [discussionAnchor, discussionId, router]);
    // A suggested edit is decided through the Doc Actions on this Discussion's own Home.
    const proposalClient = React.useMemo(() => createArtifactActionsClient(props.scope), [props.scope]);
    const participantsReadable = !drafting && props.active && thread?.status !== 'revoked';
    const discussionManagement = useDiscussionParticipantManagement({ accountLifetime: props.accountLifetime,
        discussionId, repository, summary: discussion,
        enabled: participantsReadable });
    // The setting's own writer is made further down; an invitation only reaches it once its answer is back.
    const setInvitedDefault = React.useRef<(participantSlotId: string) => void>(() => {});
    const onDefaultResponderInvited = React.useCallback((participantSlotId: string) => setInvitedDefault.current(participantSlotId), []);
    const { management: invitingManagement, inviting: invitingDraftAgents, inviteCrew, queuedAgents } = useInviteDraftDiscussionAgents(props.scope, discussionId,
        discussionManagement, participantsReadable && discussion?.capabilities.manageAccess === true, onDefaultResponderInvited);
    const participantManagement = { ...invitingManagement, crews: { inviteCrew, queuedAgents } };
    const refreshRoster = participantManagement.refresh;
    // Somebody who reads this Discussion through a Team is in no roster, but a mention still needs their name.
    const participants = participantManagement.roster?.participants;
    const mentionedAccountIdsKey = React.useMemo(() => JSON.stringify([...new Set([
        ...messages.flatMap(message => message.content ? readDiscussionMentionedParticipantIdsV1(message.content).mentionedAccountIds : []),
        ...(participants ?? []).flatMap(row => 'invitedByAccountId' in row && row.invitedByAccountId ? [row.invitedByAccountId] : []),
        // A message still waiting here may name somebody who isn't in the Discussion.
        ...Object.values(snapshot.mutations).flatMap(item => item.discussionId === discussionId
            ? [...(item.mentionedAccountIds ?? []), ...(item.missingAccountIds ?? [])] : []),
    ])].sort()), [discussionId, messages, participants, snapshot.mutations]);
    const mentionedAccountIds = React.useMemo<readonly string[]>(() => JSON.parse(mentionedAccountIdsKey), [mentionedAccountIdsKey]);
    const participantProfiles = useDiscussionParticipantProfiles({ scope: props.scope, accountLifetime: props.accountLifetime,
        roster: participantManagement.roster,
        accountIds: mentionedAccountIds,
        participantAccounts: discussion?.participantAccounts,
        enabled: participantsReadable });
    const summaryParticipants = React.useMemo(() => ({
        accountIds: [...new Set([...(discussion?.ownerAccountId ? [discussion.ownerAccountId] : []),
            ...(discussion?.participantAccounts ?? []).filter(actor => actor.accessibility === 'current').map(actor => actor.accountId)])],
        sessionIds: discussion?.participantSessionIds ?? [],
    }), [discussion?.ownerAccountId, discussion?.participantAccounts, discussion?.participantSessionIds]);
    // The viewer's own unacknowledged message is authored with their scoped profile, not "Collaborator".
    const viewerProfile = useShareViewerProfile(props.scope);
    const viewer = React.useMemo(() => ({ serverId: props.scope.serverId, accountId: props.scope.accountId, profile: viewerProfile }), [props.scope.accountId, props.scope.serverId, viewerProfile]);
    const historicalActorLabels = React.useMemo(() => new Map(messages.flatMap((message) => {
        const actor = message.accountActor;
        if (actor === null || actor.accountId !== message.authorAccountId) return [];
        return [[actor.accountId, resolveDiscussionMessageAuthorLabel(message, viewer)] as const];
    })), [messages, viewer]);
    const resolveAccountLabel = React.useCallback((accountId: string): string | null => {
        const actor = participantProfiles.accounts.get(accountId);
        // A current server's explicit relationship fact beats historical row snapshots.
        // A roster/profile without accessibility is not evidence that a Team-derived author left.
        if (actor?.accessibility !== undefined) return resolveAccountActorPresentation(actor, props.scope).name;
        const historicalLabel = historicalActorLabels.get(accountId);
        if (historicalLabel) return historicalLabel;
        return actor ? resolveAccountActorPresentation(actor, props.scope).name : null;
    }, [participantProfiles.accounts, historicalActorLabels, props.scope]);
    // Mentions and receiver holds identify Sessions, but grant no Session read
    // authority: the Home answers only for the ones this viewer may open.
    const previousMentionedSessionAddressesRef = React.useRef<readonly Readonly<{ serverId: string; sessionId: string }>[]>([]);
    const mentionedSessionAddresses = React.useMemo(() => {
        const nextIds = [...new Set([
            ...messages.flatMap((message) => [
                ...(message.content ? readDiscussionMentionedParticipantIdsV1(message.content).mentionedSessionIds : []),
                ...(message.participantDeliveryV1?.map((delivery) => delivery.participantSessionId) ?? []),
                // Every Agent answer's byline names the Session that answered (a Bot asked by a person, a reviewer
                // a Workflow started, a suggested edit's author), through the same title projection.
                ...(message.producerV1?.kind === 'agent' ? [message.producerV1.sessionId] : []),
            ]),
            ...Object.values(snapshot.mutations).flatMap(item => item.discussionId === discussionId && item.status !== 'observed_success'
                ? item.mentionedSessionIds ?? [] : []),
        ])];
        const prev = previousMentionedSessionAddressesRef.current;
        if (prev.length === nextIds.length && prev.every((entry, index) => entry.serverId === props.scope.serverId && entry.sessionId === nextIds[index])) {
            return prev;
        }
        const next = nextIds.map((sessionId) => ({ serverId: props.scope.serverId, sessionId }));
        previousMentionedSessionAddressesRef.current = next;
        return next;
    }, [discussionId, messages, props.scope.serverId, snapshot.mutations]);
    // A Session nobody has listed or opened here has no readable name yet, so the thread asks for the ones it names.
    useSessionContentDemand(mentionedSessionAddresses, { tag: 'discussion.hydrateNamedSessions', hydrate: 'unsettled',
        contentDemand: 'list-display', active: threadViewed && !accessRevoked });
    const mentionedSessionTitles = useSessionDisplayNameProjections(mentionedSessionAddresses, useDiscussionSessionLabelProjection());
    const isSessionVisible = useSessionRecordingVisibility();
    const readVisibleAgentId = useDiscussionSessionAgentIdProjection();
    const readVisibleAnchorTitle = React.useCallback((source: SessionDisplayNameSource | null) => source
        && isSessionVisible({ sessionId: source.id, serverId: source.serverId }) ? readableDiscussionAnchorTitle(source) : null, [isSessionVisible]);
    // An Agent answer wears its Agent's mark (lab T2-A), read from the same title projection.
    const mentionedSessionAgentIds = useSessionDisplayNameProjections(mentionedSessionAddresses, readVisibleAgentId);
    // The Session this Discussion hangs off, named in the header (lab T2-A anchor); only this Home's
    // accessible title projection names it, as for mentions.
    const anchorSessionId = discussion?.anchor?.kind === 'session' ? discussion.anchor.sessionId : null;
    const anchorAddresses = React.useMemo(() => anchorSessionId ? [{ serverId: props.scope.serverId, sessionId: anchorSessionId }] : [], [anchorSessionId, props.scope.serverId]);
    const anchorTitle = useSessionDisplayNameProjections(anchorAddresses, readVisibleAnchorTitle)[0] ?? null;
    const anchorPending = props.active && (!props.source || props.source.contentPending);
    // A doc passage and a Design canvas both hang off one Artifact, named and opened the same way.
    // What guests write through a public link hangs off the shared one; only its owner's Discussion names it.
    const closedReviewDocId = useClosedReviewArtifactId(props.discussionClient, props.active && discussion?.publicReviewLinkV1 === null ? discussion.id : null);
    const reviewedDocId = discussion?.publicReviewLinkV1?.artifactId ?? closedReviewDocId;
    const anchorArtifactId = readDiscussionAnchorArtifactIdV1(discussion?.anchor);
    const anchorDocId = anchorArtifactId ?? reviewedDocId;
    // An expired public link is null, never absent: this stays a review Discussion.
    const defaultResponderAllowed = discussion?.publicReviewLinkV1 === undefined
        && discussionAllowsDefaultResponderV1({ anchorArtifactId, publicReviewArtifactId: null });
    const openGuestPassage = React.useCallback((messageId: string) => {
        if (reviewedDocId) router.push(artifactViewRoute(reviewedDocId, { serverId: props.scope.serverId, thread: messageId }) as Href);
    }, [props.scope.serverId, reviewedDocId, router]);
    const anchorDocIds = React.useMemo(() => anchorDocId ? [anchorDocId] : [], [anchorDocId]);
    const anchorDocTitle = useArtifactTitleProjections(props.scope, anchorDocIds, props.active, undefined, props.accountLifetime)[0] ?? null;
    const embeddedItemThread = props.itemThread === true;
    const history = React.useMemo(() => selectDiscussionHistory(thread, embeddedItemThread ? undefined : messageId),
        [embeddedItemThread, messageId, messages, thread]);
    const { hasMoreOlder, hasMoreNewer } = history;
    const measureHistory = !embeddedItemThread && (hasMoreOlder || hasMoreNewer);
    const historyMessages = embeddedItemThread && messageId ? messages : history.messages;
    const returnToNewest = React.useCallback(() => setExitedLinkedTarget(linkedTarget), [linkedTarget]);
    // A guest's words go from their review into another Discussion, which opens with them waiting for this person's yes.
    const passOnGuest = React.useCallback((draft: DiscussionGuestPassOnDraft, destinationId: string) => {
        if (reviewedDocId) offerGuestPassOn(props.scope, destinationId, { draft, review: { artifactId: reviewedDocId } });
    }, [props.scope, reviewedDocId]);
    const postGuestPassOn = React.useCallback(async (draft: DiscussionGuestPassOnDraft, audience: DiscussionAudiencePreviewV1) => {
        const prepared = prepareDiscussionGuestPassOn(draft, { serverId: props.scope.serverId, discussion: discussion!, audience });
        return prepared.ok ? repository.passOnGuestComment(prepared) : { ok: false as const, errorCode: prepared.error };
    }, [discussion, props.scope.serverId, repository]);
    const discussionAddress = React.useMemo(() => discussionId ? ({ serverId: props.target.address.serverId, discussionId }) : null, [props.target.address.serverId, discussionId]);
    const work = useDiscussionWork({ discussion: discussionAddress, accountLifetime: props.accountLifetime,
        enabled: !drafting && props.active && !accessRevoked, detailsPresented: props.detailsPresented,
        demanded: props.runDataDemanded, companionPresented: props.phoneDetailsPresented });
    const { managedRuns, tasks: linkedTasks } = work;
    const previousTaskEntriesRef = React.useRef<readonly TriageEntryRefV1[]>([]);
    const taskEntries = React.useMemo(() => {
        const next: TriageEntryRefV1[] = [
            ...(discussion?.anchor?.kind === 'task' && !embeddedItemThread ? [discussion.anchor.entry] : []),
            ...linkedTasks.map(task => task.entry),
            ...messages.flatMap(message => [
                ...(message.replyTarget?.kind === 'task' ? [message.replyTarget.entry] : []),
                ...(message.content ? readDiscussionMessagePartsV1(message.content, 'preview').flatMap(part =>
                    part.t === 'triage_entry' ? [part.entry] : []) : []),
            ]),
        ];
        const prev = previousTaskEntriesRef.current;
        if (prev.length === next.length && prev.every((entry, index) => entry === next[index])) return prev;
        previousTaskEntriesRef.current = next;
        return next;
    }, [discussion?.anchor, embeddedItemThread, linkedTasks, messages]);
    const taskSources = useDiscussionTaskSources(props.accountLifetime, taskEntries, threadViewed && !accessRevoked && !sourceRefused && taskEntries.length > 0);
    const taskTitle = discussion ? readTaskDiscussionTitle(discussion, taskSources.resolve) : null;
    useDestinationPageTitle(props.standaloneSurface ? taskTitle ?? openedTitle : undefined);
    const commentedArtifactId = discussion?.commentedArtifactId;
    const reviewLink = discussion?.publicReviewLinkV1;
    const hasGuestReaders = reviewLink === undefined ? discussion?.publicReviewHasGuestReaders === true : reviewLink !== null;
    const shareRef = React.useMemo<DiscussionShareRef | null>(() => {
        const entry = discussion?.anchor?.kind === 'task' && isInternalTaskReferenceV1(discussion.anchor.entry) ? discussion.anchor.entry : null;
        const ownerAccountId = entry && internalTaskOwnerAccountIdV1(entry, props.scope.accountId);
        if (entry && ownerAccountId) return { kind: 'task', taskId: entry.entryId, ownerAccountId, scope: props.scope };
        if (commentedArtifactId) return { kind: 'artifact', artifactId: commentedArtifactId };
        return hasGuestReaders ? { kind: 'publicReview' } : null;
    }, [commentedArtifactId, discussion?.anchor, hasGuestReaders, props.scope]);
    const currentTaskSourceHref = React.useRef(taskSources.resolveEntryHref);
    React.useLayoutEffect(() => { currentTaskSourceHref.current = taskSources.resolveEntryHref; }, [taskSources.resolveEntryHref]);
    // A Task opens beside the conversation it belongs to; without that pane it opens in Tasks.
    const taskDetailsNavigation = React.useContext(PluginDetailsActionNavigationContext);
    const taskOpenSurface = usePaneRegionPluginSurfaceOpener(taskDetailsNavigation?.openSurface);
    const taskDetailsTarget = taskDetailsNavigation?.targetKind;
    const openTaskSource = React.useCallback(async (entry: TriageEntryRefV1) => {
        const href = currentTaskSourceHref.current(entry);
        if (!href || !props.accountLifetime.isCurrent()) return;
        const beside = taskOpenSurface && isInternalTaskReferenceV1(entry) ? await taskOpenSurface({
            destination: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
                localId: taskDetailsTarget === 'session' ? TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1 : TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1 },
            instanceKey: buildTriageEntryRouteSegmentV1(entry),
        }, props.scope) : null;
        if (!beside?.ok && props.accountLifetime.isCurrent()) router.push(href as Href);
    }, [props.accountLifetime, props.scope, router, taskDetailsTarget, taskOpenSurface]);
    const anchorFact = React.useMemo<DetailsTabHeaderMetaFact | null>(() => {
        const anchor = discussion?.anchor;
        const docFact = (artifactId: string, serverId: string): DetailsTabHeaderMetaFact => {
            const name = anchorDocTitle || t('artifacts.browser.kindOne.document');
            return { key: 'anchor', text: name, icon: 'file-text', testID: 'session-discussion-anchor',
                accessibilityLabel: t('session.collaboration.discussion.openAnchor', { name }),
                onPress: () => router.push(artifactViewRoute(artifactId, { serverId }) as Href) };
        };
        if (!anchor) return reviewedDocId ? docFact(reviewedDocId, props.scope.serverId) : null;
        if (anchor.kind === 'session') {
            if (!anchorTitle) return { key: 'anchor', text: anchorPending ? t('common.loading') : t('session.collaboration.discussion.quote.unavailable'),
                icon: 'chats-circle', tone: 'muted', testID: 'session-discussion-anchor' };
            const href = buildScopedSessionRouteHref({ serverId: props.scope.serverId, sessionId: anchor.sessionId,
                ...(anchor.messageId ? { messageId: anchor.messageId } : {}) });
            return { key: 'anchor', text: anchorTitle, icon: 'chats-circle', testID: 'session-discussion-anchor',
                accessibilityLabel: t('session.collaboration.discussion.openAnchor', { name: anchorTitle }),
                onPress: () => {
                    if (!props.accountLifetime.isCurrent() || !readableDiscussionAnchorTitle(selectSessionDisplayNameSource(
                        getStorage().getState(), anchor.sessionId, props.scope.serverId))) return;
                    router.push(href as Href);
                } };
        }
        if (anchor.kind === 'doc' || anchor.kind === 'canvas') {
            const { artifactId, serverId } = anchor.kind === 'doc' ? anchor.doc.ref : anchor.canvas.ref;
            return docFact(artifactId, serverId);
        }
        if (embeddedItemThread) return null;
        const task = taskSources.resolve(anchor.entry);
        if (!task) return { key: 'anchor', text: taskSources.settled ? t('session.collaboration.discussion.quote.unavailable') : t('common.loading'),
            icon: 'check-square', tone: 'muted', testID: 'session-discussion-anchor' };
        return { key: 'anchor', text: task.title, icon: 'check-square', testID: 'session-discussion-anchor',
            ...(task.href ? { accessibilityLabel: t('session.collaboration.discussion.openAnchor', { name: task.title }),
                onPress: () => openTaskSource(anchor.entry) } : {}) };
    }, [anchorDocTitle, anchorPending, anchorTitle, discussion?.anchor, embeddedItemThread, props.accountLifetime, props.scope.serverId,
        openTaskSource, reviewedDocId, router, taskSources.resolve, taskSources.settled]);
    // A private draft or request waiting on this viewer (lab T2-ST "Drafts for approval"): the same Inbox
    // approval owner the column's Needs you reads. Reviewing it (Post or Decline) stays that owner's page.
    const attentionItems = React.useMemo(() => discussion ? [discussion] : [], [discussion]);
    const attention = useDiscussionListRows(props.scope, attentionItems)[0] ?? null;
    const waitingApprovalId = attention?.attentionReason === 'draft_waiting' || attention?.attentionReason === 'approval_pending'
        ? attention.approvalArtifactIds[0] ?? null : null;
    const reviewWaiting = React.useCallback(() => {
        if (!waitingApprovalId || !discussionId) return;
        router.push(buildApprovalHref(waitingApprovalId, props.scope.serverId,
            buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: props.target.address.serverId }, discussionId } })) as Href);
    }, [props.scope.serverId, props.target.address.serverId, discussionId, router, waitingApprovalId]);
    const roster = participantManagement.roster;
    const rosterSessionAddresses = React.useMemo(() => (roster?.participants ?? []).flatMap(row => {
        const sessionId = discussionParticipantSessionId(row);
        return sessionId ? [{ serverId: props.scope.serverId, sessionId }] : [];
    }), [props.scope.serverId, roster?.participants]);
    const rosterSessionTitles = useSessionDisplayNameProjections(rosterSessionAddresses, useDiscussionSessionLabelProjection());
    const rosterSessionAgentIds = useSessionDisplayNameProjections(rosterSessionAddresses, readVisibleAgentId);
    const rosterArchived = useSessionDisplayNameProjections(rosterSessionAddresses, readArchivedSession);
    const archivedSessionIds = React.useMemo(() => new Set(rosterSessionAddresses.flatMap(({ sessionId }, index) =>
        rosterArchived[index] ? [sessionId] : [])), [rosterArchived, rosterSessionAddresses]);
    const rosterOwnMachineIds = useSessionDisplayNameProjections(rosterSessionAddresses, readOwnSessionMachineId);
    const rosterPresentations = React.useMemo(() => {
        const titles = new Map(rosterSessionAddresses.map(({ sessionId }, index) => [sessionId, rosterSessionTitles[index] ?? null]));
        const participants = roster?.participants ?? [];
        const presentations = new Map(resolveDiscussionParticipantPresentations(participants, props.scope.serverId,
            participants.map(row => titles.get(discussionParticipantSessionId(row) ?? '')), isSessionVisible).flatMap((presentation, index) => {
            const sessionId = discussionParticipantSessionId(participants[index]!);
            return sessionId ? [[sessionId, presentation] as const] : [];
        }));
        // Two Agents on the same model share a name; their Agent tells them apart.
        const names = [...presentations.values()].map(({ label }) => label);
        for (const [sessionId, row] of presentations) {
            const agent = row.agentId ? resolveAgentCatalogTitle(row.agentId) : null;
            if (agent && agent !== row.label && names.filter(name => name === row.label).length > 1) {
                presentations.set(sessionId, { ...row, label: `${row.label} · ${agent}` });
            }
        }
        return presentations;
    }, [isSessionVisible, props.scope.serverId, roster?.participants, rosterSessionAddresses, rosterSessionAgentIds, rosterSessionTitles]);
    const sessionLabels = React.useMemo(() => new Map(mentionedSessionAddresses.map((address, index) => [address.sessionId, mentionedSessionTitles[index] ?? null])), [mentionedSessionAddresses, mentionedSessionTitles]);
    const resolveRosterSessionLabel = React.useCallback((sessionId: string) => rosterPresentations.get(sessionId)?.label, [rosterPresentations]);
    const resolveSessionLabel = React.useCallback((sessionId: string) =>
        resolveRosterSessionLabel(sessionId) ?? sessionLabels.get(sessionId) ?? null, [resolveRosterSessionLabel, sessionLabels]);
    const sessionAgentIds = React.useMemo(() => new Map(mentionedSessionAddresses.map((address, index) => [address.sessionId, mentionedSessionAgentIds[index] ?? null])), [mentionedSessionAddresses, mentionedSessionAgentIds]);
    const resolveSessionAgentId = React.useCallback((sessionId: string) => {
        const presentation = rosterPresentations.get(sessionId);
        return presentation ? presentation.agentId : sessionAgentIds.get(sessionId) ?? null;
    }, [rosterPresentations, sessionAgentIds]);
    const resolveSessionAgentLabel = React.useCallback((sessionId: string) => {
        const agentId = resolveSessionAgentId(sessionId);
        return agentId ? resolveAgentCatalogTitle(agentId) : null;
    }, [resolveSessionAgentId]);
    const orderedSelectableMessages = React.useMemo(() => messages
        .filter(isSelectableDiscussionMessage)
        .sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id))
        .map((message) => ({ message, text: textOf(message, resolveAccountLabel, resolveSessionLabel) })),
        [messages, resolveAccountLabel, resolveSessionLabel]);
    const selectableMessages = React.useMemo<readonly TranscriptSelectionToolbarMessage[]>(() => orderedSelectableMessages
        .map(({ message, text }) => ({ id: message.id, role: 'user' as const, text })), [orderedSelectableMessages]);
    const patternCaptureAnchorRef = React.useRef<View>(null);
    // What each Workflow Run published here: its answers, as the thread's committed replies carrying its provenance.
    const publishedByRun = React.useMemo(() => projectWorkflowRunPublishedAnswerIds(messages), [messages]);
    const prepareSelection = React.useCallback((selected: ReadonlyArray<TranscriptSelectionToolbarMessage>, accountLabel = resolveAccountLabel) => discussionId ? prepareDiscussionSelectionHandoff({
        serverId: props.target.address.serverId,
        discussionId,
        selectedMessageIds: selected.map((message) => message.id),
        messages,
        resolveAccountLabel: accountLabel,
        resolveSessionLabel,
        format: transcriptBulkCopyFormat,
        roleLabels: { user: t('session.collaboration.discussion.collaborator'), assistant: t('voiceActivity.format.assistant') },
        agentAttributionLabel: t('session.collaboration.discussion.viaAgent'),
    }) : null, [messages, props.target.address.serverId, discussionId, resolveAccountLabel, resolveSessionLabel, transcriptBulkCopyFormat]);
    // P3 (CL-B): an agent's finished reply can go to the Session this Discussion hangs off, as information.
    // CL-B's row owns the send and its receipt; this page only says where and which reply.
    const replySendSessionId = discussion?.capabilities.sendToSession === true && props.source?.canSendToSession === true
        ? props.source.address.sessionId : null;
    const renderReplySend = React.useCallback((message: DiscussionDisplayMessage, placement: Readonly<{ shown: boolean; returned: boolean; sendRequested: boolean }>) => {
        if (!discussionId || !replySendSessionId || !canSendDiscussionReply(message, replySendSessionId)) return null;
        return <DiscussionReplySendToSession scope={props.scope} sessionId={replySendSessionId} sessionName={anchorTitle}
            discussionId={discussionId} messageId={message.id} {...placement}
            prepare={() => {
                const selected = selectableMessages.find((candidate) => candidate.id === message.id);
                return selected ? prepareSelection([selected]) : null;
            }} />;
    }, [anchorTitle, prepareSelection, props.scope, discussionId, replySendSessionId, selectableMessages]);
    const draftUnavailable = draft.status === 'offline' || draft.status === 'error' || draft.status === 'conflict';
    const threadUnavailable = thread?.status === 'offline' || thread?.status === 'locked' || thread?.status === 'error';
    const mutationsDisabled = draftUnavailable || threadUnavailable;
    // No key can come to an Account with Home-managed storage: it reads why, as for an encrypted Document.
    const lockedByEncryption = props.active && thread?.status === 'locked' && discussion?.encryptionMode === 'e2ee';
    const focusedServerId = useActiveServerSnapshot(lockedByEncryption).serverId;
    const closedToPlainAccount = useAccountEncryptionMode({ enabled: lockedByEncryption }) === 'plain'
        && areServerProfileIdentifiersEquivalent(focusedServerId, props.scope.serverId);
    const { purgePresentation, purgeSourcePresentation } = draft;
    React.useEffect(() => {
        if (accessRevoked) void purgePresentation();
        else if (sourceRefused) void purgeSourcePresentation();
    }, [accessRevoked, purgePresentation, purgeSourcePresentation, sourceRefused]);
    const [rename, setRename] = React.useState<string | null>(null);
    const [lifecycleFailure, setLifecycleFailure] = React.useState<Readonly<{
        operation: 'rename' | 'archive' | 'restore' | 'invite';
        outcome: Exclude<DiscussionClientOutcome<DiscussionDetailsResultV1> | DiscussionExecutableParticipantInviteOutcome, { kind: 'succeeded' }>;
    }> | null>(null);
    const inviteExecutable = participantManagement.inviteExecutable;
    const prepareParticipantMentions = React.useCallback(async (document: DiscussionComposerValue, isCurrent: () => boolean) => {
        if (!discussionId) return null;
        setLifecycleFailure(null);
        const result = await prepareDiscussionParticipantMentions({ document, discussionId,
            repository, inviteExecutable, isCurrent: () => props.accountLifetime.isCurrent() && isCurrent() });
        if (result.kind === 'ready') return result.content;
        if (props.accountLifetime.isCurrent() && isCurrent()) setLifecycleFailure({ operation: 'invite', outcome: result.outcome });
        return null;
    }, [inviteExecutable, props.accountLifetime, discussionId, repository]);
    // To can name an agent that hasn't started: Send starts it first, as a mention does, or keeps the draft and says why.
    const resolveRecipientSlots = React.useCallback(async (recipientSlotIds: readonly string[]) => {
        if (!discussionId) return null;
        setLifecycleFailure(null);
        const isCurrent = () => props.accountLifetime.isCurrent();
        const result = await prepareDiscussionParticipantMentions({ document: NO_DOCUMENT, discussionId, repository, inviteExecutable, isCurrent, recipientSlotIds });
        if (result.kind === 'ready') return result.sessions;
        if (isCurrent()) setLifecycleFailure({ operation: 'invite', outcome: result.outcome });
        return null;
    }, [inviteExecutable, props.accountLifetime, discussionId, repository]);
    const inviteMissing = React.useCallback(async (localId: string) => {
        setLifecycleFailure(null);
        const result = await repository.inviteMissingAndRetry(localId);
        if (result.kind === 'not_invited' && props.accountLifetime.isCurrent()) setLifecycleFailure({ operation: 'invite', outcome: result.outcome });
    }, [props.accountLifetime, repository]);
    const rosterSessionIds = React.useMemo(() => roster ? rosterSessionAddresses.map((address) => address.sessionId)
        : discussion?.participantSessionIds ?? [], [discussion?.participantSessionIds, roster, rosterSessionAddresses]);
    const recipientLabel = React.useCallback((participant: DiscussionParticipantRefV1): string => {
        if (participant.kind === 'session') {
            const address = { serverId: props.scope.serverId, sessionId: participant.sessionId };
            return resolveSessionLabel(participant.sessionId)
                ?? (isSessionVisible(address) ? readComposerSessionSuggestionDisplay(address)?.title : null)
                ?? t('session.collaboration.discussion.participants.session');
        }
        const grant = roster?.grants.find((entry) => entry.principal.kind === 'account' && entry.principal.accountId === participant.accountId);
        return resolveAccountLabel(participant.accountId) ?? grant?.display.name ?? grant?.display.username ?? t('session.collaboration.unnamed');
    }, [isSessionVisible, props.scope.serverId, resolveAccountLabel, resolveSessionLabel, roster?.grants]);
    const participantAccounts = participantProfiles.accounts;
    const recipientIcon = React.useCallback((participant: DiscussionDraftRecipientV2, size: number = ICON_SIZE.md): React.ReactNode => {
        if (participant.kind === 'model') {
            const slot = roster?.participants.find(row => 'sessionId' in row && row.participant.participantSlotId === participant.participantSlotId);
            const presentation = slot && resolveDiscussionParticipantPresentation(slot, props.scope.serverId, null, isSessionVisible);
            return <ParticipantAgentMark agentId={presentation?.agentId} machineId={null} serverId={props.scope.serverId} size={size} />;
        }
        if (participant.kind === 'session') {
            const presentation = rosterPresentations.get(participant.sessionId);
            return <ParticipantAgentMark agentId={presentation?.agentId} machineId={presentation?.machineId ?? null}
                serverId={props.scope.serverId} size={size} />;
        }
        const avatar = resolveAccountActorAvatar({ serverId: props.scope.serverId, accountId: participant.accountId },
            participantAccounts.get(participant.accountId), props.scope);
        return <Avatar id={avatar.id} imageUrl={avatar.imageUrl ?? null} size={size} />;
    }, [isSessionVisible, participantAccounts, props.scope, roster?.participants, rosterPresentations]);
    const personFace = React.useCallback((accountId: string, size?: number) => recipientIcon({ kind: 'account', accountId }, size), [recipientIcon]);
    // In To a person's face is an identity mark, larger than a row's glyph; the row resizes a bare mark, not a wrapped one.
    const recipientRowIcon = React.useCallback((participant: DiscussionDraftRecipientV2) => participant.kind === 'account'
        ? <View>{recipientIcon(participant, MENU_ROW_METRICS.identityMarkPx)}</View> : recipientIcon(participant), [recipientIcon]);
    const [headerMenuOpen, setHeaderMenuOpen] = React.useState(false);
    const { accountLifetime } = props;
    const hasAgentParticipants = Boolean(discussion?.participantSessionIds?.length || roster?.participants.length);
    const canDefaultAnswer = defaultResponderAllowed && hasAgentParticipants;
    // The opened Discussion names only agents that already started. Whether a waiting member answers by default is
    // asked for when the person begins to write, so opening a Discussion between people costs no request. Once its
    // participants are read they answer that, and the first key leaves the page alone.
    const hasDraftText = useDiscussionDraftHasText({ scope: props.scope, address: draftAddress, enabled: roster === null && !hasAgentParticipants });
    const [writingStarted, setWritingStarted] = React.useState(false);
    if (hasDraftText && !writingStarted) setWritingStarted(true);
    const [inviteLists, setInviteLists] = React.useState(0);
    const watchDefaultResponder = React.useCallback(() => {
        setInviteLists(count => count + 1);
        return () => setInviteLists(count => count - 1);
    }, []);
    const needsResponderSettings = defaultResponderAllowed && (hasAgentParticipants || (writingStarted && roster === null))
        && discussion?.capabilities.postMessages === true;
    const checkInSettings = useDiscussionSettings({ repository, discussionId, accountLifetime,
        demanded: discussion?.archivedAt === null && (needsResponderSettings
            || inviteLists > 0 || props.detailsPresented || (!railHosted && headerMenuOpen && rename === null)),
        enabled: !drafting && props.active && !accessRevoked && !embeddedItemThread
            && (needsResponderSettings || discussion?.capabilities.manageAccess === true) });
    const { defaultResponder, setDefaultResponder, status: settingsStatus } = checkInSettings;
    // Nobody belongs to the open draft of this Discussion; it ends when that message is out.
    const [nobodyFor, setNobodyFor] = React.useState<string | null>(null);
    const askNobody = nobodyFor !== null && nobodyFor === discussionId;
    const answeredMessage = draft.replyTarget?.kind === 'message' ? messageById.get(draft.replyTarget.messageId) : undefined;
    const repliedSessionId = answeredMessage?.producerV1?.kind === 'agent' ? answeredMessage.producerV1.sessionId : null;
    // Addressed drafts and visible messages that name current Agents share the panel's admitted roster.
    const namedRosterParticipant = threadViewed && !accessRevoked && Boolean(
        discussion?.participantSessionIds?.some(sessionId => sessionLabels.has(sessionId)),
    );
    // The opened Discussion names only agents that already started, and not who can read it. Where other people take part,
    // its participants are read once its messages are shown, for its header and its invitations; nothing waits for the answer.
    const opensWithOthers = threadViewed && messages.length > 0 && !accessRevoked && !embeddedItemThread && Boolean(discussion
        && (discussion.ownerAccountId !== props.scope.accountId || (discussion.participantAccounts?.length ?? 0) > 1));
    const rosterDemanded = participantsReadable && (opensWithOthers || draft.recipients.length > 0 || namedRosterParticipant || repliedSessionId !== null
        || defaultResponder != null || (defaultResponderAllowed && props.detailsPresented && defaultResponder !== undefined));
    const { watchRoster, status: rosterStatus } = participantManagement;
    React.useEffect(() => rosterDemanded ? watchRoster() : undefined, [rosterDemanded, watchRoster]);
    const unresolved = !canDefaultAnswer ? undefined
        : settingsStatus === 'loading' ? 'loading'
        : settingsStatus === 'unavailable' ? 'unavailable'
        : defaultResponder && (!roster || rosterStatus === 'error') ? rosterStatus === 'error' ? 'unavailable' : 'loading'
        : undefined;
    const selectableDefault = defaultResponderAllowed ? defaultResponder : null;
    const answerChoice = React.useMemo<DiscussionAnswerChoice | undefined>(() => (!hasAgentParticipants && !selectableDefault)
        || (selectableDefault === undefined && !unresolved && !askNobody) ? undefined : {
        defaultResponder: selectableDefault, unresolved, askNobody, setAskNobody: (value) => setNobodyFor(value ? discussionId : null),
    }, [askNobody, selectableDefault, discussionId, hasAgentParticipants, unresolved]);
    // To offers the header's own Invite to whoever sees it there; an item's comments have no header.
    const inviteRef = React.useRef<DiscussionInviteHandle>(null);
    const openInvite = React.useCallback(() => inviteRef.current?.open(), []);
    const canManageParticipants = discussion !== null && discussion.capabilities.manageAccess && discussion.archivedAt === null;
    const recipientSelection = useDiscussionRecipientSelection({ draft, roster, ensureRoster: participantManagement.ensureRoster,
        label: recipientLabel, icon: recipientRowIcon, resolveSlots: resolveRecipientSlots, answerChoice, onInviteAgent: canManageParticipants && !embeddedItemThread ? openInvite : undefined, replyingTo: draft.replyTarget ? repliedSessionId : undefined,
        rosterFailed: rosterStatus === 'error', archivedSessionIds, viewerAccountId: props.scope.accountId });
    const removedRecipients = [...recipientSelection.removedRecipients, ...recipientSelection.removedRecipientSlots];
    const initialSummaryRef = React.useRef(props.initialSummary);
    initialSummaryRef.current = props.initialSummary;
    React.useEffect(() => {
        if (!props.active || discussionId === null) return;
        const serverId = props.target.address.serverId;
        const seeded = initialSummaryRef.current?.id === discussionId ? initialSummaryRef.current : undefined;
        const opened = repository.refreshDiscussion(discussionId, undefined, seeded ? { initialSummary: seeded } : undefined);
        // A link to one message opens the conversation; only a message above the loaded page needs its own read.
        if (routeMessageId) void opened.then(() => {
            const thread = repository.getSnapshot().threads[discussionId];
            if (!thread || thread.errorCode !== null || thread.messages.some(row => row.id === routeMessageId)) return;
            return repository.openMessage({ kind: 'discussion', discussion: { serverId, discussionId }, messageId: routeMessageId });
        });
    }, [props.active, props.target.address.serverId, discussionId, routeMessageId, repository]);
    const threadRoot = draft.replyTarget?.kind === 'message' ? messageById.get(draft.replyTarget.messageId) : null;
    // Reply is a deliberate per-message choice held in the draft; a focused route only navigates.
    const { setReplyTarget, setRecipients } = draft;
    const replyToMessage = React.useCallback((messageId: string) => {
        setReplyTarget({ kind: 'message', messageId });
        // On an item's page the composer can stand far below the comment: the field comes to the person who answers.
        requestAnimationFrame(() => requestLocalDraftComposerFocus(discussionDraftFocusKey(props.scope, draftAddress)));
    }, [draftAddress, props.scope, setReplyTarget]);
    // A reaction change on a committed message goes to the repository, the thread's one owner; it settles the facts.
    const mutateMessageReaction = React.useMemo(() => discussionId ? (messageId: string, change: MessageReactionChange) =>
        repository.mutateReaction(discussionId, messageId, change) : undefined, [discussionId, repository]);
    // Who reacted reads as the thread names people: the viewer as You, others by their Account name and avatar.
    const resolveReactor = React.useCallback((accountId: string): MessageReactorPresentation => resolveMessageReactorPresentation({
        accountId, viewerScope: props.scope, actorLabel: resolveAccountLabel(accountId), actor: participantProfiles.accounts.get(accountId),
    }), [participantProfiles.accounts, props.scope, resolveAccountLabel]);
    const clearReplyTarget = React.useCallback(() => setReplyTarget(null), [setReplyTarget]);
    // The reply target and a re-attached Doc passage are the composer's context badges (as a Session's are):
    // each opens its source and can be removed. Committed messages keep their quotes.
    const { passage: draftPassage, setPassage: setDraftPassage } = draft;
    const postable = discussion?.archivedAt === null && discussion.capabilities.postMessages;
    const replyMessageId = draft.replyTarget?.kind === 'message' ? draft.replyTarget.messageId : null;
    // A reply under an inbound channel message is sent out to that conversation too; the composer says so first.
    const replyDestination = React.useMemo(() => resolveDiscussionOutwardReply(replyMessageId, messageById), [replyMessageId, messageById]);
    const outwardReply = replyDestination.kind === 'outward' ? replyDestination.source : null;
    const missingReplyAncestorId = replyDestination.kind === 'missing' ? replyDestination.messageId : null;
    const replyDestinationUnavailable = replyDestination.kind === 'missing' || replyDestination.kind === 'unavailable';
    React.useEffect(() => {
        if (!props.active || !postable || !discussionId || !missingReplyAncestorId) return;
        const controller = new AbortController();
        void repository.openMessage({ kind: 'discussion', discussion: { serverId: props.target.address.serverId, discussionId },
            messageId: missingReplyAncestorId }, controller.signal);
        return () => controller.abort();
    }, [props.active, props.target.address.serverId, postable, discussionId, missingReplyAncestorId, repository]);
    // A reply to a public link's guest goes out through the link; the link's own setting decides who reads it.
    const repliedMessage = replyMessageId ? messageById.get(replyMessageId) : undefined;
    const guestReply = repliedMessage ? readDiscussionPublicGuest(repliedMessage) : null;
    const publicReviewLink = discussion?.publicReviewLinkV1;
    const contextItems = React.useMemo(() => {
        if (!postable) return NO_CONTEXT_ITEMS;
        const items: ReturnType<typeof createDiscussionPassageBadge>[] = [];
        if (replyMessageId) items.push(createDiscussionReplyBadge({
            authorLabel: threadRoot?.content ? resolveDiscussionMessageSpeakerLabel(threadRoot, {
                account: resolveAccountLabel,
                session: resolveSessionLabel,
                agent: resolveSessionAgentLabel,
                workflowRun: () => null,
            }, viewer) : null,
            text: threadRoot?.content ? textOf(threadRoot, resolveAccountLabel, resolveSessionLabel) : null,
            onOpen: threadRoot ? () => openQuotedMessage(threadRoot.id) : undefined,
            onRemove: clearReplyTarget,
        }));
        if (draftPassage) items.push(createDiscussionPassageBadge({
            passage: sourceRefused ? null : draftPassage,
            onOpen: () => router.push(artifactViewRoute(draftPassage.ref.artifactId, { serverId: draftPassage.ref.serverId }) as Href),
            onRemove: () => setDraftPassage(null),
        }));
        return items;
    }, [clearReplyTarget, draftPassage, openQuotedMessage, postable, replyMessageId, resolveAccountLabel, resolveSessionAgentLabel, resolveSessionLabel,
        router, setDraftPassage, sourceRefused, threadRoot, viewer]);
    const { onMessagePosted } = props;
    const onPosted = React.useCallback(() => { setNobodyFor(null); onMessagePosted?.(); }, [onMessagePosted]);
    const { mutation, composerBlocked, composerDisabled, sendDisabled, isSending, dismissRefusal, readAudience, retryReviewedAudience, send, defaultResponderUnavailable, waitingDefaultResponderNotice,
        dismissDefaultResponderNotice } = useDiscussionPost({ scope: props.scope,
        discussionId, repository, mutations: snapshot.mutations, messages, draft, draftAddress,
        canPost: discussion?.capabilities.postMessages === true && !replyDestinationUnavailable, threadStatus: thread?.status, recipientSelection,
        publicReviewName: formatAccountDisplayName(viewerProfile ?? {}) ?? t('teams.role.owner'),
        onPostStarted: hasMoreNewer ? returnToNewest : undefined, onObservedSuccess: onPosted });
    // Files and an excerpt can reach readers their writer didn't think of: who that is stands by the composer, and a post
    // the Home refused because more people can read it now is reviewed again where it waits.
    const [draftCarriesMaterial, setDraftCarriesMaterial] = React.useState(false);
    const refusedPostLocalId = mutation?.status === 'failed' && mutation.errorCode === 'discussion_audience_changed' ? mutation.localId : null;
    const { audience: reviewedAudience, retry: retryAudience } = useDiscussionReviewedAudience({ readAudience,
        subject: refusedPostLocalId ?? (postable && (draftCarriesMaterial || draftPassage) ? 'draft' : null) });
    const guestName = guestReply ? guestReply.name ?? t('teams.role.guest') : null;
    const guestComment = useDiscussionGuestComposer({ guestName, disabled: sendDisabled, send });
    // A Run's operations here (Run again, Another round, Retry) act in this Discussion: an archived one offers none.
    const runsActionable = discussion?.archivedAt === null;
    const canEditRun = (runId: string) => runsActionable && managedRuns.callerAccessByRunId?.[runId]?.canEdit === true;
    const { chips: runChips, capture: patternCapture } = useDiscussionRunChips({ discussion: discussionAddress, accountLifetime: props.accountLifetime,
        paneScopeId: pane.scopeId,
        disabled: !discussion?.capabilities.postMessages || composerBlocked || mutationsDisabled || discussion?.archivedAt !== null });
    const patternCaptureOpen = patternCapture.state.status !== 'closed';
    // Save as pattern chooses from the same committed messages, named as the thread names their speaker.
    const patternCaptureMessages = React.useMemo<readonly DiscussionPatternCaptureMessage[] | null>(() => patternCaptureOpen ? orderedSelectableMessages
        .map(({ message }) => {
            const author = resolveDiscussionMessageSpeakerLabel(message, {
                account: resolveAccountLabel,
                session: resolveSessionLabel,
                agent: resolveSessionAgentLabel,
                workflowRun: () => null,
            }, viewer);
            return { id: message.id, author,
                text: readPatternCaptureMessageText(message, { account: resolveAccountLabel, session: resolveSessionLabel }) };
        }) : null, [patternCaptureOpen, orderedSelectableMessages, resolveAccountLabel, resolveSessionAgentLabel, resolveSessionLabel, viewer]);
    const lifecycle = React.useCallback(async (kind: 'rename' | 'archive' | 'restore') => {
        if (!discussion) return; setLifecycleFailure(null);
        const result = kind === 'rename' ? await repository.rename(discussion.id, rename?.trim() ?? '') : kind === 'archive' ? await repository.archive(discussion.id) : await repository.restore(discussion.id);
        if (result.kind === 'succeeded') setRename(null); else setLifecycleFailure({ operation: kind, outcome: result });
    }, [discussion, rename, repository]);
    const { status: checkInStatus, override: checkInOverride, saving: checkInSaving, canManage: checkInCanManage, setOverride } = checkInSettings;
    const presentSettingsOutcome = React.useCallback((outcome: Awaited<ReturnType<typeof setOverride>>) => {
        if (!outcome || !accountLifetime.isCurrent()) return;
        if (outcome.kind === 'failed') {
            presentActionExecutionResult({ ok: false, errorCode: outcome.errorCode, error: outcome.errorCode,
                requestId: outcome.requestId, failureCause: outcome.failureCause });
        } else if (outcome.kind === 'approval_request_created') {
            presentActionExecutionResult({ ok: true, result: outcome });
        }
    }, [accountLifetime]);
    const saveCheckInOverride = React.useCallback(async (afterTurns: number | null | undefined) =>
        presentSettingsOutcome(await setOverride(afterTurns)), [presentSettingsOutcome, setOverride]);
    const responderSetting = React.useMemo<DiscussionDefaultResponderSetting | undefined>(() => {
        if (!defaultResponderAllowed || defaultResponder === undefined || !checkInCanManage || discussion?.archivedAt !== null) return undefined;
        const idFor = (ref: NonNullable<typeof defaultResponder>) => ref.kind === 'session' ? ref.sessionId : discussionRecipientKey(ref);
        const refs = new Map(discussionDefaultResponderChoices(roster, archivedSessionIds).map(ref => [idFor(ref), ref]));
        return {
            selectedId: defaultResponder ? idFor(defaultResponder) : null, disabled: checkInSaving,
            choices: [...refs].map(([id, ref]) => {
                const row = ref.kind === 'model' ? roster?.participants.find(candidate =>
                    'sessionId' in candidate && candidate.participant.participantSlotId === ref.participantSlotId) : undefined;
                const title = !row || !('sessionId' in row) ? recipientSelection.labelRecipient(ref)
                    : row.sessionId ? recipientSelection.labelRecipient({ kind: 'session', sessionId: row.sessionId })
                    : labelDiscussionModelParticipant(row);
                return { id, title, icon: recipientIcon(ref) };
            }),
            onOpen: () => void refreshRoster(),
            onSelect: (id) => {
                const ref = id === null ? null : refs.get(id);
                if (ref !== undefined) void setDefaultResponder(ref).then(presentSettingsOutcome);
            },
        };
    }, [archivedSessionIds, defaultResponderAllowed, checkInCanManage, checkInSaving, defaultResponder,
        discussion?.archivedAt, presentSettingsOutcome, recipientIcon, recipientSelection.labelRecipient, refreshRoster, roster, setDefaultResponder]);
    setInvitedDefault.current = participantSlotId => { void setDefaultResponder({ kind: 'model', participantSlotId }).then(presentSettingsOutcome); };
    const inviteManagement = { ...participantManagement, crews: { ...participantManagement.crews, watchDefaultResponder,
        ...(responderSetting ? { defaultResponder: responderSetting.selectedId } : {}) } };
    const checkInAction = React.useMemo(() => buildDiscussionCheckInMenuAction({
        settings: { status: checkInStatus, override: checkInOverride, saving: checkInSaving, canManage: checkInCanManage },
        onSetOverride: saveCheckInOverride,
    }), [checkInCanManage, checkInOverride, checkInSaving, checkInStatus, saveCheckInOverride]);
    const mentionInComposer = useEntityComposerMention();
    const inActiveAccount = areServerAccountScopesEqual(props.scope, useActiveServerAccountScope());
    // The item a Discussion row carries; the chooser serves only the active Account.
    const mentionItem = React.useMemo(() => discussionId && inActiveAccount ? resolveWorkspaceDestinationEntityItem({
        href: buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: props.scope.serverId }, discussionId } }),
        scope: props.scope, catalog: undefined,
    }) : null, [discussionId, inActiveAccount, props.scope]);
    // C4 capture-review composition consumes this controller; it owns no graph or save path here.
    const lifecycleActions = React.useMemo<readonly PageHeaderMenuAction[]>(() => discussion ? [
        { id: 'save-as-pattern', title: t('workflows.start.capture.title'), testID: 'discussion-save-as-pattern',
            disabled: !props.accountLifetime.isCurrent(), onSelect: () => patternCapture.open() },
        ...(mentionItem ? [{ id: 'mentionInComposer', title: t('entityDragDrop.composer.mentionInComposer'), testID: 'discussion-mention-in-composer',
            onSelect: async () => { await mentionInComposer(mentionItem, discussion.title ?? t('session.collaboration.discussion.encryptedTitle')); } }] : []),
        ...(discussion.capabilities.rename ? [{ id: 'rename', title: t('session.collaboration.discussion.rename'), disabled: mutationsDisabled, onSelect: () => setRename(discussion.title ?? '') }] : []),
        ...(discussion.capabilities.archive ? [{ id: 'archive', title: t('session.collaboration.discussion.archive'), disabled: mutationsDisabled, onSelect: () => lifecycle('archive') }] : []),
        ...(discussion.capabilities.restore ? [{ id: 'restore', title: t('session.collaboration.discussion.restore'), disabled: mutationsDisabled, onSelect: () => lifecycle('restore') }] : []),
        // DISC-17: this Discussion's own check-in, after the lifecycle rows (its own kind, so the menu divides them).
        ...(checkInAction && discussion.archivedAt === null ? [{ ...checkInAction, disabled: checkInAction.disabled || mutationsDisabled }] : []),
    ] : [], [checkInAction, discussion, lifecycle, mentionInComposer, mentionItem, mutationsDisabled, patternCapture.open, props.accountLifetime]);
    // Storage (storage-view lab scene 5 A): Details shows it as a row; a header "…" without Details pushes its page.
    const storageMenuAction = React.useMemo<PageHeaderMenuAction | null>(() => discussionId ? {
        id: 'storage', title: t('artifacts.browser.storageView.title'), testID: 'discussion-storage',
        onSelect: () => router.push(buildDiscussionStorageRouteHref({ serverId: props.scope.serverId, discussionId }) as Href),
    } : null, [discussionId, props.scope.serverId, router]);
    const menuLifecycleActions = storageMenuAction ? [...lifecycleActions, storageMenuAction] : lifecycleActions;
    // The thread's loaded messages name its files there, by each stored file's message triple.
    const storageAuthorLabel = React.useCallback((message: DiscussionStorageMessage) => (message.authorAccountId ? resolveAccountLabel(message.authorAccountId) : null)
        ?? resolveDiscussionMessageAuthorLabel(message, viewer), [resolveAccountLabel, viewer]);
    const storageSource = React.useMemo<DiscussionStorageSource | null>(() => discussionId ? { scope: props.scope, discussionId,
        ownerAccountId: discussion?.ownerAccountId ?? null, title: discussion?.title ?? null, messages, authorLabel: storageAuthorLabel } : null,
    [discussion?.ownerAccountId, discussion?.title, discussionId, messages, props.scope, storageAuthorLabel]);

    const displayMessages = React.useMemo<readonly DiscussionDisplayMessage[]>(() => {
        if (hasMoreNewer || !discussionId || !mutation?.content || mutation.status === 'observed_success'
            || messages.some(message => message.localId === mutation.localId)) return historyMessages;
        return [...historyMessages, {
            id: mutation.localId,
            discussionId,
            localId: mutation.localId,
            seq: (messages.at(-1)?.seq ?? thread?.messageSeq ?? 0) + 1,
            authorAccountId: props.scope.accountId,
            // Authored as the confirmed row will be (same face and name), so confirmation changes nothing visible.
            accountActor: { v: 1, accountId: props.scope.accountId, profile: viewerProfile },
            producerV1: null,
            content: mutation.content,
            mentionedAccountIds: [...(mutation.mentionedAccountIds ?? [])],
            createdAt: 0,
        }];
    }, [hasMoreNewer, historyMessages, messages, mutation, props.scope.accountId, discussionId, thread?.messageSeq, viewerProfile]);
    const sourceSubagents = props.source?.activity.subagents ?? NO_SOURCE_SUBAGENTS;
    const readSourceExecutionRunEntry = props.source?.activity.readExecutionRunEntry ?? readNoSourceExecutionRunEntry;
    const [previousMessageLabels] = React.useState<{ current: ReadonlyMap<string, DiscussionMessageLabelProjection> }>(() => ({ current: new Map<string, DiscussionMessageLabelProjection>() }));
    const messageLabels = React.useMemo(() => {
        const next = projectDiscussionMessageLabels(displayMessages, { account: resolveAccountLabel, session: resolveSessionLabel }, previousMessageLabels.current);
        previousMessageLabels.current = next;
        return next;
    }, [displayMessages, resolveAccountLabel, resolveSessionLabel]);
    const previousWorkflowMessageRunIdsRef = React.useRef<readonly string[]>(NO_MESSAGE_IDS);
    const workflowMessageRunIds = React.useMemo(() => {
        if (managedRuns.runs.length === 0) {
            previousWorkflowMessageRunIdsRef.current = NO_MESSAGE_IDS;
            return NO_MESSAGE_IDS;
        }
        const referenced = new Set(messages.flatMap(message => {
            const workflow = resolveDiscussionWorkflowAttribution(message);
            return workflow ? [workflow.runId] : [];
        }));
        const next = managedRuns.runs.filter(run => referenced.has(run.id)).map(run => run.id);
        const prev = previousWorkflowMessageRunIdsRef.current;
        if (prev.length === next.length && prev.every((id, index) => id === next[index])) return prev;
        const published = next.length === 0 ? NO_MESSAGE_IDS : next;
        previousWorkflowMessageRunIdsRef.current = published;
        return published;
    }, [managedRuns.runs, messages]);
    const workflowInvocations = useWorkflowInlineRunInvocations({ runIds: workflowMessageRunIds, accountLifetime: props.accountLifetime, enabled: threadViewed });
    const workflowRunsById = React.useMemo(() => new Map(managedRuns.runs.map(run => [run.id, run])), [managedRuns.runs]);
    const previousWorkflowRoundsRef = React.useRef<readonly ReturnType<typeof projectDiscussionWorkflowRounds>[number][]>([]);
    const workflowRounds = React.useMemo(() => {
        const previous = previousWorkflowRoundsRef.current;
        if (managedRuns.runs.length === 0) {
            if (previous.length === 0) return previous;
            previousWorkflowRoundsRef.current = [];
            return previousWorkflowRoundsRef.current;
        }
        const next = managedRuns.runs.flatMap(run => {
            const invocations = workflowInvocations.byRunId.get(run.id);
            if (!invocations || invocations.length === 0) return [];
            return projectDiscussionWorkflowRounds(
                { run, messages: displayMessages, invocations },
                previous,
            );
        });
        if (next.length === previous.length && next.every((round, index) => round === previous[index])) {
            return previous;
        }
        previousWorkflowRoundsRef.current = next;
        return next;
    }, [displayMessages, managedRuns.runs, workflowInvocations.byRunId]);
    const dataKey = React.useMemo(() => `discussion:${JSON.stringify([props.scope.serverId, props.scope.accountId, discussionId])}`, [props.scope.accountId, props.scope.serverId, discussionId]);
    // As a Session's transcript does: when the composer's inset under the thread changes (it measures after the
    // thread first settles on a phone), the list re-holds its end, so the last message clears the composer.
    const transcriptListRef = React.useRef<TranscriptListShellRef<DisplayTimelineItem> | null>(null);
    // Take over the renderer's end hold after the newest history has replaced the linked window.
    React.useLayoutEffect(() => {
        if (returnedToNewest) void transcriptListRef.current?.scrollToEnd?.({ animated: false });
    }, [returnedToNewest]);
    const composerInsetChanged = React.useCallback(() => { transcriptListRef.current?.notifyViewportGeometryChanged?.(); }, []);
    const previousTimelineItems = React.useRef<Readonly<{ dataKey: string; items: readonly DiscussionTimelineItem<DiscussionDisplayMessage>[] }> | null>(null);
    const threadItems = React.useMemo(() => {
        const previous = previousTimelineItems.current?.dataKey === dataKey ? previousTimelineItems.current.items : [];
        const next = discussionId ? buildDiscussionTimelineItems({ serverId: props.target.address.serverId, discussionId, messages: displayMessages, subagents: sourceSubagents, readExecutionRunEntry: readSourceExecutionRunEntry, workflowRuns: managedRuns.runs, workflowRunAnswerIds: publishedByRun, workflowRounds, messageLabels }, previous) : [];
        previousTimelineItems.current = { dataKey, items: next };
        return next;
    }, [dataKey, displayMessages, managedRuns.runs, workflowRounds, messageLabels, props.target.address.serverId, discussionId, publishedByRun, readSourceExecutionRunEntry, sourceSubagents]);
    const crewInvitations = React.useMemo(() => roster ? projectDiscussionCrewInvitations({ participants: roster.participants, messages: historyMessages, hasMoreOlder }) : [],
        [hasMoreOlder, historyMessages, roster]);
    // Participants can arrive when the thread is on screen already. The header names the agents then, and their line waits
    // for the thread's next change, so nothing a person reads moves. Whoever just invited them sees it at once.
    const lastSeq = messages.at(-1)?.seq ?? null;
    const shownWithoutRoster = React.useRef<Readonly<{ dataKey: string; lastSeq: number | null; roster: typeof roster }> | null>(null);
    const invitedHere = React.useRef<string | null>(null);
    if (queuedAgents.length > 0) invitedHere.current = dataKey;
    const invitationsWait = React.useMemo(() => {
        if (lastSeq === null || invitedHere.current === dataKey) return false;
        const shown = shownWithoutRoster.current;
        if (!roster) shownWithoutRoster.current = { dataKey, lastSeq, roster: null };
        else if (shown?.dataKey === dataKey && shown.roster === null) shownWithoutRoster.current = { dataKey, lastSeq, roster };
        const current = shownWithoutRoster.current;
        return roster !== null && current?.dataKey === dataKey && current.roster === roster && current.lastSeq === lastSeq;
    }, [dataKey, lastSeq, roster]);
    const crewGroups = useDiscussionCrewGroups(roster, props.scope);
    // Only whoever invited a Crew reads which one it is, so only they see it behind the field.
    const composerCrews = React.useMemo(() => {
        const crews = new Map<string, DiscussionComposerCrewGroup['members'][number][]>();
        for (const row of roster?.participants ?? []) {
            if (!('launch' in row) || !isDiscussionCrewParticipantLaunch(row.launch)) continue;
            const recipient: DiscussionDraftRecipientV2 = row.sessionId ? { kind: 'session', sessionId: row.sessionId } : row.participant;
            const members = crews.get(row.launch.crewId) ?? [];
            members.push({ id: discussionRecipientKey(recipient), sessionId: row.sessionId, mark: recipientIcon(recipient) });
            crews.set(row.launch.crewId, members);
        }
        return [...crews].flatMap(([crewId, members]): DiscussionComposerCrewGroup[] => {
            const name = crewGroups.get(crewId)?.name;
            return name === undefined ? [] : [{ crewId, name, members }];
        });
    }, [crewGroups, recipientIcon, roster?.participants]);
    const items = React.useMemo(() => placeDiscussionCrewInvitations(placeDiscussionMadeTasks<DiscussionDisplayMessage>(threadItems, linkedTasks.filter(task => task.mine)), invitationsWait ? [] : crewInvitations),
        [crewInvitations, invitationsWait, linkedTasks, threadItems]);
    const activityRows = props.itemActivity?.rows;
    const displayedItems = React.useMemo(() => placeItemDiscussionActivity(items, activityRows), [items, activityRows]);
    const linkedItemIndex = React.useMemo(() => messageId ? items.findIndex(item =>
        item.kind === 'human_message' ? item.message.id === messageId
            : item.kind === 'workflow_round' && item.rows.some(row => row.message.id === messageId)) : -1,
    [items, messageId]);
    const linkedItem = items[linkedItemIndex];
    const pageRevealKey = embeddedItemThread && linkedItem ? extractDiscussionTimelineItemKey(linkedItem) : undefined;
    // The conversation reveals a linked message once, and again if a Workflow round takes it in.
    const revealedMessage = React.useRef<Readonly<{ id: string; inRound: boolean }> | null>(null);
    React.useEffect(() => {
        if (embeddedItemThread) return;
        if (!messageId) {
            revealedMessage.current = null;
            return;
        }
        const revealed = revealedMessage.current?.id === messageId ? revealedMessage.current : null;
        if (revealed?.inRound || !linkedItem) return;
        const index = linkedItemIndex;
        const item = linkedItem;
        const round = item.kind === 'workflow_round' ? item : null;
        if (revealed && !round) return;
        revealedMessage.current = { id: messageId, inRound: round !== null };
        // A round can be taller than the screen: aim at the reply's place in it, not at the round's middle.
        const viewPosition = round ? (round.rows.findIndex(row => row.message.id === messageId) + 0.5) / round.rows.length : 0.5;
        if (round || index < items.length - 1) void transcriptListRef.current?.scrollToIndex({ index, animated: false, viewPosition });
    }, [embeddedItemThread, items.length, linkedItem, linkedItemIndex, messageId]);
    // C7: a shared Bot's outward request waits in the thread that asked, under the Bot's reply to that
    // ask (or the ask itself while the Bot is blocked on it), joined by the request's admitted cause.
    const requesterApprovals = useDiscussionRequesterApprovals(discussionAddress, mentionedSessionAddresses);
    const [previousApprovalPlacement] = React.useState<{ current: ReadonlyMap<string, ReadonlyArray<ReturnType<typeof useDiscussionRequesterApprovals>[number]>> }>(() => ({ current: new Map() }));
    const requesterApprovalsByMessage = React.useMemo(() => {
        const next = placeDiscussionRequesterApprovals(displayMessages, requesterApprovals, previousApprovalPlacement.current);
        previousApprovalPlacement.current = next;
        return next;
    }, [displayMessages, requesterApprovals]);
    const discussionReturnHref = React.useMemo(() => discussionId ? buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: props.target.address.serverId }, discussionId } }) : '', [props.target.address.serverId, discussionId]);
    const messageTimelineItems = React.useMemo(() => items.flatMap(item => item.kind === 'workflow_round' ? [...item.rows] : [item]), [items]);
    const proposalSelections = React.useMemo(() => docProposalSelections(messageTimelineItems.flatMap(item =>
        item.kind === 'human_message' ? [item.message] : [])), [messageTimelineItems]);
    const messageGroupStarts = React.useMemo(() => new Set(messageTimelineItems.flatMap((item, index) => {
        if (item.kind !== 'human_message') return [];
        const previous = messageTimelineItems[index - 1];
        return embeddedItemThread || previous?.kind !== 'human_message' || startsDiscussionMessageGroup(item.message, previous.message)
            ? [item.message.id]
            : [];
    })), [embeddedItemThread, messageTimelineItems]);
    // A quiet line keeps its distance from the speaker after it, as two speakers do.
    const linesBeforeSpeaker = React.useMemo(() => new Set<unknown>(items.filter((item, index) =>
        item.kind === 'made_task' && (items[index + 1]?.kind === 'human_message' || items[index + 1]?.kind === 'workflow_round'))), [items]);
    // A passage is quoted where talk about it starts; replies and suggestions on the same passage don't repeat it.
    const repeatedPassages = React.useMemo(() => {
        const repeated = new Set<string>();
        let shown: DocPassageRefV1 | null = null;
        for (const item of messageTimelineItems) {
            if (item.kind !== 'human_message') continue;
            const passage = readDiscussionContentPassage(item.message.content);
            if (passage && shown && isSameDocPassage(passage, shown)) repeated.add(item.message.id);
            shown = passage;
        }
        return repeated;
    }, [messageTimelineItems]);
    // An answer that was given without what was said after its question: the only one that says what it read.
    const answersBeforeLaterMessages = React.useMemo(() => {
        const answers = new Set<string>();
        let previous: DiscussionDisplayMessage | undefined;
        for (const item of messageTimelineItems) {
            if (item.kind !== 'human_message') continue;
            if (answeredWithoutLaterDiscussionMessages(item.message, previous)) answers.add(item.message.id);
            previous = item.message;
        }
        return answers;
    }, [messageTimelineItems]);
    // "Send to <Session>" stands under the newest answer only; every other answer keeps it in its ⋯.
    const newestSendableAnswerId = React.useMemo(() => messageTimelineItems.reduce<string | null>((newest, item) =>
        item.kind === 'human_message' && canSendDiscussionReply(item.message, replySendSessionId) ? item.message.id : newest, null),
    [messageTimelineItems, replySendSessionId]);
    // A suggestion a later one on the same Doc replaced is history: it no longer asks its author to redo it.
    const supersededProposals = React.useMemo(() => {
        const proposals = messageTimelineItems.flatMap(item => item.kind === 'human_message' && item.message.content
            && isDiscussionDocEditProposalContentV1(item.message.content)
            ? [{ id: item.message.id, seq: item.message.seq, docArtifactId: item.message.content.proposal.target.ref.artifactId }] : []);
        const current = selectCurrentDocEditProposalsV1(proposals, proposal => proposal.docArtifactId);
        return new Set(proposals.filter(proposal => current.get(proposal.docArtifactId) !== proposal).map(proposal => proposal.id));
    }, [messageTimelineItems]);
    const runSessionId = props.source?.address.sessionId;
    const { openDetailsTab } = pane;
    const openRun = React.useCallback((item: Extract<DiscussionTimelineItem, { kind: 'agent_activity_reference' }>) => {
        const runId = item.entry.runId ?? item.subagent.runRef?.runId;
        if (!runId || !runSessionId) return;
        const { title } = resolveSessionAgentActivityPresentation({ entry: item.entry, subagent: item.subagent });
        const tab = createExecutionRunDetailsTab(runId, undefined, title);
        openDetailsTab({ ...tab, resource: { ...tab.resource, sessionId: runSessionId } }, { intent: 'preview' });
    }, [openDetailsTab, runSessionId]);
    const askAgentAboutSelection = React.useCallback((selected: ReadonlyArray<TranscriptSelectionToolbarMessage>) => {
        const prepared = prepareSelection(selected);
        if (!prepared || !props.source) return;
        const source = { ...prepared.source, draftCorrelationId: randomUUID() };
        pane.openDetailsTab(createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab({
            source,
            sessionId: props.source.address.sessionId,
            initialText: prepared.text,
        }), { intent: 'preview', start: true });
    }, [pane, prepareSelection, props.source]);
    type PreparedSelectionHandoff = NonNullable<ReturnType<typeof prepareSelection>>;
    const [selectionHandoffRetry, setSelectionHandoffRetry] = React.useState<PreparedSelectionHandoff | null>(null);
    const [selectionHandoffRetrying, setSelectionHandoffRetrying] = React.useState(false);
    const selectionHandoffInFlight = React.useRef<Promise<void> | null>(null);
    const performSelectionHandoff = React.useCallback(async (prepared: PreparedSelectionHandoff) => {
        const source = props.source;
        if (!source?.canSendToSession) return;
        if (selectionHandoffInFlight.current) {
            await selectionHandoffInFlight.current;
            return;
        }
        const operation = sendDiscussionSelectionToSession({
            sessionId: source.address.sessionId,
            serverId: source.address.serverId,
            selectedText: prepared.text,
            source: prepared.source,
            template: sendTemplate,
            sourceSessionName: null,
            appendToDraft: appendSessionDraftText,
            revealPrimaryComposer: device === 'phone' || props.standaloneSurface
                ? () => router.replace(buildScopedSessionRouteHref(source.address) as Href)
                : pane.closeDetails,
            focusPrimaryComposer: () => requestRegisteredSessionComposerFocus(source.address),
        }).then(() => undefined);
        selectionHandoffInFlight.current = operation;
        try {
            await operation;
        } finally {
            if (selectionHandoffInFlight.current === operation) {
                selectionHandoffInFlight.current = null;
            }
        }
    }, [device, pane.closeDetails, props.source, props.standaloneSurface, router, sendTemplate]);
    const canAskAgent = discussion?.capabilities.askAgent === true && props.source?.canLaunchExecutionRuns === true;
    const canMakeTask = useAppShellPluginUiProjection(view =>
        areServerAccountScopesEqual(view.accountLifetime?.scope, props.scope)
        // The draft opens in Tasks. Its own Action isn't in this projection: page-opening Actions load when they are used.
        && view.destinationSurfacePlacements?.some(page =>
            page.pluginId === makeDiscussionTaskAction.pluginId && page.descriptorId === 'tasks') === true,
    props.active && discussion !== null);
    const taskExecutionOptions = React.useMemo(() => taskOpenSurface
        ? { executorOptions: { contributedActionOpenSurface: taskOpenSurface } } : undefined, [taskOpenSurface]);
    const taskExecution = useMountedActionExecution(canMakeTask ? props.scope : null, taskExecutionOptions);
    const discussionTitleForDraft = discussion?.title;
    // What the floating selection bar covers of the thread's end, kept as end room so the last message scrolls clear of it.
    const [selectionBarRoom, setSelectionBarRoom] = React.useState(0);
    const makeTaskFromSelection = React.useCallback(async (selected: ReadonlyArray<TranscriptSelectionToolbarMessage>) => {
        // The Task is read by others and by agents, where "You" would be somebody else: the writer stands there by name.
        const prepared = prepareSelection(selected, (accountId) => {
            const own = accountId === props.scope.accountId ? participantProfiles.accounts.get(accountId) : undefined;
            if (accountId !== props.scope.accountId) return resolveAccountLabel(accountId);
            return (own && resolveAccountActorWrittenName(own)) ?? resolveAccountActorWrittenName(viewer);
        });
        if (!prepared) return false;
        try {
            const result = await taskExecution.execute('action.invoke', {
                action: makeDiscussionTaskAction,
                input: { ...(taskDetailsTarget ? { detailsTarget: taskDetailsTarget } : {}), originDiscussion: {
                    serverId: prepared.source.serverId,
                    discussionId: prepared.source.discussionId,
                    ...(discussionTitleForDraft == null ? {} : { title: discussionTitleForDraft }),
                    ...(roster == null ? {} : {
                        participantAccountIds: collectDiscussionRosterPeopleAccountIds(roster.ownerAccountId, roster.grants, props.scope.accountId),
                        ...(roster.grants.some(({ principal }) => principal.kind === 'team' || principal.kind === 'group')
                            ? { hasCollectiveGrant: true } : {}),
                    }),
                    quotes: prepared.entries.map(({ id, label, text, authorAccountId }) => ({
                        messageId: id, author: label, text,
                        ...(authorAccountId === undefined ? {} : { authorAccountId }),
                    })),
                } },
            }, { retainEffectResult: true });
            if (result.ok && result.result && typeof result.result === 'object'
                && 'status' in result.result && result.result.status === 'applied') return true;
        } catch {
            // The mounted executor can throw when its client action no longer has a destination.
        }
        if (taskExecution.isCurrent()) Modal.alert(t('common.error'), t('session.collaboration.discussion.selection.makeTaskError'));
        return false;
    }, [discussionTitleForDraft, participantProfiles.accounts, prepareSelection, props.scope.accountId, resolveAccountLabel, roster, taskDetailsTarget, taskExecution.execute, taskExecution.isCurrent, viewer]);
    const selectionActions = React.useMemo<readonly TranscriptSelectionToolbarAction[]>(() => [
        ...(canAskAgent ? [{ testID: 'session-discussion-selection-ask-agent', label: t('session.collaboration.discussion.selection.askAgent'), primary: !canMakeTask, onPress: askAgentAboutSelection }] : []),
        ...(canMakeTask ? [{ testID: 'session-discussion-selection-make-task', label: t('session.collaboration.discussion.selection.makeTask'), icon: 'list-checks' as const, primary: true, onPress: makeTaskFromSelection }] : []),
    ], [askAgentAboutSelection, canAskAgent, canMakeTask, makeTaskFromSelection]);
    const sendSelectionToComposer = React.useCallback(async (selected: ReadonlyArray<TranscriptSelectionToolbarMessage>) => {
        const prepared = prepareSelection(selected);
        if (!prepared) return;
        try {
            await performSelectionHandoff(prepared);
            setSelectionHandoffRetry(null);
        } catch {
            setSelectionHandoffRetry(prepared);
        }
    }, [performSelectionHandoff, prepareSelection]);
    const retrySelectionHandoff = React.useCallback(async () => {
        if (!selectionHandoffRetry || selectionHandoffRetrying) return;
        setSelectionHandoffRetrying(true);
        try {
            await performSelectionHandoff(selectionHandoffRetry);
            setSelectionHandoffRetry(null);
        } catch {
            // The immutable prepared selection stays available for another explicit retry.
        } finally {
            setSelectionHandoffRetrying(false);
        }
    }, [performSelectionHandoff, selectionHandoffRetry, selectionHandoffRetrying]);
    const observation = React.useMemo(() => createWebDomScrollObservation(), []);
    // A conversation the reader writes into: the transcript's frame with its jump to the newest message.
    const openedAtComment = !embeddedItemThread && messageId !== undefined;
    // Keep an underfilled linked comment at the top as replies are appended below it.
    const frame = React.useMemo(() => resolveConversationTranscriptListShellFrame({
        platformOS: Platform.OS,
        shortContentAt: openedAtComment ? 'start' : undefined,
    }), [openedAtComment]);
    const read = React.useMemo(() => createDiscussionVisibleReadController({
        writeCursor: (seq) => repository.setReadState(discussionId!, seq),
    }), [discussionId, repository]);
    React.useEffect(() => read.updateEligibility({
        activeAndVisible: threadViewed,
        lastReadSeq: discussion?.lastReadSeq ?? null,
    }), [discussion?.lastReadSeq, read, threadViewed, thread?.status]);
    // The rows the list last reported on screen. Readability can change while a row
    // stays visible (a locked placeholder opens once the Discussion key arrives), which
    // produces no new viewability callback, so admission is re-evaluated from here.
    const [visibleStandaloneMessageIds, setVisibleMessageIds] = React.useState<ReadonlySet<string>>(() => new Set());
    const [visibleRoundMessageIds, setVisibleRoundMessageIds] = React.useState<Readonly<Record<string, readonly string[]>>>({});
    const reportVisibleMessageIds = React.useCallback((key: string, ids: readonly string[] | null) => {
        setVisibleRoundMessageIds(previous => {
            const known = previous[key];
            if (ids !== null && known?.length === ids.length && ids.every((id, index) => id === known[index])) return previous;
            if (ids === null) {
                if (known === undefined) return previous;
                const next = { ...previous };
                delete next[key];
                return next;
            }
            return { ...previous, [key]: ids };
        });
    }, []);
    const reportVisiblePageMessage = React.useCallback((id: string, visible: boolean) => {
        reportVisibleMessageIds(id, visible ? [id] : null);
    }, [reportVisibleMessageIds]);
    const visibleMessageIds = React.useMemo(() => new Set([...visibleStandaloneMessageIds, ...Object.values(visibleRoundMessageIds).flat()]), [visibleRoundMessageIds, visibleStandaloneMessageIds]);
    const onVisible = React.useCallback((info: Readonly<{ viewableItems: readonly ViewToken<DisplayTimelineItem>[] }>) => {
        const nextIds = info.viewableItems.flatMap((token) => (
            token.isViewable !== false && token.item?.kind === 'human_message' ? [token.item.message.id] : []
        ));
        setVisibleMessageIds((previous) => {
            if (previous.size === nextIds.length && nextIds.every((id) => previous.has(id))) return previous;
            return new Set(nextIds);
        });
    }, []);
    const previousShownProposalDocsRef = React.useRef<readonly string[]>(NO_MESSAGE_IDS);
    const shownProposalDocs = React.useMemo(() => {
        const next = threadViewed
            ? [...new Set(messages.flatMap(message => visibleMessageIds.has(message.id)
                && message.content && isDiscussionDocEditProposalContentV1(message.content)
                // An accepted receipt needs the same current-Doc fact as an open card so its restore
                // eligibility is derived before Undo is offered on a cold Discussion mount.
                && message.docEditProposalDispositionV1?.state !== 'declined'
                    ? [message.content.proposal.target.ref.artifactId] : []))]
            : [];
        const prev = previousShownProposalDocsRef.current;
        if (prev.length === next.length && prev.every((id, index) => id === next[index])) return prev;
        const published = next.length === 0 ? NO_MESSAGE_IDS : next;
        previousShownProposalDocsRef.current = published;
        return published;
    }, [messages, threadViewed, visibleMessageIds]);
    const [proposalDocReads, setProposalDocReads] = React.useState<Readonly<Record<string, ProposalDocObservation>>>({});
    const reportProposalDocRead = React.useCallback<ReportProposalDocRead>((artifactId, client, read) => {
        setProposalDocReads(previous => {
            if (read === null) {
                if (previous[artifactId]?.client !== client) return previous;
                const next = { ...previous };
                delete next[artifactId];
                return next;
            }
            if (previous[artifactId]?.client === client && previous[artifactId]?.read === read) return previous;
            return { ...previous, [artifactId]: { client, read } };
        });
    }, []);
    const readProposalDoc = (artifactId: string): AdmittedDocRead => {
        const entry = proposalDocReads[artifactId];
        return shownProposalDocs.includes(artifactId) && entry?.client === proposalClient ? entry.read : LOADING_PROPOSAL_DOC;
    };
    // Only a real name speaks for the Run; an unnamed or unreadable one falls back to "Workflow run" in the row.
    const workflowRunLabel = (runId: string): string | null => {
        const name = resolveWorkflowRunDisplayName(managedRuns.metadataByRunId?.[runId]);
        return name.kind === 'name' ? formatWorkflowRunDisplayName(name) : null;
    };
    // The viewport caches cells, not just messages. Its explicit non-item inputs
    // must deliver real access/approval/label changes even when history is unchanged.
    // Rows still receive narrow props, so waking a cell need not rerender its Markdown.
    const plainItemReply = isPlainItemDiscussion(discussion);
    const ownSessionMachineId = React.useCallback((sessionId: string): string | null => {
        const index = rosterSessionAddresses.findIndex(address => address.sessionId === sessionId);
        const address = rosterSessionAddresses[index];
        return address && isSessionVisible(address) ? rosterOwnMachineIds[index] ?? null : null;
    }, [isSessionVisible, rosterOwnMachineIds, rosterSessionAddresses]);
    // This person's own Session, invited later, has no key to an encrypted Discussion where another person's computer keeps it without their sign-in.
    const waitingSessions = React.useMemo(() => discussion?.encryptionMode !== 'e2ee' ? [] : [...new Set(messages.flatMap(message =>
        message.participantDeliveryV1?.flatMap(delivery => delivery.disposition === 'pending' ? [delivery.participantSessionId] : []) ?? []))].flatMap(sessionId => {
        if (!roster?.participants.some(row => row.participant.kind === 'session' && row.participant.sessionId === sessionId && !('hasKey' in row))) return [];
        const machineId = ownSessionMachineId(sessionId);
        return machineId ? [{ sessionId, machineId }] : [];
    }), [discussion?.encryptionMode, messages, ownSessionMachineId, roster]);
    // Such a computer can't ask for the approval of a draft either: the answer waits with its question.
    const draftingSessions = React.useMemo(() => roster?.participants.flatMap(row => {
        const sessionId = row.answerPolicy === 'drafts_for_approval' ? discussionParticipantSessionId(row) : null;
        const machineId = sessionId ? ownSessionMachineId(sessionId) : null;
        return sessionId && machineId ? [{ sessionId, machineId }] : [];
    }) ?? [], [ownSessionMachineId, roster]);
    const waitingMachines = useMachineListForServer(props.scope.serverId, waitingSessions.length > 0 || draftingSessions.length > 0, true, 'launch');
    const onRestrictedMachine = (sessions: typeof draftingSessions) => sessions.flatMap(({ sessionId, machineId }) =>
        isForeignMachineRestricted(waitingMachines?.find(machine => machine.id === machineId), props.scope.accountId) ? [sessionId] : []);
    const sessionsWithoutKey = React.useMemo(() => onRestrictedMachine(waitingSessions), [props.scope.accountId, waitingMachines, waitingSessions]);
    const restrictedDraftingSessions = React.useMemo(() => onRestrictedMachine(draftingSessions), [draftingSessions, props.scope.accountId, waitingMachines]);
    const waitingAnswer = useWaitingSessionAnswer({ scope: props.scope, discussionId: discussion && discussion.archivedAt === null ? discussion.id : null,
        sessionIds: restrictedDraftingSessions, messages, active: threadViewed && !accessRevoked, repository });
    const stoppedMembers = React.useMemo(() => {
        const held = new Set(messages.flatMap(message => message.participantDeliveryV1?.flatMap(delivery =>
            delivery.disposition === 'held' ? [delivery.participantSessionId] : []) ?? []));
        const rows = held.size === 0 ? [] : roster?.participants.flatMap(row => 'sessionId' in row && row.crewInvitation && row.sessionId && held.has(row.sessionId)
            ? [[row.sessionId, describeStoppedMember(labelDiscussionModelParticipant(row),
                row.invitedByAccountId === props.scope.accountId ? 'viewer'
                    : row.invitedByAccountId ? recipientLabel({ kind: 'account', accountId: row.invitedByAccountId }) : null)] as const] : []) ?? [];
        if (!rows.length && !sessionsWithoutKey.length) return NO_STOPPED_MEMBERS;
        return new Map([...rows, ...sessionsWithoutKey.map(sessionId => [sessionId, t('session.collaboration.discussion.participantWithoutKey',
            { participant: recipientLabel({ kind: 'session', sessionId }) })] as const)]);
    }, [messages, props.scope.accountId, recipientLabel, roster, sessionsWithoutKey]);
    const rowContext = React.useMemo(() => ({
        plainItemReply, linkedMessageId: messageId, phoneThread, stoppedMembers,
        requesterApprovalsByMessage, proposalDocReads, proposalClient, shownProposalDocs,
        workflowMetadata: managedRuns.metadataByRunId,
        workflowAccess: managedRuns.callerAccessByRunId,
        supportsAnotherRound: managedRuns.supportsAnotherRoundByRunId,
        retryRun: managedRuns.retry,
        workflowRoundErrors: workflowInvocations.errors,
        workflowInvocationFacts: workflowInvocations.byInvocationId,
        canReply: discussion?.archivedAt === null && discussion.capabilities.postMessages,
        viewer, mutation, source: props.source, mentionedSessionTitles, mentionedSessionAgentIds, rosterPresentations, crewGroups, clockEnabled: threadViewed && !accessRevoked,
        openQuotedMessage, replyToMessage, reviewedDocId, dismissRefusal, resolveTaskSource: taskSources.resolve, newestSendableAnswerId,
        refusedAudience: refusedPostLocalId === null ? null : reviewedAudience,
    }), [stoppedMembers, requesterApprovalsByMessage, proposalDocReads, proposalClient, shownProposalDocs,
        managedRuns.metadataByRunId, managedRuns.callerAccessByRunId, managedRuns.supportsAnotherRoundByRunId, managedRuns.retry, workflowInvocations.errors, workflowInvocations.byInvocationId,
        discussion?.archivedAt, discussion?.capabilities.postMessages, viewer, mutation, plainItemReply, props.source, mentionedSessionTitles, mentionedSessionAgentIds, rosterPresentations, crewGroups, threadViewed, accessRevoked,
        openQuotedMessage, replyToMessage, reviewedDocId, dismissRefusal, taskSources.resolve, newestSendableAnswerId, messageId, refusedPostLocalId, reviewedAudience, phoneThread]);
    // The canonical Legend adapter admits only a primitive dataVersion. Adapt
    // actual context changes to that key; do not serialize the entire history.
    const rowContextVersion = React.useRef({ context: rowContext, revision: 0 });
    if (rowContextVersion.current.context !== rowContext) {
        rowContextVersion.current = { context: rowContext, revision: rowContextVersion.current.revision + 1 };
    }
    const readableVisibleSeqs = React.useMemo(
        () => resolveReadableVisibleDiscussionSeqs({ messages, visibleMessageIds, lastReadSeq: discussion?.lastReadSeq ?? null }),
        [discussion?.lastReadSeq, messages, visibleMessageIds],
    );
    // Also re-observed when the surface itself becomes visible: rows already on screen
    // at that moment are seen then, although the list reports no new viewability.
    React.useEffect(
        () => read.observeVisibleMessageSeqs(readableVisibleSeqs),
        [read, readableVisibleSeqs, threadViewed],
    );
    const closeSurface = React.useCallback(() => {
        if (props.onClose) {
            props.onClose();
            return;
        }
        pane.closeDetails();
    }, [pane, props.onClose, props.target]);
    // Until older history is requested, an embedded page stays at its first rows.
    const [olderAskedOf, setOlderAskedOf] = React.useState<string | null>(null);
    const loadOlderMessages = React.useCallback(async () => {
        if (!discussionId) return false;
        if (embeddedItemThread) setOlderAskedOf(discussionId);
        return !embeddedItemThread && messageId
            ? repository.loadOlderMessages(discussionId, undefined, messageId)
            : repository.loadOlderMessages(discussionId);
    }, [discussionId, embeddedItemThread, messageId, repository]);
    const loadNewerMessages = React.useCallback(async () => {
        if (!threadViewed || !discussionId || !messageId) return false;
        return repository.loadNewerMessages(discussionId, messageId);
    }, [discussionId, messageId, repository, threadViewed]);
    const {
        onLayout: onHistoryLayout, onContentSizeChange: onHistoryContentSizeChange,
        onCommitLayoutEffect: onHistoryLayoutCommit, onStartReached: requestOlder, onEndReached: requestNewer, retryFailedPage,
    } = useDiscussionHistoryPagination({
        scope: JSON.stringify([dataKey, messageId]),
        active: threadViewed && !embeddedItemThread && (thread?.status === 'ready' || thread?.status === 'locked'),
        olderCursor: !embeddedItemThread && hasMoreOlder ? history.messages[0]?.seq : undefined,
        newerCursor: hasMoreNewer ? history.messages.at(-1)?.seq : undefined,
        loadOlder: loadOlderMessages,
        loadNewer: loadNewerMessages,
    });
    const retryDiscussion = React.useCallback(async () => {
        if (!discussionId) return;
        const retry = retryFailedPage();
        if (retry) {
            await retry;
            return;
        }
        await repository.refreshDiscussion(discussionId);
        if (hasMoreNewer) requestNewer();
    }, [discussionId, hasMoreNewer, repository, requestNewer, retryFailedPage]);
    const presentAccountIds = React.useMemo(() => new Set(presentViewers.map((viewer) => viewer.account.accountId)), [presentViewers]);
    const leaveDiscussion = React.useCallback(() => {
        void participantManagement.requestLeave().then((outcome) => { if (outcome?.kind === 'succeeded') closeSurface(); });
    }, [closeSurface, participantManagement.requestLeave]);
    const retryAction = React.useMemo(() => ({ label: t('session.collaboration.discussion.retry'), onPress: () => {
        void retryDiscussion();
        if (rosterStatus === 'error') void refreshRoster();
        managedRuns.retry();
    } }), [managedRuns.retry, refreshRoster, retryDiscussion, rosterStatus]);
    const phoneChrome = useDiscussionPhoneChrome(props.standaloneSurface);
    const externalComment = props.composerPresentation?.externalComment;
    const stateChrome = (node: React.ReactElement) => <>
        {props.itemActivity?.fallback}
        {externalComment ? externalComment.fallback
            : <DiscussionPhoneChrome enabled={phoneChrome} onBack={closeSurface}>{node}</DiscussionPhoneChrome>}
    </>;
    // Beside the column the page has its own rail (Participants, Agents, Details), as a Session does, and a
    // cockpit phone shows the same tabs as surfaces of its bar; the header then keeps only Invite. A phone
    // without that bar keeps them in its navigation band.
    // The header's own `⋯` carries what its pane lends (a phone group's other pages, close) after the page's rows.
    const lentMenuRows = useLentHeaderMenuRows() ?? [];
    const discussionTitle = taskTitle ?? discussion?.title ?? t('session.collaboration.discussion.encryptedTitle');
    const hasDiscussion = discussion !== null;
    const draftSidebarPanels = props.draftPresentation?.panels ?? null;
    const rightSidebarPanels = React.useMemo(() => (
        internalComposer && railHosted && hasDiscussion && discussionId ? {
            discussionParticipants: <DiscussionParticipantsPanel
                shareRef={shareRef}
                scope={props.scope}
                accountLifetime={props.accountLifetime}
                onChanged={refreshRoster}
                discussionId={discussionId}
                discussionTitle={discussionTitle}
                viewerAccountId={props.scope.accountId}
                roster={roster}
                accountActors={participantProfiles.accounts}
                presentAccountIds={presentAccountIds}
                resolveAccountLabel={resolveAccountLabel}
                onLeave={leaveDiscussion}
                management={inviteManagement}
                onLeft={closeSurface}
            />,
            discussionAgents: <DiscussionAgentsPanel
                accountLifetime={props.accountLifetime}
                serverId={props.target.address.serverId}
                roster={roster}
                management={inviteManagement}
                canManage={canManageParticipants}
            />,
            discussionDetails: storageSource ? <DiscussionDetailsPanel actions={lifecycleActions} storage={storageSource} defaultResponder={responderSetting}
                work={<DiscussionWorkGroups serverId={props.scope.serverId} discussionId={storageSource.discussionId} accountLifetime={props.accountLifetime}
                    open={props.detailsPresented} work={work} messages={messages} resolveTaskSource={taskSources.resolve}
                    onOpenTaskSource={openTaskSource} onOpenMessage={openQuotedMessage} personFace={personFace} resolveAccountLabel={resolveAccountLabel}
                    publishedByRun={publishedByRun} />} /> : null,
        } : railHosted ? draftSidebarPanels : null
    ), [
        canManageParticipants, closeSurface, discussionId, discussionTitle, draftSidebarPanels, hasDiscussion, shareRef,
        internalComposer, leaveDiscussion, lifecycleActions, inviteManagement, participantProfiles.accounts,
        presentAccountIds, props.accountLifetime, props.detailsPresented, props.scope, props.target.address.serverId, railHosted,
        refreshRoster, resolveAccountLabel, roster, storageSource, messages, openQuotedMessage, openTaskSource, taskSources.resolve, work,
        personFace, publishedByRun,
    ]);
    usePublishDiscussionRightSidebarPanels(rightSidebarPanels);
    const eligibleMessageIds = React.useMemo(
        () => selectableMessages.map(message => message.id),
        [selectableMessages],
    );
    const selectionRoleLabels = React.useMemo(() => ({
        user: t('session.collaboration.discussion.collaborator'),
        assistant: t('voiceActivity.format.assistant'),
    }), []);
    const formatSelectionText = React.useCallback(
        (selected: ReadonlyArray<TranscriptSelectionToolbarMessage>) => prepareSelection(selected)?.text ?? null,
        [prepareSelection],
    );
    const rowContextRevision = rowContextVersion.current.revision;
    const renderTimelineItemRef = React.useRef<(info: { item: DisplayTimelineItem }) => React.ReactElement | null>(() => null);
    const stableRenderTimelineItem = React.useCallback(
        (info: { item: DisplayTimelineItem }) => renderTimelineItemRef.current(info),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [rowContextRevision],
    );
    if (props.draftPresentation) return <DiscussionSurfaceFrame {...props.draftPresentation} drafting
        dataKey={dataKey} eligibleMessageIds={[]} />;
    if (thread?.errorCode === 'team_authentication_required') {
        return stateChrome(<TeamSignInRequiredCard testID="session-discussion-team-sign-in-required"
            teamId={thread.signInTeamId ?? null} serverId={props.scope.serverId} />);
    }
    if (accessRevoked) {
        const presentRefusal = (guestWords: string | null) => {
            // Without anything held here, the refusal says neither that the Discussion exists nor that it was ever shared.
            const neverHeld = thread?.status === 'revoked' && !thread.hadContent && !draft.text && !guestWords;
            const denied = <SurfaceStateCard
                testID="session-discussion-details-state"
                kind={neverHeld ? 'unavailable' : 'denied'}
                title={t(neverHeld ? 'embed.errors.unavailable' : 'sessionConversation.discussion.revokedTitle')}
                reason={t(neverHeld ? 'errors.sessionDeletedDescription' : 'sessionConversation.discussion.revokedReason')}
                action={{ label: t('sessionConversation.discussion.closeTab'), onPress: closeSurface }}
            />;
            if (!draft.text && !guestWords) return stateChrome(denied);
            const draftText = <View style={[styles.stateLine, threadColumn]}>
                {draft.text ? <DiscussionHeldDraft text={draft.text} scope={props.scope} onClose={closeSurface} /> : null}
                {guestWords ? <DiscussionHeldDraft text={guestWords} scope={props.scope} onClose={closeSurface} /> : null}
            </View>;
            if (externalComment) return <>{externalComment.fallback}{draftText}</>;
            return stateChrome(<ScrollView>{denied}{draftText}</ScrollView>);
        };
        return discussionId ? <DiscussionHeldGuestPassOn scope={props.scope} discussionId={discussionId} present={presentRefusal} />
            : presentRefusal(null);
    }
    if (!thread || thread.status === 'idle' || (thread.status === 'loading' && !discussion)) {
        return stateChrome(<SurfaceStateCard testID="session-discussion-details-state" kind="loading" title={t('sessionConversation.discussion.loadingTitle')} />);
    }
    if (!discussion || !discussionId || !attachmentReader) {
        return stateChrome(<SurfaceStateCard testID="session-discussion-details-state" {...threadReadFailureCard(thread, retryAction)} />);
    }
    // Retained content stays at full strength; a failed or offline refresh is one line under the
    // header with its Retry, never a second state over the messages.
    // With no messages to keep, a failed read is the thread's own state in its body, not a line over nothing.
    const threadReadFailed = closedToPlainAccount || (items.length === 0
        && (thread.status === 'offline' || thread.status === 'locked' || thread.status === 'error'));
    const plainAccountNotice = closedToPlainAccount
        ? presentLockedArtifact({ availability: { kind: 'locked', reason: 'plain_account' }, access: 'view' }) : null;
    const threadStaleLabel = threadReadFailed ? null : thread.status === 'offline'
        ? t('session.collaboration.discussion.offline')
        : thread.status === 'locked'
            ? t('session.access.preparing')
            : thread.status === 'error'
                ? threadReadFailureCard(thread, retryAction).reason
                : managedRuns.refreshFailed && managedRuns.phase !== 'failed'
                    ? t('session.collaboration.discussion.loadError') : null;
    const operationNotice = lifecycleFailure
        ? discussionLifecycleFailureLabel(lifecycleFailure.outcome, lifecycleFailure.operation)
        : threadStaleLabel === null && draft.status === 'offline'
            ? t('session.collaboration.discussion.offline')
            : draft.status === 'unsupported'
                ? t('sessionDrafts.status.unsupported')
                : draft.status === 'error'
                    ? t('session.collaboration.discussion.loadError')
                    : null;
    const renderMessageRow = (item: Extract<DiscussionTimelineItem<DiscussionDisplayMessage>, { kind: 'human_message' }>) => {
        const pendingMutation = item.message.localId === mutation?.localId ? mutation : null;
        const pendingMutationLabel = pendingMutation?.missingAccountIds
            ? missingParticipantsLabel(pendingMutation.missingAccountIds, resolveAccountLabel)
            : pendingMutation && mutationStatusLabel(pendingMutation, {
                plainItemReply, discussionInSession: anchorSessionId !== null,
                ...(discussion?.anchor?.kind === 'task' ? { taskCommentServerId: props.scope.serverId } : {}),
            });
        const parentMessage = item.message.replyTarget?.kind === 'message'
            ? messageById.get(item.message.replyTarget.messageId) : undefined;
        const quotedTask = item.message.replyTarget?.kind === 'task' ? taskSources.resolve(item.message.replyTarget.entry) : null;
        const labels = item.labels ?? EMPTY_DISCUSSION_MESSAGE_LABELS;
        const agentSessionId = item.message.producerV1?.kind === 'agent' ? item.message.producerV1.sessionId : null;
        const agentPresentation = agentSessionId === null ? undefined : rosterPresentations.get(agentSessionId);
        const quotedSpeaker = anchorTitle ?? t('session.collaboration.discussion.heldParticipant');
        const parentQuote = parentMessage ? readDiscussionQuotedAnswer(discussion.anchor, parentMessage) : null;
        const workflowLabel = item.message.producerV1?.kind === 'workflow'
            ? workflowRunLabel(item.message.producerV1.runId) : null;
        const workflow = resolveDiscussionWorkflowAttribution(item.message);
        const workflowRun = workflow ? workflowRunsById.get(workflow.runId) : undefined;
        const invocation = workflow
            ? workflowInvocations.byInvocationId.get(workflow.runId)?.get(workflow.invocationRecordId) : undefined;
        const asked = discussion.archivedAt === null && discussion.capabilities.postMessages && isCommittedDisplayMessage(item.message)
            ? readOpenedAskedRequest(item.message, props.scope.accountId) : null;
        const earlier = isCommittedDisplayMessage(item.message) ? readDiscussionEarlierAnswer(item.message, messages) : null;
        // It can be asked while it still answers here, once: the message that asks it again then stands under this one.
        const canLookAgain = earlier !== null && discussion.archivedAt === null && discussion.capabilities.postMessages
            && !archivedSessionIds.has(earlier.sessionId)
            && (!roster || roster.participants.some(row => discussionParticipantSessionId(row) === earlier.sessionId && discussionParticipantCanAnswerV1(row.answerPolicy)))
            && !messages.some(({ replyTarget }) => replyTarget?.kind === 'message' && replyTarget.messageId === item.message.id);
        const row = <DiscussionMessageRow
            itemThread={embeddedItemThread}
            askedRequest={asked && isCommittedDisplayMessage(item.message) && !isAnswered(item.message) ? asked : null}
            workflowRetry={workflowRun && invocation ? <DiscussionWorkflowInvocationRetry messageId={item.message.id}
                run={workflowRun} invocation={invocation} accountLifetime={props.accountLifetime}
                canEdit={canEditRun(workflowRun.id)} /> : undefined}
            message={item.message}
            earlierAnswer={earlier ? <DiscussionEarlierAnswer scope={props.scope} message={{ id: item.message.id, discussionId }} sessionId={earlier.sessionId}
                answer={{ id: earlier.answer.id, createdAt: earlier.answer.createdAt, text: textOf(earlier.answer, resolveAccountLabel, resolveSessionLabel) }}
                newer={earlier.newer} onOpenMessage={openQuotedMessage} repository={canLookAgain ? repository : undefined} /> : undefined}
            parentMessage={parentMessage}
            quotedAnswerSpeaker={item.message.seq === 1 ? quotedSpeaker : null}
            anchor={item.message.seq === 1 ? discussion.anchor : null}
            parentAuthorLabel={parentQuote && !parentQuote.remark ? quotedSpeaker : parentMessage ? resolveDiscussionMessageSpeakerLabel(parentMessage, {
                account: labels.account,
                session: resolveSessionLabel,
                agent: resolveSessionAgentLabel,
                workflowRun: workflowRunLabel,
            }, viewer) : null}
            onOpenMessage={openQuotedMessage}
            onOpenPassage={openQuotedPassage}
            onOpenGuestPassage={reviewedDocId ? openGuestPassage : undefined}
            onPassOnGuest={reviewedDocId ? passOnGuest : undefined}
            quotedTaskTitle={quotedTask?.title}
            quotedTaskCanOpen={Boolean(quotedTask?.href)}
            onOpenTaskSource={openTaskSource}
            resolveTaskSource={item.message.content && readDiscussionMessagePartsV1(item.message.content, 'preview').some(part => part.t === 'triage_entry')
                ? taskSources.resolve : undefined}
            passedOnByLabel={readDiscussionForwardedGuest(item.message) ? resolveDiscussionMessageAuthorLabel(item.message, viewer) : null}
            onReply={discussion.archivedAt === null && discussion.capabilities.postMessages
                && (publicReviewLink || !readDiscussionPublicGuest(item.message)) ? replyToMessage : undefined}
            speakerLabel={resolveDiscussionMessageSpeakerLabel(item.message, {
                account: labels.account,
                session: resolveSessionLabel,
                agent: resolveSessionAgentLabel,
                workflowRun: workflowRunLabel,
            }, viewer)}
            agentId={agentSessionId === null ? null : resolveSessionAgentId(agentSessionId)}
            agentMachineId={agentPresentation?.machineId ?? null}
            workflowRunNamed={workflowLabel !== null}
            startsGroup={messageGroupStarts.has(item.message.id)}
            repeatsPassage={repeatedPassages.has(item.message.id)}
            selectedPassage={proposalSelections.get(item.message.id)}
            supersededProposal={supersededProposals.has(item.message.id)}
            selectable={isCommittedDisplayMessage(item.message) && isSelectableDiscussionMessage(item.message) && item.message.id !== mutation?.localId}
            resolveAccountLabel={labels.account}
            resolveSessionLabel={labels.session}
            stoppedMembers={stoppedMembers}
            serverId={props.scope.serverId}
            accountLifetime={props.accountLifetime}
            proposalClient={proposalClient}
            proposalDocRead={item.message.content && isDiscussionDocEditProposalContentV1(item.message.content)
                ? readProposalDoc(item.message.content.proposal.target.ref.artifactId) : LOADING_PROPOSAL_DOC}
            viewerAccountId={props.scope.accountId}
            attributionLine={resolveDiscussionReplyAttributionLine(item.message, props.scope, { account: labels.account, session: resolveSessionLabel }, parentMessage)}
            readUpToQuestion={answersBeforeLaterMessages.has(item.message.id)}
            requesterApprovals={requesterApprovalsByMessage.get(item.message.id)}
            returnHref={discussionReturnHref}
            renderReplySend={canSendDiscussionReply(item.message, replySendSessionId) ? renderReplySend : undefined}
            replySendShown={item.message.id === newestSendableAnswerId}
            replyReturned={isDiscussionReplyReturnedTo(item.message, parentMessage, replySendSessionId)}
            replySendLabel={anchorTitle ? t('session.collaboration.discussion.secondOpinion.sendTo', { name: anchorTitle }) : t('session.collaboration.discussion.secondOpinion.sendToSession')}
            pendingMutation={pendingMutation}
            pendingMutationLabel={pendingMutationLabel}
            onRetryMutation={repository.retry}
            onRetryDelivery={isCommittedDisplayMessage(item.message) && repository.canRetryDelivery(item.message, roster)
                ? repository.retryDelivery : undefined}
            onDismissMutation={pendingMutation ? dismissRefusal : undefined}
            audienceReview={pendingMutation && pendingMutation.localId === refusedPostLocalId ? <DiscussionAudienceReview
                audience={reviewedAudience} viewerAccountId={props.scope.accountId} onRetry={retryAudience}
                onSend={receipt => void retryReviewedAudience(receipt)} onEdit={dismissRefusal} /> : undefined}
            onInviteMissing={canManageParticipants ? inviteMissing : undefined}
            clockEnabled={presenceEligible}
            attachmentReader={attachmentReader}
            onMutateReaction={discussion.archivedAt === null ? mutateMessageReaction : undefined}
        />;
        return embeddedItemThread && isCommittedDisplayMessage(item.message)
            ? <DiscussionPageMessage id={item.message.id} onVisible={reportVisiblePageMessage}>{row}</DiscussionPageMessage>
            : row;
    };
    const participantsPopover = (
        <DiscussionParticipantsPopover
            shareRef={shareRef}
            scope={props.scope}
            accountLifetime={props.accountLifetime}
            onChanged={refreshRoster}
            discussionId={discussionId}
            discussionTitle={discussionTitle}
            serverId={props.target.address.serverId}
            viewerAccountId={props.scope.accountId}
            roster={roster}
            accountActors={participantProfiles.accounts}
            presentAccountIds={presentAccountIds}
            resolveAccountLabel={resolveAccountLabel}
            onLeave={leaveDiscussion}
            management={inviteManagement}
            canManage={discussion.capabilities.manageAccess && discussion.archivedAt === null}
            onLeft={closeSurface}
        />
    );
    const headerActions = <View style={styles.headerActions} ref={railHosted && !phoneChrome ? patternCaptureAnchorRef : undefined} collapsable={false}>
        {canManageParticipants ? <DiscussionInviteButton
            openRef={inviteRef}
            itemReaders={shareRef?.kind === 'artifact' || shareRef?.kind === 'publicReview'}
            scope={props.scope}
            accountLifetime={props.accountLifetime}
            roster={roster}
            management={inviteManagement}
            discussionId={discussionId}
            discussionTitle={discussionTitle}
            onChanged={refreshRoster}
        /> : null}
        {railHosted ? null : participantsPopover}
    </View>;
    // Who is in it and who can read it: the same facts and faces in the phone's band and the header of a wide page.
    const rosterSummary = roster ? summarizeDiscussionRoster(roster, props.scope.accountId) : null;
    // The People surface explains audiences beyond the Discussion roster.
    const rosterFacts = rosterSummary && !shareRef ? {
        who: { key: 'roster', text: formatDiscussionRosterLine(rosterSummary), testID: 'session-discussion-roster' },
        audience: { key: 'audience', icon: rosterSummary.inherited ? 'users' as const : 'lock' as const,
            text: t(rosterSummary.inherited ? 'session.collaboration.discussion.participants.teamCanRead' : 'session.collaboration.discussion.participants.invitedOnly') },
    } : null;
    const rosterFaces = shareRef ? null : roster ? <DiscussionRosterFaces roster={roster} serverId={props.scope.serverId} accountActors={participantProfiles.accounts}
        viewerAccountId={props.scope.accountId} accessibilityLabel={rosterFacts?.who.text ?? t('session.collaboration.discussion.participants.title')} />
        : summaryParticipants.accountIds.length === 0 ? null : <DiscussionRosterFaces members={summaryParticipants} serverId={props.scope.serverId} accountActors={participantProfiles.accounts}
            viewerAccountId={props.scope.accountId} accessibilityLabel={t('session.collaboration.discussion.participants.title')} />;
    // A phone folds the header into its one navigation band; the way back to the source moves into ⋯.
    const anchorOpen = anchorFact && anchorFact.kind !== 'diffStat' ? anchorFact.onPress : undefined;
    // With the phone bar's Details surface, the band keeps only what that surface does not offer.
    const phoneLifecycleActions = railHosted ? [] : menuLifecycleActions;
    const phoneMenuActions: readonly PageHeaderMenuAction[] = anchorFact && anchorOpen
        ? [{ id: 'open-anchor', title: t('session.collaboration.discussion.openAnchor', { name: anchorFact.kind !== 'diffStat' ? anchorFact.text : '' }), onSelect: anchorOpen }, ...phoneLifecycleActions]
        : phoneLifecycleActions;
    const phoneHeader = phoneChrome && rename === null ? <DetailsTabHeader
        testID="session-discussion-header"
        title={discussionTitle}
        meta={[...(rosterFacts ? [rosterFacts.who] : []), ...(anchorFact && anchorFact.kind !== 'diffStat' && !taskTitle ? [{ key: 'anchor', text: anchorFact.text }] : []),
            ...(rosterFacts ? [rosterFacts.audience] : [])]}
        metaLeadingKind="mark"
        metaLeading={rosterFaces ?? undefined}
        navigation={{ onBack: closeSurface, includeTopInset: true }}
        actionsFit="compact"
        actions={headerActions}
        menu={phoneMenuActions.length > 0 ? <View ref={patternCaptureAnchorRef} collapsable={false}><PageHeaderMenu triggerTestID="session-discussion-actions-menu" onOpenChange={setHeaderMenuOpen} actions={[...phoneMenuActions, ...lentMenuRows]} /></View> : undefined}
    /> : null;
    // Approval content shares the transcript scroll owner; it must not grow the composer band.
    const waitingApprovalCard = waitingApprovalId && attention ? <View style={[styles.stateLine, threadColumn, items.length > 0 ? styles.threadTextLine : null]}>
        {/* The waiting draft or request is decided here like a Session decides its own; one that needs its page keeps the line. */}
        <DiscussionWaitingApprovalCard approvalId={waitingApprovalId} serverId={props.scope.serverId}
            resolveRosterSessionLabel={resolveRosterSessionLabel}
            textInset={items.length > 0 ? THREAD_ROW_SELECTION_EDGE_PX + SPEAKER_FACE_PX + theme.space.s10 : 0} returnHref={buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId: props.target.address.serverId }, discussionId } })}
            fallback={<DiscussionWaitingApprovalNotice
                title={attention.attentionReason === 'draft_waiting'
                    ? t('session.collaboration.discussion.home.draftWaiting')
                    : t('session.collaboration.discussion.home.approvalPending')}
                onReview={reviewWaiting}
            />} />
    </View> : waitingAnswer ? <View style={[styles.stateLine, threadColumn, items.length > 0 ? styles.threadTextLine : null]}>
        <DiscussionSessionAnswerCard key={waitingAnswer.key} answer={waitingAnswer} serverId={props.scope.serverId}
            reviewerLabel={resolveRosterSessionLabel(waitingAnswer.sessionId)} />
    </View> : null;
    const guestPassOnCard = discussionId && discussion ? <View style={[styles.stateLine, threadColumn, items.length > 0 ? styles.threadTextLine : null]}>
        <DiscussionGuestPassOnCard key={discussionDraftFocusKey(props.scope, { kind: 'discussion', discussionId })}
            scope={props.scope} accountLifetime={props.accountLifetime} discussionId={discussionId} destination={discussion}
            repository={repository} post={postGuestPassOn}
            outset={items.length > 0 ? THREAD_ROW_SELECTION_EDGE_PX + SPEAKER_FACE_PX + theme.space.s10 : 0} />
    </View> : null;
    renderTimelineItemRef.current = ({ item }) => {
        if (item.kind === 'item_activity') return <>{item.activity.content}</>;
        if (item.kind === 'workflow_run' || item.kind === 'workflow_run_end') {
            const runProps = { run: item.run, metadata: managedRuns.metadataByRunId?.[item.run.id],
                supportsAnotherRound: managedRuns.supportsAnotherRoundByRunId?.[item.run.id],
                canEdit: canEditRun(item.run.id),
                accountLifetime: props.accountLifetime, onStarted: managedRuns.onStarted,
                publishedMessageIds: publishedByRun.get(item.run.id) ?? NO_MESSAGE_IDS, onSaveAsPattern: patternCapture.open };
            const factError = workflowInvocations.errors[item.run.id];
            return <>{item.kind === 'workflow_run_end'
                ? <DiscussionWorkflowRunEndRow {...runProps} replyTextInset={THREAD_ROW_SELECTION_EDGE_PX + SPEAKER_FACE_PX + theme.space.s10} />
                : <DiscussionWorkflowRunRow {...runProps} endRow={item.endRow === true} />}
                {item.kind === 'workflow_run' && factError ? <SurfaceStateCard size="line" kind="unavailable" title={factError.title} reason={factError.message}
                    action={{ label: t('common.retry'), onPress: () => workflowInvocations.retry(item.run.id) }} /> : null}</>;
        }
        if (item.kind === 'participant_reply') return null;
        if (item.kind === 'made_task') return <View style={[styles.reference, linesBeforeSpeaker.has(item) ? styles.referenceBeforeSpeaker : null, threadColumn, phoneThread ? styles.threadFaceLine : styles.threadTextLine]}><DiscussionMadeTaskLine
            taskKey={item.task.entry.entryId} title={item.task.title} fromMessages={item.task.fromMessages} done={item.task.state === 'completed'} resultKept={item.task.resultKept} onOpen={() => openTaskSource(item.task.entry)} /></View>;
        if (item.kind === 'crew_invitation') return <View style={[styles.reference, threadColumn, styles.threadTextLine]}><DiscussionCrewInvitationLine
            invitation={item.invitation} crew={item.invitation.crewId === null ? undefined : crewGroups.get(item.invitation.crewId)}
            inviterName={item.invitation.inviterAccountId === props.scope.accountId ? null
                : recipientLabel({ kind: 'account', accountId: item.invitation.inviterAccountId })} /></View>;
        if (item.kind === 'workflow_round') {
            const digest = item.rows.find(row => row.message.id === item.round.digestMessageId);
            return <DiscussionWorkflowRoundRow round={item.round} resolveSessionLabel={resolveSessionLabel}
                rows={item.rows}
                linkedMessageId={messageId}
                onVisibleMessageIdsChange={embeddedItemThread ? undefined : reportVisibleMessageIds}
                digest={digest ? renderMessageRow(digest) : null}>
                {item.rows.map(row => <React.Fragment key={row.message.id}>{renderMessageRow(row)}</React.Fragment>)}
            </DiscussionWorkflowRoundRow>;
        }
        if (item.kind === 'agent_activity_reference') {
            return <View style={[styles.reference, threadColumn, styles.threadTextLine]}>
                <DiscussionAgentActivityReference entry={item.entry} subagent={item.subagent} onPress={() => openRun(item)} />
            </View>;
        }
        return renderMessageRow(item);
    };
    return <DiscussionSurfaceFrame dataKey={dataKey} eligibleMessageIds={eligibleMessageIds} itemThread={embeddedItemThread}
        beforeSurface={<>{shownProposalDocs.map(artifactId => <DiscussionProposalDocRead key={artifactId} artifactId={artifactId}
            client={proposalClient} accountLifetime={props.accountLifetime} onRead={reportProposalDocRead} />)}</>}
        // An item's comments are part of its page, which names them: only a set-aside thread keeps a head, for its way back.
        header={<>{embeddedItemThread && discussion.archivedAt === null ? null : phoneHeader ?? <DetailsTabHeader
                testID="session-discussion-header"
                columnMaxWidthPx={threadColumn.maxWidth}
                title={discussionTitle}
                // Who is in it and who can read it (lab T2-A header line); live presence leads it.
                // The way back to the source needs no roster, which this page reads only on demand.
                // Who is here is the first fact: the one that gives way when the pane is narrow.
                // A Task's comments already carry its name, so their way to it says what it does and keeps its place.
                meta={[...(taskTitle && anchorFact ? [{ ...anchorFact, text: t('sessionWork.cameBack.toTask.openTask') }] : []),
                    ...presenceFact, ...(rosterFacts ? [rosterFacts.who] : []), ...(anchorFact && !taskTitle ? [anchorFact] : []), ...(rosterFacts ? [rosterFacts.audience] : [])]}
                // With the rail, Save as pattern (from Details) hangs from the header's actions instead of a ⋯ menu.
                // Invite keeps its place beside the name from the first paint; the line's last facts give way.
                actionsFit="compact"
                actions={headerActions}
                // Who is in it leads the line (lab T2-A); live presence follows the faces when someone is here.
                metaLeadingKind="mark"
                metaLeading={rosterFaces || presenceLabel ? <View style={styles.presenceRow}>
                            {rosterFaces}
                            {presenceLabel ? <>
                                <DiscussionPresenceFaces viewers={presentViewers} stale={presenceStale} />
                                <PoliteAccessibilityStatus statusTestID="session-discussion-presence" announcement={presenceLabel} transitionKey={presenceLabel} />
                            </> : null}
                </View> : null}
                controls={rename !== null ? <TextInput testID="session-discussion-rename-input" style={[styles.input, { flex: 1 }]} value={rename} onChangeText={setRename} accessibilityLabel={t('session.collaboration.discussion.rename')} autoFocus /> : undefined}
                buttons={rename !== null ? [{ label: t('common.save'), disabled: !rename.trim() || mutationsDisabled, onPress: () => void lifecycle('rename') }] : undefined}
                menu={rename === null && menuLifecycleActions.length > 0 && !railHosted ? <View ref={patternCaptureAnchorRef} collapsable={false}><PageHeaderMenu triggerTestID="session-discussion-actions-menu" onOpenChange={setHeaderMenuOpen} actions={[...menuLifecycleActions, ...lentMenuRows]} /></View> : undefined}
            />}
            {phoneChrome && railHosted ? <DiscussionPhonePageStrip /> : null}
            {threadStaleLabel ? <SurfaceFreshnessLine
                testID="session-discussion-freshness"
                reason={threadStaleLabel}
                tone={thread.status === 'offline' ? 'neutral' : 'warning'}
                action={retryAction}
            /> : null}
            {operationNotice ? <View style={[styles.stateLine, threadColumn]}>
                <SurfaceStateCard testID="session-discussion-notice" size="line" kind={lifecycleFailure ? 'error' : 'warning'} title={operationNotice} />
            </View> : null}
            {draft.conflict ? <SessionDraftConflictResolution scope={props.scope} address={draftAddress} conflict={draft.conflict} /> : null}</>}
        content={<DiscussionReactorResolverContext.Provider value={resolveReactor}>
            <View testID="session-discussion-messages" style={embeddedItemThread ? undefined : styles.messages}>
                {threadReadFailed ? props.itemActivity?.fallback : props.itemActivity?.before}
                {threadReadFailed ? <View style={[styles.stateLine, threadColumn, styles.readFailure]}>
                    <SurfaceStateCard testID="session-discussion-thread-state" {...(plainAccountNotice
                        ? { kind: 'denied' as const, title: plainAccountNotice.title, reason: plainAccountNotice.body }
                        : threadReadFailureCard(thread, retryAction))} />
                </View> : <TranscriptListShell<DisplayTimelineItem>
                    ref={transcriptListRef}
                    key={dataKey}
                    dataKey={dataKey}
                    viewportRetention={repository}
                    data={displayedItems}
                    extraData={rowContextVersion.current.revision}
                    frame={frame}
                    webDomObservation={observation}
                    page={embeddedItemThread ? { active: threadViewed, revealKey: pageRevealKey, keepsPlaceOnPrepend: olderAskedOf !== null && olderAskedOf === discussionId } : undefined}
                    keyExtractor={extractDiscussionTimelineItemKey}
                    onViewableItemsChanged={embeddedItemThread ? undefined : onVisible}
                    viewabilityConfig={VIEWABILITY}
                    onLayout={measureHistory ? onHistoryLayout : undefined}
                    onContentSizeChange={measureHistory ? onHistoryContentSizeChange : undefined}
                    onCommitLayoutEffect={measureHistory ? onHistoryLayoutCommit : undefined}
                    onStartReached={threadViewed && !embeddedItemThread && hasMoreOlder ? requestOlder : undefined}
                    onStartReachedThreshold={0.2}
                    onEndReached={threadViewed && hasMoreNewer ? requestNewer : undefined}
                    onEndReachedThreshold={0.2}
                    targetWindowHasMoreNewer={hasMoreNewer}
                    jumpToBottom={hasMoreNewer ? { count: 0, onPress: returnToNewest } : undefined}
                    // Load older stands above the first message and the composer's clearance below the last one.
                    {...transcriptEdgeSlotProps(frame, embeddedItemThread,
                        hasMoreOlder || managedRuns.phase === 'failed' ? <View style={styles.threadEdge}>{hasMoreOlder ? <View style={[styles.stateLine, threadColumn, styles.threadFirst]}>
                            {/* The thread's first item, on its column: the transcript's one Load older continuation. */}
                            <OlderLoadContinuationBanner onContinue={embeddedItemThread ? loadOlderMessages : requestOlder} />
                        </View> : null}
                        {managedRuns.phase === 'failed' ? <View style={threadColumn}><SurfaceStateCard
                            testID="session-discussion-workflow-runs-state" size="line" kind="unavailable"
                            title={t('workflows.destination.history.loadFailedTitle')}
                            reason={t('workflows.destination.history.loadFailedBody')}
                            action={{ label: t('session.collaboration.discussion.retry'), onPress: managedRuns.retry }}
                        /></View> : null}</View> : null,
                    // While the messages are still on their way the header and composer stay and the thread shows
                    // its loading rows (lab T2-ST "Loading"), never an empty claim it hasn't checked.
                        <>{waitingApprovalCard}{guestPassOnCard}{items.length === 0 ? thread.status === 'loading'
                        ? <View testID="session-discussion-loading" style={[styles.loadingRows, threadColumn]}><SkeletonRows rows={4} /></View>
                        : <SurfaceStateCard testID="session-discussion-empty" kind="empty" title={t('session.collaboration.discussion.emptyActive')} /> : null}
                        {/* The composer floats over the thread on a phone; the last message scrolls clear of it. */}
                        {embeddedItemThread ? null : <ComposerKeyboardScrollInset onHeightChange={composerInsetChanged} />}
                        {selectionBarRoom > 0 ? <View testID="session-discussion-selection-room" style={{ height: selectionBarRoom }} /> : null}</>)}
                    renderItem={stableRenderTimelineItem}
                />}
                {/* The shared selection bar floats over the thread's foot (collab lab D1), so it never
                    reserves a band of its own while nothing is selected. */}
                <DiscussionPatternCapturePanel capture={patternCapture} anchorRef={patternCaptureAnchorRef}
                    discussionTitle={discussionTitle}
                    messages={patternCaptureMessages} accountLifetime={props.accountLifetime} />
                <View testID="session-discussion-selection-seat" pointerEvents="box-none" style={styles.selectionToolbar}
                    onLayout={(event) => { const { height } = event.nativeEvent.layout; setSelectionBarRoom(height > 0 ? height + SELECTION_BAR_GAP * 2 : 0); }}>
                <TranscriptSelectionToolbar selectableMessagesInOrder={selectableMessages} bulkCopyFormat={transcriptBulkCopyFormat} roleLabels={selectionRoleLabels} sendToSessionEnabled={discussion.capabilities.sendToSession && props.source?.canSendToSession === true} onSendToSession={sendSelectionToComposer} formatSelection={formatSelectionText} selectionUnavailableText={t('session.collaboration.discussion.contentUnavailable')} additionalActions={selectionActions} />
            </View>
            </View>
        </DiscussionReactorResolverContext.Provider>}
        banners={<>
            {selectionHandoffRetry ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard
                testID="session-discussion-selection-handoff-error"
                size="line"
                kind="error"
                accessibilitySemantics="status"
                title={t('session.collaboration.discussion.selection.handoffError')}
                action={{ testID: 'session-discussion-selection-handoff-retry', label: t('common.retry'), onPress: retrySelectionHandoff, disabled: selectionHandoffRetrying, busy: selectionHandoffRetrying }}
            /></View> : null}
            {threadReadFailed ? waitingApprovalCard : null}
            {/* Agents chosen before the create are invited here: how that goes stays by the composer, with Try again. */}
            {invitingDraftAgents && participantManagement.operation.kind !== 'idle' && participantManagement.operation.kind !== 'succeeded' ? <View testID="session-discussion-draft-agents-invite" style={[styles.stateLine, threadColumn, styles.threadTextLine]}>
                <DiscussionParticipantOperationLine management={participantManagement} serverId={props.target.address.serverId} /></View> : null}
            {/* C3 §10 step 5: a participant Session waiting on its owner says so here and leads to the request in
                that Session; only a viewer who can see that Session gets the line, and nothing here answers it. */}
            {discussion.archivedAt === null ? rosterSessionAddresses.map((address) => <DiscussionParticipantRequestLine
                key={address.sessionId} style={[styles.stateLine, threadColumn, styles.threadTextLine]} sessionId={address.sessionId} serverId={address.serverId}
                accountLifetime={props.accountLifetime} enabled={props.active && !accessRevoked}
                label={resolveSessionLabel(address.sessionId) ?? t('session.collaboration.discussion.participants.session')} />) : null}
            {/* Send to drops anyone who left; say so once, and OK keeps only who is still here. */}
            {removedRecipients.length > 0 && discussion.archivedAt === null && discussion.capabilities.postMessages
                ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard
                    testID="session-discussion-recipients-removed"
                    size="line"
                    kind="warning"
                    accessibilitySemantics="status"
                    title={t('session.collaboration.discussion.replyDraft.removedTitle', {
                        names: removedRecipients.map(recipientSelection.labelRecipient).join(', '),
                    })}
                    reason={t('session.collaboration.discussion.replyDraft.removedBody')}
                    action={{ testID: 'session-discussion-recipients-removed-ok', label: t('common.ok'),
                        onPress: () => setRecipients(recipientSelection.selectedRecipients) }}
                /></View> : null}
            {/* The message is out; the default it would have asked isn't available, said once. */}
            {defaultResponderUnavailable && postable ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard
                    testID="session-discussion-default-not-asked" size="line" kind="warning" accessibilitySemantics="status"
                    title={t('session.collaboration.discussion.controls.defaultNotAskedTitle')}
                    reason={waitingDefaultResponderNotice ? describeWaitingDefault(waitingDefaultResponderNotice) : t('session.collaboration.discussion.controls.defaultNotAskedBody')}
                    action={{ testID: 'session-discussion-default-not-asked-ok', label: t('common.ok'), onPress: dismissDefaultResponderNotice }}
                /></View> : null}
            {replyDestinationUnavailable && postable ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard
                    size="line" kind="warning" accessibilitySemantics="status" title={discussionFailureLabel('discussion_content_unavailable')}
                /></View> : null}
            {(outwardReply || guestReply) && discussion.archivedAt === null && discussion.capabilities.postMessages
                ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard
                    testID="session-discussion-reply-outward"
                    size="line"
                    kind="empty"
                    iconName="arrow-square-out"
                    accessibilitySemantics="status"
                    title={outwardReply ? t('session.collaboration.discussion.outwardReply', { conversation: outwardReply.conversationDisplayName })
                        : describeDiscussionGuestReply(publicReviewLink, guestName ?? '')}
                /></View> : null}
            {refusedPostLocalId === null && (reviewedAudience.status === 'ready' || reviewedAudience.status === 'unavailable')
                ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}>
                    <DiscussionAudienceLine testID="session-discussion-visible-to" audience={reviewedAudience}
                        viewerAccountId={props.scope.accountId} onRetry={retryAudience} />
                </View> : null}
            {discussion.archivedAt !== null
                ? <View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard testID="session-discussion-archived" size="line" kind="unavailable" iconName="archive" title={t('session.collaboration.discussion.archivedNotice')} /></View>
                : discussion.capabilities.postMessages
                    ? <>
                    {/* R3 slot 2: a participant's held check-in, above the composer (P1). */}
                    <DiscussionCheckInBanner serverId={props.scope.serverId} participantSessionIds={rosterSessionIds} />

                    </>
                    : closedToPlainAccount ? null
                    : <><View style={[styles.stateLine, threadColumn, styles.threadTextLine]}><SurfaceStateCard testID="session-discussion-read-only" size="line" kind="denied" title={t('session.collaboration.discussion.locked')} /></View>
                        {draft.text ? <View style={[styles.stateLine, threadColumn]}><DiscussionHeldDraft text={draft.text} scope={props.scope}
                            onClose={() => draft.setComposer({ text: '', mentions: [] })} /></View> : null}</>}
                </>}
        composer={externalComment || (discussion.archivedAt === null && discussion.capabilities.postMessages) ? { scope: props.scope, accountLifetime: props.accountLifetime, address: props.target.address, discussionId,
            roster, onRefreshParticipants: refreshRoster, ensureParticipantRoster: participantManagement.ensureRoster, availability: 'available',
            disabled: composerDisabled, isSending,
            isSendDisabled: sendDisabled || replyDestinationUnavailable || reviewedAudience.status === 'loading' || reviewedAudience.status === 'unavailable',
            onSend: (content, attachments) => { setLifecycleFailure(null); void send(content, attachments, { askNobody, reviewedAudience: reviewedAudience.status === 'ready' ? reviewedAudience.receipt : undefined }); },
            onCarriesMaterialChange: setDraftCarriesMaterial, onChange: draft.setComposer, draftAddress,
            prepareParticipantMentions, extraActionChips: runChips, recipients: guestComment ? undefined : recipientSelection, crews: composerCrews, externalComment: guestComment, placeholder: guestComment?.placeholder, contextItems, ...props.composerPresentation } : null}
    />;
}

/**
 * A phone shows a Discussion the way it shows a Session (lab T2-Ap): one navigation band with Back, the
 * name and its who-and-where line, and the band's few controls. The pushed route hides its own bar for
 * it, so every state of the page, loading and refused included, keeps Back.
 */
function useDiscussionPhoneChrome(standaloneDiscussion: boolean): boolean {
    return useSurfaceStateSize() === 'phone' && standaloneDiscussion;
}

export function DiscussionPhoneChrome(props: Readonly<{
    enabled: boolean;
    title?: string;
    subtitle?: string;
    right?: React.ReactNode;
    onBack?: () => void;
    children: React.ReactNode;
}>) {
    if (!props.enabled) return <>{props.children}</>;
    return <View style={styles.root} testID="session-discussion-phone-chrome">
        <DetailsTabHeader
            testID="session-discussion-header"
            title={props.title ?? t('session.collaboration.discussion.title')}
            meta={props.subtitle ? [{ key: 'subtitle', text: props.subtitle }] : undefined}
            navigation={props.onBack ? { onBack: props.onBack, includeTopInset: true } : undefined}
            actionsFit="compact"
            actions={props.right}
        />
        {props.children}
    </View>;
}

/** The faces of the people in this conversation right now; the names are read from the line beside. */
const DiscussionPresenceFaces = React.memo((props: Readonly<{ viewers: readonly SessionHumanPresenceViewer[]; stale: boolean }>) => {
    if (props.viewers.length === 0) return null;
    return <View
        testID="session-discussion-presence-faces"
        accessible
        accessibilityLabel={formatSessionPresenceViewerNames(props.viewers, { stale: props.stale })}
        style={props.stale ? { opacity: STALE_PRESENCE_FACE_OPACITY } : undefined}
    >
        <AvatarStack size={20} entries={props.viewers.slice(0, PRESENCE_FACE_LIMIT).map((viewer) => ({
            key: viewer.account.accountId,
            content: <Avatar id={viewer.account.accountId}
                imageUrl={viewer.account.avatarUrl} size={20} />,
        }))} />
    </View>;
});

function DiscussionReactorList({ reactions, ...props }: Omit<React.ComponentProps<typeof MessageReactorListPopover>, 'resolveActor'> & Readonly<{
    reactions: DiscussionOpenedMessageV1['reactions'];
}>) {
    // Account labels can change while this list is open. Subscribe here so rows with closed lists stay quiet.
    const resolveAccount = React.useContext(DiscussionReactorResolverContext);
    if (!resolveAccount) return null;
    const guests = new Set(reactions?.filter(fact => fact.guest).map(fact => fact.actorId));
    return <MessageReactorListPopover {...props} resolveActor={actorId => guests.has(actorId)
        ? { label: t('teams.role.guest'), avatar: { id: actorId, imageUrl: null } }
        : resolveAccount(actorId)} />;
}

/**
 * One message in a conversation. A leaf with its own selection subscription, so selecting one row
 * re-renders that row alone.
 */
const DiscussionMessageRow = React.memo((props: Readonly<{
    message: DiscussionDisplayMessage;
    /** Somebody asks this person and still waits: the message is the form to answer it. */
    askedRequest: AskedRequest | null;
    /** Takes the words' place when they only point to what the same Agent answered before. */
    earlierAnswer?: React.ReactNode;
    workflowRetry?: React.ReactNode;
    /** P3: the page's Send-to-Session row for a finished agent reply (CL-B owns it); absent where it can't send. */
    renderReplySend?: (message: DiscussionDisplayMessage, placement: Readonly<{ shown: boolean; returned: boolean; sendRequested: boolean }>) => React.ReactNode;
    /** The newest answer carries the button; an older one offers the same send in its ⋯. */
    replySendShown: boolean;
    /** Home already gave this answer to the Session that asked, so its row says that instead of offering the send. */
    replyReturned: boolean;
    replySendLabel: string;
    parentMessage?: DiscussionDisplayMessage;
    parentAuthorLabel: string | null;
    /** Only for the first message, which may open with a Session's answer: what it is about and that Session's name. */
    anchor: DiscussionOpenedSummaryV1['anchor'];
    quotedAnswerSpeaker: string | null;
    onOpenMessage: (messageId: string) => void;
    onOpenPassage: (passage: DocPassageRefV1) => void;
    /** Opens the shared Document at this guest's comment; absent once its link no longer names one. */
    onOpenGuestPassage?: (messageId: string) => void;
    quotedTaskTitle?: string;
    quotedTaskCanOpen?: boolean;
    onOpenTaskSource: (entry: TriageEntryRefV1) => void;
    resolveTaskSource?: ReturnType<typeof useDiscussionTaskSources>['resolve'];
    /** Choose this message as what the next post answers; absent where nobody can post. */
    onReply?: (messageId: string) => void;
    /** In a public review, for the person who shared it: a guest's words go into another Discussion of theirs. */
    onPassOnGuest?: (draft: DiscussionGuestPassOnDraft, discussionId: string) => void;
    /** Who passed a guest's words on; the row itself speaks for the guest. */
    passedOnByLabel?: string | null;
    startsGroup: boolean;
    repeatsPassage: boolean;
    selectedPassage?: DocPassageRefV1;
    /** A later suggestion in this thread replaced this one. */
    supersededProposal: boolean;
    selectable: boolean;
    resolveAccountLabel: (accountId: string) => string | null;
    resolveSessionLabel: (sessionId: string) => string | null;
    serverId: string;
    accountLifetime: ServerAccountScopeLifetime;
    speakerLabel: string;
    /** The admitted Agent identity for the speaker's mark. */
    agentId: string | null;
    agentMachineId: string | null;
    /** Whether Account-private metadata supplied a name beyond the generic Run label. */
    workflowRunNamed: boolean;
    proposalClient: ArtifactActionsClient;
    proposalDocRead: AdmittedDocRead;
    viewerAccountId: string;
    /** "Asked by …" from the reply's stamped cause; null when no person asked or the quoted question already says so. */
    attributionLine: string | null;
    /** Others wrote between the question and this answer, so it says what it read. */
    readUpToQuestion: boolean;
    requesterApprovals: ReadonlyArray<ReturnType<typeof useDiscussionRequesterApprovals>[number]> | undefined;
    returnHref: string;
    pendingMutation: DiscussionRepositoryMutation | null;
    pendingMutationLabel: string | null;
    /** The row is a comment on an item's page. */
    itemThread?: boolean;
    onRetryMutation: (localId: string) => void;
    onRetryDelivery?: DiscussionRepository['retryDelivery'];
    /** By Session: why a Crew member asked here doesn't answer, and who can start it. */
    stoppedMembers: ReadonlyMap<string, string>;
    onDismissMutation?: () => void;
    /** Takes the recovery's place for a post more people could read than its writer had seen. */
    audienceReview?: React.ReactNode;
    /** Invites the people a refused message names and sends it; only for somebody who may invite. */
    onInviteMissing?: (localId: string) => void;
    clockEnabled: boolean;
    attachmentReader: DiscussionAttachmentReader;
    /** Adds or removes the viewer's reaction; absent where this thread takes no reactions (archived). */
    onMutateReaction?: (messageId: string, change: MessageReactionChange) => Promise<Readonly<{ kind: string }>>;
}>) => {
    const { message, pendingMutation } = props;
    const transcriptTextStyle = useTranscriptMarkdownTextStyle();
    // Committed files open through the Discussion's exact read; a send still in flight has no bytes to read yet.
    const attachments = React.useMemo(() => message.content ? readDiscussionAttachmentPayloadsV1(message.content) : [], [message.content]);
    const committedAttachments = attachments.length > 0 && isCommittedDisplayMessage(message) && message.id !== pendingMutation?.localId;
    const { theme } = useUnistyles();
    const selection = useOptionalTranscriptSelectionRow(message.id);
    // The transcript's one row-action policy: on a fine pointer the select mark waits for hover, focus
    // or selection mode, so the conversation reads as messages rather than a column of checkboxes.
    const hover = useRowActionHoverHost();
    const selectRevealed = shouldShowTranscriptRowActions({
        platformOS: Platform.OS,
        isRowHovered: hover.isHovered,
        coarsePrimaryPointer: useCoarsePrimaryPointer(),
        selectionModeActive: selection.isSelectionMode,
    });
    // Save as decision opens from this message's action, as on a Session answer; its state lives out here
    // because the revealed action slot hides as soon as the pointer leaves the row for the sheet.
    const decisionAnchorRef = React.useRef<View>(null);
    const [decisionOpen, setDecisionOpen] = React.useState(false);
    const [decisionSaved, setDecisionSaved] = React.useState(false);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [sendRequested, setSendRequested] = React.useState(false);
    const decisionSource = props.selectable && message.messageRef && message.content
        && !isDiscussionDocEditProposalContentV1(message.content) ? message.messageRef : null;
    const contentWidth = useLayoutMaxWidthStyle();
    const passage = props.repeatsPassage ? null : readDiscussionContentPassage(message.content);
    const guestQuote = readPublicReviewQuote(message.content);
    const { onOpenGuestPassage } = props;
    // A Workflow speaks as its Run, never as a Session; its outcome is the one its publisher stamped.
    const workflow = resolveDiscussionWorkflowAttribution(message);
    const presentation = resolveDiscussionReplyPresentation(message);
    const notice = presentation.kind === 'notice' ? presentation.outcome : null;
    // What a person wants changed about a Task's result is a step of the Task, not talk: one line, without a face (lab 13-8).
    const changeRequest = isDiscussionTaskChangeRequestV1(message);
    const stopped = presentation.kind === 'message' && presentation.stopped;
    // An inbound channel message is posted by its connection's Account, but the outside sender speaks: their
    // self-chosen name shows with the channel mark and where it came from, never a member's face.
    const external = readDiscussionExternalSource(message);
    const returnedTask = React.useMemo(() => readDiscussionReturnedTask(message), [message]);
    const returnedEditions = returnedTask ? readDiscussionReturnedEditions(message.content) : [];
    // Which Agent speaks for that Session; an untitled Session already reads as its Agent.
    const agentName = props.agentId ? resolveAgentCatalogTitle(props.agentId) : t('session.collaboration.discussion.viaAgent');
    const speaker = props.speakerLabel;
    const producerLabel = message.producerV1?.kind === 'agent' ? agentName === speaker ? null : agentName
        : message.producerV1 && props.workflowRunNamed ? t('workflows.start.workflow') : null;
    const quotedAnswer = readDiscussionQuotedAnswer(props.anchor, message);
    const returnedWords = React.useMemo(() => returnedTask && message.content && 'parts' in message.content
        ? readDiscussionReturnedTaskWords(message.content).parts.map(part => part.t === 'text' ? part.text : '').join('').trim() : null, [message.content, returnedTask]);
    const renderContent = (shown: React.ComponentProps<typeof DiscussionMessageContent>['message']) => <DiscussionMessageContent
        message={shown} serverId={props.serverId} attachmentsBelow={committedAttachments}
        accountLifetime={isCommittedDisplayMessage(message) ? props.accountLifetime : undefined}
        resolveTaskSource={props.resolveTaskSource} onOpenTaskSource={props.onOpenTaskSource}
        resolveAccountLabel={props.resolveAccountLabel} resolveSessionLabel={props.resolveSessionLabel}
        textStyle={[styles.messageText, transcriptTextStyle, props.itemThread ? styles.itemText : null]} profile="transcript" />;
    const actions = props.selectable && notice === null;
    const guestComment = readDiscussionPublicGuest(message) !== null;
    const forwardedGuest = readDiscussionForwardedGuest(message);
    const { onPassOnGuest, viewerAccountId: viewerId, serverId: viewerServerId } = props;
    const passOn = React.useMemo(() => {
        const draft = onPassOnGuest && isCommittedDisplayMessage(message) ? captureDiscussionGuestPassOn(message, props.parentMessage) : null;
        return draft && onPassOnGuest ? { items: NO_MENU_ITEMS, title: t('session.collaboration.discussion.passOn.action'),
            renderContent: (layout: PopoverRenderProps) => <GuestPassOnDestinations account={{ serverId: viewerServerId, accountId: viewerId }} draft={draft}
                onChoose={discussionId => { layout.requestClose('selection'); onPassOnGuest(draft, discussionId); }} /> } : undefined;
    }, [message, onPassOnGuest, props.parentMessage, viewerId, viewerServerId]);
    const reactable = notice === null && (actions || guestComment) && isCommittedDisplayMessage(message)
        && props.onMutateReaction !== undefined;
    const hasRowActions = actions || passOn !== undefined || reactable || (props.onReply !== undefined && guestComment);
    const toggleSelection = selection.toggle;
    // A phone reserves no action column (UI refinements 21:36Z): the body takes the row's width, the ⋯ ends the
    // speaker line and holds Reply, and a long press opens it. Wider layouts keep Reply + ⋯ revealed on hover.
    const phone = useDeviceType() === 'phone';
    const phoneActions = phone && hasRowActions && !selection.isSelectionMode;
    const reactionAnchorRef = React.useRef<View>(null);
    const reactorsAnchorRef = React.useRef<View>(null);
    const [quickReactOpen, setQuickReactOpen] = React.useState(false);
    const [reactPickerOpen, setReactPickerOpen] = React.useState(false);
    const { onMutateReaction } = props;
    const mutateReaction = React.useCallback((change: MessageReactionChange) => onMutateReaction
        ? onMutateReaction(message.id, change) : Promise.resolve({ kind: 'failed' }), [message.id, onMutateReaction]);
    const reactionToggle = useMessageReactionToggle({ messageId: message.id, reactions: message.reactions ?? NO_REACTIONS,
        viewerAccountId: props.viewerAccountId, mutate: mutateReaction });
    const { toggle: toggleReaction } = reactionToggle;
    const pickReaction = React.useCallback((reaction: Parameters<typeof toggleReaction>[0]) => { void toggleReaction(reaction); }, [toggleReaction]);
    const reactionPills = isCommittedDisplayMessage(message) ? reactionToggle.pills : NO_REACTIONS_PILLS;
    const { reactorsTab, openReactors, closeReactors } = useMessageReactorSelection(reactionPills.length > 0, reactionToggle.busy);
    const resolveReactionAssetUri = useResolvedReactionAssetUris(reactionPills, props.accountLifetime);
    const { onReply } = props;
    const chooseMenuItem = React.useCallback((id: DiscussionMessageMenuItemId) => {
        if (id === 'reply') onReply?.(message.id);
        else if (id === 'react') setQuickReactOpen(true);
        else if (id === 'reactions') openReactors(null);
        else if (id === 'send') setSendRequested(true);
        else if (id === 'saveDecision') setDecisionOpen(true);
        else toggleSelection();
    }, [message.id, onReply, openReactors, toggleSelection]);
    const messageMenu = <View ref={decisionAnchorRef} collapsable={false}>
        <DiscussionMessageMenu messageId={message.id} speakerLabel={speaker} select={actions} passOn={passOn}
            sendLabel={props.renderReplySend && (!props.replySendShown || props.replyReturned) && !sendRequested ? props.replySendLabel : null}
            saveDecision={decisionSource !== null && !decisionSaved} reply={phoneActions && onReply !== undefined}
            react={phoneActions && reactable} reactions={reactionPills.length > 0}
            open={menuOpen} onOpenChange={setMenuOpen} onSelect={chooseMenuItem} />
    </View>;
    const rowActionSlot = hasRowActions && !phoneActions && (actions || !selection.isSelectionMode) ? <RowActionRevealSlot revealed={selectRevealed || decisionOpen || menuOpen || quickReactOpen || reactPickerOpen || reactorsTab !== null} style={styles.selectAffordance} testID={`session-discussion-select-slot-${message.id}`}>
            {/* CR5: Reply plus one ⋯; while selecting, each row carries only its select mark. */}
            {selection.isSelectionMode
                ? <View style={styles.rowActions}>
                    <SelectMessageButton messageId={message.id} enabled visible role="user" previewText={textOf(message, props.resolveAccountLabel, props.resolveSessionLabel)} ownerLabel={speaker} testID={`session-discussion-select-${message.id}`} />
                </View>
                : <View style={styles.rowActions}>
                    {reactable ? <View ref={reactionAnchorRef} collapsable={false}>
                        <IconButton testID={`session-discussion-react-${message.id}`} size={28} variant="plain"
                            icon={<Icon name="smiley" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
                            accessibilityLabel={t('committedMessageActions.react')} tooltip={t('committedMessageActions.react')}
                            hasPopup="dialog" expanded={quickReactOpen} onPress={() => setQuickReactOpen(true)} />
                    </View> : null}
                    {props.onReply ? <IconButton testID={`session-discussion-reply-${message.id}`} size={28} variant="plain"
                        icon={<Icon name="arrow-elbow-up-left" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
                        // Each message's Reply names whose message it answers, so a screen reader can tell them apart.
                        accessibilityLabel={t('session.collaboration.discussion.replyDraft.actionTo', { name: speaker })} tooltip={t('session.collaboration.discussion.replyDraft.action')}
                        onPress={() => props.onReply!(message.id)} /> : null}
                    {decisionSaved ? <View testID={`session-discussion-saved-decision-${message.id}`} style={styles.savedDecision} accessible
                        accessibilityRole="text" accessibilityLabel={t('memoryContext.memory.savedAsDecision')} accessibilityLiveRegion="polite">
                        <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.state.success.foreground} />
                    </View> : null}
                    {/* The decision sheet anchors to the ⋯ it was chosen from. */}
                    {actions || passOn ? messageMenu : null}
                </View>}
        </RowActionRevealSlot> : null;
    const facePx = props.itemThread ? ITEM_SPEAKER_FACE_PX : SPEAKER_FACE_PX;
    // A Task's result is as wide as its column: its actions end the speaker's line and take nothing from the card.
    const actionsOnSpeakerLine = returnedTask !== null && props.startsGroup && !selection.isSelectionMode;
    return <SentMessageRise rises={pendingMutation?.status === 'sending'}><HappierThreadMessage
        testID={`session-discussion-message-group-${props.startsGroup ? 'start' : 'continuation'}-${message.id}`}
        startsGroup={props.startsGroup}
        selected={selection.isSelected}
        space={theme.space}
        selectionColors={theme.colors.state.active}
        style={props.itemThread ? [contentWidth, changeRequest ? styles.itemStep : styles.itemComment] : contentWidth}
        {...(hasRowActions ? hover.hoverProps : null)}
        {...(phoneActions ? { onLongPress: () => setMenuOpen(true) } : {})}
        face={changeRequest ? <View style={props.itemThread ? [styles.stepMark, styles.itemFace, styles.itemStepMark] : styles.stepMark}><Icon name="check-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /></View>
            : props.startsGroup
                ? <View style={props.itemThread ? styles.itemFace : undefined}>{forwardedGuest ? <GuestFace name={forwardedGuest.name} size={facePx} testID={`session-discussion-message-face-guest-${message.id}`} />
                : <DiscussionSpeakerFace message={message} serverId={props.serverId} viewerAccountId={props.viewerAccountId}
                    agentId={props.agentId} agentMachineId={props.agentMachineId} size={facePx} markSize={ICON_SIZE.md}
                    testID={(kind) => `session-discussion-message-face-${kind}-${message.id}`} />}</View>
                : null}
        attribution={props.startsGroup && !changeRequest ? <View style={styles.attributionLine}>
                <Text testID={`session-discussion-message-actor-${message.id}`} style={[styles.messageAuthor, props.itemThread ? styles.itemText : null]} numberOfLines={1}>{speaker}</Text>
                {/* An unnamed Run already reads "Workflow run"; the tag would only repeat it. */}
                {producerLabel ? <Text testID={`session-discussion-message-producer-${message.id}`} style={[styles.meta, styles.attributionFact]} numberOfLines={1}>
                    {producerLabel}</Text> : null}
                {/* A guest without a name already reads "Guest". */}
                {readDiscussionPublicGuest(message)?.name ? <Text testID={`session-discussion-message-guest-${message.id}`} style={[styles.meta, styles.attributionFact]}>
                    {t('teams.role.guest')}</Text> : null}
                {forwardedGuest?.name ? <GuestMark testID={`session-discussion-message-guest-${message.id}`} /> : null}
                {external ? <Text testID={`session-discussion-message-external-${message.id}`} style={[styles.meta, styles.outcomeText]} numberOfLines={1}>
                    {t('session.collaboration.discussion.viaExternal', { conversation: external.conversationDisplayName })}</Text> : null}
                {pendingMutation && isTransientMutationStatus(pendingMutation)
                    ? <Text testID={`session-discussion-message-status-${message.localId}`} accessibilityLiveRegion="polite" style={styles.timestamp}>{props.pendingMutationLabel}</Text>
                    : message.createdAt > 0 ? <DiscussionMessageTimestamp messageId={message.id} createdAt={message.createdAt} enabled={props.clockEnabled} /> : null}
                {forwardedGuest ? <Text testID={`session-discussion-message-passed-on-${message.id}`} style={[styles.meta, styles.attributionFact]} numberOfLines={1}>
                    {`· ${message.authorAccountId === props.viewerAccountId || !props.passedOnByLabel ? t('session.collaboration.discussion.passOn.byYou')
                        : t('session.collaboration.discussion.passOn.by', { name: props.passedOnByLabel })}`}</Text> : null}
                {phoneActions ? <View style={styles.attributionMenu}>{messageMenu}</View>
                    : actionsOnSpeakerLine ? <View style={styles.attributionMenu}>{rowActionSlot}</View> : null}
        </View> : null}
        trailing={actionsOnSpeakerLine ? null : rowActionSlot}
    >
            {/* A continuation has no speaker line to end, so its ⋯ is never drawn over the text: a long press opens the
                menu and this only places it. */}
            {phoneActions && (!props.startsGroup || changeRequest) ? <View pointerEvents="none" style={styles.continuationMenu}>{messageMenu}</View> : null}
            {/* Passed, failed or stopped with nothing kept: one quiet line under the speaker's byline (lab T2-A),
                nothing anyone has to read past. A stopped reply that kept a partial answer reads as the answer it is. */}
            {notice ? <View style={styles.outcomeLine} testID={`session-discussion-outcome-${notice}-${message.id}`}>
                {notice === 'failed' && props.workflowRetry ? props.workflowRetry : <Text accessibilityLiveRegion="polite" style={[styles.meta, styles.outcomeText, notice === 'failed' ? styles.outcomeFailed : null]}>
                    {[t(notice === 'pass' ? 'session.collaboration.discussion.reply.passed'
                        : notice === 'failed' ? 'session.collaboration.discussion.reply.failed'
                            : 'session.collaboration.discussion.reply.cancelled'),
                    message.content ? textOf(message, props.resolveAccountLabel, props.resolveSessionLabel).trim() : '',
                    ].filter(Boolean).join(' · ')}
                </Text>}
            </View> : <>
            {forwardedGuest?.question ? <ReplyQuote kind="message" source={{ state: 'available', text: forwardedGuest.question,
                label: message.authorAccountId === props.viewerAccountId || !props.passedOnByLabel ? t('session.collaboration.pane.you') : props.passedOnByLabel }} /> : null}
            {props.repeatsPassage ? null : passage || message.replyTarget?.kind === 'doc_passage'
                        ? <ArtifactPassageQuote testID={`discussion-reply-quote-${message.id}`} passage={passage} onOpen={props.onOpenPassage} />
                        : guestQuote ? <ReplyQuote testID={`discussion-reply-quote-${message.id}`} kind="doc_passage"
                            source={{ state: 'available', label: t('session.collaboration.discussion.quote.document'), text: guestQuote,
                                ...(onOpenGuestPassage ? { onPress: () => onOpenGuestPassage(message.id) } : {}) }} />
                        : message.replyTarget?.kind === 'message' ? <ReplyQuote testID={`discussion-reply-quote-${message.id}`} kind="message"
                            source={props.parentMessage?.content
                                ? { state: 'available', label: props.parentAuthorLabel ?? t('session.collaboration.discussion.quote.message'),
                                    text: stripMarkdown(endDiscussionPointerSentence(textOf(props.parentMessage, props.resolveAccountLabel, props.resolveSessionLabel))),
                                    onPress: () => props.onOpenMessage(props.parentMessage!.id) }
                                : { state: 'unavailable', label: t('session.collaboration.discussion.quote.message'),
                                    reason: t('session.collaboration.discussion.quote.unavailable') }} />
                        : message.replyTarget?.kind === 'task' ? <ReplyQuote testID={`discussion-reply-quote-${message.id}`} kind="task"
                            source={props.quotedTaskTitle
                                ? { state: 'available', label: t('session.collaboration.discussion.quote.task'), text: props.quotedTaskTitle,
                                    ...(props.quotedTaskCanOpen ? { onPress: () => {
                                        if (message.replyTarget?.kind === 'task') props.onOpenTaskSource(message.replyTarget.entry);
                                    } } : {}) }
                                : { state: 'unavailable', label: t('session.collaboration.discussion.quote.task'),
                                    reason: t('session.collaboration.discussion.quote.unavailable') }} /> : null}
            {changeRequest ? <Text testID={`session-discussion-message-change-request-${message.id}`} variant="body" style={styles.stepText}>
                {message.authorAccountId === props.viewerAccountId
                    ? t('session.collaboration.discussion.work.youAskedForChange', { words: stripMarkdown(textOf(message, props.resolveAccountLabel, props.resolveSessionLabel)) })
                    : t('session.collaboration.discussion.work.askedForChange', { name: speaker, words: stripMarkdown(textOf(message, props.resolveAccountLabel, props.resolveSessionLabel)) })}
            </Text> : message.content && isDiscussionDocEditProposalContentV1(message.content)
                ? <ArtifactEditProposal testID={`discussion-proposal-${message.id}`} client={props.proposalClient}
                    docRead={props.proposalDocRead}
                    proposalRef={message.messageRef ?? null} proposal={message.content.proposal}
                    selectedPassage={props.selectedPassage}
                    disposition={message.docEditProposalDispositionV1} viewerAccountId={props.viewerAccountId}
                    resolveAccountLabel={props.resolveAccountLabel} superseded={props.supersededProposal}
                    proposer={message.producerV1?.kind === 'agent' ? { label: speaker, mention: { sessionId: message.producerV1.sessionId } }
                        // A Run can't be asked to redo: Ask to redo addresses only a Session or a person.
                        : message.producerV1 === null && message.authorAccountId ? { label: speaker, mention: { accountId: message.authorAccountId } } : null} />
                : quotedAnswer ? <>
                    <View testID={`session-discussion-quoted-answer-${message.id}`} style={styles.quotedAnswer}>
                        <Text variant="meta" emphasis="semiBold">{props.quotedAnswerSpeaker}</Text>
                        {renderContent({ id: message.id, content: quotedAnswer.answer })}
                    </View>
                    {quotedAnswer.remark ? renderContent({ id: `${message.id}-remark`, content: quotedAnswer.remark }) : null}
                </> : returnedTask && returnedWords ? <>
                    <DiscussionTaskResult messageId={message.id} title={returnedTask.title} words={returnedWords}
                        outdent={phone ? SPEAKER_FACE_PX + theme.space.s10 : 0}
                        onOpen={props.resolveTaskSource?.(returnedTask.entry)?.href ? () => props.onOpenTaskSource(returnedTask.entry) : undefined}
                        onReply={props.onReply ? () => props.onReply!(message.id) : undefined} />
                    {returnedEditions.length ? <View style={phone ? { marginLeft: -(SPEAKER_FACE_PX + theme.space.s10) } : null}>
                        <DiscussionReturnedEditions editions={returnedEditions}
                            testID={`session-discussion-message-content-${message.id}`} serverId={props.serverId} />
                    </View> : null}
                </>
                : props.askedRequest ? <View style={styles.askedRequest}>
                    {props.askedRequest.line ? <Text variant="body">{props.askedRequest.line}</Text> : null}
                    <AskedRequestForm serverId={props.serverId} accountId={props.viewerAccountId} discussionId={message.discussionId} messageId={message.id}
                        request={props.askedRequest} name={speaker} />
                </View>
                : props.earlierAnswer ?? renderContent(message)}
            {committedAttachments ? <DiscussionMessageAttachments reader={props.attachmentReader} messageId={message.id}
                attachments={attachments} removedAttachments={message.removedAttachments} photos={forwardedGuest !== null} /> : null}
            {reactionPills.length > 0 ? <View ref={reactorsAnchorRef} collapsable={false}>
                <MessageReactionPills testID={`session-discussion-reactions-${message.id}`} pills={reactionPills}
                    resolveAssetUri={resolveReactionAssetUri}
                    disabled={reactionToggle.busy} onToggle={reactable ? pickReaction : undefined}
                    onOpenReactors={openReactors} />
            </View> : null}
            {/* Open run belongs to the Run: its header under the asking message carries it, and no reply repeats it
                (a Session's answer in a round is that Session's words; a Workflow's result is its message). */}
            {workflow && message.producerV1?.kind === 'workflow' ? <DiscussionWorkflowResult messageId={message.id}
                detail={readDiscussionWorkflowResultDetail(message.content)} /> : null}
            {/* One quiet line under an answer (lab T2-A), only for what the thread doesn't already show: who asked when no
                quoted question says it, and that it read only up to its question when more was said since (C3 cutoff). */}
            {props.attributionLine || props.readUpToQuestion || stopped ? <Text style={styles.meta}>
                {props.attributionLine ? <Text testID={`session-discussion-message-attribution-${message.id}`}>{props.attributionLine}</Text> : null}
                {props.attributionLine && (props.readUpToQuestion || stopped) ? ' · ' : null}
                {props.readUpToQuestion ? <Text testID={`session-discussion-message-cutoff-${message.id}`}>{t('session.collaboration.discussion.reply.readUpTo')}</Text> : null}
                {/* DISC-19: the kept partial stays a readable answer; this says only that it isn't finished. */}
                {stopped ? <Text testID={`session-discussion-message-stopped-${message.id}`}>{t('session.collaboration.discussion.reply.stopped')}</Text> : null}
            </Text> : null}
            {props.renderReplySend ? props.renderReplySend(message, { shown: props.replySendShown, returned: props.replyReturned, sendRequested }) : null}
            {isCommittedDisplayMessage(message) ? <DiscussionDeliveryNotice message={message} resolveSessionLabel={props.resolveSessionLabel} stoppedMembers={props.stoppedMembers}
                onRetry={props.onRetryDelivery ? () => props.onRetryDelivery!(message.discussionId, message.id) : undefined}
                textStyle={styles.meta} errorStyle={styles.error} retryStyle={styles.retry} retryTextStyle={styles.retryText} /> : null}
            </>}
            {props.requesterApprovals?.map((approval) => <ApprovalRequesterThreadCard
                key={approval.artifact.id} approval={approval} serverId={props.serverId}
                requesterAccountActor={message.requesterAccountActor} returnHref={props.returnHref} />)}
            {pendingMutation && !isTransientMutationStatus(pendingMutation) && props.pendingMutationLabel ? <Text testID={`session-discussion-message-status-${message.localId}`} accessibilityLiveRegion="polite" style={pendingMutation.status === 'failed' ? styles.error : styles.deliveryStatus}>{props.pendingMutationLabel}</Text> : null}
            {props.audienceReview ?? (pendingMutation && props.onDismissMutation ? <MutationRecovery mutation={pendingMutation} onRetry={() => void props.onRetryMutation(pendingMutation.localId)} onDismiss={props.onDismissMutation}
                onInviteMissing={props.onInviteMissing && pendingMutation.missingAccountIds ? () => props.onInviteMissing!(pendingMutation.localId) : undefined} /> : null)}
            {reactable && quickReactOpen ? <MessageQuickReactionPopover testID={`session-discussion-quick-react-${message.id}`} open
                anchorRef={phoneActions ? decisionAnchorRef : reactionAnchorRef} quickReactions={DISCUSSION_QUICK_REACTIONS}
                accountLifetime={props.accountLifetime}
                onClose={() => setQuickReactOpen(false)} onPick={pickReaction} onMore={() => setReactPickerOpen(true)} /> : null}
            {reactable && reactPickerOpen ? <MessageReactionPickerPopover testID={`session-discussion-react-picker-${message.id}`} open
                anchorRef={phoneActions ? decisionAnchorRef : reactionAnchorRef} accountLifetime={props.accountLifetime}
                onClose={() => setReactPickerOpen(false)} onPick={pickReaction} /> : null}
            {reactorsTab && reactionPills.length > 0 ? <DiscussionReactorList
                testID={`session-discussion-reactors-${message.id}`} open anchorRef={reactorsAnchorRef} pills={reactionPills} reactions={message.reactions}
                initialKey={reactorsTab.key} viewerAccountId={props.viewerAccountId} resolveAssetUri={resolveReactionAssetUri}
                onToggle={reactable ? pickReaction : undefined} onClose={closeReactors} /> : null}
            {decisionOpen && decisionSource ? <SaveMemoryDecisionSheet
                seed={seedMemoryDecisionFromMessage(decisionSource, textOf(message, props.resolveAccountLabel, props.resolveSessionLabel))}
                anchorRef={decisionAnchorRef} onClose={() => setDecisionOpen(false)}
                onSaved={() => { setDecisionOpen(false); setDecisionSaved(true); }} /> : null}
    </HappierThreadMessage></SentMessageRise>;
});

/**
 * Exactly one exit per settled state: an unknown outcome or transient failure
 * retries the same identity; a definitive refusal is dismissed and the draft
 * stays for a fresh attempt.
 */
function extractDiscussionTimelineItemKey(item: DisplayTimelineItem): string {
    switch (item.kind) {
        case 'item_activity': return `item-activity:${item.activity.id}`;
        case 'human_message': return `message:${item.message.localId ?? item.message.id}`;
        case 'workflow_run': return `workflow:${item.run.id}`;
        case 'workflow_run_end': return `workflow-end:${item.run.id}`;
        case 'workflow_round': return `round:${item.round.runId}\u0000${item.round.index}\u0000${item.rows[0]!.message.id}`;
        case 'made_task': return `made-task:${item.task.entry.collisionScope}\u0000${item.task.entry.entryId}`;
        case 'crew_invitation': return `crew-invitation:${item.invitation.id}`;
        case 'participant_reply': return `participant:${item.message.id}\u0000${item.sessionId}`;
        default: return `run:${item.entry.runId ?? item.subagent.id}`;
    }
}

/** An agent's finished answer can go to the Session this Discussion is about, unless that Session wrote it itself. */
function canSendDiscussionReply(message: DiscussionDisplayMessage, sessionId: string | null): boolean {
    return sessionId !== null && message.producerV1?.kind === 'agent' && message.producerV1.sessionId !== sessionId
        && resolveDiscussionReplyOutcome(message) === 'answer' && isCommittedDisplayMessage(message);
}

/** Home gives an answer to the Agent Session that asked and records that Session among the answer's receivers. */
function isDiscussionReplyReturnedTo(message: DiscussionDisplayMessage, question: DiscussionDisplayMessage | undefined, sessionId: string | null): boolean {
    return sessionId !== null && question?.producerV1?.kind === 'agent' && question.producerV1.sessionId === sessionId
        && isCommittedDisplayMessage(message) && message.addressingV1?.watcherSessionIds?.includes(sessionId) === true;
}

const DiscussionMessageTimestamp = React.memo(function DiscussionMessageTimestamp(props: Readonly<{ messageId: string; createdAt: number; enabled: boolean }>) {
    const readNextRefresh = React.useCallback((nowMs: number) => readShortRelativeTimeRefreshAtMs(props.createdAt, nowMs), [props.createdAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefresh, props.enabled);
    return <Text
        testID={`session-discussion-message-timestamp-${props.messageId}`}
        accessibilityRole="text"
        accessibilityLabel={formatShortRelativeTimeAt(props.createdAt, nowMs, 'long')}
        style={styles.timestamp}
    >
        {formatShortRelativeTimeAt(props.createdAt, nowMs)}
    </Text>;
});

/** The same post, ready to go once its writer has seen who else can read it now; Edit takes the words back. */
function DiscussionAudienceReview(props: Readonly<{ audience: DiscussionReviewedAudience; viewerAccountId: string;
    onSend: (receipt: string) => void; onEdit: () => void; onRetry: () => void }>) {
    const { audience } = props;
    return <View testID="session-discussion-audience-review" style={styles.audienceReview}>
        {audience.status === 'ready' ? <Text testID="session-discussion-audience-review-readers" accessibilityLiveRegion="polite" style={styles.meta}>
            {describeDiscussionAudience(audience.preview, props.viewerAccountId, audience.cannotOpen)}</Text>
            : audience.status === 'unavailable' ? <Text accessibilityLiveRegion="polite" style={styles.meta}>{t('session.collaboration.discussion.reviewedAudience.unavailable')}</Text> : null}
        <View style={styles.audienceReviewActions}>
            {audience.status === 'unavailable'
                ? <RoundButton testID="session-discussion-audience-review-retry" size="small" title={t('common.retry')} onPress={props.onRetry} />
                : <RoundButton testID="session-discussion-audience-review-send" size="small" title={t('common.send')} disabled={audience.status !== 'ready'}
                    onPress={() => { if (audience.status === 'ready') props.onSend(audience.receipt); }} />}
            <RoundButton testID="session-discussion-audience-review-edit" size="small" display="secondary" title={t('common.edit')} onPress={props.onEdit} />
        </View>
    </View>;
}

function MutationRecovery(props: Readonly<{ mutation: DiscussionRepositoryMutation; onRetry: () => void; onDismiss: () => void;
    onInviteMissing?: () => void }>) {
    if (props.onInviteMissing) {
        const label = props.mutation.errorCode === 'discussion_access_forbidden'
            ? t('session.collaboration.discussion.secondOpinion.shareAndAsk') : t('session.collaboration.discussion.inviteAndSend');
        return <HappierPressable testID="session-discussion-mutation-invite" style={styles.retry} accessibilityRole="button" accessibilityLabel={label} onPress={props.onInviteMissing}><Text style={styles.retryText}>{label}</Text></HappierPressable>;
    }
    const dismissable = props.mutation.status === 'failed' && props.mutation.recovery === 'dismiss';
    const retryable = props.mutation.status === 'outcome_unknown' || (props.mutation.status === 'failed' && !dismissable);
    if (dismissable) {
        return <HappierPressable testID="session-discussion-mutation-dismiss" style={styles.retry} accessibilityRole="button" accessibilityLabel={t('session.collaboration.discussion.dismiss')} onPress={props.onDismiss}><Text style={styles.retryText}>{t('session.collaboration.discussion.dismiss')}</Text></HappierPressable>;
    }
    if (retryable) {
        return <HappierPressable testID="session-discussion-mutation-retry" style={styles.retry} accessibilityRole="button" accessibilityLabel={t('session.collaboration.discussion.retry')} onPress={props.onRetry}><Text style={styles.retryText}>{t('session.collaboration.discussion.retry')}</Text></HappierPressable>;
    }
    return null;
}
