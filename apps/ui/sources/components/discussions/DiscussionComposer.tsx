import { useNewSessionDockBlocksComposerFocus } from '@/components/sessions/new/navigation/newSessionEntry';
import { registerLocalDraftComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { discussionDraftFocusKey } from './useDiscussionDraft';

import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import * as React from 'react';
import type { AnchoredDiscussionThreadProps } from '@happier-dev/plugin-ui/components';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    DISCUSSION_COMPOSER_SUGGESTION_KINDS,
    resolveComposerSuggestionScope,
    resolveComposerSuggestionKind,
    type ComposerAccountMentionSource,
} from '@/components/autocomplete/composerSuggestionKinds';
import { getSuggestions } from '@/components/autocomplete/suggestions';
import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import { matchesComposerSuggestionQuery, type ComposerSuggestionCatalogs } from '@/components/autocomplete/composerSuggestionCatalogs';
import type { TranscriptAccountActor } from '@happier-dev/session-core/messages';
import { resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { DiscussionInitialParticipantV1 } from '@happier-dev/protocol/discussions/participants';
import type { SessionResponsibilityCandidateV1 } from '@happier-dev/protocol/sessions/access/sessionResponsibilityV1';
import type { ExpressionAttachmentHandler } from '@/components/expressions/ExpressionComposerControl';
import type { ExpressionAttachmentDelivery } from '@/components/expressions/expressionChoice';
import { AgentInput } from '@/components/sessions/agentInput';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import type { AgentInputSendOptions } from '@/components/sessions/agentInput/agentInputSendOptions';
import { projectAgentInputAttachmentRowItems, type AgentInputAttachmentsRowItem, type AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { AttachmentFilePicker } from '@/components/sessions/attachments/AttachmentFilePicker';
import { openAttachmentFilePickerFiles, openAttachmentFilePickerImages } from '@/components/sessions/attachments/attachmentFilePickerActions';
import { useAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { createAttachmentActionChip } from '@/components/sessions/agentInput/sessionActions/createAttachmentActionChip';
import { planComposerAttachmentReferenceRemoval } from '@/components/sessions/composer/composerAttachmentReferences';
import { projectComposerAttachmentRowItems } from '@/components/sessions/composer/composerAttachmentProjection';
import { insertComposerAttachmentReferences } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { readComposerAttachmentReferenceIds, type AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { composerAttachmentDraftToView, composerReferencesFromStructuredMentions } from '@/components/sessions/composer/composerScopeAdapters';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ATTACHMENT_NOT_ON_THIS_DEVICE, useDiscussionAttachmentDrafts, type DiscussionAttachmentSendSubmission } from './useDiscussionAttachmentDrafts';
import type { DiscussionDraftAddress } from './useDiscussionDraft';
import {
    structuredInputMentionSurvivesText,
    reconcileStructuredInputMentionsWithText,
    type ComposerStructuredInputMention,
} from '@/components/sessions/agentInput/structuredInputMentions';
import type { SessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { reportDiscussionTypingEdit, stopDiscussionTyping } from '@/sync/domains/session/humanPresence/sessionHumanPresenceRuntime';
import { Modal } from '@/modal';
import { t } from '@/text';
import { presentAttachmentNotAvailableHereAlert } from '@/components/sessions/composer/presentComposerSubmissionBlockedAlert';
import { DISCUSSION_MODEL_SUGGESTION_KEY_PREFIX, orderDiscussionMentionSuggestions } from './discussionMentionOrder';
import type { DiscussionHomeAddress } from './discussionDetailsTarget';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { DiscussionComposerCrew, type DiscussionComposerCrewGroup } from './DiscussionComposerCrew';
import { DiscussionComposerMount } from './DiscussionComposerMount';
import { DiscussionComposerPluginContributions } from './DiscussionComposerPluginContributions';
import { createMentionActionChip } from '@/components/sessions/agentInput/definitions/createMentionActionChip';
import { createRecipientMultiSelectActionChip } from '@/components/sessions/agentInput/definitions/createRecipientActionChip';
import { describeUnstartedMember, readDiscussionAddressing, type DiscussionRecipientSelection } from './useDiscussionRecipientSelection';
import type { RecipientMultiSelectModel } from '@/components/sessions/agentInput/routing/recipientMultiSelectModel';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { readComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import { canRequestDiscussionModelParticipantStart, discussionParticipantSessionId, labelDiscussionAgentMentions, resolveDiscussionParticipantPresentations } from './discussionParticipantPresentation';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { parseComposerSuggestionQuery } from '@/components/autocomplete/composerSuggestionGrammar';

import {
    buildDiscussionContent,
    buildDiscussionModelSlotMentionPayload,
    projectDiscussionEntryParts,
    readDiscussionMentionParticipant,
} from './discussionComposerDocument';

import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';

function projectAccountMentionCandidate(
    actor: Pick<TranscriptAccountActor, 'accountId' | 'profile' | 'accessibility'>,
    viewerAccountId: string,
): SessionResponsibilityCandidateV1 {
    const retained = actor.accessibility === 'former' ? null : actor.profile;
    return { accountId: actor.accountId, profile: {
        name: resolveAccountActorName(actor, actor.accountId === viewerAccountId),
        firstName: retained?.firstName ?? null,
        lastName: retained?.lastName ?? null,
        username: retained?.username ?? null,
        avatarUrl: retained?.avatarUrl ?? null,
    } };
}

export type DiscussionComposerValue = Readonly<{
    text: string;
    /** Exact occurrences admitted by the Discussion draft owner for this text. */
    mentions: readonly ComposerStructuredInputMention[];
    attachments?: readonly PortableComposerAttachmentV1[];
}>;

/** The row of one of this Discussion's agents in the `@` list. */
function discussionSuggestionKey(participant: DiscussionParticipantRoster['participants'][number]): string {
    const sessionId = discussionParticipantSessionId(participant);
    return sessionId !== null ? `session-${sessionId}`
        : participant.participant.kind === 'model' ? `${DISCUSSION_MODEL_SUGGESTION_KEY_PREFIX}${participant.participant.participantSlotId}` : '';
}

function equalDraft(left: DiscussionComposerValue, right: DiscussionComposerValue): boolean {
    return left.text === right.text && pluginJsonValuesEqual(left.mentions, right.mentions)
        && pluginJsonValuesEqual(left.attachments ?? [], right.attachments ?? []);
}


/** The picker joins participant and declared-reference sources through their existing owners. */
function DiscussionComposerInput(props: Readonly<{
    suggestParticipants(query: string, signal: AbortSignal): Promise<AutocompleteSuggestion[]>;
    suggestReferences(query: string, signal: AbortSignal): Promise<AutocompleteSuggestion[]>;
    render(suggest: (query: string, signal: AbortSignal) => Promise<AutocompleteSuggestion[]>): React.ReactElement;
}>): React.ReactElement {
    const suggest = React.useCallback(async (query: string, signal: AbortSignal) => {
        const rows = await Promise.all([props.suggestParticipants(query, signal), props.suggestReferences(query, signal)]);
        return signal.aborted ? [] : rows.flat();
    }, [props.suggestParticipants, props.suggestReferences]);
    return props.render(suggest);
}

/**
 * A human discussion's composer: the one composer (`AgentInput`) with the discussion adapter
 * behind it (INT §6 I4 "One pane"). The adapter owns what is human here — who can be mentioned
 * (people, executable Sessions and inert reserved-model slots from this Discussion's roster), and
 * an empty draft that stays editable — and serializes the document to the discussion's own wire
 * shape, resolving slots to real Session mentions only on Send. Nothing an agent composer carries
 * is offered (no engine, conversational Voice or prompt history);
 * the person gets `@` as a control and dictation, which only writes words into the field.
 */
// The composer brings its own side gutter and half of it below; a pane foot adds the other half, so the
// card sits as far from the pane's bottom edge as from its sides.
const styles = StyleSheet.create((theme) => ({
    root: { paddingBottom: theme.space.s8 },
    /** A document places its card itself (an item's Activity): no seat gap below it. */
    rootDocument: { paddingBottom: 0 },
    hint: { ...Typography.variant('meta'), color: theme.colors.text.tertiary, flexShrink: 1, marginRight: theme.space.s4 },
}));

/** A document's card shares its section's left and right edges: no seat gutter, no conversation column cap. */

const DOCUMENT_COLUMN = Object.freeze({ contentPaddingHorizontal: 0, maxWidthCap: null });

/**
 * Where the composer sits, chosen by its host. Omitted: the conversation's floating composer in the composer seat.
 * `document`: one flat hairline card in a page's flow (an item's Activity), flush with the page's column, with no
 * coat, seat gutter or conversation column cap. `embedded`: inside a card its host already draws (a Doc passage
 * thread). `placeholder` is the host's own empty-field line; one that already says how to address someone stands
 * in for the addressing hint beside Send. An item with an external side passes `audienceChoice`: the footer then
 * offers Internal | its source just before Send, and `externalComment` is set while the source is chosen. Only
 * the placeholder, Send's name, `note` and the send target change with it; the composer stays mounted.
 */
export type DiscussionComposerPresentation = Readonly<{
    placeholder?: string;
    panelPresentation?: 'document' | 'embedded';
    externalComment?: AnchoredDiscussionThreadProps['externalComment'];
    /** Send's name and tooltip when this composer posts to its Discussion ("Comment internally"). */
    sendLabel?: string;
    audienceChoice?: Readonly<{
        mode: 'internal' | 'external';
        externalLabel: string;
        onSelect: (mode: 'internal' | 'external') => void;
    }>;
    /** The one line under the composer: who will read what is sent from here. */
    note?: React.ReactNode;
}>;

export function DiscussionComposer(props: Readonly<{
    scope: ServerAccountScope;
    accountLifetime: ServerAccountScopeLifetime;
    address: DiscussionHomeAddress;
    discussionId?: string;
    /** The page's shared participant roster. */
    roster?: DiscussionParticipantRoster | null;
    onRefreshParticipants?: () => Promise<unknown>;
    ensureParticipantRoster?: () => Promise<DiscussionParticipantRoster | null>;
    availability: SessionCollaborationAvailability;
    value: DiscussionComposerValue;
    onChange: (value: DiscussionComposerValue) => void;
    disabled: boolean;
    isSendDisabled?: boolean;
    expressionMediaDelivery?: ExpressionAttachmentDelivery;
    /** The repository is still settling this submission; AgentInput owns its pending affordance. */
    isSending?: boolean;
    onSend: (content: ReturnType<typeof buildDiscussionContent>, attachments?: DiscussionAttachmentSendSubmission) => void;
    /** The draft this composer edits; its attachment tray shares the address (one draft, one tray). */
    draftAddress: DiscussionDraftAddress;
    /** Send-only resolution of inert model slots; never called by typing or selection. */
    prepareParticipantMentions?: (document: DiscussionComposerValue, isCurrent: () => boolean) => Promise<ReturnType<typeof buildDiscussionContent> | null>;
    /** The page's own composer controls after `@` (a running Discussion's Run…). */
    extraActionChips?: readonly AgentInputExtraActionChip[];
    /** Who this draft addresses by default (C3 DISC-18): the session Send to chip, leading the rail. */
    recipients?: RecipientMultiSelectModel<unknown> & Partial<Pick<DiscussionRecipientSelection, 'withMentions' | 'toggleCrew'>>;
    /** The Crews this person invited: they look over the field, and a press asks one. */
    crews?: readonly DiscussionComposerCrewGroup[];
    /**
     * A New Discussion's chosen invitees: before a roster exists they are who `@` can address in the
     * first message (C3 §6.1), with the names the page already resolved for them.
     */
    invited?: Readonly<{ participants: readonly DiscussionInitialParticipantV1[]; accounts: ReadonlyMap<string, TranscriptAccountActor> }>;
    /** What this draft is about (the passage it comments on, the message it answers), in the composer's badge row. */
    contextItems?: readonly AgentInputAttachmentsRowItem[];
    /** Whether the draft holds files or other added material beside its words. */
    onCarriesMaterialChange?: (carries: boolean) => void;
    /** Opened for writing (a comment just started): the field takes the caret once, when it can. */
    focusOnOpen?: boolean;
} & DiscussionComposerPresentation>): React.ReactElement {
    const { scope, availability, accountLifetime, externalComment } = props;
    const textOnly = externalComment !== undefined;
    const disabled = externalComment === undefined && props.disabled;
    const controlsDisabled = disabled || (externalComment?.disabled ?? props.isSendDisabled === true);
    // In an open thread the next message is written while the last one is on its way, so its Send to line stays.
    const recipientsReadOnly = controlsDisabled && (disabled || externalComment !== undefined || !props.discussionId);
    const recordingVisibility = useSessionRecordingVisibility(availability === 'available' && !disabled);
    const currentContext = React.useRef({ accountLifetime, discussionId: props.discussionId, disabled, availability, roster: props.roster, invited: props.invited, recordingVisibility });
    currentContext.current = { accountLifetime, discussionId: props.discussionId, disabled, availability, roster: props.roster, invited: props.invited, recordingVisibility };
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const sending = React.useRef<Readonly<{ accountLifetime: ServerAccountScopeLifetime; discussionId: string | undefined }> | null>(null);
    // The draft owner admits the controlled value; this binding only pairs input callbacks.
    const composerMentions = props.value.mentions;

    // The composer reports text and mentions in separate callbacks, in either order. The draft
    // admits a mention only against the text it covers, so both are written together from the
    // latest pair; an external draft replacement (another device, a clear after send) resets it.
    const latestRef = React.useRef(props.value);
    const revisionRef = React.useRef(0);
    const observedValueRef = React.useRef(props.value);
    if (observedValueRef.current !== props.value) {
        observedValueRef.current = props.value;
        if (!equalDraft(props.value, latestRef.current)) {
            latestRef.current = props.value;
            revisionRef.current += 1;
        }
    }
    const onChangeRef = React.useRef(props.onChange);
    onChangeRef.current = props.onChange;
    const write = React.useCallback((next: DiscussionComposerValue) => {
        const merged = { ...latestRef.current, ...next };
        if (!equalDraft(merged, latestRef.current)) revisionRef.current += 1;
        latestRef.current = merged;
        onChangeRef.current(merged);
    }, []);

    // Files go through the Session attachment owners: one intake, tray and upload-source model (N2-ATT).
    // Removing a file from the tray also removes its inline chip from the text, as in a Session.
    const removeAttachmentToken = React.useCallback((attachmentId: string) => {
        const latest = latestRef.current;
        const edits = planComposerAttachmentReferenceRemoval({ text: latest.text,
            references: composerReferencesFromStructuredMentions({ text: latest.text, mentions: latest.mentions }) }, [attachmentId]);
        if (edits.length === 0) return;
        let text = latest.text;
        for (const edit of [...edits].sort((left, right) => right.range.start - left.range.start)) {
            text = text.slice(0, edit.range.start) + edit.text + text.slice(edit.range.end);
        }
        write({ text, mentions: reconcileStructuredInputMentionsWithText({ previousText: latest.text, nextText: text, mentions: latest.mentions }) });
    }, [write]);
    const composer = React.useMemo(() => props.discussionId
        ? { kind: 'discussion' as const, discussionId: props.discussionId } : null, [props.discussionId]);
    // A picked file gets its inline chip at the caret, as in a Session; drops and pastes are placed by the input itself.
    const insertPickedTokens = React.useCallback((drafts: readonly AttachmentDraft[]) => {
        if (composer && accountLifetime.isCurrent()) insertComposerAttachmentReferences({ ref: composer, scope: accountLifetime.scope,
            items: drafts.map(draft => ({ draft })) });
    }, [accountLifetime, composer]);
    const uploadConfig = useAttachmentsUploadConfig();
    const attachments = useDiscussionAttachmentDrafts({ scope, address: props.draftAddress,
        enabled: availability === 'available', maxFileBytes: uploadConfig.maxFileBytes,
        onPickedDrafts: insertPickedTokens, onRemoveDraft: removeAttachmentToken });
    const { filePickerRef, prepareSubmission, settleSubmission, getDraftsSnapshot, pasteClipboardImage, draftsLoading } = attachments;

    const internal = externalComment === undefined;
    const presenceTarget = React.useMemo(() => internal && props.discussionId
        ? { serverId: props.address.serverId, discussionId: props.discussionId }
        : null, [internal, props.address.serverId, props.discussionId]);
    React.useEffect(() => {
        if (disabled && presenceTarget) stopDiscussionTyping(presenceTarget, accountLifetime);
    }, [accountLifetime, disabled, presenceTarget]);
    React.useEffect(() => () => {
        if (presenceTarget) stopDiscussionTyping(presenceTarget, accountLifetime);
    }, [accountLifetime, presenceTarget]);
    const onFocusChange = React.useCallback((focused: boolean) => {
        if (!focused && presenceTarget) stopDiscussionTyping(presenceTarget, accountLifetime);
    }, [accountLifetime, presenceTarget]);

    const onChangeText = React.useCallback((text: string) => {
        if (presenceTarget) reportDiscussionTypingEdit(presenceTarget, text.trim().length > 0, accountLifetime);
        write({ text, mentions: latestRef.current.mentions });
    }, [accountLifetime, presenceTarget, write]);

    const onMentionsChange = React.useCallback((mentions: readonly ComposerStructuredInputMention[]) => {
        const text = latestRef.current.text;
        if (mentions.every((mention) => structuredInputMentionSurvivesText(text, mention))) {
            write({ text, mentions });
            return;
        }
        // Reported ahead of the text it covers: the text change that follows writes both.
        latestRef.current = { ...latestRef.current, text, mentions };
    }, [write]);

    const [candidateRetry, setCandidateRetry] = React.useState(0);
    const suggestParticipants = React.useCallback(async (query: string, signal: AbortSignal) => {
        const context = currentContext.current;
        const invited = props.discussionId ? null : context.invited ?? null;
        const isCurrent = () => mounted.current && accountLifetime.isCurrent() && !signal.aborted
            && currentContext.current.accountLifetime === accountLifetime
            && currentContext.current.discussionId === props.discussionId
            && currentContext.current.invited === context.invited
            && !currentContext.current.disabled && currentContext.current.availability === 'available';
        if (!isCurrent()) return [];
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        if (!isCurrent()) return [];
        const client = createDiscussionClient({ scope, availability: context.availability });
        const parsedQuery = parseComposerSuggestionQuery(query);
        const scopedQuery = parsedQuery?.trigger === '@' ? resolveComposerSuggestionScope('@', parsedQuery.query) : null;
        const [sessionAcquisition, peopleAcquisition, admittedRoster] = await Promise.allSettled([
            scopedQuery && (scopedQuery.kind === null || scopedQuery.kind === 'session')
                ? client.listCandidates({ source: 'sessions' }, signal) : null,
            scopedQuery && (scopedQuery.kind === null || scopedQuery.kind === 'accountMention')
                ? client.listCandidates({ source: 'people', query: scopedQuery.scopedQuery }, signal) : null,
            scopedQuery ? props.ensureParticipantRoster?.() : undefined,
        ]);
        if (!isCurrent()) return [];
        const sessionCandidates = sessionAcquisition.status === 'fulfilled' ? sessionAcquisition.value : null;
        const peopleCandidates = peopleAcquisition.status === 'fulfilled' ? peopleAcquisition.value : null;
        // Candidate acquisition is demand driven. The roster retains already
        // admitted people, Sessions and model slots beside the ordinary Invite candidates.
        const acquired = admittedRoster.status === 'fulfilled' ? admittedRoster.value : undefined;
        const candidateRoster = acquired === undefined ? context.roster : acquired;
        const roster = props.discussionId && candidateRoster?.discussionId === props.discussionId ? candidateRoster : null;
        const sessions: Array<NonNullable<ComposerSuggestionCatalogs['sessions']>[number]> = [];
        const sessionIds = new Set<string>();
        const rosterParticipants = roster?.participants ?? [];
        const presentations = resolveDiscussionParticipantPresentations(rosterParticipants, scope.serverId, [], recordingVisibility);
        const rosterSessions = new Map<string, typeof presentations[number]>();
        if (roster) {
            for (const [index, participant] of rosterParticipants.entries()) {
                const sessionId = discussionParticipantSessionId(participant);
                if (sessionId === null) continue;
                sessionIds.add(sessionId);
                rosterSessions.set(sessionId, presentations[index]!);
            }
        } else if (invited) {
            for (const participant of invited.participants) {
                if (participant.kind === 'session') sessionIds.add(participant.sessionId);
            }
        }
        const hereSessionIds = new Set(sessionIds);
        if (sessionCandidates?.kind === 'succeeded') {
            for (const candidate of sessionCandidates.value.candidates) {
                if (candidate.kind === 'session') sessionIds.add(candidate.selection.session.sessionId);
            }
        }
        for (const sessionId of sessionIds) {
            const presentation = rosterSessions.get(sessionId);
            if (presentation ? presentation.privateSession : !recordingVisibility({ serverId: scope.serverId, sessionId })) continue;
            const display = presentation?.sessionDisplay === undefined
                ? readComposerSessionSuggestionDisplay({ serverId: scope.serverId, sessionId })
                : presentation.sessionDisplay;
            const neutralLabel = t('session.collaboration.discussion.participants.session');
            sessions.push({
                id: sessionId,
                title: presentation?.label ?? display?.title ?? neutralLabel,
                serverId: scope.serverId,
                workspaceLabel: display?.workspaceLabel ?? null,
                agentLabel: display?.agentLabel ?? presentation?.label ?? neutralLabel,
                agentId: presentation?.agentId ?? display?.agentId ?? null,
                machineId: presentation?.machineId ?? display?.machineId ?? null,
                lastActivityAt: display?.lastActivityAt ?? null,
            });
        }
        const accountMentions: ComposerAccountMentionSource = {
            search: async ({ query, limit }) => {
                const people = new Map<string, SessionResponsibilityCandidateV1>();
                const addMatchingLocalAccount = (actor: Parameters<typeof projectAccountMentionCandidate>[0]) => {
                    const candidate = projectAccountMentionCandidate(actor, scope.accountId);
                    if (matchesComposerSuggestionQuery(candidate.profile.name ?? '', query)
                        || matchesComposerSuggestionQuery(candidate.profile.username ?? '', query)) {
                        people.set(candidate.accountId, candidate);
                    }
                };
                if (invited) {
                    for (const participant of invited.participants) {
                        if (participant.kind !== 'account' || participant.accountId === scope.accountId) continue;
                        const actor = invited.accounts.get(participant.accountId);
                        if (actor) addMatchingLocalAccount(actor);
                    }
                } else if (roster) {
                    for (const actor of roster.accountActors ?? []) {
                        if (actor.accountId === scope.accountId) continue;
                        addMatchingLocalAccount(actor);
                    }
                }
                if (peopleCandidates?.kind === 'succeeded') {
                    for (const candidate of peopleCandidates.value.candidates) {
                        if (candidate.kind !== 'account' || people.has(candidate.participant.accountId)) continue;
                        people.set(candidate.participant.accountId, { accountId: candidate.participant.accountId, profile: {
                            name: candidate.profile.name ?? null, username: candidate.profile.username ?? null,
                            firstName: candidate.profile.firstName ?? null, lastName: candidate.profile.lastName ?? null,
                            avatarUrl: candidate.profile.avatarUrl ?? null,
                        } });
                    }
                } else if (!roster && !invited) throw new Error('Discussion candidates unavailable');
                const matches = [...people.values()];
                return { candidates: matches.slice(0, limit), hasMore: matches.length > limit
                    || (peopleCandidates?.kind === 'succeeded' && peopleCandidates.value.nextCursor !== null) };
            },
            // Existing threads renew from their roster owner; drafts without a
            // roster renew this handler to run the same demanded candidate query.
            retry: () => {
                if (props.onRefreshParticipants) void props.onRefreshParticipants();
                else setCandidateRetry(revision => revision + 1);
            },
        };
        const suggestions = await getSuggestions(null, query, {
            kinds: DISCUSSION_COMPOSER_SUGGESTION_KINDS,
            accountMentions,
            // A source receives plain text, so only what the text itself can carry is offered there.
            expressionAttachments: !textOnly,
            // The candidate owner supplies Sessions; do not fall back to Recent.
            catalogs: { sessions },
            accountLifetime,
            signal,
        });
        if (roster && parsedQuery?.trigger === '@') {
            const scoped = resolveComposerSuggestionScope('@', parsedQuery.query);
            if (scoped.kind === null || scoped.kind === 'session') {
                const limit = resolveComposerSuggestionKind('session').limit;
                const readInviterName = (accountId: string | null | undefined) => {
                    const actor = accountId ? roster.accountActors?.find(entry => entry.accountId === accountId) : undefined;
                    const profile = actor && projectAccountMentionCandidate(actor, scope.accountId).profile;
                    return profile?.name ?? profile?.username ?? null;
                };
                const readers = new Set(rosterParticipants.flatMap(participant => participant.answerPolicy === 'reads_only'
                    ? [discussionSuggestionKey(participant)] : []));
                let sessionCount = suggestions.filter(suggestion => suggestion.kind === 'session').length;
                for (const [index, participant] of rosterParticipants.entries()) {
                    if (sessionCount >= limit) break;
                    if (!('sessionId' in participant) || participant.sessionId !== null) continue;
                    const display = presentations[index]!;
                    if (!matchesComposerSuggestionQuery(display.label, scoped.scopedQuery)) continue;
                    const payload = buildDiscussionModelSlotMentionPayload(participant.participant.participantSlotId, display.label);
                    suggestions.push({ kind: 'session', key: `${DISCUSSION_MODEL_SUGGESTION_KEY_PREFIX}${participant.participant.participantSlotId}`,
                        text: formatInlineReferenceTokenV1(payload), label: display.label,
                        structuredInput: payload,
                        // Only whoever invited it can start it; the others see it with that reason.
                        ...(canRequestDiscussionModelParticipantStart(participant) ? {} : { disabled: true as const,
                            description: describeUnstartedMember(readInviterName(participant.invitedByAccountId)) }),
                        ...(display.agentId ? { icon: <SessionAgentCatalogIdentityIcon agentId={display.agentId}
                            machineId={display.machineId} serverId={scope.serverId} size={16} /> } : {}),
                    });
                    sessionCount++;
                }
                for (const [index, suggestion] of suggestions.entries()) {
                    if (readers.has(suggestion.key)) suggestions[index] = { ...suggestion,
                        description: t('session.collaboration.discussion.controls.crewReadsOnly') };
                }
            }
        }
        if (!isCurrent()) return [];
        return parsedQuery?.trigger !== '@' ? suggestions : orderDiscussionMentionSuggestions(suggestions, {
            accountIds: new Set(roster ? (roster.accountActors ?? []).map(actor => actor.accountId)
                : (invited?.participants ?? []).flatMap(participant => participant.kind === 'account' ? [participant.accountId] : [])),
            sessionIds: hereSessionIds,
            group: t('session.collaboration.discussion.participants.hereGroup'),
            ...(roster ? { agentKeys: rosterParticipants.map(discussionSuggestionKey) } : {}),
        });
    }, [accountLifetime, availability, candidateRetry, textOnly, props.discussionId, props.invited, props.roster, props.onRefreshParticipants, props.ensureParticipantRoster, recordingVisibility, scope.serverId, scope.accountId]);

    const onSendProp = props.onSend;
    const prepareParticipantMentions = props.prepareParticipantMentions;
    const send = React.useCallback(async (options?: AgentInputSendOptions) => {
        const latest = latestRef.current;
        const inputText = options?.inputTextOverride ?? latest.text;
        const active = sending.current;
        // The text can name a file this tray doesn't hold: its stored files are still being read, or the draft came from
        // another device. Nothing is sent without it. Stickers and the like travel in the document itself.
        const pickedIds = new Set(latest.attachments?.map(attachment => attachment.instanceId));
        const namedFileIds = [...readComposerAttachmentReferenceIds(latest.mentions ?? [])].filter(id => !pickedIds.has(id));
        const hasFiles = getDraftsSnapshot().length > 0 || namedFileIds.length > 0;
        if (disabled || (active?.accountLifetime === accountLifetime && active.discussionId === props.discussionId)
            || !accountLifetime.isCurrent()) return;
        if (externalComment) {
            // A source receives only the person's plain comment: a mention goes as its name (the line under the
            // composer says it notifies no one there). Files stay in the draft.
            if (namedFileIds.length > 0 && getDraftsSnapshot().length === 0 && !draftsLoading) presentAttachmentNotAvailableHereAlert();
            if (externalComment.disabled || externalComment.pending || !inputText.trim() || hasFiles
                || (latest.attachments?.length ?? 0) > 0) return;
            const revision = revisionRef.current;
            if (await externalComment.onSend(projectInlineReferenceLabelsV1(inputText)) && mounted.current && accountLifetime.isCurrent()
                && currentContext.current.accountLifetime === accountLifetime && revisionRef.current === revision) {
                write({ text: '', mentions: [] });
            }
            return;
        }
        const entryParts = projectDiscussionEntryParts(latest.attachments, scope.accountId);
        if (!entryParts || (inputText.trim().length === 0 && !hasFiles && entryParts.length === 0)) return;
        const text = inputText.trim() ? inputText : '';
        if (presenceTarget) stopDiscussionTyping(presenceTarget, accountLifetime);
        const mentions = reconcileStructuredInputMentionsWithText({ previousText: latest.text, nextText: text,
            mentions: latest.mentions });
        const needsModelSessions = mentions.some(mention => readDiscussionMentionParticipant(mention)?.kind === 'model');
        const buildContent = (attachments?: Parameters<typeof buildDiscussionContent>[3]) => {
            const context = currentContext.current;
            const content = buildDiscussionContent(text, mentions, undefined, attachments, entryParts);
            return context.discussionId && context.roster?.discussionId === context.discussionId
                ? labelDiscussionAgentMentions(content, context.roster.participants, scope.serverId, context.recordingVisibility)
                : content;
        };
        if (!needsModelSessions && !hasFiles) {
            onSendProp(buildContent());
            return;
        }
        if (needsModelSessions && !prepareParticipantMentions) return;
        const revision = revisionRef.current;
        const discussionId = props.discussionId;
        const attempt = { accountLifetime, discussionId };
        const isCurrent = () => mounted.current && accountLifetime.isCurrent()
            && currentContext.current.accountLifetime === accountLifetime && currentContext.current.discussionId === discussionId
            && !currentContext.current.disabled && currentContext.current.availability === 'available'
            && revisionRef.current === revision && sending.current === attempt;
        sending.current = attempt;
        try {
            // Model slots resolve to Sessions first (only on Send); a send with files carries them as attachment parts.
            const resolved = needsModelSessions && prepareParticipantMentions ? await prepareParticipantMentions({ text, mentions }, isCurrent) : null;
            if ((needsModelSessions && !resolved) || !isCurrent()) return;
            if (!hasFiles) {
                onSendProp(resolved ? { ...resolved, parts: [...resolved.parts, ...entryParts] }
                    : buildContent());
                return;
            }
            // The tray shows these files uploading until the page settles them from its mutation status.
            // A file that cannot be read stays in the tray marked failed (the shared owner settles it), and nothing is sent.
            const submission = await prepareSubmission({ isCurrent, namedFileIds }).catch((error: unknown) => {
                if (error instanceof Error && 'code' in error && error.code === ATTACHMENT_NOT_ON_THIS_DEVICE) {
                    if (isCurrent()) presentAttachmentNotAvailableHereAlert();
                    return null;
                }
                // Files that could not be read back have no tray row to say why.
                if (isCurrent() && getDraftsSnapshot().length === 0 && error instanceof Error) Modal.alert(t('common.error'), error.message);
                return null;
            });
            if (!submission) return;
            if (!isCurrent()) { settleSubmission(submission.drafts, 'failed', 'canceled'); return; }
            let content: ReturnType<typeof buildDiscussionContent>;
            try {
                content = resolved
                    ? { ...resolved, parts: [...resolved.parts, ...submission.attachments.map(attachment => ({ t: 'attachment' as const, attachment })), ...entryParts] }
                    : buildContent(submission.attachments);
            } catch (error) {
                settleSubmission(submission.drafts, 'failed', 'discussion_invalid_content');
                throw error;
            }
            onSendProp(content, { sources: submission.sources, settle: (status, errorCode) => settleSubmission(submission.drafts, status, errorCode) });
        } finally { if (sending.current === attempt) sending.current = null; }
    }, [accountLifetime, disabled, draftsLoading, externalComment, getDraftsSnapshot, onSendProp, prepareSubmission, presenceTarget, prepareParticipantMentions, props.discussionId, scope.accountId, scope.serverId, settleSubmission, write]);

    // `@` as a control and the one-line addressing rule beside send (lab T2-A): the trigger is written into
    // the document and the field focused, so the composer's own suggestions open on it.
    const focusRequestRef = React.useRef<(() => void) | null>(null);
    const draftFocusKey = discussionDraftFocusKey(scope, props.draftAddress);
    const dockBlocksComposerFocus = useNewSessionDockBlocksComposerFocus();
    React.useEffect(() => registerLocalDraftComposerFocus(draftFocusKey, {
        isCurrent: () => accountLifetime.isCurrent(),
        focusComposer() {
            if (dockBlocksComposerFocus || disabled || availability !== 'available' || !focusRequestRef.current) return false;
            focusRequestRef.current();
            return true;
        },
    }), [accountLifetime, availability, disabled, dockBlocksComposerFocus, draftFocusKey]);
    const focusOnOpen = React.useRef(props.focusOnOpen === true);
    const captureFocusRequest = React.useCallback((request: (() => void) | null) => {
        focusRequestRef.current = request;
        if (!request || !focusOnOpen.current) return;
        focusOnOpen.current = false;
        requestAnimationFrame(() => focusRequestRef.current?.());
    }, []);
    // The mounted Composer binding also listens for the focus request: one listener per binding feeds both,
    // so a new binding still receives the composer's request.
    type FocusRequestListener = (request: (() => void) | null) => void;
    const [focusListenersRef] = React.useState(() => ({ current: new WeakMap<FocusRequestListener, FocusRequestListener>() }));
    const focusRequestListener = (bound: FocusRequestListener | undefined): FocusRequestListener => {
        if (!bound) return captureFocusRequest;
        let listener = focusListenersRef.current.get(bound);
        if (!listener) {
            listener = (request) => { captureFocusRequest(request); bound(request); };
            focusListenersRef.current.set(bound, listener);
        }
        return listener;
    };
    const insertMention = React.useCallback(() => {
        const latest = latestRef.current;
        const text = latest.text.length === 0 || /\s$/.test(latest.text) ? `${latest.text}@` : `${latest.text} @`;
        write({ text, mentions: latest.mentions });
        requestAnimationFrame(() => focusRequestRef.current?.());
    }, [write]);
    const pageChips = props.extraActionChips;
    const recipients = React.useMemo(() => props.recipients?.withMentions?.(composerMentions) ?? props.recipients,
        [composerMentions, props.recipients]);
    const addressing = readDiscussionAddressing(recipients);
    const answerableIds = React.useMemo(() => new Set(recipients?.targets.flatMap(target => target.disabled ? [] : [target.id])), [recipients?.targets]);
    const askCrew = recipients?.toggleCrew;
    const toggleCrew = React.useMemo(() => askCrew && ((memberIds: readonly string[]) => {
        askCrew(memberIds);
        focusRequestRef.current?.();
    }), [askCrew]);
    const placeholder = externalComment?.placeholder ?? props.placeholder ?? (addressing.namedLabel === null
        ? t('session.collaboration.discussion.messagePlaceholder') : t('session.collaboration.discussion.controls.writeTo', { name: addressing.namedLabel }));
    const attachChip = React.useMemo(() => createAttachmentActionChip({
        onPickFile: () => openAttachmentFilePickerFiles(filePickerRef.current),
        onPickImage: () => openAttachmentFilePickerImages(filePickerRef.current),
        onPasteImage: pasteClipboardImage,
        disabled: externalComment !== undefined || controlsDisabled || availability !== 'available',
    }), [availability, controlsDisabled, externalComment, filePickerRef, pasteClipboardImage]);
    const mentionChips = React.useMemo(() => {
        const recipientChip = recipients ? createRecipientMultiSelectActionChip({ isReadOnly: recipientsReadOnly, model: recipients, onIntent: props.onRefreshParticipants }) : undefined;
        // The Session order: Send to, then the paperclip, then the page's own controls.
        return [...(recipientChip ? [recipientChip] : []), attachChip, createMentionActionChip({
            label: t('session.collaboration.discussion.composer.mention'),
            disabled: controlsDisabled,
            onMention: insertMention,
        }), ...(pageChips ?? [])];
    }, [attachChip, controlsDisabled, insertMention, pageChips, props.onRefreshParticipants, recipients, recipientsReadOnly]);
    const draftAttachments = props.value.attachments;
    const hasEntryDrafts = (draftAttachments?.length ?? 0) > 0;
    const attachmentEntries = useAppShellPluginUiProjection(view => areServerAccountScopesEqual(view.accountLifetime?.scope, scope)
        ? view.pluginUiProjection?.composerAttachmentsById : undefined, hasEntryDrafts);
    const attachmentCatalog = React.useMemo(() => ({ entriesById: attachmentEntries }), [attachmentEntries]);
    const removeEntryDraft = React.useCallback((instanceId: string) => {
        if (disabled || !accountLifetime.isCurrent()) return;
        const latest = latestRef.current;
        write({ ...latest, attachments: latest.attachments?.filter(attachment => attachment.instanceId !== instanceId) ?? [] });
    }, [accountLifetime, disabled, write]);
    // Inline emoji and media retained for the first message share the draft attachment tray.
    const addExpression = React.useCallback<ExpressionAttachmentHandler>((attachment, delivery) => {
        if (disabled || !accountLifetime.isCurrent()) return;
        if (delivery === 'send') {
            const parts = projectDiscussionEntryParts([attachment], scope.accountId);
            if (parts) onSendProp(buildDiscussionContent('', [], undefined, undefined, parts));
            return;
        }
        const latest = latestRef.current;
        write({ ...latest, attachments: [...(latest.attachments ?? []), attachment] });
    }, [accountLifetime, disabled, onSendProp, scope.accountId, write]);
    const entries = React.useMemo(() => projectDiscussionEntryParts(draftAttachments, scope.accountId), [draftAttachments, scope.accountId]);
    const entryAttachmentRows = React.useMemo(() => projectComposerAttachmentRowItems({
        attachments: (draftAttachments ?? []).map(record => composerAttachmentDraftToView(record, attachmentCatalog)),
        onRemove: disabled ? undefined : removeEntryDraft, entriesById: attachmentEntries,
    }), [attachmentCatalog, attachmentEntries, disabled, draftAttachments, removeEntryDraft]);
    const attachmentRowItems = React.useMemo(() => projectAgentInputAttachmentRowItems({
        items: entryAttachmentRows.length ? [...(props.contextItems ?? []), ...entryAttachmentRows] : props.contextItems,
        transferAttachments: attachments.agentInputAttachments }), [attachments.agentInputAttachments, entryAttachmentRows, props.contextItems]);
    const phone = useSurfaceStateSize() === 'phone';
    // The rule beside send shares the action row with the chip rail; where the composer itself is narrow
    // (a narrow pane, large text) the rail keeps the room. Hidden until measured, so it never squeezes in first.
    const [composerWidth, setComposerWidth] = React.useState<number | null>(null);
    const hintFits = composerWidth !== null && composerWidth >= HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
    // A new Discussion's page says how addressing works itself, so the line beside send is for a running thread.
    // A host's own placeholder already tells the person how to address someone.
    const documentPanel = props.panelPresentation === 'document';
    // To already says who answers (a named agent, the default, or nobody); the line would contradict it.
    const addressingHint = phone || !hintFits || !props.discussionId || props.placeholder !== undefined || addressing.agentDecided ? undefined : <Text testID="session-discussion-composer-hint" style={styles.hint} numberOfLines={1}>{t('session.collaboration.discussion.composer.mentionHint')}</Text>;
    const externalDraftHasPrivateContent = hasEntryDrafts || attachments.agentInputAttachments.length > 0;
    const { onCarriesMaterialChange } = props;
    React.useEffect(() => { onCarriesMaterialChange?.(externalDraftHasPrivateContent); }, [externalDraftHasPrivateContent, onCarriesMaterialChange]);
    // Internal | <source>, at the footer's small control size just before Send (lab polish-1130 §5).
    const audienceChoice = props.audienceChoice;
    const externalAudienceLabel = audienceChoice?.externalLabel;
    const audienceTabs = React.useMemo(() => externalAudienceLabel === undefined ? null : [
        { id: 'internal' as const, label: t('session.collaboration.discussion.controls.audienceInternal') },
        { id: 'external' as const, label: externalAudienceLabel },
    ], [externalAudienceLabel]);
    const audienceControl = audienceChoice && audienceTabs ? (
        <SegmentedTabBar<'internal' | 'external'>
            role="radiogroup"
            compact
            preserveFocusOnPress
            segmentSizing="content"
            accessibilityLabel={t('session.collaboration.discussion.controls.audienceChoice')}
            testIDPrefix="session-discussion-composer-audience"
            tabs={audienceTabs}
            activeTabId={audienceChoice.mode}
            onSelectTab={audienceChoice.onSelect}
        />
    ) : undefined;
    const sendLabel = externalComment?.sendLabel ?? props.sendLabel ?? (documentPanel ? t('common.send') : undefined);
    const crewFaces = recipients && props.crews?.length && !documentPanel ? <DiscussionComposerCrew crews={props.crews} serverId={scope.serverId}
        phone={composerWidth !== null && !hintFits} askedIds={recipients.checkedIds ?? recipients.selectedIds}
        answerableIds={answerableIds} onToggle={controlsDisabled ? undefined : toggleCrew} /> : null;
    const readDocument = React.useCallback(() => ({ ...latestRef.current, revision: revisionRef.current }), []);
    const renderInput = (binding: Partial<React.ComponentProps<typeof AgentInput>> = {}, focusChanged?: (focused: boolean) => void) => {
        return (
            <AgentInput
                {...binding}
                onComposerFocusRequestChange={focusRequestListener(binding.onComposerFocusRequestChange)}
                extraActionChips={binding.extraActionChips ?? mentionChips}
                trailingAccessory={audienceControl ?? addressingHint}
                statusCard={crewFaces} collapseEmptyStatusRow={crewFaces !== null}
                attachmentRowItems={attachmentRowItems} attachmentsLoading={attachments.draftsLoading}
                onAttachmentsAdded={externalComment === undefined && availability === 'available' && !controlsDisabled ? attachments.addWebFiles : undefined}
                hasSendableAttachments={externalComment === undefined && (attachments.hasSendableAttachments || (entries?.length ?? 0) > 0)}
                expressionAccountLifetime={accountLifetime}
                expressionMediaDelivery={props.expressionMediaDelivery}
                onExpressionAttachment={externalComment === undefined && availability === 'available' && !controlsDisabled ? addExpression : null}
                value={props.value.text}
                placeholder={placeholder}
                inputAccessibilityLabel={placeholder}
                panelPresentation={props.panelPresentation}
                {...(documentPanel ? DOCUMENT_COLUMN : {})}
                submitAccessibilityLabel={sendLabel ?? t('common.send')}
                submitTooltipLabel={sendLabel}
                onChangeText={onChangeText}
                structuredInputMentions={composerMentions}
                onStructuredInputMentionsChange={onMentionsChange}
                onComposerFocusChange={(focused) => { onFocusChange(focused); focusChanged?.(focused); }}
                onSend={send}
                disabled={disabled}
                isSendDisabled={externalComment ? externalComment.disabled || externalDraftHasPrivateContent : (props.isSendDisabled && !(props.discussionId && props.isSending)) || entries === null}
                isSending={externalComment?.pending ?? props.isSending}
                autocompleteKinds={DISCUSSION_COMPOSER_SUGGESTION_KINDS}
                autocompleteSuggestions={binding.autocompleteSuggestions ?? suggestParticipants}
                engineControls="none"
                voiceAffordance="dictation"
                messageHistory="none"
                promptLibrary="none"
                // The roster (or, before create, the chosen invitees) is who can be addressed; no Account-wide Recent.
                referenceRecents="none"
            />
        );
    };
    return (
        <View testID="session-discussion-composer-root" style={[styles.root, documentPanel ? styles.rootDocument : null]}
            onLayout={(event) => { const width = Math.round(event.nativeEvent.layout.width); setComposerWidth(current => current === width ? current : width); }}>
            <DiscussionComposerMount
                composer={composer} scope={scope} lifetime={accountLifetime}
                available={externalComment === undefined && availability === 'available'} disabled={disabled}
                attachmentCatalog={attachmentCatalog} readDocument={readDocument} writeDocument={write}
            >{(binding, focusChanged) => <DiscussionComposerPluginContributions
                composer={composer} lifetime={accountLifetime} enabled={externalComment === undefined && availability === 'available'}
            >{slots => <DiscussionComposerInput suggestParticipants={suggestParticipants} suggestReferences={slots.suggestReferences}
                render={suggest => <>
                {/* A plugin's line sits in the composer's column, as in a Session (one auxiliary frame owner). */}
                {React.Children.count(slots.beforeComposer) > 0 ? <ComposerAuxiliaryFrame>{slots.beforeComposer}</ComposerAuxiliaryFrame> : null}
                {renderInput({ ...binding, autocompleteSuggestions: suggest,
                    statusRegions: slots.statusRegions,
                    extraActionChips: [...mentionChips, ...slots.extraActionChips] }, focusChanged)}
                {React.Children.count(slots.afterComposer) > 0 ? <ComposerAuxiliaryFrame>{slots.afterComposer}</ComposerAuxiliaryFrame> : null}
            </>} />}</DiscussionComposerPluginContributions>}</DiscussionComposerMount>
            {props.note ?? null}
            <AttachmentFilePicker ref={filePickerRef} onAttachmentsPicked={attachments.addPickedAttachments} multiple />
        </View>
    );
}
