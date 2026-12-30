import * as React from 'react';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { AttentionBanner, type AttentionBannerAction } from '@/components/ui/lists/AttentionBanner';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { applyApprovalProfileToApiToken, type ApprovalProfileApplyFailure } from '@/sync/engine/settings/approvalProfileConnections';
import { t } from '@/text';

import type { ApiTokenSettingsController, ApiTokenSettingsToken } from '../apiTokenSettingsController';
import { useApiTokenGrantProfileName } from '../grant/useApiTokenGrantCatalogs';
import { describeApplyFailure, useApiTokenProfileState } from './approvalProfileConnectionPresentation';

const TEST_ID = 'settings-api-token-profile';

/**
 * A key that waits for its profile's new rules, or is refused because of its profile: why, and the one thing that brings it back (lab r4 `m-outofdate`,
 * `m-missing`). A working key draws nothing.
 */
export const ApiTokenProfileNotice = React.memo(function ApiTokenProfileNotice(props: Readonly<{
    token: ApiTokenSettingsToken;
    controller: ApiTokenSettingsController;
    onEditAccess: () => void;
}>) {
    const { controller, token } = props;
    const scope = useActiveServerAccountScope();
    const { failure, state } = useApiTokenProfileState(token);
    const connection = token.grant.oauth;
    const withoutProof = connection !== undefined && connection !== null && connection.encryptedContentProof === undefined;
    const mode = useAccountEncryptionMode({
        enabled: withoutProof && (state.status === 'out_of_date' || state.status === 'unavailable'),
    });
    const [applying, setApplying] = React.useState(false);
    const [chosenFailure, setChosenFailure] = React.useState<ApprovalProfileApplyFailure | null>(null);

    const apply = useEventCallback(async (profileId: string, retry = false) => {
        if (!scope || applying) return;
        setApplying(true);
        setChosenFailure(null);
        try {
            // Retry keeps the key on the profile it has; choosing gives it another one.
            const result = await applyApprovalProfileToApiToken({ scope, tokenId: token.tokenId, profileId, ...(retry ? { retry: true } : {}) });
            if (result.ok) {
                await controller.adoptUpdatedTokens(scope, [result.apiToken]);
            } else {
                setChosenFailure(result.reason);
                if (result.outcomeUnknown) await controller.refreshAfterChange(scope);
            }
        } finally {
            setApplying(false);
        }
    });

    if (state.status === 'none' || state.status === 'applied') return null;
    if (state.status === 'updating' || applying) {
        return <AttentionBanner testID={TEST_ID} tone="neutral" iconName="arrows-clockwise" announce="status"
            title={t('approvalProfileConnections.updatingTitle', { label: token.label })} />;
    }
    const reason = chosenFailure ?? failure;
    const reasonText = reason ? describeApplyFailure(reason) : null;
    // A profile change on an encrypted connection needs a proof. Saving access can sign the new grant.
    const needsProof = reason === 'connection_proof_required' || (withoutProof && mode === 'e2ee');
    const editAccess: AttentionBannerAction | undefined = needsProof
        ? { label: t('settingsApiTokens.detail.editAccess'), testID: `${TEST_ID}.edit-access`, display: 'default', onPress: props.onEditAccess }
        : undefined;
    // A profile someone else can edit can't be retried into use; a choice brings the key back, this profile included once
    // the Home accepts it again.
    if (state.status === 'out_of_date' && reason !== 'not_owner_exclusive') {
        return <OutOfDateNotice token={token} stopped={state.stopped} alert={reason !== null} reasonText={reasonText}
            editAccess={editAccess} onRetry={() => { void apply(state.profileId, true); }} />;
    }
    const shared = state.status === 'unavailable' ? state.reason === 'shared' : reason === 'not_owner_exclusive';
    return (
        <AttentionBanner
            testID={TEST_ID}
            iconName="warning-circle"
            announce={chosenFailure ? 'alert' : undefined}
            title={t(shared ? 'approvalProfileConnections.sharedTitle' : 'approvalProfileConnections.deletedTitle', { label: token.label })}
            description={editAccess ? t('apiTokenRecord.saveAccessForComputerCalls') : [
                t(shared ? 'approvalProfileConnections.sharedBody' : 'approvalProfileConnections.deletedBody'),
                chosenFailure ? reasonText : null,
            ].filter(Boolean).join(' ')}
            action={editAccess}
            control={editAccess ? undefined
                : <ChooseProfile deletedId={shared ? null : state.profileId} onChoose={(profileId) => { void apply(profileId); }} />}
        />
    );
});

/** Out of date, with Retry, or Edit access where a retry is always refused. Which profile changed is read only here, so a working key's page reads no profile name. */
function OutOfDateNotice(props: Readonly<{ token: ApiTokenSettingsToken; stopped: boolean; alert: boolean; reasonText: string | null; editAccess?: AttentionBannerAction; onRetry: () => void }>) {
    const profileName = useApiTokenGrantProfileName(props.token.grant);
    return (
        <AttentionBanner
            testID={TEST_ID}
            iconName="warning-circle"
            announce={props.alert ? 'alert' : undefined}
            title={t('approvalProfileConnections.outOfDateTitle', { label: props.token.label })}
            description={[
                profileName ? t('approvalProfileConnections.outOfDateChanged', { profile: profileName }) : null,
                t(props.stopped ? 'approvalProfileConnections.outOfDateStoppedBody' : 'approvalProfileConnections.outOfDateBody'),
                props.editAccess ? t('apiTokenRecord.saveAccessForComputerCalls') : props.reasonText,
            ].filter(Boolean).join(' ')}
            action={props.editAccess ?? { label: t('common.retry'), testID: `${TEST_ID}.retry`, display: 'default', onPress: props.onRetry }}
        />
    );
}

/**
 * The person's own profiles, the one in use included unless it was deleted: they may have stopped sharing it. The Home has
 * the last word on who else can edit one, and the notice says so when it refuses.
 */
function ChooseProfile(props: Readonly<{ deletedId: string | null; onChoose: (profileId: string) => void }>) {
    const { profileRows } = useApprovalProfiles(null, undefined, { demand: true });
    const [open, setOpen] = React.useState(false);
    return (
        <DropdownMenu
            testID={`${TEST_ID}.menu`}
            open={open}
            onOpenChange={setOpen}
            items={[
                { id: READ_ONLY_APPROVAL_PROFILE_ID, testID: `${TEST_ID}.choose:${READ_ONLY_APPROVAL_PROFILE_ID}`, title: t('settingsApiTokens.detail.readOnlyActions') },
                ...profileRows.filter((row) => row.access === 'owner' && row.id !== props.deletedId)
                    .map((row) => ({ id: row.id, testID: `${TEST_ID}.choose:${row.id}`, title: row.profile.name })),
            ]}
            allowEmptySelection
            placement="bottom"
            popoverAnchorAlign="end"
            variant="slim"
            matchTriggerWidth={false}
            onSelect={(id) => {
                setOpen(false);
                props.onChoose(id);
            }}
            trigger={({ toggle }) => (
                <RoundButton testID={`${TEST_ID}.choose`} size="small" title={t('approvalProfileConnections.choose')} onPress={toggle} />
            )}
        />
    );
}
