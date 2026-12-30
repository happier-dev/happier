import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierRadioChoiceList, HappierTextField } from '@happier-dev/plugin-ui/presentation';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalProfileV1, ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { ArtifactCreateOwnerField } from '@/components/artifacts/owner/ArtifactCreateOwnerField';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

import { buildNewApprovalProfileContent, createApprovalProfile, saveNewApprovalProfile, type ApprovalProfileSelectedActions, type ApprovalProfileStart, type ApprovalProfileWriter } from '../approvalProfileWrites';
import { readOnlyProfileActionIds } from './addApprovalProfileActions';
import { useActionPolicyWriter } from '../useActionPolicyWriter';

type NewApprovalProfileProps = Readonly<{
    profileRows: readonly ReadableApprovalProfileV1[];
    /** The Account policy writer; the sheet uses its own when the caller has none at hand. */
    write?: ApprovalProfileWriter;
    /** The Account whose policy supplies the starting rules when the writer targets another Home. */
    scope?: ServerAccountScope;
    /** Opened on another start than the empty one; `copy` copies the first of `profileRows` and suggests a name for it. */
    start?: 'readOnly' | 'copy';
    /** "Save as profile": these Actions are its start, so only its name is asked. */
    selection?: ApprovalProfileSelectedActions;
    /** What else creating it does, said before the person does it. */
    note?: string;
}> & (
    | Readonly<{ ownerChoice?: undefined; onCreated: (profile: ApprovalProfileV1, row: ReadableApprovalProfileV1) => void }>
    | Readonly<{ ownerChoice: { serverId: string; selected?: ArtifactTeamOwner }; onCreated: (profile: ApprovalProfileV1) => void }>
);

type NewProfileStart = Exclude<ApprovalProfileStart['kind'], 'selection'>;

export function showNewApprovalProfile(props: NewApprovalProfileProps): void {
    Modal.show({
        component: NewApprovalProfileModal,
        props,
        chrome: { kind: 'card', header: 'question', title: t(props.selection ? 'approvalProfilePage.saveAsTitle' : 'approvalProfilePage.createTitle'), phonePresentation: 'sheet',
            scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'approval-profile-create' },
        closeOnBackdrop: false,
    });
}

/** New profile: its name, and what it starts with. Everything it starts with can be changed on its page. */
export function NewApprovalProfileModal(props: NewApprovalProfileProps & CustomModalInjectedProps) {
    const { onClose, profileRows, selection } = props;
    const ownWriter = useActionPolicyWriter();
    const write = props.write ?? ownWriter;
    const { theme } = useUnistyles();
    const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const actionsSettings = useScopedAccountSetting(props.scope, 'actionsSettingsV1');
    const sources = React.useMemo(() => profileRows.map((row) => row.profile), [profileRows]);
    const [name, setName] = React.useState(props.start === 'copy' && sources[0]
        ? t('workflows.triggers.guided.profile.startCopyOf', { name: sources[0].name }) : '');
    const [start, setStart] = React.useState<NewProfileStart>(props.start ?? 'selected');
    const [sourceId, setSourceId] = React.useState<string | null>(sources[0]?.id ?? null);
    const [creating, setCreating] = React.useState(false);
    const [owner, setOwner] = React.useState(props.ownerChoice?.selected);
    const source = sources.find((profile) => profile.id === sourceId) ?? null;
    const ready = name.trim().length > 0 && !creating && (start !== 'copy' || source !== null);

    const create = useEventCallback(async () => {
        if (!ready) return;
        setCreating(true);
        try {
            const content = buildNewApprovalProfileContent({
                name: name.trim(),
                start: selection ? { kind: 'selection', ...selection }
                    : start === 'copy' ? { kind: 'copy', source: source! } : { kind: start },
                account: normalizeActionsSettingsV1(actionsSettings),
            });
            if (props.ownerChoice) {
                const created = await saveNewApprovalProfile(write, content, owner);
                if (!created) return;
                onClose();
                props.onCreated(created.profile);
            } else {
                const created = await createApprovalProfile(write, content);
                if (!created) return;
                onClose();
                props.onCreated(created.profile, created);
            }
        } finally {
            setCreating(false);
        }
    });

    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'approval-profile-create.cancel', disabled: creating }}>
            <RoundButton testID="approval-profile-create.submit" title={t('approvalProfilePage.createSubmit')} disabled={!ready} loading={creating}
                onPress={() => { void create(); }} />
        </ModalCardFooterActions>
    ), [create, creating, onClose, ready]);
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        header: 'question' as const,
        title: t(selection ? 'approvalProfilePage.saveAsTitle' : 'approvalProfilePage.createTitle'),
        subtitle: t(selection ? 'approvalProfilePage.saveAsSubtitle' : 'approvalProfilePage.createSubtitle'),
        footer,
    }), [footer, selection]));

    // Each starting point's mark (lab r5 `n-create`), as the consent sheet's access rows carry theirs.
    const glyph = (icon: 'list-checks' | 'user-circle' | 'eye' | 'copy') => (
        <Icon name={icon} size={16} color={theme.colors.text.secondary} />
    );
    return (
        <View style={styles.body}>
            {/* The name stands over its field (lab r5 `n-create`); the placeholder is only an example. */}
            <HappierField label={t('common.name')} theme={pluginTheme}>
                <HappierTextField
                    testID="approval-profile-create.name"
                    theme={pluginTheme}
                    label={t('common.name')}
                    value={name}
                    onChangeText={setName}
                    placeholder={t('workflows.triggers.guided.profile.namePlaceholder')}
                />
            </HappierField>
            {props.ownerChoice ? <ArtifactCreateOwnerField presentation="flow" serverId={props.ownerChoice.serverId}
                owner={owner} onChange={setOwner} testID="approval-profile-create.owner" disabled={creating} /> : null}
            {selection?.wholeGroups ? <Text style={styles.note} testID="approval-profile-create.whole-groups">{t('approvalProfilePage.saveAsWholeGroups')}</Text> : null}
            {props.note ? <Text style={styles.note} testID="approval-profile-create.note">{props.note}</Text> : null}
            {selection ? null : <HappierRadioChoiceList<NewProfileStart>
                presentation="rows"
                theme={pluginTheme}
                testIDPrefix="approval-profile-create.start"
                accessibilityLabel={t('approvalProfilePage.createTitle')}
                value={start}
                disabled={creating}
                onChange={setStart}
                options={[
                    { id: 'selected', leading: glyph('list-checks'), title: t('approvalProfilePage.startSelected'), description: t('approvalProfilePage.startSelectedDescription') },
                    { id: 'account', leading: glyph('user-circle'), title: t('approvalProfilePage.startAccount'), description: t('approvalProfilePage.startAccountDescription') },
                    { id: 'readOnly', leading: glyph('eye'), title: t('approvalProfilePage.startReadOnly'),
                        description: t('approvalProfilePage.startReadOnlyDescription', { count: readOnlyProfileActionIds().length }) },
                    ...(sources.length > 0 ? [{
                        id: 'copy' as const,
                        leading: glyph('copy'),
                        title: t('approvalProfilePage.startCopy'),
                        description: t('approvalProfilePage.startCopyDescription'),
                        detail: start === 'copy' ? (
                            <FlowSelectField
                                testID="approval-profile-create.source"
                                label={t('approvalProfilePage.copyFrom')}
                                items={sources.map((profile) => ({ id: profile.id, title: profile.name }))}
                                selectedId={sourceId}
                                value={source?.name ?? ''}
                                disabled={creating}
                                onSelect={setSourceId}
                            />
                        ) : undefined,
                    }] : []),
                ]}
            />}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The card's footer brings its own space above it: the body ends at its last row (DESIGN-ACCEPT-1221 C10).
    body: { gap: theme.space.s20, paddingHorizontal: theme.space.s24, paddingBottom: theme.space.s4 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
