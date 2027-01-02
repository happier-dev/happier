import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { View } from 'react-native';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { SelectionActionBar, type SelectionActionBarAction } from '@/components/ui/selection/SelectionActionBar';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import type { KeyboardShortcutHandlers } from '@/keyboard/runtime';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useFindComposerSlotSeat } from '@/components/ui/find/FindComposerSlot';

import type { TranscriptBulkCopyFormat, TranscriptSelectableMessageText } from './_types';
import { formatSelectedMessagesForClipboard } from './formatSelectedMessagesForClipboard';
import { useTranscriptSelectionActions, useTranscriptSelectionComposerCollapsed, useTranscriptSelectionState } from './TranscriptMessageSelectionContext';

export type TranscriptSelectionToolbarMessage = TranscriptSelectableMessageText & Readonly<{ id: string }>;

export type TranscriptSelectionToolbarAction = Readonly<{
    testID: string;
    label: string;
    accessibilityLabel?: string;
    /** The action's own glyph, where a narrow bar shows it without its words. */
    icon?: IconName;
    primary?: boolean;
    /** `true` once the selection has served its purpose: the bar then closes. */
    onPress: (messages: ReadonlyArray<TranscriptSelectionToolbarMessage>) => void | boolean | Promise<void | boolean>;
}>;

const TRANSCRIPT_SELECTION_COPY_FEEDBACK_MS = 1200;

export function TranscriptSelectionToolbar(props: Readonly<{
    selectableMessagesInOrder: ReadonlyArray<TranscriptSelectionToolbarMessage>;
    bulkCopyFormat: TranscriptBulkCopyFormat;
    roleLabels: Readonly<{ user: string; assistant: string }>;
    sendToSessionEnabled: boolean;
    maxWidth?: number;
    /** Allows another canonical message owner to supply the same neutral selection text. */
    formatSelection?: (messages: ReadonlyArray<TranscriptSelectionToolbarMessage>) => string | null;
    selectionUnavailableText?: string;
    /**
     * The caller's own selection actions, all beside Copy. At most one is `primary` (what this selection
     * was made for, e.g. Make a task); Send to session then waits under ⋯, so the bar keeps one primary.
     * Without a primary Send to session stays inline too, as on a Session.
     */
    additionalActions?: ReadonlyArray<TranscriptSelectionToolbarAction>;
    onExportSelection?: (selectedIds: ReadonlySet<string>) => void;
    onSendToSession?: (messages: ReadonlyArray<TranscriptSelectionToolbarMessage>) => void | Promise<void>;
}>): React.ReactElement | null {
    const state = useTranscriptSelectionState();
    const transcriptSource = useOptionalSessionTranscriptSource();
    const writeClipboard = useClipboardWrite(transcriptSource?.serverId, { enabled: state.selectedIds.size > 0 });
    const actions = useTranscriptSelectionActions();
    // Collapsed, the composer folds out of its slot without unmounting (its draft and focus survive). The slot decides
    // against an open Find: a Find opened while collapsed takes the slot, and the bar expands.
    const composerCollapsed = useTranscriptSelectionComposerCollapsed();
    useFindComposerSlotSeat(null, composerCollapsed, false, () => actions.setComposerCollapsed(false));
    const [busyAction, setBusyAction] = React.useState<'copy' | 'send' | 'additional' | null>(null);
    const [copySucceeded, setCopySucceeded] = React.useState(false);
    const copyFeedbackTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => () => {
        if (copyFeedbackTimerRef.current) {
            clearTimeout(copyFeedbackTimerRef.current);
        }
    }, []);

    const selectedMessages = React.useMemo(
        () => props.selectableMessagesInOrder.filter((message) => state.selectedIds.has(message.id)),
        [props.selectableMessagesInOrder, state.selectedIds],
    );
    const formattedSelection = React.useMemo(() => {
        if (selectedMessages.length === 0 || (props.formatSelection && selectedMessages.length !== state.selectedIds.size)) return null;
        return props.formatSelection
            ? props.formatSelection(selectedMessages)
            : formatSelectedMessagesForClipboard(selectedMessages, {
                format: props.bulkCopyFormat,
                roleLabels: props.roleLabels,
            });
    }, [props.bulkCopyFormat, props.formatSelection, props.roleLabels, selectedMessages, state.selectedIds.size]);
    const selectionUnavailable = (props.formatSelection ? state.selectedIds.size : selectedMessages.length) > 0
        && formattedSelection === null;

    const handleCopy = React.useCallback(async () => {
        if (formattedSelection === null || busyAction) return;
        setBusyAction('copy');
        try {
            const ok = await writeClipboard(formattedSelection);
            if (!ok) {
                Modal.alert(t('common.error'), t('transcript.selection.copyFailed'));
                return;
            }
            setCopySucceeded(true);
            if (copyFeedbackTimerRef.current) {
                clearTimeout(copyFeedbackTimerRef.current);
            }
            copyFeedbackTimerRef.current = setTimeout(() => {
                setCopySucceeded(false);
                copyFeedbackTimerRef.current = null;
            }, TRANSCRIPT_SELECTION_COPY_FEEDBACK_MS);
        } catch {
            Modal.alert(t('common.error'), t('transcript.selection.copyFailed'));
        } finally {
            setBusyAction(null);
        }
    }, [busyAction, formattedSelection, writeClipboard]);

    const handleAdditionalAction = React.useCallback(async (action: TranscriptSelectionToolbarAction) => {
        if (selectedMessages.length === 0 || selectionUnavailable || busyAction) return;
        setBusyAction('additional');
        try {
            if (await action.onPress(selectedMessages) === true) actions.exit();
        } finally {
            setBusyAction(null);
        }
    }, [actions, busyAction, selectedMessages, selectionUnavailable]);

    const handleSend = React.useCallback(async () => {
        if (!props.onSendToSession || selectedMessages.length === 0 || selectionUnavailable || busyAction) return;
        setBusyAction('send');
        try {
            await props.onSendToSession(selectedMessages);
        } finally {
            setBusyAction(null);
        }
    }, [busyAction, props.onSendToSession, selectedMessages, selectionUnavailable]);

    const shortcutHandlers = React.useMemo<KeyboardShortcutHandlers>(() => {
        if (!state.isSelectionMode) return {};
        const handlers: KeyboardShortcutHandlers = {
            'transcript.selection.cancel': actions.exit,
            'transcript.selection.copy': () => { void handleCopy(); },
            'transcript.selection.selectAll': () => actions.selectAll(props.selectableMessagesInOrder.map((message) => message.id)),
        };
        if (props.sendToSessionEnabled && props.onSendToSession) {
            handlers['transcript.selection.sendToSession'] = () => { void handleSend(); };
        }
        return handlers;
    }, [actions, handleCopy, handleSend, props.onSendToSession, props.selectableMessagesInOrder, props.sendToSessionEnabled, state.isSelectionMode]);
    useKeyboardShortcutHandlers(shortcutHandlers);

    const outwardDisabled = selectedMessages.length === 0 || selectionUnavailable || busyAction != null;
    const additionalActions = props.additionalActions ?? [];
    const callerPrimary = additionalActions.some((action) => action.primary === true);
    const barActions: SelectionActionBarAction[] = [
        {
            id: 'copy',
            testID: 'transcript-selection-copy',
            label: t('transcript.selection.copy'),
            accessibilityLabel: t('transcript.selection.copyA11y', { count: state.count }),
            disabled: outwardDisabled,
            shortcutCommandId: 'transcript.selection.copy',
            renderIcon: (color, size) => <Icon name="copy" size={size} color={color} />,
            onPress: handleCopy,
        },
        ...(props.onExportSelection ? [{
            id: 'export', testID: 'transcript-selection-export', label: t('transcriptExport.selection'),
            disabled: outwardDisabled,
            renderIcon: (color: string, size: number) => <Icon name="download" size={size} color={color} />,
            onPress: () => props.onExportSelection?.(new Set(selectedMessages.map(message => message.id))),
        }] : []),
        ...(props.sendToSessionEnabled && props.onSendToSession ? [{
            id: 'send',
            testID: 'transcript-selection-send',
            label: t('transcript.selection.send'),
            accessibilityLabel: t('transcript.selection.sendA11y', { count: state.count }),
            disabled: outwardDisabled,
            shortcutCommandId: 'transcript.selection.sendToSession' as const,
            renderIcon: (color: string, size: number) => <Icon name="arrow-right" size={size} color={color} />,
            ...(callerPrimary ? { placement: 'menu' as const } : {}),
            onPress: handleSend,
        }] : []),
        ...additionalActions.map((action, index) => ({
            id: `additional:${index}`,
            testID: action.testID,
            label: action.label,
            accessibilityLabel: action.accessibilityLabel,
            // What this selection was made for says so in words, on a phone too.
            ...(action.primary ? { emphasis: 'primary' as const, presentation: 'label' as const } : {}),
            disabled: outwardDisabled,
            renderIcon: (color: string, size: number) => <Icon name={action.icon ?? 'sparkle'} size={size} color={color} />,
            onPress: () => handleAdditionalAction(action),
        })),
    ];
    const unavailableStatus = selectionUnavailable ? props.selectionUnavailableText : undefined;
    const status = unavailableStatus ?? (copySucceeded ? t('transcript.selection.copySuccess') : null);
    const canSelectAll = props.selectableMessagesInOrder.length > 0
        && (selectedMessages.length < props.selectableMessagesInOrder.length || selectedMessages.length < state.count);

    return (
        <View
            pointerEvents="box-none"
            accessibilityLiveRegion="polite"
            style={typeof props.maxWidth === 'number' && Number.isFinite(props.maxWidth)
                ? { width: '100%', maxWidth: props.maxWidth, alignSelf: 'center' }
                : { width: '100%' }}
        >
            <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.transcript}
                // Just above the composer at every width (ruling 06, owner 12-02); collapsed, a phone's bar takes the tab bar's slot.
                placement="seated"
                visible={state.isSelectionMode}
                testID="transcript-selection-toolbar"
                label={t('transcript.selection.selectedCount', { count: state.count })}
                count={state.count}
                // Selecting all replaces the current choices with those available now.
                {...(canSelectAll ? { selectAll: {
                    testID: 'transcript-selection-select-all',
                    label: t('transcript.selection.selectAll'),
                    shortcutCommandId: 'transcript.selection.selectAll' as const,
                    onPress: () => actions.selectAll(props.selectableMessagesInOrder.map((message) => message.id)),
                } } : {})}
                labelTestID="transcript-selection-toolbar-count"
                status={status}
                statusTestID={unavailableStatus ? 'transcript-selection-unavailable' : 'transcript-selection-copy-feedback'}
                actions={barActions}
                // A phone's "Hide composer" (owner 12-02): folds the composer and tab bar, the bar takes the tab bar's slot.
                collapse={{
                    collapsed: composerCollapsed,
                    label: t(composerCollapsed ? 'transcript.selection.showComposer' : 'transcript.selection.hideComposer'),
                    testID: 'transcript-selection-composer-toggle',
                    onPress: () => actions.setComposerCollapsed(!composerCollapsed),
                }}
                dismiss={{
                    testID: 'transcript-selection-cancel',
                    label: t('transcript.selection.exitA11y'),
                    shortcutCommandId: 'transcript.selection.cancel',
                    onPress: actions.exit,
                }}
            />
        </View>
    );
}
