import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { getAgentPickerIconScale } from '@/agents/catalog/catalog';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import { useActiveServerAccountScope, useIsDataReady, useLaunchSelectionMachines } from '@/sync/domains/state/storage';
import { resolvePersistedNewSessionOperationIdentity } from '@/sync/domains/actionOperations/actionOperationReentry';
import { readAllActionOperations, useAllActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import {
    deleteSessionDraft,
    getSessionDraftSnapshot,
    listNewSessionDraftProjections,
    subscribeSessionDraftList,
    type NewSessionDraftProjection,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { restoreFocusToBestTarget, type FocusReturnTarget, useFocusReturnFallbackRef } from '@/keyboard/focusReturn';
import { isMachineOnline } from '@/utils/sessions/machineUtils';
import {
    getNewSessionAttachmentDraftsRevision,
    readNewSessionAttachmentDrafts,
    subscribeNewSessionAttachmentDrafts,
} from '@/components/sessions/new/attachments/newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from '@/components/sessions/new/attachments/newSessionDraftAttachmentFlowId';
import {
    buildNewSessionDraftRowPresentation,
    buildNewSessionDraftSearchText,
    resolveNewSessionDraftAgentId,
    resolveNewSessionDraftLaunchState,
    type NewSessionDraftLaunchState,
    type NewSessionDraftSummaryNames,
} from '@/components/sessions/drafts/newSessionDraftPresentation';
import type { SessionRowDensity } from '@/components/sessions/shell/row/resolveSessionRowPresentation';
import { matchesSessionListSearchQuery } from '@/components/sessions/shell/sessionListFilters';
import {
    SESSION_LIST_ROW_CORNER_RADIUS,
    resolveSessionListRowHeight,
    resolveSessionListRowIdentityMetrics,
    resolveSessionListRowTitleTextMetrics,
    SESSION_LIST_ROW_STATUS_TEXT_METRICS,
    shouldUseReadableNativePhoneMinimalSessionRow,
} from '@/components/sessions/shell/sessionListRowDensity';
import { useIsTablet } from '@/utils/platform/responsive';
import { deleteNewSessionDraftAfterConfirmation } from '@/components/sessions/drafts/deleteNewSessionDraftAfterConfirmation';

export {
    buildNewSessionDraftRowPresentation,
    resolveNewSessionDraftLaunchState,
} from '@/components/sessions/drafts/newSessionDraftPresentation';
export { deleteNewSessionDraftAfterConfirmation } from '@/components/sessions/drafts/deleteNewSessionDraftAfterConfirmation';

const EMPTY_DRAFTS: readonly NewSessionDraftProjection[] = Object.freeze([]);

const stylesheet = StyleSheet.create(() => ({
    section: {
        width: '100%',
        paddingBottom: 8,
    },
    group: {
        borderRadius: SESSION_LIST_ROW_CORNER_RADIUS,
    },
    deleteButton: {
        width: 24,
        height: 24,
        alignItems: 'center',
        justifyContent: 'center',
    },
    deleteIcon: {
        // RN Web gives a custom component child a 17px inline box. Move the 14px glyph itself,
        // leaving the button's geometry and native centering untouched.
        transform: Platform.select({ web: [{ translateY: 1.5 }], default: [] }),
    },
    deleteButtonDisabled: {
        opacity: 0.4,
    },
}));

const NewSessionDraftRow = React.memo(function NewSessionDraftRow(props: Readonly<{
    draft: NewSessionDraftProjection;
    names: NewSessionDraftSummaryNames;
    onContinue: (draftId: string) => void;
    onDelete: (draftId: string) => Promise<void>;
    launchState: NewSessionDraftLaunchState | null;
    focusRef?: React.Ref<React.ElementRef<typeof Pressable>>;
    density: SessionRowDensity;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const isTablet = useIsTablet();
    const presentation = buildNewSessionDraftRowPresentation(props.draft, props.names);
    const draftId = props.draft.draftId;
    const status = presentation.statusKey ? t(presentation.statusKey) : null;
    const minimal = props.density === 'minimal';
    const itemDensity = props.density === 'default'
        ? 'comfortable'
        : props.density === 'minimal'
            ? 'tight'
            : 'compact';
    const compact = props.density !== 'default';
    const compactMinimal = props.density === 'minimal';
    const readableNativePhoneMinimal = shouldUseReadableNativePhoneMinimalSessionRow({
        compact,
        compactMinimal,
        isTablet,
        platform: Platform.OS,
    });
    const rowHeight = resolveSessionListRowHeight({
        compact,
        compactMinimal,
        isTablet,
        platform: Platform.OS,
    });
    const titleTextMetrics = resolveSessionListRowTitleTextMetrics({
        density: props.density,
        readableNativePhoneMinimal,
    });
    const identityMetrics = resolveSessionListRowIdentityMetrics({
        density: props.density,
        readableNativePhoneMinimal,
    });
    const agentId = resolveNewSessionDraftAgentId(props.draft);
    const baseSubtitleTextMetrics = SESSION_LIST_ROW_STATUS_TEXT_METRICS[props.density];
    const dangerStatus = presentation.statusTone === 'danger';
    const subtitleTextMetrics = React.useMemo(
        () => (dangerStatus
            ? { ...baseSubtitleTextMetrics, color: theme.colors.state.danger.foreground }
            : baseSubtitleTextMetrics),
        [baseSubtitleTextMetrics, dangerStatus, theme.colors.state.danger.foreground],
    );
    // A launch the Action-operation owner still holds cannot be deleted, so the row shows what it is
    // doing in the control's place: the spinner and the failure mark stay visible at every density,
    // including the minimal row that has no status line.
    // The indicator keeps the delete control's box, so a row does not shift as its launch settles.
    const launchIndicator = props.launchState === 'launching' ? (
        <View style={styles.deleteButton}>
            <ActivitySpinner
                testID={`session-draft-launching:new-session:${draftId}`}
                size={iconMatchedSpinnerSize(ICON_SIZE.xs)}
                color={theme.colors.text.secondary}
                accessibilityLabel={t('sessionDrafts.status.starting')}
            />
        </View>
    ) : props.launchState === 'failed' ? (
        <View style={styles.deleteButton}>
            <Icon
                testID={`session-draft-start-failed:new-session:${draftId}`}
                name="warning-circle"
                size={ICON_SIZE.xs}
                color={theme.colors.state.danger.foreground}
                accessibilityLabel={t('sessionDrafts.status.startFailed')}
            />
        </View>
    ) : null;
    const accessibleSummary = [
        presentation.title,
        status,
        t('sessionDrafts.continueEditing'),
    ].filter(Boolean).join(', ');
    return (
        <Item
            focusRef={props.focusRef}
            testID={`session-draft-row:new-session:${draftId}`}
            title={presentation.title}
            subtitle={!minimal ? (status || undefined) : undefined}
            subtitleTestID={!minimal && status ? `session-draft-status:new-session:${draftId}` : undefined}
            titleLines={minimal ? 1 : 2}
            subtitleLines={1}
            density={itemDensity}
            style={{ height: rowHeight, minHeight: rowHeight, paddingVertical: 0 }}
            titleStyle={titleTextMetrics}
            subtitleStyle={subtitleTextMetrics}
            leftElement={minimal ? (
                <AgentIcon
                    agentId={agentId}
                    size={identityMetrics.agentLogoSize}
                    color={theme.colors.text.primary}
                    style={{ transform: [{ scale: getAgentPickerIconScale(agentId) }] }}
                    testID={`session-draft-agent-logo:new-session:${draftId}`}
                />
            ) : undefined}
            iconBoxSize={minimal ? identityMetrics.slotSize : undefined}
            onPress={() => props.onContinue(draftId)}
            accessibilityRole="button"
            accessibilityLabel={accessibleSummary}
            accessibilityHint={t('sessionDrafts.continueEditing')}
            rightElement={launchIndicator ?? (
                <Pressable
                    testID={`session-draft-delete:new-session:${draftId}`}
                    style={[styles.deleteButton, props.launchState ? styles.deleteButtonDisabled : null]}
                    disabled={props.launchState !== null}
                    accessibilityRole="button"
                    accessibilityLabel={t('sessionDrafts.delete.action')}
                    accessibilityState={{ disabled: props.launchState !== null }}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    onPress={(event) => {
                        event.stopPropagation();
                        fireAndForget(props.onDelete(draftId), { tag: 'NewSessionDraftRow.delete' });
                    }}
                >
                    <Icon
                        name="trash"
                        size={ICON_SIZE.xs}
                        color={theme.colors.state.danger.foreground}
                        style={styles.deleteIcon}
                    />
                </Pressable>
            )}
        />
    );
});

export const NewSessionDraftsSectionView = React.memo(function NewSessionDraftsSectionView(props: Readonly<{
    drafts: readonly NewSessionDraftProjection[];
    unavailableMachineIds?: ReadonlySet<string>;
    attachmentNeedsAttentionDraftIds?: ReadonlySet<string>;
    onContinue: (draftId: string) => void;
    onDelete: (draftId: string) => Promise<boolean>;
    launchStateByDraftId?: ReadonlyMap<string, NewSessionDraftLaunchState>;
    density?: SessionRowDensity;
    /** The session list's search query; drafts that do not match it are not shown. */
    searchQuery?: string;
}>) {
    const searchQuery = props.searchQuery ?? '';
    const drafts = React.useMemo(() => (
        searchQuery.trim().length === 0
            ? props.drafts
            : props.drafts.filter((draft) => matchesSessionListSearchQuery(buildNewSessionDraftSearchText(draft), searchQuery))
    ), [props.drafts, searchQuery]);
    const rowFocusTargetsRef = React.useRef(new Map<string, FocusReturnTarget>());
    const listFocusFallbackRef = useFocusReturnFallbackRef<FocusReturnTarget>();
    const [pendingFocusRestore, setPendingFocusRestore] = React.useState<Readonly<{
        deletedDraftId: string;
        candidateDraftIds: readonly string[];
    }> | null>(null);
    const names = React.useMemo<NewSessionDraftSummaryNames>(() => ({
        unavailableMachineIds: props.unavailableMachineIds,
        attachmentNeedsAttentionDraftIds: props.attachmentNeedsAttentionDraftIds,
        launchStateByDraftId: props.launchStateByDraftId,
    }), [props.attachmentNeedsAttentionDraftIds, props.launchStateByDraftId, props.unavailableMachineIds]);
    const handleDelete = React.useCallback(async (draftId: string) => {
        const deletedIndex = drafts.findIndex((draft) => draft.draftId === draftId);
        const candidateDraftIds = drafts
            .map((draft, index) => ({ draftId: draft.draftId, distance: Math.abs(index - deletedIndex), index }))
            .filter((candidate) => candidate.draftId !== draftId)
            .sort((left, right) => left.distance - right.distance || right.index - left.index)
            .map((candidate) => candidate.draftId);
        const deleted = await props.onDelete(draftId);
        if (deleted) setPendingFocusRestore({ deletedDraftId: draftId, candidateDraftIds });
    }, [drafts, props.onDelete]);
    React.useEffect(() => {
        if (!pendingFocusRestore) return;
        if (drafts.some((draft) => draft.draftId === pendingFocusRestore.deletedDraftId)) return;
        const survivingDraftIds = new Set(drafts.map((draft) => draft.draftId));
        const nextDraftId = pendingFocusRestore.candidateDraftIds.find((draftId) => survivingDraftIds.has(draftId));
        const nextTarget = nextDraftId ? rowFocusTargetsRef.current.get(nextDraftId) : null;
        restoreFocusToBestTarget(
            { current: nextTarget ?? null },
            listFocusFallbackRef,
        );
        setPendingFocusRestore(null);
    }, [drafts, listFocusFallbackRef, pendingFocusRestore]);
    if (drafts.length === 0) return null;
    return (
        <View testID="session-drafts-section" style={stylesheet.section}>
            <ItemGroup
                title={t('sessionDrafts.sectionTitle')}
                containerStyle={stylesheet.group}
                selectableItemCountOverride={drafts.length}
            >
                {drafts.map((draft) => (
                    <NewSessionDraftRow
                        key={draft.draftId}
                        draft={draft}
                        names={names}
                        onContinue={props.onContinue}
                        onDelete={handleDelete}
                        launchState={props.launchStateByDraftId?.get(draft.draftId) ?? null}
                        density={props.density ?? 'default'}
                        focusRef={(target) => {
                            if (target) rowFocusTargetsRef.current.set(draft.draftId, target);
                            else rowFocusTargetsRef.current.delete(draft.draftId);
                        }}
                    />
                ))}
            </ItemGroup>
        </View>
    );
});

export function useNewSessionDraftProjections(): readonly NewSessionDraftProjection[] {
    const scope = useActiveServerAccountScope();
    const subscribe = React.useCallback((listener: () => void) => (
        scope ? subscribeSessionDraftList(scope, listener) : () => undefined
    ), [scope]);
    const getSnapshot = React.useCallback(() => (
        scope ? listNewSessionDraftProjections(scope) : EMPTY_DRAFTS
    ), [scope]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export const NewSessionDraftsSection = React.memo(function NewSessionDraftsSection(props: Readonly<{
    density?: SessionRowDensity;
    searchQuery?: string;
}>) {
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    const isDataReady = useIsDataReady();
    const machines = useLaunchSelectionMachines();
    const drafts = useNewSessionDraftProjections();
    const actionOperations = useAllActionOperations(scope?.accountId ?? '');
    const attachmentDraftRevision = React.useSyncExternalStore(
        subscribeNewSessionAttachmentDrafts,
        getNewSessionAttachmentDraftsRevision,
        getNewSessionAttachmentDraftsRevision,
    );
    const launchStateByDraftId = React.useMemo(() => new Map(drafts.flatMap((draft) => {
        const launchState = resolveNewSessionDraftLaunchState(resolvePersistedNewSessionOperationIdentity({
            draftScope: scope,
            draftId: draft.draftId,
            draft: draft.localSupplement,
            operations: actionOperations,
        }));
        return launchState ? [[draft.draftId, launchState] as const] : [];
    })), [actionOperations, drafts, scope]);
    const unavailableMachineIds = React.useMemo(() => {
        if (!isDataReady) return new Set<string>();
        const onlineMachineIds = new Set(machines.filter((machine) => isMachineOnline(machine)).map((machine) => machine.id));
        return new Set(drafts.flatMap((draft) => {
            if (draft.document.target.kind !== 'newSession') return [];
            const field = draft.document.target.authoring.machineId;
            return typeof field?.value === 'string' && field.value.trim() && !onlineMachineIds.has(field.value.trim())
                ? [field.value.trim()]
                : [];
        }));
    }, [drafts, isDataReady, machines]);
    const attachmentNeedsAttentionDraftIds = React.useMemo(() => new Set(drafts.flatMap((draft) => (
        readNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(draft.draftId))
            .some((attachment) => attachment.status === 'error')
            ? [draft.draftId]
            : []
    ))), [attachmentDraftRevision, drafts]);
    const handleContinue = React.useCallback((draftId: string) => {
        router.push({ pathname: '/new', params: { draftId } });
    }, [router]);
    const handleDelete = React.useCallback(async (draftId: string) => {
        if (!scope) return false;
        return deleteNewSessionDraftAfterConfirmation({
            confirm: () => Modal.confirm(
                t('sessionDrafts.delete.confirmTitle'),
                t('sessionDrafts.delete.confirmDescription'),
                {
                    confirmText: t('common.delete'),
                    cancelText: t('common.cancel'),
                    destructive: true,
                },
            ),
            readCurrentDraftDeletionDisposition: () => {
                const currentDraft = getSessionDraftSnapshot(scope, { kind: 'newSession', draftId });
                if (!currentDraft) return 'missing';
                return resolvePersistedNewSessionOperationIdentity({
                    draftScope: scope,
                    draftId,
                    draft: currentDraft.localSupplement,
                    operations: readAllActionOperations(scope.accountId),
                }) !== null ? 'launch-custody' : 'deletable';
            },
            deleteDraft: () => deleteSessionDraft({ scope, address: { kind: 'newSession', draftId } }),
        });
    }, [scope]);

    return (
        <NewSessionDraftsSectionView
            drafts={drafts}
            unavailableMachineIds={unavailableMachineIds}
            attachmentNeedsAttentionDraftIds={attachmentNeedsAttentionDraftIds}
            onContinue={handleContinue}
            onDelete={handleDelete}
            launchStateByDraftId={launchStateByDraftId}
            density={props.density}
            searchQuery={props.searchQuery}
        />
    );
});
