import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ApprovalProfileV1, ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, toApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { HEADER_ACTIONS_GAP_PX, PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { confirmDeleteApprovalProfile, renameApprovalProfile, saveNewApprovalProfile, setApprovalProfileMachineDefault,
    type ApprovalProfileWriter } from './approvalProfileWrites';
import { showNewApprovalProfile } from './profile/NewApprovalProfileModal';
import { describeApprovalProfileSize } from './profile/describeApprovalProfile';
import { useApprovalProfileUsers } from './ApprovalProfileConnections';
import { buildApprovalProfileSettingsRoute } from './approvalProfileSettingsRoute';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useApprovalProfileMachineNames } from './useApprovalProfileMachineNames';
import { useApprovalProfileAudience } from './useApprovalProfileAudience';
import { joinList } from '@/utils/text/joinList';
import { executeActionPolicyWrite } from './useActionPolicyWriter';
import { readApprovalProfileCapabilities, type useActionSettingsForTarget } from './actionSettingsTarget';
import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';

const stylesheet = StyleSheet.create(() => ({
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: HEADER_ACTIONS_GAP_PX },
}));

/**
 * A profile's page head: its name and what it does with Actions it doesn't list. Its owner
 * shares it (the Artifact share sheet owns grants) and keeps Rename and Delete in "…". Someone it was shared with sees
 * who shared it and what they may do. Copy to is available to anyone who can open the saved profile.
 * A deleted or unknown profile says so instead of showing an Actions list it cannot edit.
 */
export const ApprovalProfilePageHeader = React.memo(function ApprovalProfilePageHeader(props: Readonly<{
    profileRow: ReadableApprovalProfileV1 | null;
    /** A built-in profile has no saved row: it can only be copied. */
    builtIn?: ApprovalProfileV1 | null;
    /** The profile with its unsaved edits, for what it does with Actions it doesn't list. */
    edited?: ApprovalProfileV1 | null;
    write: ApprovalProfileWriter;
    machineChip: React.ReactNode;
    /** The Machines where it is my Sessions' default, for its facts line. */
    machineApprovalProfiles?: Readonly<Record<string, string>>;
    /** Whether the saved profiles were read yet; a profile is gone only when they were and it is not among them. */
    load?: ReturnType<typeof useActionSettingsForTarget>['profileStatus'];
    onRetry?: () => void;
}>) {
    const router = useRouter();
    const { builtIn, profileRow, write } = props;
    const profile = profileRow?.profile ?? builtIn ?? null;
    const unread = !profile && (props.load === 'loading' || props.load === 'unavailable') ? props.load : null;
    const title = !profileRow && builtIn ? builtInApprovalProfileTitle(builtIn.id) ?? builtIn.name
        : profile?.name ?? (unread ? t('workflows.triggers.guided.profile.title') : t('workflows.triggers.guided.profile.notFoundTitle'));
    const scope = useActiveServerAccountScope();
    const capabilities = readApprovalProfileCapabilities(profileRow);
    const manages = capabilities?.canShare === true;
    const changes = capabilities?.canEdit === true;
    const canDelete = capabilities?.canDelete === true;
    const menu = React.useMemo<PageHeaderMenuAction[]>(() => profileRow ? [
        ...(scope ? [{ id: 'copyTo', testID: 'settings-actions:approval-profile-page:copyTo', opensChooser: true,
            title: t('artifacts.browser.actions.copyTo'), onSelect: (intent: Parameters<PageHeaderMenuAction['onSelect']>[0]) => {
                showArtifactCopyDestinationSheet({ scope, copy: async (owner, action) => {
                    const { profile } = profileRow;
                    const copied = await saveNewApprovalProfile(input => executeActionPolicyWrite(action.execute, input),
                        { ...toApprovalProfileContentV1(profile), name: t('workflows.triggers.guided.profile.startCopyOf', { name: profile.name }) }, owner);
                    if (!copied) return false;
                    router.push(buildApprovalProfileSettingsRoute(copied.id));
                    return true;
                } }, intent?.anchor);
            } }] : []),
        ...(changes ? [{ id: 'rename', testID: 'settings-actions:approval-profile-page:rename', title: t('workflows.triggers.guided.profile.rename'),
            onSelect: () => renameApprovalProfile(write, profileRow) }] : []),
        ...(canDelete ? [{ id: 'delete', testID: 'settings-actions:approval-profile-page:delete', title: t('common.delete'), destructive: true,
            // The profile's page has nothing left to show, so it returns to the Actions list it came from.
            onSelect: async () => { if (await confirmDeleteApprovalProfile(write, profileRow)) router.replace('/settings/actions'); } }] : []),
    ] : [], [canDelete, changes, profileRow, router, scope, write]);
    const share = React.useCallback((event?: unknown) => {
        if (!profileRow) return;
        showDocumentShareSheet({ anchor: resolvePressTriggerAnchor(event), kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            artifactId: profileRow.id, name: profileRow.profile.name, linkPath: buildApprovalProfileSettingsRoute(profileRow.id),
            kindLabel: t('workflows.triggers.guided.profile.title'), description: t('workflows.triggers.guided.profile.shareDescription') });
    }, [profileRow]);
    const duplicate = React.useCallback(() => {
        if (!builtIn) return;
        showNewApprovalProfile({ profileRows: [], write,
            // The built-in profile is a rule, not a list: a copy of it starts from today's read Actions.
            start: 'readOnly',
            onCreated: (created) => router.push(buildApprovalProfileSettingsRoute(created.id)) });
    }, [builtIn, router, write]);
    // One facts line (lab r4 `p-edit`, `p-inherit`): how much it sets, who uses it, where it is the default, and, for
    // whoever manages it, who it is shared with, from the profile's own grant roster.
    const audience = useApprovalProfileAudience(manages ? profileRow?.id ?? null : null);
    const sharedWith = React.useMemo(() => {
        const names = audience?.grants?.flatMap(grant => grant.display.name?.trim() || grant.display.username?.trim() || []) ?? [];
        return names.length > 0 ? t('workflows.triggers.guided.profile.sharedWith', { names: joinList(names) }) : null;
    }, [audience]);
    const edited = props.edited ?? profileRow?.profile ?? null;
    const actionsSet = edited ? describeApprovalProfileSize(edited) : null;
    // Only its owner's keys and Sessions can be listed here.
    const { connections, sessions } = useApprovalProfileUsers(profileRow?.access === 'owner' ? profileRow.id : null);
    const [connectionCount, sessionCount] = [connections.length, sessions.length];
    const defaultOn = useApprovalProfileMachineNames(props.machineApprovalProfiles).defaultOn(profileRow?.id ?? '').join(', ');
    const uses = React.useMemo<PageHeaderMetaFact[]>(() => {
        const users = [
            ...(connectionCount > 0 ? [t('approvalProfileConnections.connections', { count: connectionCount })] : []),
            ...(sessionCount > 0 ? [t('approvalProfileConnections.sessions', { count: sessionCount })] : []),
        ];
        return [
            ...(actionsSet ? [{ key: 'actions', text: actionsSet }] : []),
            ...(users.length > 0 ? [{ key: 'users', text: t('approvalProfileConnections.usedByFact', { users: joinList(users) }) }] : []),
            ...(defaultOn ? [{ key: 'defaultOn', text: t('workflows.triggers.guided.profile.defaultOnList', { machines: defaultOn }) }] : []),
        ];
    }, [actionsSet, connectionCount, defaultOn, sessionCount]);
    const meta = React.useMemo<PageHeaderMetaFact[] | undefined>(() => !profileRow ? undefined
        : manages ? [
            ...(profileRow.access === 'owner' ? [{ key: 'yours', text: t('approvalProfileConnections.yours') }] : []),
            ...uses,
            ...(sharedWith ? [{ key: 'audience', text: sharedWith }] : []),
        ] : [
        ...(profileRow.ownerDisplayName ? [{ key: 'owner', text: t('workflows.triggers.guided.profile.sharedBy', { name: profileRow.ownerDisplayName }) }] : []),
        { key: 'access', text: t(changes ? 'workflows.triggers.guided.profile.sharedWithYouToChange' : 'workflows.triggers.guided.profile.sharedWithYouToUse') },
        ...uses,
    ], [changes, manages, profileRow, sharedWith, uses]);
    return (
        <>
            <PageHeader
                testID="settings-actions:approval-profile-page:header"
                title={title}
                description={profile && !profileRow ? t('approvalProfilePage.readOnlyDescription')
                    : profile ? t((props.edited ?? profile).unlistedDefault === 'off' ? 'approvalProfilePage.offDescription' : 'approvalProfilePage.inheritDescription')
                    : unread ? undefined : t('workflows.triggers.guided.profile.notFoundDescription')}
                {...(meta ? { meta } : {})}
                actions={profile && (manages || builtIn || props.machineChip) ? (
                    <View style={stylesheet.headerActions}>
                        {manages ? (
                            <SectionActionButton testID="settings-actions:approval-profile-page:share" icon="users"
                                title={t('workflows.triggers.guided.profile.share')} onPress={share} />
                        ) : builtIn ? (
                            <SectionActionButton testID="settings-actions:approval-profile-page:duplicate" icon="copy"
                                title={t('approvalProfilePage.startCopy')} onPress={duplicate} />
                        ) : null}
                        {props.machineChip}
                    </View>
                ) : undefined}
                menu={profile && menu.length > 0 ? <PageHeaderMenu testID="settings-actions:approval-profile-page:menu" actions={menu} /> : undefined}
            />
            {unread ? <ItemGroup>
                <SurfaceStateCard testID="settings-actions:approval-profile-page:load" size="line" kind={unread === 'loading' ? 'loading' : 'error'}
                    title={unread === 'loading' ? t('common.loading') : t('common.requestFailed')}
                    {...(unread === 'unavailable' && props.onRetry ? { action: { label: t('common.retry'), onPress: props.onRetry,
                        testID: 'settings-actions:approval-profile-page:load:retry' } } : {})} />
            </ItemGroup> : null}
        </>
    );
});

/** Beneath a profile's rules: the Machines where it is my Sessions' default, and the Automations that watch it. */
export const ApprovalProfilePageFooter = React.memo(function ApprovalProfilePageFooter(props: Readonly<{
    profile: ApprovalProfileV1;
    machineApprovalProfiles: Readonly<Record<string, string>> | undefined;
    write: ApprovalProfileWriter;
}>) {
    // The profile's Automations read its own Home: the Account this settings page belongs to.
    const serverId = useActiveServerAccountScope()?.serverId;
    return (
        <>
            <ApprovalProfileDefaultOn profile={props.profile} machineApprovalProfiles={props.machineApprovalProfiles} write={props.write} />
            {serverId ? (
                <SubjectTriggersSection subject={{ kind: 'approvalProfile', serverId, profileId: props.profile.id }} subjectName={props.profile.name} />
            ) : null}
        </>
    );
});

/** "Default on": the Machines whose Sessions of mine use this profile; the menu turns each one on or off. */
function ApprovalProfileDefaultOn(props: Readonly<{
    profile: ApprovalProfileV1;
    machineApprovalProfiles: Readonly<Record<string, string>> | undefined;
    write: ApprovalProfileWriter;
}>) {
    const [open, setOpen] = React.useState(false);
    const machines = useApprovalProfileMachineNames(props.machineApprovalProfiles);
    const defaultOn = machines.defaultOn(props.profile.id);
    const items = React.useMemo<DropdownMenuItem[]>(() => machines.all.map(machine => ({
        id: machine.id,
        testID: `settings-actions:approval-profile-page:default-on:${machine.id}`,
        title: machine.name,
        multiSelect: true,
        checked: props.machineApprovalProfiles?.[machine.id] === props.profile.id,
    })), [machines.all, props.machineApprovalProfiles, props.profile.id]);
    const toggle = (machineId: string) => {
        const on = props.machineApprovalProfiles?.[machineId] === props.profile.id;
        void setApprovalProfileMachineDefault(props.write, machineId, on ? null : props.profile.id);
    };
    return (
        <ItemGroup testID="settings-actions:approval-profile-page:default-on-group">
            <DropdownMenu
                testID="settings-actions:approval-profile-page:default-on"
                open={open}
                onOpenChange={setOpen}
                items={items}
                allowEmptySelection
                onSelect={(id) => toggle(id)}
                itemTrigger={{
                    title: t('workflows.triggers.guided.profile.defaultOnTitle'),
                    subtitle: t('workflows.triggers.guided.profile.defaultOnDescription'),
                    detailFormatter: () => defaultOn.length > 0 ? defaultOn.join(', ') : t('workflows.triggers.guided.profile.defaultOnNone'),
                    showSelectedSubtitle: false,
                }}
            />
        </ItemGroup>
    );
}
