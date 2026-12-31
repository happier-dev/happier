import * as React from 'react';

import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

import type {
    AgentInputExtraActionChip,
    AgentInputExtraActionChipRenderContext,
} from '@/components/sessions/agentInput/agentInputContracts';
import type { SelectionListStep } from '@/components/ui/selectionList';
import type { SessionParticipantTarget } from '@/sync/domains/session/participants/participantTargets';
import { t } from '@/text';
import { getRecipientActionChipPlacement } from './agentInputActionChipPlacements';
export { getRecipientActionChipPlacement } from './agentInputActionChipPlacements';

import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RecipientChip, resolveRecipientMultiSelectLabel } from '../routing/RecipientChip';
import { RECIPIENT_EVERYONE_ID, RECIPIENT_INVITE_ID, RECIPIENT_NOBODY_ID, readRecipientCheckedIds, type RecipientMultiSelectModel } from '../routing/recipientMultiSelectModel';
import { SessionTalkPicker, readSessionTalkSelector, selectorTitle, type SessionTalkIntent } from '../routing/SessionTalkPicker';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from './agentInputChipIconMetrics';
import {
    buildRecipientPopoverOptions,
    resolveRecipientControlLabel,
    resolveRecipientFromOptionId,
    resolveRecipientLabel,
    resolveRecipientPopoverSelectedOptionId,
} from '../routing/recipientOptions';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { resolveExecutableModelParticipantDisplay } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

/**
 * Shared root-step builder used by BOTH the chip-definition factory (action-menu
 * route) and the inline `RecipientChip` (direct chip route). Per-option
 * `onSelect` callbacks are the canonical action source for `presentation: 'list'`
 * descriptors — `AgentInputOverlayLayer` does NOT call descriptor-level
 * `onSelect` for list-mode chips, only the per-row callbacks (see
 * `AgentInputOverlayLayer.tsx` `'list'` branch). The optional `onSelect`
 * parameter is the consumer-owned action; pass `undefined` to render a
 * read-only step.
 */
export function buildRecipientRootStep(params: Readonly<{
    targets: readonly SessionParticipantTarget[];
    onSelect?: (selectedId: string) => void;
    pendingLabel?: string;
    includeLead?: boolean;
}>): SelectionListStep {
    const options = buildRecipientPopoverOptions(params.targets, params.includeLead === true || Boolean(params.pendingLabel));
    return {
        id: 'recipient-root',
        title: t('session.participants.sendToTitle'),
        sections: [
            {
                kind: 'static',
                id: 'recipients',
                options: [
                    ...(params.pendingLabel ? [{ id: 'pending-scm-discussion', label: params.pendingLabel }] : []),
                    ...options.map((option) => ({
                        id: option.id,
                        label: option.label,
                        subtitle: option.subtitle,
                        onSelect: params.onSelect ? () => params.onSelect!(option.id) : undefined,
                    })),
                ],
            },
        ],
    };
}

/** The Send to step for several recipients: each row toggles through the caller-owned model. */
export function buildRecipientMultiSelectRootStep(model: RecipientMultiSelectModel<unknown>): SelectionListStep {
    const option = (target: RecipientMultiSelectModel<unknown>['targets'][number]) => ({
        id: target.id, label: target.label, onSelect: () => model.toggle(target.id),
        ...(target.subtitle ? { subtitle: target.subtitle } : {}),
        ...(target.icon ? { icon: target.icon } : {}),
        ...(target.disabled ? { disabled: true } : {}),
    });
    const { answers, everyone, onInviteAgent } = model;
    const recipients = answers ? model.targets.filter((target) => !target.agent) : model.targets;
    return {
        id: 'recipient-root',
        title: t('session.participants.sendToTitle'),
        sections: [...(answers && !everyone && recipients.length === 0 ? [] : [{
            kind: 'static' as const,
            id: 'recipients',
            ...(everyone ? { title: t('session.participants.sendToTitle') } : {}),
            options: [...(everyone ? [{
                id: RECIPIENT_EVERYONE_ID, label: t('session.participants.everyone'), subtitle: t('session.collaboration.discussion.controls.everyoneHint'),
                icon: <Icon name="users" size={AGENT_INPUT_MENU_ICON_SIZE_PX} />, onSelect: () => { if (!everyone.checked) model.clear(); },
                ...(everyone.disabled ? { disabled: true } : {}),
            }] : []), ...recipients.map(option)],
        }]), ...(answers ? [{
            kind: 'static' as const,
            id: 'answers',
            title: t('session.collaboration.discussion.controls.whoAnswers'),
            options: [{
                id: RECIPIENT_NOBODY_ID, label: t('session.collaboration.discussion.controls.nobody'), subtitle: t('session.collaboration.discussion.controls.nobodyHint'),
                icon: <Icon name="chats-circle" size={AGENT_INPUT_MENU_ICON_SIZE_PX} />, onSelect: answers.onNobody,
            }, ...model.targets.filter((target) => target.agent).map(option), ...(onInviteAgent ? [{
                id: RECIPIENT_INVITE_ID, label: t('session.collaboration.discussion.controls.inviteAgentOrCrew'),
                icon: <Icon name="plus" size={AGENT_INPUT_MENU_ICON_SIZE_PX} />, onSelect: onInviteAgent,
            }] : [])],
        }] : []), ...(model.skipped?.length ? [{
            kind: 'static' as const,
            id: 'skipped',
            title: t('session.participants.skippedGroupTitle'),
            options: model.skipped.map((skipped) => ({
                id: `skipped:${skipped.id}`, label: skipped.label, subtitle: skipped.reason, disabled: true,
                ...(skipped.icon ? { icon: skipped.icon } : {}),
            })),
        }] : [])],
    };
}

/** Short rows with one line of reason each: narrower than a list of Sessions (lab story 11, To). */
export const RECIPIENT_EVERYONE_LIST_WIDTH = 340;

export const SESSION_RECIPIENT_CHIP_KEY = 'participants-recipient';

/**
 * The same Send to chip for a composer that addresses several recipients at once (a Discussion's
 * participants, C3 DISC-18). The selection is the caller's controlled model; overflow opens the same list.
 */
export function createRecipientMultiSelectActionChip(params: Readonly<{
    isReadOnly: boolean;
    model: RecipientMultiSelectModel<unknown>;
    onIntent?: () => void;
}>): AgentInputExtraActionChip | undefined {
    const { model } = params;
    if (params.isReadOnly || (!params.onIntent && model.targets.length === 0 && model.selectedIds.length === 0 && !model.skipped?.length)) return undefined;
    const label = resolveRecipientMultiSelectLabel(model);
    return {
        key: SESSION_RECIPIENT_CHIP_KEY,
        controlId: 'recipient',
        onIntent: params.onIntent,
        // Every multi-recipient composer seats its To chip on the line above the input (owner 2026-11-17).
        placement: { ...getRecipientActionChipPlacement('discussion'), pending: model.selectedIds.length > 0 },
        stabilityKey: JSON.stringify([model.selectedIds, model.checkedIds ?? null, model.summaryLabel ?? null, model.summaryDetail ?? null, model.summaryWraps ?? false, model.answers !== undefined, model.everyone ?? null, model.onInviteAgent !== undefined,
            model.targets.map(target => [target.id, target.label, target.subtitle ?? null, target.disabled === true]),
            model.skipped?.map(skipped => [skipped.id, skipped.label, skipped.reason]) ?? [],
        ]),
        collapsedOptionsPopover: {
            presentation: 'list',
            title: t('session.participants.sendToTitle'),
            label,
            icon: (tint) => <Icon name="navigation-arrow" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />,
            rootStep: buildRecipientMultiSelectRootStep(model),
            selection: { kind: 'multiple', selectedIds: readRecipientCheckedIds(model) },
            // Rows toggle through their own onSelect (see the single-recipient chip above).
            onSelect: () => {},
            maxHeightCap: 360,
            ...(model.everyone ? { maxWidthCap: RECIPIENT_EVERYONE_LIST_WIDTH } : {}),
        },
        render: (ctx: AgentInputExtraActionChipRenderContext) => <RecipientChip multi={model} ctx={ctx} onIntent={params.onIntent} />,
    };
}

/** Talking to other sessions from this composer: the canonical draft intent and its writer. */
export type SessionTalkChipBinding = Readonly<{
    sessionId: string;
    serverId: string | null;
    intent: SessionTalkIntent | null;
    onIntentChange: (next: SessionTalkIntent | null) => void;
    failure?: Readonly<{ busy: boolean; onRetry: () => void }>;
}>;

/** "To" while chatting; otherwise the whole sentence: "Ask Siblings", "Post update". */
export function resolveSessionTalkChipLabel(
    intent: SessionTalkIntent | null,
    participantLabel: string | null,
): string {
    if (intent?.kind === 'post_update') return t('session.participants.talk.chipPostUpdate');
    if (intent?.kind === 'ask_new_session') return t('session.participants.talk.chipModelAsk', {
        model: resolveExecutableModelParticipantDisplay(intent.launch, []).modelLabel,
    });
    const selector = readSessionTalkSelector(intent);
    if (intent && selector) {
        return t(intent.kind === 'ask' ? 'session.participants.talk.chipAsk' : 'session.participants.talk.chipSend', {
            target: selectorTitle(selector),
        });
    }
    return participantLabel ? t('session.participants.cardTo', { label: participantLabel }) : t('session.participants.to');
}

export function createRecipientActionChip(params: Readonly<{
    isReadOnly: boolean;
    participantTargets: readonly SessionParticipantTarget[];
    recipient: ParticipantRecipientV1 | null;
    onRecipientChange: (next: ParticipantRecipientV1 | null) => void;
    pendingLabel?: string;
    /** Present on a session's own composer: the To picker addresses other sessions too. */
    sessionTalk?: SessionTalkChipBinding;
}>): AgentInputExtraActionChip | undefined {
    if (params.isReadOnly) return undefined;
    if (params.sessionTalk && !params.pendingLabel) return createSessionTalkChip({ ...params, sessionTalk: params.sessionTalk });
    if (params.participantTargets.length === 0 && !params.pendingLabel && !params.recipient) return undefined;

    const label = params.pendingLabel ? t('session.participants.cardTo', { label: params.pendingLabel }) : resolveRecipientControlLabel(params.participantTargets, params.recipient)
        ?? t('session.participants.sendToTitle');
    const selectedOptionId = params.pendingLabel ? 'pending-scm-discussion' : resolveRecipientPopoverSelectedOptionId(params.participantTargets, params.recipient);
    const rootStep = buildRecipientRootStep({
        targets: params.participantTargets,
        pendingLabel: params.pendingLabel,
        includeLead: params.recipient !== null,
        onSelect: (selectedId) => {
            params.onRecipientChange(resolveRecipientFromOptionId(params.participantTargets, selectedId));
        },
    });

    return {
        key: SESSION_RECIPIENT_CHIP_KEY,
        controlId: 'recipient',
        placement: { ...getRecipientActionChipPlacement(), pending: params.recipient !== null || Boolean(params.pendingLabel) },
        collapsedOptionsPopover: {
            presentation: 'list',
            title: t('session.participants.sendToTitle'),
            label,
            icon: (tint) => <Icon name="navigation-arrow" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />,
            rootStep,
            selectedOptionId,
            onSelect: () => {
                // List-mode option mutations live on per-option SelectionListOption.onSelect
                // (set inside `buildRecipientRootStep`). The overlay route closes on
                // selection but does NOT call this descriptor-level callback for
                // `presentation: 'list'` chips. Documented no-op for parity with the
                // chip-picker contract.
            },
            maxHeightCap: 320,
        },
        render: (ctx: AgentInputExtraActionChipRenderContext) => (
            <RecipientChip
                targets={params.participantTargets}
                recipient={params.recipient}
                onRecipientChange={params.onRecipientChange}
                pendingLabel={params.pendingLabel}
                ctx={ctx}
            />
        ),
    };
}

function createSessionTalkChip(params: Readonly<{
    participantTargets: readonly SessionParticipantTarget[];
    recipient: ParticipantRecipientV1 | null;
    onRecipientChange: (next: ParticipantRecipientV1 | null) => void;
    sessionTalk: SessionTalkChipBinding;
}>): AgentInputExtraActionChip {
    const participantLabel = params.recipient ? resolveRecipientLabel(params.participantTargets, params.recipient) : null;
    const failure = params.sessionTalk.intent?.kind === 'ask_new_session' ? params.sessionTalk.failure : undefined;
    const label = failure ? t('session.participants.talk.modelAskFailed') : resolveSessionTalkChipLabel(params.sessionTalk.intent, participantLabel);
    const participants = params.participantTargets.length > 0 || params.recipient
        ? { targets: params.participantTargets, recipient: params.recipient, onRecipientChange: params.onRecipientChange }
        : null;
    return {
        key: SESSION_RECIPIENT_CHIP_KEY,
        controlId: 'recipient',
        placement: { ...getRecipientActionChipPlacement(), pending: params.recipient !== null || params.sessionTalk.intent !== null },
        stabilityKey: JSON.stringify([params.sessionTalk.intent, params.recipient, params.participantTargets.length, failure?.busy ?? null]),
        collapsedContentPopover: {
            title: t('session.participants.talk.title'),
            label,
            icon: (tint) => <Icon name="navigation-arrow" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />,
            maxWidthCap: 400,
            maxHeightCap: 560,
            header: { title: t('session.participants.talk.title'), placement: 'label' },
            renderContent: ({ requestClose, maxHeight, presentation }) => (
                <SessionTalkPicker
                    maxHeight={maxHeight}
                    presentation={presentation}
                    sessionId={params.sessionTalk.sessionId}
                    serverId={params.sessionTalk.serverId}
                    intent={params.sessionTalk.intent}
                    onIntentChange={params.sessionTalk.onIntentChange}
                    participants={participants}
                    requestClose={requestClose}
                />
            ),
        },
        render: ({ chipStyle, iconColor, textStyle, showLabel, chipAnchorRef, toggleCollapsedPopover }) => (
            <View style={styles.chipRow}>
            <AgentInputRailChip
                ref={chipAnchorRef}
                testID="agent-input-recipient-chip"
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => {
                    hapticsLight();
                    toggleCollapsedPopover?.(SESSION_RECIPIENT_CHIP_KEY);
                }}
                style={chipStyle}
            >
                <View style={styles.chipRow}>
                    <Icon name="navigation-arrow" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />
                    {showLabel ? <Text numberOfLines={1} style={[textStyle, failure ? styles.failedText : undefined]}>{label}</Text> : null}
                </View>
            </AgentInputRailChip>
            {failure ? <TextLinkButton testID="session-model-ask-chip-retry" label={t('common.retry')}
                disabled={failure.busy} onPress={failure.onRetry} /> : null}
            </View>
        ),
    };
}

const styles = StyleSheet.create((theme) => ({
    failedText: { color: theme.colors.state.danger.textForeground },
    chipRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
}));
