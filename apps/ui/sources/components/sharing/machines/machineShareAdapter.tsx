import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { Typography } from '@/constants/Typography';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard, type SurfaceStateKind } from '@/components/ui/surfaces/SurfaceStateCard';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { t } from '@/text';
import { ShareGrantRow, ShareLevelControl, ShareRowAction } from '@happier-dev/plugin-ui/components';
import { SharePrincipalVisual } from '@happier-dev/plugin-ui/components';
import type { ShareSheetAdapter } from '../shareSheetTypes';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import type { MachineShareGrantRow, useMachineShareController } from './useMachineShareController';
import { MachineShareTrustDisclosure } from './MachineShareTrustDisclosure';
import { MachineSeparateUsersOffer } from './MachineSeparateUsersOffer';
import { describeMachineShareTrust } from './machineShareTrust';
import { accessClassLabel } from './useMachineShareController';
import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';

/** Domain meaning only. ShareSheet retains list, picker, focus, Back and removal anatomy. */
/** Waiting can't help here: the owner's own record of this share is missing, and only Share again writes it. */
const needsShareAgain = (row: MachineShareGrantRow) => row.operation.kind === 'error' && row.operation.error.code === MACHINE_OWNER_SHARE_REQUIRED;

export function createMachineShareAdapter(input: Readonly<{
    machineName: string; online: boolean | null; controller: ReturnType<typeof useMachineShareController>;
    nativeWord?: string | null;
    /** The native word is Asleep: the notice says what that means for an access change. */
    nativeAsleep?: boolean;
    openApproval?: (artifactId: string) => void;
    /** The machine is shared with the viewer: says so before, or without, a readable access census. */
    shared?: boolean;
    /** The page's Sharing section, where who has access is the content (lab m-share A): the ShareSheet owner's flag. */
    browseOnlyWhileAdding?: boolean;
}>): ShareSheetAdapter<MachineShareGrantRow> {
    const { machineName: machine, controller } = input;
    // The trust fact is said to whoever reads it: the owner learns what sharing exposes of their
    // operating-system user; someone it is shared with learns whose user their work runs as.
    const own = controller.viewerRow;
    const recipient = own !== null || (controller.response === null && input.shared === true);
    const guest = controller.guestExecution;
    const trust = describeMachineShareTrust(guest.placement, recipient, machine, guest.isolation, controller.hostsHome);
    const adapter: ShareSheetAdapter<MachineShareGrantRow> = {
        namespace: 'machine-share', title: t('machines.sharing.title'),
        showLeadingOnDirectorySteps: true,
        ...(input.browseOnlyWhileAdding ? { browseOnlyWhileAdding: true } : {}),
        // The sheet leads with the trust fact in one line; Details explains it once: what Manage adds (only to
        // someone who can give it; Can use is the section's own description), why to trust, a plain machine's readability.
        levels: {
            view: { label: t('machines.sharing.use') },
            admin: { label: t('machines.sharing.manage'),
                ...(controller.response?.canManage ? { help: t('machines.sharing.manageHelp', { machine }) } : {}) },
        },
        notes: [trust.detail,
            ...(controller.response?.access.resourceMode === 'plain' ? [t('machines.sharing.plain')] : [])],
        principalTags: (principal, row) => [
            ...(principal.ref.kind === 'account' ? [] : [t('machines.sharing.allMembers')]),
            ...(row?.canPrepareKeys ? [t('machines.destinations.pendingKey')] : []),
            ...(row && row.readiness !== 'ready' && !row.canPrepareKeys
                && !row.audience.some(member => member.reason === 'recipient_encryption_incompatible')
                ? [row.audience.some(member => member.reason === 'content_unpublished')
                    ? t('machines.sharing.unpublishedTag') : t('machines.sharing.unavailable', { machine })] : []),
        ],
        showsLevelLock: row => row.level.kind === 'locked',
        removalLabels: row => row.viewer ? { request: t('machines.sharing.leave'), confirm: t('machines.sharing.leave') }
            : row.readiness === 'key_pending' ? { request: t('common.cancel'), confirm: t('shareSheet.confirmRemove') } : undefined,
        renderGrantDetails: (row, context) => <View style={styles.details}>
            {/* Why the tag says so leads; what Remove would do is said in the row's review. */}
            {row.audience.filter(member => member.reason === 'content_unpublished').map(member => <Text key={member.accountId} style={styles.detail}
                testID={`${context.idPrefix}machine-share-unpublished:${row.principal.key}:${member.accountId}`}>
                {t('machines.sharing.unpublishedMember', { machine, person: member.displayName || t('shareSheet.person') })}
            </Text>)}
            {!row.viewer && row.level.kind === 'editable' && (row.operation.kind === 'idle' || needsShareAgain(row))
                && controller.model.editable && controller.response?.access.resourceMode === 'e2ee' ?
                <ShareRowAction useHost={useShareGrantRowPresentation} label={t('errors.machineOwnerShareAgain')}
                    testID={`${context.idPrefix}machine-share-again:${row.principal.key}`}
                    onPress={() => controller.actions.setAccessLevel(row.grant, row.level.value)} /> : null}
            {row.canPrepareKeys && !needsShareAgain(row) ? <>
                <Text style={styles.detail} testID={`${context.idPrefix}machine-share-key-pending:${row.principal.key}`} accessibilityLiveRegion="polite">
                    {t('machines.sharing.pending', { machine })}
                </Text>
                {controller.model.editable ? <ShareRowAction useHost={useShareGrantRowPresentation} label={t('common.retry')}
                    testID={`${context.idPrefix}machine-share-key-retry:${row.principal.key}`}
                    disabled={row.operation.kind === 'saving' || row.operation.kind === 'removing'}
                    onPress={() => controller.prepareKeys(row.grant)} /> : null}
            </> : null}
            {row.audience.filter(member => member.reason === 'recipient_encryption_incompatible').map(member => <View key={member.accountId}>
                <Text style={styles.detail} testID={`${context.idPrefix}machine-share-incompatible:${row.principal.key}:${member.accountId}`}>
                    {t('machines.sharing.incompatible', { machine, person: member.displayName || t('shareSheet.person') })}
                </Text>
                <Text style={styles.detail}>{t('machines.sharing.incompatibleHelp', { person: member.displayName || t('shareSheet.person') })}</Text>
            </View>)}
            {row.viewer ? <OwnAccessClassDetails controller={controller} machine={machine} idPrefix={context.idPrefix} /> : null}
            {!row.viewer && row.accessClass && controller.model.editable ? <GrantAccessClassDetails row={row} accessClass={row.accessClass}
                controller={controller} machine={machine} idPrefix={context.idPrefix} /> : null}
            {row.viewer && row.removal.kind !== 'blocked' ? controller.inherited.map(source => <Text style={styles.detail} key={JSON.stringify(source.principal)}>
                {t('machines.sharing.inherited', { audience: source.displayName
                    ?? t(source.principal.kind === 'group' ? 'shareSheet.group' : 'shareSheet.team') })}
            </Text>) : null}
        </View>,
        sections: context => {
            // When sharing itself is refused for a cause someone else must fix, that cause is the sheet's message:
            // it leads, says who can fix it, and the trust explainer about sharing steps aside.
            const refusal = controller.issue && refusedKind(controller.issue.code);
            const leading: SelectionListSectionDescriptor[] = refusal ? [{ kind: 'static', id: 'machine-refused', options: [{
                id: 'machine-refused', label: controller.issue!.message, disabled: true,
                content: <SectionContentRow showDivider={false}><SurfaceStateCard testID={`${context.idPrefix}machine-share-refused`}
                    kind={refusal} layout="inline" title={controller.issue!.message} /></SectionContentRow>,
            }] }] : [{ kind: 'static', id: 'machine-trust', options: [{
                id: 'machine-trust', label: trust.lead, disabled: true,
                // The block sits at the rows' inset, so its edge lines up with the people under it in the
                // page section and in the sheet alike (lab m-share A/S), never flush with the sheet's edge.
                content: <SectionContentRow showDivider={false}><MachineShareTrustDisclosure idPrefix={context.idPrefix}
                    lead={trust.lead}>
                    {!recipient && guest.canEnableSeparateUsers ? <MachineSeparateUsersOffer machine={machine} guestExecution={guest}
                        idPrefix={context.idPrefix} /> : null}
                </MachineShareTrustDisclosure></SectionContentRow>,
            }] }];
            // Access that comes through a Team or Group names it; direct access needs no line.
            const through = own ? controller.inherited[0] : undefined;
            // Full or Restricted leads the subtitle as its own fact; Use or Manage stays the row's level control.
            const ownClass = controller.accessClass.own;
            const ownSubtitle = [
                ...(ownClass ? [accessClassLabel(ownClass)] : []),
                ...(through ? [t('machines.sharing.through', { audience: through.displayName
                    ?? t(through.principal.kind === 'group' ? 'shareSheet.group' : 'shareSheet.team') })] : []),
            ].join(' · ');
            if (own && !context.directoryKind) leading.push({ kind: 'static', id: 'machine-own-access', title: t('machines.sharing.yourAccess'), options: [{
                id: 'machine-viewer-access', testID: `${context.idPrefix}machine-share-your-access`, label: own.principal.displayName,
                // The same person mark as the rows under it, so the card keeps one leading edge.
                icon: () => <SharePrincipalVisual host={SHARE_SHEET_HOST} principal={own.principal} testID={`${context.idPrefix}machine-share-your-access-visual`} />,
                ...(ownSubtitle ? { subtitle: ownSubtitle } : {}),
                ...(ownClass ? { subtitleContent: () => <Text style={styles.detail} numberOfLines={1}
                    testID={`${context.idPrefix}machine-share-own-access-class`} accessibilityLabel={accessClassLabel(ownClass)}>
                    {ownSubtitle}
                </Text> } : {}),
                onSelect: () => context.onExpand('machine-viewer-access'),
                rightAccessoryOutsidePressable: true,
                rightAccessory: () => <ShareLevelControl useHost={useShareGrantRowPresentation} row={own} adapter={adapter} actions={controller.actions}
                    onExpand={() => context.onExpand('machine-viewer-access')} editable={false}
                    testID={`${context.idPrefix}machine-share-own-level`} />,
                expandedContentInset: 'text',
                expandedContent: () => <ShareGrantRow useHost={useShareGrantRowPresentation} row={own} adapter={adapter} actions={controller.actions}
                    context={{ ...context, editable: controller.canLeave }} />,
            }] });
            // Status lines sit on the grant rows' edge as one quiet state each, with their own next step.
            const notices: SelectionListOption[] = [];
            // The machine's own state (asleep, starting, offline) is the sheet's one notice and leads it (lab m-share S):
            // it says what an access change means right now, before the trust fact and who has access.
            const stateNotices: SelectionListOption[] = [];
            const notice = (id: string, kind: SurfaceStateKind, title: string, action?: Readonly<{ label: string; onPress: () => void }>): SelectionListOption => ({
                id, label: title, disabled: true,
                content: <SurfaceStateCard testID={`${context.idPrefix}machine-share-${id}`} kind={kind} size="line" title={title}
                    {...(action ? { action } : {})} />,
            });
            if (controller.loading) notices.push(notice('loading', 'loading', t('machines.sharing.loading', { machine })));
            if (controller.issue && !refusal) notices.push(notice('read-error', 'error', controller.issue.message,
                controller.issue.retryable ? { label: t('common.retry'), onPress: () => { void controller.retryContent(); } } : undefined));
            // Only someone who can change access is told that changes are saved while it is offline.
            if (input.nativeWord) stateNotices.push(notice('native', 'unavailable', input.nativeAsleep ? t(controller.response?.canManage === false
                ? 'machines.sharing.asleepRecipient' : 'machines.sharing.asleep', { machine }) : input.nativeWord));
            else if (input.online === false) stateNotices.push(notice('offline', 'unavailable', t(controller.response?.canManage === false
                ? 'machines.sharing.offlineRecipient' : 'machines.sharing.offline', { machine })));
            if (controller.notice) notices.push(notice('notice', 'warning', controller.notice.message,
                controller.notice.code === 'outcome_unknown'
                    ? { label: t('common.refresh'), onPress: () => { void controller.retryContent(); } } : undefined));
            if (controller.approvalId && input.openApproval) {
                const id = controller.approvalId;
                // Waiting on the owner's own approval is the one line here that needs them; it leads to the approval.
                notices.push(notice('approval', 'warning', t('machines.sharing.approvalPending'),
                    { label: t('approvals.details'), onPress: () => input.openApproval?.(id) }));
            }
            // People are added with the access chosen here, so nobody has Full for a moment on the way to Restricted.
            const forAdding = controller.accessClass.forAdding;
            if (forAdding && !refusal && (context.revealSuggestions || context.directoryKind)) leading.push({ kind: 'static', id: 'machine-add-access-class', options: [{
                id: 'machine-add-access-class', label: t('machines.sharing.accessClass.grantLabel'), disabled: true,
                content: <AccessClassChoice testID={`${context.idPrefix}machine-share-add-access-class`} accessClass={forAdding}
                    restrictedChoiceEnabled machine={machine} onChange={controller.accessClass.setForAdding} />,
            }] });
            if (stateNotices.length) leading.unshift({ kind: 'static', id: 'machine-state', options: stateNotices });
            return { leading, ...(notices.length ? { trailing: [{ kind: 'static', id: 'machine-status', options: notices }] } : {}) };
        },
    };
    return adapter;
}

/**
 * The member's own Full or Restricted access: why it is Restricted when someone else decided it, and their own
 * "Restricted for me" toggle, which they can turn off again (owner 12-10). A Home that does not project the class
 * hides the control and says who must update.
 */
function OwnAccessClassDetails(props: Readonly<{ controller: ReturnType<typeof useMachineShareController>; machine: string; idPrefix: string }>) {
    const { accessClass, response } = props.controller;
    if (!accessClass.own) {
        const teamAccess = response?.ownAccessSources.some(source => source.principal.kind === 'team');
        return teamAccess ? <Text style={styles.detail}>{t('machines.sharing.upgradeRequired', { machine: props.machine })}</Text> : null;
    }
    const operation = accessClass.toggleOperation;
    const title = t('machines.sharing.accessClass.restrictedForMe');
    const detail = t('machines.sharing.accessClass.restrictedForMeDetail', { machine: props.machine });
    return <>
        {accessClass.reason ? <Text style={styles.detail} testID={`${props.idPrefix}machine-share-access-class-reason`}>{accessClass.reason}</Text> : null}
        {accessClass.canChooseRestrictedForMe ? <View style={styles.toggle}>
            <View style={styles.toggleText}>
                <Text style={styles.toggleTitle}>{title}</Text>
                <Text style={styles.detail}>{detail}</Text>
            </View>
            <Switch testID={`${props.idPrefix}machine-share-restricted-for-me`} accessibilityLabel={title} accessibilityHint={detail}
                value={accessClass.restrictedForMe} disabled={operation.kind === 'saving'}
                onValueChange={accessClass.setRestrictedForMe} />
        </View> : null}
        {operation.kind === 'error' ? <Text style={styles.detail} accessibilityLiveRegion="polite">{operation.error.message}</Text> : null}
    </>;
}

/** The grant's Account access class, beside its Use/Manage level. */
function GrantAccessClassDetails(props: Readonly<{ row: MachineShareGrantRow; accessClass: 'full' | 'restricted';
    controller: ReturnType<typeof useMachineShareController>; machine: string; idPrefix: string }>) {
    const { row, controller } = props;
    const testID = `${props.idPrefix}machine-share-grant-access-class:${row.principal.key}`;
    if (controller.accessClass.machineRestricted) return <Text style={styles.detail} testID={testID}>
        {t('machines.sharing.accessClass.reasonMachine', { machine: props.machine })}
    </Text>;
    return <AccessClassChoice testID={testID} accessClass={props.accessClass} machine={props.machine}
        restrictedChoiceEnabled={controller.accessClass.restrictedChoiceEnabled}
        disabled={row.operation.kind === 'saving' || row.operation.kind === 'removing'}
        onChange={next => controller.accessClass.setGrantAccessClass(row.grant, next)} />;
}

/** Full or Restricted, for someone who has access and for the people added next. */
function AccessClassChoice(props: Readonly<{ testID: string; accessClass: 'full' | 'restricted'; restrictedChoiceEnabled: boolean;
    machine: string; disabled?: boolean; onChange: (next: 'full' | 'restricted') => void }>) {
    const { testID } = props;
    const [open, setOpen] = React.useState(false);
    return <DropdownMenu testID={`${testID}-field`} open={open} onOpenChange={setOpen} selectedId={props.accessClass}
        items={[
            { id: 'full', testID: `${testID}:full`, title: t('machines.sharing.accessClass.full'),
                subtitle: t('machines.sharing.accessClass.fullDetail', { machine: props.machine }), checked: props.accessClass === 'full' },
            ...(props.restrictedChoiceEnabled ? [{ id: 'restricted', testID: `${testID}:restricted`, title: t('machines.sharing.accessClass.restricted'),
                subtitle: t('machines.sharing.accessClass.restrictedDetail'), checked: props.accessClass === 'restricted' }] : []),
        ]}
        onSelect={id => { if (id === 'full' || id === 'restricted') props.onChange(id); }}
        itemTrigger={{ title: t('machines.sharing.accessClass.grantLabel'),
            detailFormatter: () => accessClassLabel(props.accessClass),
            itemProps: { testID, disabled: props.disabled, subtitleLines: 0 } }} />;
}

/** A cause someone else must fix is not a failure: reserved to the owner reads as denied, waiting on the owner as unavailable. */
function refusedKind(code: string): SurfaceStateKind | null {
    if (code === 'custodian_only') return 'denied';
    return code === 'content_unpublished' || code === 'daemon_upgrade_required' ? 'unavailable' : null;
}

// Grant details read as row descriptions (pending keys, incompatible members, inherited access).
const styles = StyleSheet.create((theme) => ({
    details: { gap: theme.space.s4 },
    detail: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.secondary,
    },
    toggle: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingVertical: theme.space.s4 },
    toggleText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    toggleTitle: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowTitle'),
        color: theme.colors.text.primary,
    },
}));
