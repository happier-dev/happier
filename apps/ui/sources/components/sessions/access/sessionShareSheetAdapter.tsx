import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { ShareRowAction } from '@happier-dev/plugin-ui/components';
import type { ShareSheetAdapter, ShareSheetSectionContext } from '@/components/sharing/shareSheetTypes';
import type { SessionCollaborationHandoff } from '@/components/sessions/collaboration/sessionCollaborationIntent';
import { t } from '@/text';
import { projectSessionAccessLevelLabel } from './projectSessionAccessLevelLabel';
import type { SessionAccessEditorActions, SessionAccessEditorModel, SessionAccessGrantRowModel, SessionAccessEncryptionRecipientRowModel } from './sessionAccessEditorTypes';

const styles = StyleSheet.create((theme) => ({
    contextActions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    delegation: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s8 },
    text: { color: theme.colors.text.primary },
    secondary: { color: theme.colors.text.secondary },
}));

function SessionContextMark(): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name="house" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />;
}

/** The template's mark, as the Info Template row and the header menu draw it, so this row joins the sheet's leading column. */
function TemplateMark(): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name="file-text" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />;
}

/** Collaboration's own mark, as the Session header menu draws its entry, so this row joins the sheet's leading column. */
function CollaborationMark(): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name="users" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />;
}

function SessionChoiceCaret(props: Readonly<{ open?: boolean }>): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name={props.open ? 'caret-up' : 'caret-down'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}

/** Private is the lock; a Team choice is that Team's own mark, as its Share row and the Teams directory draw it. */
function SessionContextOptionMark(props: Readonly<{ teamId: string | null; label: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    return props.teamId === null
        ? <Icon name="lock" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />
        : <Avatar id={props.teamId} square size={ICON_SIZE.lg} monogram={props.label} />;
}

function SessionContextReasonMark(): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name="info" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />;
}

function SessionEncryptionMark(props: Readonly<{ people?: boolean }>): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name={props.people ? 'users' : 'lock'} size={ICON_SIZE.lg} color={theme.colors.text.secondary} />;
}

/** Runtime-permission delegation: the one session-only control inside an open grant. */
function SessionAccessDelegationControl(props: Readonly<{
    row: SessionAccessGrantRowModel; actions: SessionAccessEditorActions; context: ShareSheetSectionContext;
}>): React.ReactElement | null {
    const { row, actions, context } = props;
    const delegation = row.permissionDelegation;
    if (delegation.kind === 'hidden') return null;
    const busy = row.operation.kind === 'saving' || row.operation.kind === 'removing';
    const id = (kind: string) => `${context.idPrefix}session-access-${kind}:${row.principal.key}`;
    return <View style={styles.delegation}>
        <Text style={styles.text}>{t('session.access.delegation')}</Text>
        {context.editable && delegation.kind === 'editable' ? <Switch testID={id('delegation')}
            value={delegation.value} disabled={busy}
            accessibilityLabel={`${row.principal.accessibilityLabel}, ${t('session.access.delegation')}`}
            onValueChange={(value) => actions.setPermissionDelegation(row.grant, value)} /> :
            <Text style={styles.secondary}>{delegation.value ? t('common.on') : t('common.off')}</Text>}
        {delegation.kind === 'locked' ? <ShareRowAction useHost={useShareGrantRowPresentation} label={delegation.reason.message}
            testID={id('delegation-reason')} onPress={() => actions.explain(delegation.reason)} /> : null}
    </View>;
}

function canPrepareThroughGrantRows(model: SessionAccessEditorModel): boolean {
    const encryption = model.encryption;
    if (!encryption) return false;
    const mappedRecipients = new Set(model.grants.flatMap((row) => row.grant.kind === 'account' ? [row.grant.accountId] : []));
    const recipients = encryption.recipients;
    // A complete exceptions page proves where every actionable Account is shown. Partial pages
    // and Team audiences keep the aggregate action: their grant rows are not an Account census.
    const actionable = recipients?.rows.filter((row) => row.actionLabel) ?? [];
    return encryption.recipientsView === 'exceptions' && recipients !== undefined
        && !recipients.hasMore && !recipients.loading && !recipients.error && actionable.length > 0
        && actionable.every((row) => mappedRecipients.has(row.recipientAccountId));
}

// Bulk preparation skips delivered recipients and cannot add someone to the audience.
function needsIndividualDelivery(state: SessionAccessEncryptionRecipientRowModel['state']): boolean {
    return state === 'prepared' || state === 'not_shared';
}

/** One Home-owned audience summary, with the complete recipient diagnostic available on demand. */
/** Everybody with access can read it and nobody asked for the list: nothing here needs the person. */
function isEncryptionSettled(encryption: NonNullable<SessionAccessEditorModel['encryption']>): boolean {
    return encryption.statusKey === 'ready' && encryption.recipientsView === 'exceptions' && !encryption.error;
}

function buildEncryptionSection(model: SessionAccessEditorModel, actions: SessionAccessEditorActions, idPrefix: string): SelectionListSectionDescriptor | null {
    const encryption = model.encryption;
    if (!encryption || isEncryptionSettled(encryption)) return null;
    const mappedRecipients = new Set(model.grants.flatMap((row) => row.grant.kind === 'account' ? [row.grant.accountId] : []));
    const recipients = encryption.recipients;
    const editable = isSessionAccessEditable(model);
    const prepareLabel = editable && (encryption.statusKey === 'failed' || !canPrepareThroughGrantRows(model))
        ? encryption.actionLabel : undefined;
    const actionLabel = encryption.retryReadLabel ?? prepareLabel;
    const options: SelectionListOption[] = [{
        id: 'encryption-summary',
        testID: `${idPrefix}session-access-encryption-summary`,
        label: t('session.access.encryptedAccess'),
        subtitle: encryption.error?.message ?? encryption.progressLabel ?? encryption.summaryLabel,
        icon: () => <SessionEncryptionMark />,
        accessibilityLabel: encryption.accessibilityLabel,
        // Spinner only while this client is observed preparing; an idle pending audience is settled work.
        loading: encryption.progressLabel !== undefined,
        onSelect: encryption.reason ? () => { if (encryption.reason) actions.explain(encryption.reason); } : undefined,
        ...(actionLabel ? {
            rightAccessoryOutsidePressable: true,
            rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation} label={actionLabel}
                testID={`${idPrefix}session-access-prepare`}
                onPress={encryption.retryReadLabel ? actions.retryContent : () => actions.prepareAccess()} />,
        } : {}),
    }, {
        id: 'encryption-show-all',
        testID: `${idPrefix}session-access-show-all-recipients`,
        label: encryption.showAllLabel,
        accessibilityLabel: encryption.showAllLabel,
        icon: () => <SessionEncryptionMark people />,
        // A disclosure, so it carries the caret that says it opens the list below it.
        rightAccessory: () => <SessionChoiceCaret open={encryption.recipientsView === 'all'} />,
        onSelect: actions.toggleAllRecipients,
    }];
    if (recipients) {
        // The complete audience is a diagnostic, not another roster. Keep unmatched Team
        // recipients behind the explicit census while its preparation/errors remain inline.
        // Someone who still needs a share stays visible, because only their own row offers it.
        for (const row of encryption.recipientsView === 'all' ? recipients.rows
            : recipients.rows.filter(row => row.state === 'not_shared' && !mappedRecipients.has(row.recipientAccountId))) {
            const mapped = mappedRecipients.has(row.recipientAccountId);
            options.push({
                id: `encryption-recipient:${row.recipientAccountId}`,
                testID: `${idPrefix}session-access-recipient-${row.recipientAccountId}`,
                label: row.label,
                subtitle: row.stateLabel,
                icon: () => <SessionEncryptionMark people />,
                accessibilityLabel: row.accessibilityLabel,
                disabled: true,
                // The projection already decided which rows a repeated delivery could change.
                ...(row.actionLabel && !mapped && (needsIndividualDelivery(row.state) || !encryption.actionLabel) && editable ? {
                    rightAccessoryOutsidePressable: true,
                    rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation} label={row.actionLabel ?? ''}
                        testID={`${idPrefix}session-access-reprepare-${row.recipientAccountId}`}
                        disabled={encryption.progressLabel !== undefined}
                        onPress={() => actions.prepareAccess(row.recipientAccountId)} />,
                } : {}),
            });
        }
        if (recipients.loading) options.push({ id: 'encryption-recipients-loading', label: t('common.loading'), loading: true, disabled: true });
        if (recipients.error) options.push({ id: 'encryption-recipients-error', label: recipients.error.message,
            rightAccessoryOutsidePressable: true,
            rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation} label={t('common.retry')}
                testID={`${idPrefix}session-access-recipients-retry`} onPress={actions.loadMoreRecipients} /> });
        else if (encryption.recipientsView === 'all' && recipients.hasMore && !recipients.loading) options.push({
            id: 'encryption-recipients-more',
            testID: `${idPrefix}session-access-recipients-more`,
            label: t('session.access.moreRecipients'),
            onSelect: actions.loadMoreRecipients,
        });
        if (encryption.recipientsView === 'all' && !recipients.loading && !recipients.error && recipients.rows.length === 0) options.push({
            id: 'encryption-recipients-empty', label: t('common.noMatches'), disabled: true,
        });
    }
    return { kind: 'static', id: 'encryption', options };
}

/** Whether a manager may change this Session's roster now. */
export function isSessionAccessEditable(model: SessionAccessEditorModel): boolean {
    return model.accessMode === 'editable' && model.content.hasLastAcknowledgedSnapshot;
}

/**
 * The session meaning of the one share sheet: "Can view / Can steer / Admin", runtime-permission
 * delegation, the Session's Team context, encrypted access, approvals and the hand-off to the full
 * Collaboration surface.
 */
export function createSessionShareSheetAdapter(input: Readonly<{
    model: SessionAccessEditorModel;
    actions: SessionAccessEditorActions;
    /** The typed search, read when the handoff is chosen. */
    readQuery: () => string;
    /** The Session's in-app route; absent for a session that doesn't exist yet. */
    linkPath?: string;
    responsibleAccountId?: string | null;
    publicLink?: ShareSheetAdapter['publicLink'];
    onOpenFullSurface?: (handoff: SessionCollaborationHandoff) => void;
    onGiveBotCopy?: () => void;
}>): ShareSheetAdapter<SessionAccessGrantRowModel> {
    const { model, actions } = input;
    const encryptionForGrant = (row: SessionAccessGrantRowModel): SessionAccessEncryptionRecipientRowModel | undefined => {
        const grant = row.grant;
        return grant.kind === 'account'
            ? model.encryption?.recipients?.rows.find((recipient) => recipient.recipientAccountId === grant.accountId)
            : undefined;
    };
    return {
        namespace: 'session-access',
        title: t('session.access.title'),
        levels: {
            view: { label: projectSessionAccessLevelLabel('view'), help: t('session.access.levelHelp.view') },
            edit: { label: projectSessionAccessLevelLabel('edit'), help: t('session.access.levelHelp.edit') },
            admin: { label: projectSessionAccessLevelLabel('admin'), help: t('session.access.levelHelp.admin') },
        },
        footnote: t('session.access.agentAnswersNotice'),
        notes: [t('session.access.steeringScopeNotice')],
        ...(model.encryption && isEncryptionSettled(model.encryption) ? { headerMenu: [{
            id: 'encryption-show-all', title: model.encryption.showAllLabel, testID: 'session-access-show-all-recipients',
            onSelect: actions.toggleAllRecipients,
        }] } : {}),
        ...(input.linkPath ? { linkPath: input.linkPath } : {}),
        ...(input.publicLink ? { publicLink: { ...input.publicLink, placement: 'tab' as const } } : {}),
        principalTags: (principal, row) => {
            // The Session's one responsible person is named where their access is, so the Share
            // panel answers "who is on the hook" without a second list.
            const responsible = principal.ref.kind === 'account' && input.responsibleAccountId != null
                && principal.ref.accountId === input.responsibleAccountId;
            return [row ? encryptionForGrant(row)?.stateLabel : undefined,
                row?.requiredByTeamPolicy ? t('session.access.required') : undefined,
                responsible ? t('session.responsibilityRowTitle') : undefined].filter((tag): tag is string => tag !== undefined);
        },
        showsLevelLock: (row) => row.requiredByTeamPolicy,
        renderGrantDetails: (row, context) => {
            const recipient = encryptionForGrant(row);
            return <>
                {recipient?.actionLabel && context.editable && (needsIndividualDelivery(recipient.state) || !model.encryption?.actionLabel || canPrepareThroughGrantRows(model)) ? <ShareRowAction useHost={useShareGrantRowPresentation} label={recipient.actionLabel}
                    testID={`${context.idPrefix}session-access-reprepare-${recipient.recipientAccountId}`}
                    disabled={model.encryption?.progressLabel !== undefined}
                    onPress={() => actions.prepareAccess(recipient.recipientAccountId)} /> : null}
                <SessionAccessDelegationControl row={row} actions={actions} context={context} />
            </>;
        },
        sections: ({ idPrefix, editable, onExpand }) => {
            const leading: SelectionListSectionDescriptor[] = model.viewerAccess ? [{
                kind: 'static', id: 'viewer-access', title: t('session.access.yourAccess'),
                options: [{ id: 'viewer-access', testID: `${idPrefix}session-access-viewer-access`,
                    label: model.viewerAccess.levelLabel, subtitle: model.viewerAccess.sourceLabels.join(' · '),
                    accessibilityLabel: model.viewerAccess.accessibilityLabel, disabled: true }],
            }] : [];
            const afterAccess: SelectionListSectionDescriptor[] = [];
            const context = model.context;
            const contextReason = context?.unavailableReason;
            if (context) {
                const current = context.options.find((option) => option.teamId === context.primaryTeamId);
                afterAccess.push({ kind: 'static', id: 'context', options: [{
                    id: 'session-context', testID: `${idPrefix}session-access-context`,
                    label: t('session.access.context'), subtitle: current?.label,
                    icon: () => <SessionContextMark />, onSelect: () => onExpand('session-context'),
                    // A choice, so it carries the select caret every other choice trigger has.
                    rightAccessory: () => <SessionChoiceCaret />,
                    expandedContentInset: 'none',
                    expandedContent: () => <View>{context.options.map((option) => {
                        const reason = option.blockedReason;
                        // A choice refused with its own way forward (the sign-in a Team needs) says it whole under its
                        // name and offers that step where its check would be, as the Share Team row does.
                        // The row under the context already says this reason: equal reasons may be separate objects.
                        const statedUnderContext = contextReason !== undefined && reason !== undefined
                            && reason.code === contextReason.code && reason.message === contextReason.message;
                        const resolution = option.teamId === context.primaryTeamId || statedUnderContext ? undefined : reason?.action;
                        return <Item
                            key={option.teamId ?? 'personal'}
                            testID={`${idPrefix}session-access-context-${option.teamId ?? 'personal'}`}
                            // Each choice carries its mark so its title lines up with every other row's title.
                            icon={<SessionContextOptionMark teamId={option.teamId} label={option.label} />}
                            title={option.label} subtitle={statedUnderContext ? undefined : reason?.message} subtitleLines={0}
                            selected={option.teamId === context.primaryTeamId}
                            loading={context.operation === 'saving' && option.teamId === (context.confirmation?.teamId ?? context.primaryTeamId)}
                            disabled={!editable || context.operation === 'saving'}
                            onPress={() => resolution ? resolution.onPress()
                                : reason ? actions.explain(reason) : actions.setContext(option.teamId)}
                            showChevron={false}
                            rightElementOutsidePressable={resolution !== undefined}
                            rightElement={option.teamId === context.primaryTeamId ? <Icon name="check" />
                                : resolution ? <ShareRowAction useHost={useShareGrantRowPresentation} label={resolution.label}
                                    testID={`${idPrefix}session-access-context-${option.teamId ?? 'personal'}-action`}
                                    onPress={resolution.onPress} />
                                : undefined}
                        />;
                    })}</View>,
                }, ...(contextReason ? [{
                    // The one place the Home's refusal is said: under the context that causes it.
                    id: 'session-context-reason', testID: `${idPrefix}session-access-context-reason`,
                    label: contextReason.message, icon: () => <SessionContextReasonMark />,
                    // A reason with its own way forward (the sign-in a Team needs) says it whole and offers that step.
                    ...(contextReason.action ? { labelLines: 0, rightAccessoryOutsidePressable: true,
                        rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation} label={contextReason.action!.label}
                            testID={`${idPrefix}session-access-context-reason-action`} onPress={contextReason.action!.onPress} /> } : {}),
                    onSelect: () => contextReason.action ? contextReason.action.onPress() : actions.explain(contextReason),
                }] : [])] });
                const confirmation = context.confirmation;
                if (confirmation) afterAccess.push({ kind: 'static', id: 'context-confirmation', title: confirmation.label, options: [
                    ...confirmation.consequences.map((consequence, index) => ({ id: `context-consequence:${index}`, label: consequence, disabled: true })),
                    { id: 'context-confirmation-actions', label: confirmation.label, rightAccessoryOutsidePressable: true,
                        rightAccessory: () => <View style={styles.contextActions}>
                            <ShareRowAction useHost={useShareGrantRowPresentation} label={t('common.continue')} testID={`${idPrefix}session-access-context-confirm`}
                                disabled={context.operation === 'saving'} onPress={actions.confirmContext} />
                            <ShareRowAction useHost={useShareGrantRowPresentation} label={t('common.cancel')} testID={`${idPrefix}session-access-context-cancel`}
                                disabled={context.operation === 'saving'} onPress={actions.cancelContext} />
                        </View> },
                ] });
            }
            // Directly under the audience it describes, and above the directory: one quiet
            // Session-scoped line, never a readiness badge beside each person.
            const encryption = buildEncryptionSection(model, actions, idPrefix);
            if (encryption) afterAccess.push(encryption);

            const notices: SelectionListOption[] = [];
            if (model.pendingApproval) notices.push({ id: 'approval-pending', testID: `${idPrefix}session-access-approval`,
                label: t('approvals.title'), subtitle: t('approvals.status.open'),
                onSelect: actions.openPendingApproval, disabled: !actions.openPendingApproval });
            const historical = model.historicalLayout;
            const update = actions.updateHistoricalLayout;
            if (historical && update) notices.push({ id: 'historical-layout', testID: `${idPrefix}session-access-historical-layout`,
                label: t('session.access.historicalLayoutNotice'),
                ...(historical.error ? { subtitle: historical.error.message } : {}),
                loading: historical.updating,
                rightAccessoryOutsidePressable: true,
                rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation} label={t('session.access.historicalLayoutUpdate')}
                    testID={`${idPrefix}session-access-historical-layout-update`}
                    disabled={historical.updating || !editable} onPress={update} /> });
            if (model.content.phase === 'initial' || model.content.phase === 'refreshing') notices.push({ id: 'loading', label: t('common.loading'), loading: true, disabled: true });
            const contentIssue = model.content.issue;
            const contentRecovery = contentIssue?.action;
            if (contentIssue) notices.push({
                id: 'issue', label: contentIssue.message,
                onSelect: contentIssue.retryable ? actions.retryContent : undefined,
                rightAccessoryOutsidePressable: contentRecovery !== undefined,
                rightAccessory: contentRecovery
                    ? () => <ShareRowAction useHost={useShareGrantRowPresentation} label={contentRecovery.label}
                        testID={`${idPrefix}session-access-content-recovery`} onPress={contentRecovery.onPress} />
                    : contentIssue.retryable ? () => <Text>{t('common.retry')}</Text> : undefined,
            });
            if (context?.error) notices.push({ id: 'context-issue', label: context.error.message });
            const readOnlyReason = model.readOnlyReason;
            if (readOnlyReason) notices.push({ id: 'read-only', label: readOnlyReason.message, onSelect: () => actions.explain(readOnlyReason) });
            const notice = model.notice;
            // The context row already states this cause; say it once.
            const noticeShownAtContext = notice?.reason !== undefined && contextReason !== undefined && notice.reason.code === contextReason.code;
            if (notice && !noticeShownAtContext) notices.push({ id: 'notice', label: notice.message,
                onSelect: notice.action === 'clear_access' ? actions.clearAccess : () => { if (notice.reason) actions.explain(notice.reason); },
                rightAccessoryOutsidePressable: notice.action === 'clear_access',
                rightAccessory: notice.action === 'clear_access' ? () => <ShareRowAction useHost={useShareGrantRowPresentation} label={t('session.access.private')}
                    testID={`${idPrefix}session-access-clear-draft`} onPress={actions.clearAccess} /> : undefined });
            const trailing: SelectionListSectionDescriptor[] = notices.length ? [{ kind: 'static', id: 'status', options: notices }] : [];
            if (input.onGiveBotCopy) trailing.push({ kind: 'static', id: 'bot-template', options: [{
                id: 'give-bot-copy', testID: `${idPrefix}session-access-give-bot-copy`,
                label: t('botTemplates.giveCopyEllipsis'), subtitle: t('botTemplates.giveCopyDescription'),
                icon: () => <TemplateMark />,
                onSelect: input.onGiveBotCopy,
            }] });
            // The anchored composer popover is otherwise a dead end on a wide desktop: this is its one
            // route into the same Collaboration destination with Access focused.
            const openFullSurface = input.onOpenFullSurface;
            if (openFullSurface) trailing.push({ kind: 'static', id: 'open-collaboration', options: [{
                id: 'open-collaboration',
                testID: `${idPrefix}session-access-open-collaboration`,
                label: t('session.access.openCollaboration'),
                icon: () => <CollaborationMark />,
                // The destination reloads the roster itself; what it cannot rebuild is what was typed.
                onSelect: () => openFullSurface({ query: input.readQuery() }),
            }] });
            return { leading, afterAccess, trailing };
        },
    };
}
