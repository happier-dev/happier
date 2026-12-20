import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ApprovalProfileV1, ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { Stack, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { HEADER_ACTIONS_GAP_PX, PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { t } from '@/text';

import { confirmDeleteApprovalProfile, renameApprovalProfile, setApprovalProfileMachineDefault,
    type ApprovalProfileWriter } from './approvalProfileWrites';
import { ApiTokenSettingsScope } from '@/components/settings/apiTokens/collection/ApiTokenSettingsScope';
import { ApprovalProfileConnectionsNotice, ApprovalProfileUsedBy } from './ApprovalProfileConnections';
import { showNewApprovalProfile } from './profile/NewApprovalProfileModal';
import { buildApprovalProfileSettingsRoute } from './approvalProfileSettingsRoute';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useApprovalProfileMachineNames } from './useApprovalProfileMachineNames';
import { useApprovalProfileAudience } from './useApprovalProfileAudience';
import { joinList } from '@/utils/text/joinList';

const stylesheet = StyleSheet.create(() => ({
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: HEADER_ACTIONS_GAP_PX },
}));

/**
 * A profile's page head: its name and what it does with Actions it doesn't list. Its owner
 * shares it (the Artifact share sheet owns grants) and keeps Rename and Delete in "…". Someone it was shared with sees
 * who shared it and what they may do; a person who can only use it duplicates it to change it.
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
}>) {
    const router = useRouter();
    const { builtIn, profileRow, write } = props;
    const profile = profileRow?.profile ?? builtIn ?? null;
    const title = !profileRow && builtIn ? t('settingsApiTokens.detail.readOnlyActions') : profile?.name ?? t('workflows.triggers.guided.profile.notFoundTitle');
    const screenOptions = React.useMemo(() => ({ headerTitle: title }), [title]);
    const access = profileRow?.access ?? null;
    const isOwner = access === 'owner';
    const manages = isOwner || access === 'admin';
    const changes = manages || access === 'edit';
    const menu = React.useMemo<PageHeaderMenuAction[]>(() => profileRow && changes ? [
        { id: 'rename', testID: 'settings-actions:approval-profile-page:rename', title: t('workflows.triggers.guided.profile.rename'),
            onSelect: () => renameApprovalProfile(write, profileRow) },
        ...(isOwner ? [{ id: 'delete', testID: 'settings-actions:approval-profile-page:delete', title: t('common.delete'), destructive: true,
            // The profile's page has nothing left to show, so it returns to the Actions list it came from.
            onSelect: async () => { if (await confirmDeleteApprovalProfile(write, profileRow)) router.replace('/settings/actions'); } }] : []),
    ] : [], [changes, isOwner, profileRow, router, write]);
    const share = React.useCallback((event?: unknown) => {
        if (!profileRow) return;
        showDocumentShareSheet({ anchor: resolvePressTriggerAnchor(event), kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            artifactId: profileRow.id, name: profileRow.profile.name, linkPath: buildApprovalProfileSettingsRoute(profileRow.id),
            kindLabel: t('workflows.triggers.guided.profile.title'), description: t('workflows.triggers.guided.profile.shareDescription') });
    }, [profileRow]);
    const duplicate = React.useCallback(() => {
        if (!profile) return;
        showNewApprovalProfile({ profileRows: [], write,
            // The built-in profile is a rule, not a list: a copy of it starts from today's read Actions.
            ...(profileRow ? { copyOf: profile } : { start: 'readOnly' as const }),
            onCreated: (created) => router.push(buildApprovalProfileSettingsRoute(created.id)) });
    }, [profile, profileRow, router, write]);
    // Its owner reads who it is shared with from the profile's own grant roster; nothing reads defaults back from a
    // profile (Plan 03 R19), so the line names its audience only.
    const audience = useApprovalProfileAudience(manages ? profileRow?.id ?? null : null);
    const sharedWith = React.useMemo(() => {
        const names = audience?.grants?.flatMap(grant => grant.display.name?.trim() || grant.display.username?.trim() || []) ?? [];
        return names.length > 0 ? t('workflows.triggers.guided.profile.sharedWith', { names: joinList(names) }) : null;
    }, [audience]);
    const meta = React.useMemo<PageHeaderMetaFact[] | undefined>(() => !profileRow ? undefined
        : manages ? (sharedWith ? [{ key: 'audience', text: sharedWith }] : undefined) : [
        ...(profileRow.ownerDisplayName ? [{ key: 'owner', text: t('workflows.triggers.guided.profile.sharedBy', { name: profileRow.ownerDisplayName }) }] : []),
        { key: 'access', text: t(changes ? 'workflows.triggers.guided.profile.sharedWithYouToChange' : 'workflows.triggers.guided.profile.sharedWithYouToUse') },
    ], [changes, manages, profileRow, sharedWith]);
    return (
        <>
            <Stack.Screen options={screenOptions} />
            <PageHeader
                testID="settings-actions:approval-profile-page:header"
                title={title}
                description={profile && !profileRow ? t('approvalProfilePage.readOnlyDescription')
                    : profile ? t((props.edited ?? profile).unlistedDefault === 'off' ? 'approvalProfilePage.offDescription' : 'approvalProfilePage.inheritDescription')
                    : t('workflows.triggers.guided.profile.notFoundDescription')}
                {...(meta ? { meta } : {})}
                actions={profile && (manages || !changes || props.machineChip) ? (
                    <View style={stylesheet.headerActions}>
                        {manages ? (
                            <SectionActionButton testID="settings-actions:approval-profile-page:share" icon="users"
                                title={t('workflows.triggers.guided.profile.share')} onPress={share} />
                        ) : changes ? null : (
                            <SectionActionButton testID="settings-actions:approval-profile-page:duplicate" icon="copy"
                                title={t('approvalProfilePage.startCopy')} onPress={duplicate} />
                        )}
                        {props.machineChip}
                    </View>
                ) : undefined}
                menu={profile && menu.length > 0 ? <PageHeaderMenu testID="settings-actions:approval-profile-page:menu" actions={menu} /> : undefined}
            />
            {/* Only its owner's keys can use a profile, so nobody else's page reads theirs. */}
            {isOwner && profile ? (
                <ApiTokenSettingsScope>
                    <ApprovalProfileConnectionsNotice profileId={profile.id} />
                    <ApprovalProfileUsedBy profileId={profile.id} />
                </ApiTokenSettingsScope>
            ) : null}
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
