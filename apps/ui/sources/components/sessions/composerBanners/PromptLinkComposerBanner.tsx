import * as React from 'react';
import { View } from 'react-native';
import type { ComposerSnapshotV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';

import type { PromptLinkOffer } from '@/components/appShell/workspace/promptLinkParams';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { SessionDraftConflictComparison } from '@/components/sessions/drafts/SessionDraftConflictResolution';
import { readMountedComposerPresentationSnapshot, subscribeComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { applyMountedComposerTransaction } from '@/sync/ops/actions/applyMountedComposerTransaction';
import { t } from '@/text';

import { useComposerBannerCollapse } from './ComposerBannerCollapseProvider';
import { buildCollapsedComposerBannerBadge } from './composerBannerCollapse';
import { buildPromptLinkDraftOperations, resolvePromptLinkDraftState, type PromptLinkDraftChoice } from './promptLinkDraftOffer';

export const SessionPromptLinkOfferContext = React.createContext<Readonly<{
    address: SessionAddress;
    offer: PromptLinkOffer;
}> | null>(null);

type PromptLinkAutomaticInsertion = { observedEditableDraft: boolean };

export function usePromptLinkComposerBanner(offer: PromptLinkOffer | null) {
    const collapse = useComposerBannerCollapse('promptLink', { persistence: 'ephemeral' });
    const [settledOffer, setSettledOffer] = React.useState<PromptLinkOffer | null>(null);
    const [entry, setEntry] = React.useState({ offer, revision: 0, automaticInsertion: { observedEditableDraft: false } });
    if (entry.offer !== offer) {
        setEntry({ offer, revision: entry.revision + 1, automaticInsertion: { observedEditableDraft: false } });
    }
    const previousOffer = React.useRef(offer);
    React.useEffect(() => {
        if (previousOffer.current === offer) return;
        previousOffer.current = offer;
        if (collapse.collapsed) collapse.toggle();
    }, [collapse, offer]);
    const activeOffer = offer === settledOffer ? null : offer;
    const dismiss = React.useCallback(() => setSettledOffer(offer), [offer]);
    const statusBadge = React.useMemo<AgentInputStatusBadge | null>(() => activeOffer ? buildCollapsedComposerBannerBadge({
        collapsed: collapse.collapsed,
        statusLabel: t('session.composerBanners.promptLink.title'),
        expandHint: t('session.composerBanners.showBannerAction'),
        badge: {
            key: 'prompt-link',
            testID: 'prompt-link-status-badge',
            label: t('session.composerBanners.promptLink.title'),
            tone: 'neutral',
            onPress: collapse.toggle,
        },
    }) : null, [activeOffer, collapse]);
    return { offer: activeOffer, entryRevision: entry.revision, automaticInsertion: entry.automaticInsertion, statusBadge, collapsed: collapse.collapsed, toggle: collapse.toggle, dismiss };
}

export type PromptLinkTargetRow = Readonly<{
    id: 'agent' | 'model' | 'project' | 'pr';
    label: string;
    value: string;
    detail?: string;
    action?: Readonly<{ label: string; press: () => void }>;
    alternateAction?: Readonly<{ id: string; label: string; press: () => void }>;
}>;

export type PromptLinkComposerBannerProps = Readonly<{
    offer: PromptLinkOffer;
    scope: ServerAccountScope;
    composerRef: ComposerRefV1;
    automaticInsertion?: PromptLinkAutomaticInsertion;
    /** A synced-draft conflict must settle before the link can edit the document. */
    blocked: boolean;
    collapsed: boolean;
    onHide: () => void;
    onDismiss: () => void;
    targetRows?: readonly PromptLinkTargetRow[];
}>;

function LinkedTextPreview({ text, offsets }: Readonly<{ text: string; offsets: readonly number[] }>) {
    if (offsets.length === 0) return text;
    const segments: React.ReactNode[] = [];
    let start = 0;
    for (const [index, offset] of offsets.entries()) {
        segments.push(text.slice(start, offset));
        segments.push(<Text key={index} accessible={false} style={{ textDecorationLine: 'underline' }}>│</Text>);
        start = offset;
    }
    return <Text accessibilityLabel={text}>{segments}{text.slice(start)}</Text>;
}

const noTargetRows: readonly PromptLinkTargetRow[] = [];

export function PromptLinkComposerBanner({
    offer, scope, composerRef, automaticInsertion, blocked, collapsed, onHide, onDismiss, targetRows = noTargetRows,
}: PromptLinkComposerBannerProps) {
    const presented = useLayoutPresentationActive();
    const [snapshot, setSnapshot] = React.useState<ComposerSnapshotV1 | null>(null);
    const [phase, setPhase] = React.useState<'review' | 'pending' | 'applied' | 'changed' | 'failed'>('review');
    const [showWhere, setShowWhere] = React.useState(false);
    const initialRevision = React.useRef<number | null>(null);
    const pending = React.useRef(false);
    const localAutomaticInsertion = React.useRef<PromptLinkAutomaticInsertion>({ observedEditableDraft: false });
    const insertion = automaticInsertion ?? localAutomaticInsertion.current;
    const appliedRevision = React.useRef<number | null>(null);

    React.useEffect(() => {
        if (!presented || collapsed || blocked) {
            setSnapshot(null);
            return;
        }
        const read = () => {
            const current = readMountedComposerPresentationSnapshot({ ref: composerRef, scope });
            if (current?.state.editable && initialRevision.current === null) initialRevision.current = current.revision;
            setSnapshot(previous => previous?.revision === current?.revision && previous?.state.editable === current?.state.editable
                ? previous : current);
        };
        const unsubscribe = subscribeComposerPresentationTarget(composerRef, read, { includePersistentSession: false });
        read();
        return unsubscribe;
    }, [blocked, collapsed, composerRef, presented, scope]);

    const draftState = resolvePromptLinkDraftState(snapshot && presented && !collapsed && !blocked ? {
        text: snapshot.text,
        editable: snapshot.state.editable,
        hasAttachments: snapshot.attachments.length > 0 || snapshot.references.length > 0,
    } : null);
    const apply = React.useCallback(async (choice: PromptLinkDraftChoice, automatic = false) => {
        if (pending.current) return;
        if (choice === 'keep') {
            onDismiss();
            return;
        }
        if (!snapshot || draftState === 'waiting') return;
        const operations = buildPromptLinkDraftOperations(choice, snapshot.text, offer.text);
        if (operations.length === 0) return;
        pending.current = true;
        setShowWhere(false);
        setPhase('pending');
        const result = await applyMountedComposerTransaction({
            scope,
            ref: composerRef,
            expectedRevision: snapshot.revision,
            operations: () => operations,
            focusAfterApply: !automatic,
        });
        pending.current = false;
        if (result?.status === 'applied') {
            if (!automatic) onDismiss();
            else {
                appliedRevision.current = result.revision;
                setPhase('applied');
            }
        } else {
            setPhase(result?.status === 'conflict' || result?.status === 'composerUnavailable' ? 'changed' : 'failed');
        }
    }, [composerRef, draftState, offer.text, onDismiss, scope, snapshot]);

    React.useEffect(() => {
        if (insertion.observedEditableDraft || draftState === 'waiting') return;
        insertion.observedEditableDraft = true;
        if (draftState === 'empty' && offer.text) void apply('replace', true);
    }, [apply, draftState, insertion, offer.text]);

    if (collapsed) return null;
    const conflict = phase !== 'applied' && draftState === 'conflict' && offer.text.length > 0;
    const unedited = (phase === 'review' && (snapshot?.revision ?? null) === initialRevision.current)
        || (phase === 'applied' && snapshot?.revision === appliedRevision.current);
    const offsets = unedited ? offer.removedOffsets : [];
    const preview = showWhere ? <LinkedTextPreview text={offer.text} offsets={offsets} /> : offer.text;
    const body = phase === 'changed' ? t('session.composerBanners.promptLink.changed')
        : phase === 'failed' ? t('session.composerBanners.promptLink.applyFailed')
            : conflict ? t('session.composerBanners.promptLink.conflict')
                : draftState === 'waiting' && offer.text ? t('session.composerBanners.promptLink.waiting')
                    : t('session.composerBanners.promptLink.unsent');
    const appendLabel = t('session.composerBanners.promptLink.append');
    const keepLabel = t('session.composerBanners.promptLink.keep');
    const replaceLabel = t('session.composerBanners.promptLink.replace');
    const showWhereLabel = t('session.composerBanners.promptLink.showWhere');
    const hideLabel = t('session.composerBanners.hideBannerAction');
    const useLabel = t('session.composerBanners.promptLink.apply');
    const canUseInEmptyDraft = draftState === 'empty' && Boolean(offer.text) && phase !== 'applied';
    const canChoose = (conflict || canUseInEmptyDraft) && phase !== 'pending';
    return (
        <ComposerAuxiliaryFrame>
            <WarningActionBanner
                testID="prompt-link-composer-banner"
                tone={conflict ? 'warning' : 'neutral'}
                title={t('session.composerBanners.promptLink.title')}
                body={body}
                content={
                    <View>
                        {conflict && snapshot ? <SessionDraftConflictComparison
                            draftLabel={t('session.composerBanners.promptLink.yourDraft')}
                            draftText={snapshot.text}
                            otherLabel={t('session.composerBanners.promptLink.fromLink')}
                            otherText={preview}
                        /> : <Text numberOfLines={4}>{preview}</Text>}
                        {conflict && snapshot && snapshot.references.length > 0 ? <Text>{t('session.composerBanners.promptLink.replacesReferences')}</Text> : null}
                        {offsets.length > 0 ? <Text>{t('session.composerBanners.promptLink.hiddenCharacters', { count: offsets.length })}</Text> : null}
                        {targetRows.map(row => (
                            <View key={row.id}>
                                <Text>{row.label} · {row.value}</Text>
                                {row.detail ? <Text>{row.detail}</Text> : null}
                            </View>
                        ))}
                    </View>
                }
                actionTestID="prompt-link-apply"
                actionLabel={conflict ? appendLabel : canUseInEmptyDraft ? useLabel : undefined}
                onActionPress={canChoose ? () => apply(conflict ? 'append' : 'replace') : undefined}
                actionBusy={phase === 'pending'}
                secondaryActions={[
                    ...(conflict ? [
                        { key: 'keep', testID: 'prompt-link-keep', label: keepLabel, accessibilityLabel: keepLabel, disabled: !canChoose, onPress: () => apply('keep') },
                        { key: 'replace', testID: 'prompt-link-replace', label: replaceLabel, accessibilityLabel: replaceLabel, disabled: !canChoose, onPress: () => apply('replace') },
                    ] : []),
                    ...(offsets.length > 0 ? [{ key: 'show-where', testID: 'prompt-link-show-where', label: showWhereLabel, accessibilityLabel: showWhereLabel, onPress: () => setShowWhere(previous => !previous) }] : []),
                    ...targetRows.flatMap(row => [
                        ...(row.action ? [{ key: row.id, testID: `prompt-link-target-${row.id}`, label: row.action.label, accessibilityLabel: row.action.label, onPress: row.action.press }] : []),
                        ...(row.alternateAction ? [{ key: `${row.id}-${row.alternateAction.id}`, testID: `prompt-link-target-${row.id}-${row.alternateAction.id}`,
                            label: row.alternateAction.label, accessibilityLabel: row.alternateAction.label, onPress: row.alternateAction.press }] : []),
                    ]),
                    { key: 'hide', testID: 'prompt-link-hide', label: hideLabel, accessibilityLabel: hideLabel, onPress: onHide },
                ]}
            />
        </ComposerAuxiliaryFrame>
    );
}
