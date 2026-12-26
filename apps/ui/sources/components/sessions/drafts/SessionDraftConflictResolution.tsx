import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionDraftAddressV2} from '@happier-dev/protocol/drafts/sessionDraftsV2';

import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    resolveSessionDraftConflict,
    type SessionDraftConflict,
    type SessionDraftConflictField,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { Icon } from '@/components/ui/icons/Icon';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputInlineReferenceChip } from '@/components/sessions/agentInput/components/AgentInputDocumentPreviewText';
import { splitAgentInputDocumentPreviewText } from '@/components/sessions/agentInput/components/agentInputDocumentPreviewTypes';
import {
    readSessionDraftConflictFieldName,
    readSessionDraftConflictValue,
    showSessionDraftConflictDifference,
    type SessionDraftConflictReading,
} from './sessionDraftConflictReading';
import { useComposerBannerCollapse } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { buildCollapsedComposerBannerBadge, buildComposerBannerHideAction } from '@/components/sessions/composerBanners/composerBannerCollapse';

const stylesheet = StyleSheet.create((theme) => ({
    container: { gap: theme.space.s8 },
    comparison: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, marginTop: theme.space.s8 },
    value: { flexBasis: 180, flexGrow: 1, gap: 3 },
    valueLabel: { color: theme.colors.state.warning.textForeground, ...Typography.default('semiBold') },
    measure: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0, pointerEvents: 'none' },
    valueText: { color: theme.colors.text.primary },
    valueNote: { color: theme.colors.text.secondary },
}));

function useComparisonText() {
    const [previewHeight, setPreviewHeight] = React.useState(0);
    const [fullHeight, setFullHeight] = React.useState(0);
    return { previewHeight, setPreviewHeight, fullHeight, setFullHeight };
}

export function SessionDraftConflictComparison(props: Readonly<{
    draftLabel: string;
    draftText: React.ReactNode;
    draftFullText?: React.ReactNode;
    otherLabel: string;
    otherText: React.ReactNode;
    otherFullText?: React.ReactNode;
}>) {
    const { height, width } = useWindowDimensions();
    const compact = isMobileLayoutWidth(width);
    const [opened, setOpened] = React.useState<readonly string[]>([]);
    const expandedSides = compact ? opened.slice(0, 1) : opened;
    const sides = [
        { id: 'draft', label: props.draftLabel, preview: props.draftText, full: props.draftFullText, state: useComparisonText() },
        { id: 'other', label: props.otherLabel, preview: props.otherText, full: props.otherFullText, state: useComparisonText() },
    ];
    return (
        <View style={stylesheet.comparison}>
            {sides.map(({ id, label, preview, full, state }) => {
                const { previewHeight, fullHeight } = state;
                const expanded = expandedSides.includes(id);
                // The difference preview can omit the beginning even when all its remaining lines fit.
                const clipped = full !== undefined || (previewHeight > 0 && fullHeight > previewHeight);
                const testID = `draft-comparison-${id}`;
                const text = (
                    <Text selectable style={stylesheet.valueText} testID={`${testID}-preview`}
                        numberOfLines={expanded ? undefined : compact && expandedSides.length > 0 ? 2 : 4}
                        onLayout={expanded || full !== undefined ? undefined : e => state.setPreviewHeight(e.nativeEvent.layout.height)}>
                        {expanded ? full ?? preview : preview}
                    </Text>
                );
                return (
                    <View key={id} style={stylesheet.value}>
                        <Text style={stylesheet.valueLabel}>{label}</Text>
                        {full === undefined && !expanded && (
                            <Text style={[stylesheet.valueText, stylesheet.measure]} testID={`${testID}-measure`}
                                aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                                onLayout={e => state.setFullHeight(e.nativeEvent.layout.height)}>{preview}</Text>
                        )}
                        {clipped ? (
                            <ScrollView nestedScrollEnabled style={expanded ? { maxHeight: compact ? height / 10 : height / 6 } : undefined}>
                                <HappierPressable testID={testID} expanded={expanded}
                                    accessibilityHint={expanded ? t('common.collapse') : t('common.expand')}
                                    onPress={() => {
                                        if (typeof document !== 'undefined' && document.getSelection?.()?.isCollapsed === false) return;
                                        setOpened(expanded ? expandedSides.filter(side => side !== id)
                                            : compact ? [id] : [id, ...opened]);
                                    }}>
                                    {text}
                                </HappierPressable>
                            </ScrollView>
                        ) : text}
                    </View>
                );
            })}
        </View>
    );
}

export function useSessionDraftConflictComposerBanner(conflict: SessionDraftConflict | null): Readonly<{
    collapsed: boolean;
    statusBadge: AgentInputStatusBadge | null;
    /** The expanded conflict's own Hide; the same toggle the collapsed badge uses to bring it back. */
    hide: () => void;
}> {
    const collapse = useComposerBannerCollapse('draftConflict', { persistence: 'ephemeral' });
    const signature = React.useMemo(() => conflict ? JSON.stringify(conflict.fields) : null, [conflict]);
    const previousSignatureRef = React.useRef(signature);

    React.useEffect(() => {
        if (previousSignatureRef.current === signature) return;
        previousSignatureRef.current = signature;
        if (collapse.collapsed) collapse.toggle();
    }, [collapse, signature]);

    const statusBadge = React.useMemo<AgentInputStatusBadge | null>(() => conflict ? buildCollapsedComposerBannerBadge({
        collapsed: collapse.collapsed,
        statusLabel: t('sessionDrafts.conflict.title'),
        expandHint: t('session.composerBanners.showBannerAction'),
        badge: {
            key: 'draft-conflict',
            label: t('sessionDrafts.conflict.title'),
            testID: 'session-draft-conflict-status-badge',
            tone: 'warning',
            emphasis: 'prominent',
            icon: (tint: string) => <Icon name="warning" size={14} color={tint} />,
            onPress: collapse.toggle,
        },
    }) : null, [collapse.collapsed, collapse.toggle, conflict]);

    return { collapsed: collapse.collapsed, statusBadge, hide: collapse.toggle };
}

function ConflictReading(props: Readonly<{ reading: SessionDraftConflictReading }>) {
    if (props.reading.note) return <Text style={stylesheet.valueNote}>{props.reading.text}</Text>;
    return splitAgentInputDocumentPreviewText(props.reading.text, props.reading.references).map((segment) => (
        segment.kind === 'text' ? segment.text : (
            <AgentInputInlineReferenceChip key={segment.reference.start} reference={segment.reference}
                token={props.reading.text.slice(segment.reference.start, segment.reference.end)} />
        )
    ));
}

const SessionDraftConflictFieldView = React.memo(function SessionDraftConflictFieldView(props: Readonly<{
    scope: ServerAccountScope;
    address: SessionDraftAddressV2;
    field: SessionDraftConflictField;
    onHide?: () => void;
}>) {
    const [pendingAction, setPendingAction] = React.useState<'useSynced' | 'keepDevice' | null>(null);
    const [copied, setCopied] = React.useState(false);
    const mine = readSessionDraftConflictValue(props.field.path, props.field.mine);
    const synced = readSessionDraftConflictValue(props.field.path, props.field.synced);
    const [shownMine, shownSynced] = showSessionDraftConflictDifference(mine, synced);
    const fieldName = readSessionDraftConflictFieldName(props.field.path);
    const writeClipboard = useClipboardWrite(props.scope);
    // A message keeps its chips when it is pasted back; anything else copies as it reads here.
    const copyText = typeof props.field.mine === 'string' ? props.field.mine : mine.text;

    const resolve = React.useCallback(async (action: 'useSynced' | 'keepDevice') => {
        if (pendingAction) return;
        setPendingAction(action);
        try {
            await resolveSessionDraftConflict({
                scope: props.scope,
                address: props.address,
                fieldId: props.field.fieldId,
                action,
            });
        } catch {
            Modal.alert(t('common.error'), t('errors.unknownError'));
        } finally {
            setPendingAction(null);
        }
    }, [pendingAction, props.address, props.field.fieldId, props.scope]);

    const copyMine = React.useCallback(async () => {
        const didCopy = await writeClipboard(copyText);
        setCopied(didCopy);
        if (!didCopy) Modal.alert(t('common.error'), t('sessionDrafts.conflict.copyFailed'));
    }, [copyText, writeClipboard]);

    return (
        <WarningActionBanner
            testID={`session-draft-conflict:${props.field.fieldId}`}
            title={[t('sessionDrafts.conflict.title'), fieldName].filter(Boolean).join(' · ')}
            body={t('sessionDrafts.conflict.description')}
            actionsPlacement="title"
            content={<SessionDraftConflictComparison
                draftLabel={t('sessionDrafts.conflict.mine')}
                draftText={<ConflictReading reading={shownMine} />}
                draftFullText={shownMine === mine ? undefined : <ConflictReading reading={mine} />}
                otherLabel={t('sessionDrafts.conflict.synced')}
                otherText={<ConflictReading reading={shownSynced} />}
                otherFullText={shownSynced === synced ? undefined : <ConflictReading reading={synced} />}
            />}
            actionTestID={`session-draft-conflict-action:${props.field.fieldId}:use-synced`}
            actionLabel={t('sessionDrafts.conflict.useSynced')}
            actionAccessibilityLabel={t('sessionDrafts.conflict.useSynced')}
            actionBusy={pendingAction === 'useSynced'}
            disabled={pendingAction !== null}
            onActionPress={() => resolve('useSynced')}
            secondaryActions={[...(props.onHide ? [buildComposerBannerHideAction({
                bannerTestID: `session-draft-conflict:${props.field.fieldId}`,
                accessibilityLabel: t('session.composerBanners.hideBannerAction'),
                onPress: props.onHide,
            })] : []), {
                key: 'keep-device',
                testID: `session-draft-conflict-action:${props.field.fieldId}:keep-device`,
                label: t('sessionDrafts.conflict.keepDevice'),
                accessibilityLabel: t('sessionDrafts.conflict.keepDevice'),
                disabled: pendingAction !== null,
                onPress: () => resolve('keepDevice'),
            }, {
                key: 'copy-mine',
                testID: `session-draft-conflict-action:${props.field.fieldId}:copy-mine`,
                label: copied ? t('sessionDrafts.conflict.copied') : t('sessionDrafts.conflict.copyMine'),
                accessibilityLabel: t('sessionDrafts.conflict.copyMine'),
                variant: 'quiet',
                onPress: copyMine,
            }]}
        />
    );
});

export function SessionDraftConflictResolution(props: Readonly<{
    scope: ServerAccountScope;
    address: SessionDraftAddressV2;
    conflict: SessionDraftConflict;
    /** Present where the conflict is a collapsible composer banner; its collapsed badge brings it back. */
    onHide?: () => void;
}>): React.ReactNode {
    if (props.conflict.fields.length === 0) return null;
    return (
        <View style={stylesheet.container}>
            {props.conflict.fields.map((field) => (
                <SessionDraftConflictFieldView key={field.fieldId} scope={props.scope} address={props.address} field={field} onHide={props.onHide} />
            ))}
        </View>
    );
}
