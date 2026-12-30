import { Text } from 'react-native';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { SelectionList, SELECTION_LIST_MODAL_MAX_HEIGHT, resolveSelectionListModalHeightBehavior } from '@/components/ui/selectionList';
import type { PopoverAnchor } from '@/components/ui/popover';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { APPROVAL_PROFILE_ACCOUNT_OPTION_ID, approvalProfileChoiceId, approvalProfileChoiceValue, buildApprovalProfileChoices } from './ApprovalProfileSelect';

type ApprovalProfileChoice = Readonly<{ kind: 'approvalProfile'; profileId: string | null; label: string }>;

function ApprovalProfilePicker(props: Readonly<{
    scope: ServerAccountScope;
    profileId: string | null;
    onSelect: (selection: ApprovalProfileChoice) => void;
    onClose: () => void;
}>) {
    const source = useApprovalProfiles(props.profileId, props.scope);
    if (!source.ready) {
        return <Text accessibilityLiveRegion="polite">{t(source.unavailable ? 'common.unavailable' : 'common.loading')}</Text>;
    }
    return <ApprovalProfileSelectionList profiles={source.profiles} profileId={props.profileId}
        onSelect={props.onSelect} onClose={props.onClose} />;
}

/** The choices for a Channel conversation: what other people's messages may have the Agent do. */
export function ApprovalProfileSelectionList(props: Readonly<{
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];
    profileId: string | null;
    onSelect: (selection: ApprovalProfileChoice) => void;
    onClose: () => void;
}>) {
    const selectedOptionId = approvalProfileChoiceId('session', props.profileId);
    const profiles = [EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1, ...props.profiles];
    const options = buildApprovalProfileChoices('session', profiles, 'approval-profile-picker', null, undefined, selectedOptionId).map(choice => ({
        id: choice.id,
        label: choice.title,
        ...(choice.id === APPROVAL_PROFILE_ACCOUNT_OPTION_ID
            ? { subtitle: t('workflows.triggers.guided.profile.applies.yourSettingsInConversation'), subtitleLines: 0 } : {}),
        onSelect: () => {
            const profileId = approvalProfileChoiceValue(choice.id);
            if (profileId !== undefined) props.onSelect({ kind: 'approvalProfile', profileId, label: choice.title });
        },
    }));
    return <SelectionList
        rootStep={{
            id: 'approval-profile-picker',
            title: t('workflows.triggers.guided.profile.title'),
            sections: [{ kind: 'static', id: 'approval-profiles', options }],
        }}
        onSelect={() => {}}
        onRequestClose={props.onClose}
        selectedOptionId={selectedOptionId}
        maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
        heightBehavior={resolveSelectionListModalHeightBehavior()}
    />;
}

/** Opens the same Home profile choices used by Session setup, without invoking the profile Action. */
export function presentApprovalProfileSelection(scope: ServerAccountScope, profileId: string | null, anchor?: PopoverAnchor) {
    const deferred = createDeferredOnce<ApprovalProfileChoice | null>();
    let modalId = '';
    let closed = false;
    const settle = (result: ApprovalProfileChoice | null) => {
        if (closed) return;
        closed = true;
        deferred.resolve(result);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle(null);
    modalId = Modal.show({
        component: ApprovalProfilePicker,
        props: { scope, profileId, onSelect: settle },
        chrome: createAnchoredPickerChrome({ title: t('workflows.triggers.guided.profile.title'), anchor }),
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}
