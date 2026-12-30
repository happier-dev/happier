import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { applyApiTokenApprovalProfileUpdateV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { describeApprovalProfileChoice } from '@/components/settings/actions/profile/describeApprovalProfile';
import { showNewApprovalProfile } from '@/components/settings/actions/profile/NewApprovalProfileModal';
import { useActionPolicyWriter } from '@/components/settings/actions/useActionPolicyWriter';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { listApprovalProfileConnections } from '@/sync/engine/settings/approvalProfileConnections';
import { t } from '@/text';

import type { ApiTokenSettingsToken } from '../apiTokenSettingsController';
import { useOptionalApiTokenSettingsState } from '../collection/ApiTokenSettingsScope';
import { setApiTokenGrantAllActions, setApiTokenGrantProfile } from './apiTokenGrantDraft';

const TEST_ID = 'api-token-grant-actions-choice';
const PROFILE_PREFIX = 'profile:';
const NO_TOKENS: readonly ApiTokenSettingsToken[] = [];

/** The saved profiles a container offers, and why one can't decide here (`undefined` when it can). */
export type ApiTokenGrantProfileSource = Readonly<{
    rows: readonly ReadableApprovalProfileV1[];
    ready: boolean;
    unavailable: boolean;
    refusalOf: (row: ReadableApprovalProfileV1) => string | undefined;
}>;

/** Outside a container that asked the Home, only the person's own profiles can decide; the Home checks again on save. */
const refuseShared = (row: ReadableApprovalProfileV1) => row.access === 'owner' ? undefined
    : row.ownerDisplayName ? t('apiTokenActions.sharedBy', { name: row.ownerDisplayName }) : t('apiTokenActions.sharedDescription');

/**
 * Where a key's Actions come from (lab mcp-connect-1212 r4 `t-chooser`): Actions picked for this key, the built-in Read
 * only, or one of the person's own profiles, each with the keys that use it. Every Action within the key's other limits
 * is a choice only where a key's access is edited, which has no Full access beside it. A profile someone else owns can't decide what a key does, so its row offers a copy to make. The Home has the last word on a profile other
 * people can edit, and says so when the key is saved.
 */
export const ApiTokenGrantActionsChooser = React.memo(function ApiTokenGrantActionsChooser(props: Readonly<{
    value: ApiTokenGrantV1;
    onChange: (next: ApiTokenGrantV1) => void;
    disabled?: boolean;
    /** What the key is for, as the choice names it ("Zed"). */
    name: string;
    /** Opens the Action picker for a selection of this key's own. */
    onOpenList: () => void;
    profiles?: ApiTokenGrantProfileSource;
    offersAll?: boolean;
    /** The Account's keys, for who uses a profile; those of the enclosing key collection otherwise. */
    tokens?: readonly ApiTokenSettingsToken[];
}>) {
    const { disabled, onChange, value } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    // A container that asked the Home supplies the rows: then no catalog is read here at all.
    const catalog = useApprovalProfiles(null, props.profiles ? null : undefined, { demand: props.profiles === undefined });
    const { rows: profileRows, ready, unavailable, refusalOf } = props.profiles
        ?? { rows: catalog.profileRows, ready: catalog.ready, unavailable: catalog.unavailable, refusalOf: refuseShared };
    const write = useActionPolicyWriter();
    const collection = useOptionalApiTokenSettingsState();
    const tokens = props.tokens ?? collection?.tokens ?? NO_TOKENS;
    const usersOf = (id: string) => listApprovalProfileConnections(tokens, id).flatMap((token) => token.label || []);
    const own = profileRows.filter((row) => refusalOf(row) === undefined);
    const refused = profileRows.filter((row) => refusalOf(row) !== undefined);
    const profileId = value.approvalProfile?.profileId ?? null;
    const custom = profileId === null && value.actions !== null;
    const chosen = profileId === READ_ONLY_APPROVAL_PROFILE_ID ? 'readOnly' : profileId !== null ? `${PROFILE_PREFIX}${profileId}` : custom ? 'custom' : 'all';

    const choose = useEventCallback((id: string) => {
        if (id === 'custom') {
            onChange(setApiTokenGrantAllActions(value, false));
            props.onOpenList();
        } else if (id === 'all') onChange(setApiTokenGrantAllActions(value, true));
        else if (id === 'readOnly') onChange(applyApiTokenApprovalProfileUpdateV1(value, {
            kind: 'bind',
            binding: { profileId: READ_ONLY_APPROVAL_PROFILE_ID },
            actions: null,
        }));
        else {
            const row = own.find((candidate) => `${PROFILE_PREFIX}${candidate.id}` === id);
            if (row) onChange(setApiTokenGrantProfile(value, row));
        }
    });
    const copy = (row: ReadableApprovalProfileV1) => showNewApprovalProfile({ profileRows: [row], start: 'copy', write,
        onCreated: (_profile, created) => onChange(setApiTokenGrantProfile(value, created)) });

    const glyph = (name: IconName) => <Icon name={name} size={16} color={theme.colors.text.secondary} />;
    const options: HappierRadioChoiceOption<string>[] = [
        {
            id: 'custom', title: t('apiTokenActions.custom'), leading: glyph('sliders-horizontal'),
            description: custom && value.actions && value.actions.families.length + value.actions.ids.length > 0
                ? t('apiTokenActions.customCount', { count: value.actions.families.length + value.actions.ids.length }) : t('apiTokenActions.customDescription', { name: props.name }),
            detail: custom ? (
                <TextLinkButton testID={`${TEST_ID}:open`} presentation="inline" label={t('apiTokenActions.chooseActions')} disabled={disabled} onPress={props.onOpenList} />
            ) : undefined,
        },
        { id: 'readOnly', title: t('settingsApiTokens.detail.readOnlyActions'), description: t('approvalProfilePage.readOnlyDescription'), leading: glyph('eye') },
        ...(props.offersAll || chosen === 'all' ? [{ id: 'all', title: t('settingsApiTokens.grant.actions.all'), description: t('apiTokenActions.allDescription'), leading: glyph('lightning') }] : []),
        ...own.map((row) => ({ id: `${PROFILE_PREFIX}${row.id}`, title: row.profile.name, description: describeApprovalProfileChoice(row.profile, usersOf(row.id)), leading: glyph('list-checks') })),
        ...refused.map((row) => ({
            id: `${PROFILE_PREFIX}${row.id}`, title: row.profile.name, disabled: true, leading: glyph('users'),
            description: refusalOf(row),
            action: <RoundButton testID={`${TEST_ID}:copy:${row.id}`} size="small" display="secondary"
                leading={<Icon name="copy" size={14} color={theme.colors.text.secondary} />} title={t('approvalProfilePage.startCopy')} disabled={disabled}
                accessibilityLabel={t('apiTokenActions.makeCopy', { name: row.profile.name })} onPress={() => copy(row)} />,
        })),
        // A bound profile this device can't list (still reading, or gone) keeps its place, so the choice never looks empty.
        ...(chosen.startsWith(PROFILE_PREFIX) && !profileRows.some((row) => row.id === profileId)
            ? [{ id: chosen, title: t('workflows.triggers.guided.profile.title'), leading: glyph('list-checks'), disabled: true }] : []),
    ];
    return (
        <View style={styles.stack}>
            <HappierRadioChoiceList<string>
                presentation="rows"
                theme={pluginTheme}
                testIDPrefix={TEST_ID}
                accessibilityLabel={t('settingsApiTokens.grant.actions.title')}
                value={chosen}
                onChange={choose}
                disabled={disabled}
                options={options}
            />
            {custom ? <Text style={styles.note}>{t('settingsApiTokens.grant.pickedRunWithoutAsking')}</Text> : null}
            {!ready ? <Text style={styles.note} testID={`${TEST_ID}:profiles`}>{t(unavailable ? 'apiTokenActions.profilesUnread' : 'common.loading')}</Text> : null}
            <Text style={styles.note}>{t('apiTokenActions.profilesNote')}</Text>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    stack: { gap: theme.space.s12, alignItems: 'stretch' },
    note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
