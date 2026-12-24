import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ActionSettingsActionId, ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveProfiledActionsSettingsV1, type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { useSetting } from '@/sync/domains/state/storage';
import { t, usePreferredLanguage } from '@/text';

import { buildActionSettingsEntry, type ActionSettingsContributedAction } from '../buildActionSettingsEntries';
import type { PluginCategoryMark } from '../useActionSettingsContributions';
import { ActionPicker } from '../picker/ActionPicker';
import { ActionPickerAccountAnswers } from '../picker/ActionPickerAccountAnswers';
import type { ActionPickerSelection } from '../picker/actionPickerSelection';
import { approvalProfileSetsAction } from '../actionSettingsTarget';
import { useActionSettingsAvailability } from '../useActionSettingsAvailability';
import { applyApprovalProfileSelection, buildApprovalProfilePickerCatalog, listApprovalProfileActionIds } from './addApprovalProfileActions';
import { resolveApprovalProfileActionChoice } from './approvalProfileActionChoice';

type AddApprovalProfileActionsProps = Readonly<{
    /** The profile with its unsaved edits, as it is when the picker opens. */
    profile: ApprovalProfileV1;
    account: ActionsSettingsV1;
    contributedActions: readonly ActionSettingsContributedAction[];
    pluginTitles: ReadonlyMap<string, string>;
    /** The plugin categories' marks, as every Action list draws them. */
    renderPluginMark: PluginCategoryMark;
    /** Done: one edit to the profile's draft. */
    onDone: (edit: (profile: ApprovalProfileV1, account: ActionsSettingsV1) => ApprovalProfileV1) => void;
}>;

export function showAddApprovalProfileActions(props: AddApprovalProfileActionsProps): void {
    // The picker's list scrolls itself, so its frame is bounded from the first render.
    Modal.show({ component: AddApprovalProfileActionsModal, props, closeOnBackdrop: false, chrome: {
        kind: 'card', title: t('approvalProfilePage.addTitle', { name: props.profile.name }), phonePresentation: 'fullscreen', scrollHost: 'body' } });
}

/** Add Actions: the shared picker over everything a profile can name. Done hands the page one edit; Cancel hands it none. */
export function AddApprovalProfileActionsModal(props: AddApprovalProfileActionsProps & CustomModalInjectedProps) {
    const { account, contributedActions, onClose, pluginTitles, profile } = props;
    const off = profile.unlistedDefault === 'off';
    const availability = useActionSettingsAvailability();
    const scmRemoteConfirmPolicy = useSetting('scmRemoteConfirmPolicy');
    const [selection, setSelection] = React.useState<ActionPickerSelection>(() => ({ families: [], ids: listApprovalProfileActionIds(profile) }));
    const language = usePreferredLanguage();
    const catalog = React.useMemo(() => buildApprovalProfilePickerCatalog(profile, contributedActions, pluginTitles),
        [contributedActions, language, pluginTitles, profile]);

    const entryOf = React.useCallback((actionId: ActionSettingsActionId) => buildActionSettingsEntry({
        actionId, settings: account, availability, contributedActions, translate: t,
    }), [account, availability, contributedActions]);
    // Until the person chooses, a row shows what it would do: the profile's own answer, or the Account's for a new one.
    const resolveMode = React.useMemo(() => {
        const profiled = resolveProfiledActionsSettingsV1(account, profile.id, {
            boundProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
        }).settings;
        return (id: string) => {
            const named = approvalProfileSetsAction(profile, id);
            const settings = named ? profiled : account;
            const entry = buildActionSettingsEntry({ actionId: id as ActionSettingsActionId, settings, availability, contributedActions, translate: t });
            const choice = entry && resolveApprovalProfileActionChoice({ entry, settings, account,
                profile: named ? profile : { id: profile.id, name: profile.name }, scmRemoteConfirmPolicy });
            if (!choice || !choice.modes.includes('ask_first') || !choice.modes.includes('allowed')) return undefined;
            return choice.value === 'off' ? null : choice.value;
        };
    }, [account, availability, contributedActions, profile, scmRemoteConfirmPolicy]);

    /** The Account's one answer over everyone who calls the Action; none where they differ. */
    const accountAnswerOf = React.useCallback((id: string) => {
        const entry = entryOf(id as ActionSettingsActionId);
        return entry ? resolveApprovalProfileActionChoice({ entry, settings: account, account, profile: { id: profile.id, name: profile.name }, scmRemoteConfirmPolicy })?.value ?? null : null;
    }, [account, entryOf, profile.id, profile.name, scmRemoteConfirmPolicy]);

    const done = useEventCallback(() => {
        props.onDone((current, currentAccount) => applyApprovalProfileSelection({ profile: current, account: currentAccount, selection, entryOf }));
        onClose();
    });
    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'approval-profile-actions.cancel' }}>
            <RoundButton testID="approval-profile-actions.done" title={t('common.done')} onPress={done} />
        </ModalCardFooterActions>
    ), [done, onClose]);
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        title: t('approvalProfilePage.addTitle', { name: profile.name }),
        subtitle: t(off ? 'approvalProfilePage.addOffSubtitle' : 'approvalProfilePage.addInheritSubtitle'),
        testID: 'approval-profile-actions',
        closeButtonTestID: 'approval-profile-actions.close',
        phonePresentation: 'fullscreen' as const,
        scrollHost: 'body' as const,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.9, size: 'lg' as const },
        footer,
    }), [footer, off, profile.name]));

    const renderAccountAnswers = React.useCallback((id: string) => <ActionPickerAccountAnswers actionId={id} contributedActions={contributedActions} />,
        [contributedActions]);
    return (
        <View style={styles.body}>
            <ActionPicker
                testID="approval-profile-actions.picker"
                catalog={catalog}
                value={selection}
                onChange={setSelection}
                resolveMode={resolveMode}
                resultOf={accountAnswerOf}
                renderAccountAnswers={renderAccountAnswers}
                renderCategoryMark={props.renderPluginMark}
                later={off ? 'stayOff' : 'followAccount'}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: { flex: 1, minHeight: 0, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12 },
}));
