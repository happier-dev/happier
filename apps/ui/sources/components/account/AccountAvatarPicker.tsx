import * as React from 'react';
import { File } from 'expo-file-system';
import type { AccountAvatarSourceV1 } from '@happier-dev/protocol/account/profile';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import {
    ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES,
    createAccountAvatarSource,
} from '@/sync/domains/account/accountAvatarSource';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { nativePickImages } from '@/utils/files/nativePickImages';

const AVATAR_PREVIEW_SIZE = 36;

const ACCEPTED_AVATAR_FORMATS = ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES
    .map((mimeType) => (mimeType.split('/')[1] ?? mimeType).toUpperCase())
    .join(', ');

async function readPickedImageBytes(
    picked: Awaited<ReturnType<typeof nativePickImages>>[number],
): Promise<Readonly<{ bytes: Uint8Array; mimeType: string | null }>> {
    if (picked.kind === 'web') {
        return {
            bytes: new Uint8Array(await picked.file.arrayBuffer()),
            mimeType: picked.file.type || null,
        };
    }
    return { bytes: await new File(picked.uri).bytes(), mimeType: picked.mimeType };
}

function sourceUri(source: AccountAvatarSourceV1): string {
    return `data:${source.mimeType};base64,${source.dataBase64}`;
}

/**
 * Single Account avatar upload & remove control for Settings → Account.
 *
 * Picking previews the image locally without uploading. Only explicit
 * confirmation uploads to `/v1/account/avatar` via `account.avatar.set`.
 */
export const AccountAvatarPicker = React.memo(function AccountAvatarPicker(props: Readonly<{
    accountId: string;
    currentAvatarUrl: string | null;
    currentAvatarThumbhash?: string | null;
    disabled: boolean;
    onUpload: (source: AccountAvatarSourceV1) => Promise<void>;
    onRemove?: () => Promise<void>;
}>) {
    const { theme } = useUnistyles();
    const [candidate, setCandidate] = React.useState<AccountAvatarSourceV1 | null>(null);
    const [busy, setBusy] = React.useState<'upload' | 'remove' | null>(null);
    const [error, setError] = React.useState<string | null>(null);

    const pick = React.useCallback(async () => {
        setError(null);
        try {
            const picked = await nativePickImages({ multiple: false });
            const first = picked[0];
            if (!first) return;
            const read = await readPickedImageBytes(first);
            const source = createAccountAvatarSource({ bytes: read.bytes, mimeType: read.mimeType });
            if (source.status === 'invalid') {
                setError(
                    source.reason === 'too_large'
                        ? t('settingsAccount.avatarTooLarge')
                        : t('settingsAccount.avatarInvalidFormat', { formats: ACCEPTED_AVATAR_FORMATS }),
                );
                return;
            }
            setCandidate(source.source);
        } catch {
            setError(t('settingsAccount.avatarSaveFailed'));
        }
    }, []);

    const confirmUpload = React.useCallback(async () => {
        if (!candidate || props.disabled || busy !== null) return;
        setBusy('upload');
        setError(null);
        try {
            await props.onUpload(candidate);
            setCandidate(null);
        } catch (err) {
            if (err instanceof HappyError && isActionApprovalDeclinedErrorCode(err.code)) return;
            if (err instanceof HappyError && err.message === 'unsupported-avatar-format') {
                setError(t('settingsAccount.avatarInvalidFormat', { formats: ACCEPTED_AVATAR_FORMATS }));
            } else if (err instanceof HappyError && err.message === 'avatar-too-large') {
                setError(t('settingsAccount.avatarTooLarge'));
            } else {
                setError(t('settingsAccount.avatarSaveFailed'));
            }
        } finally {
            setBusy(null);
        }
    }, [busy, candidate, props]);

    const confirmRemove = React.useCallback(async () => {
        if (props.disabled || busy !== null || !props.onRemove) return;
        setBusy('remove');
        setError(null);
        try {
            await props.onRemove();
            setCandidate(null);
        } catch (err) {
            if (err instanceof HappyError && isActionApprovalDeclinedErrorCode(err.code)) return;
            setError(t('settingsAccount.avatarRemoveFailed'));
        } finally {
            setBusy(null);
        }
    }, [busy, props]);

    const imageUrl = candidate ? sourceUri(candidate) : props.currentAvatarUrl;
    const thumbhash = candidate ? null : props.currentAvatarThumbhash ?? null;

    const preview = (
        <Avatar
            id={props.accountId}
            size={AVATAR_PREVIEW_SIZE}
            imageUrl={imageUrl}
            thumbhash={thumbhash}
        />
    );

    const actions = candidate ? (
        <SectionButtonRow>
            {preview}
            <RoundButton
                testID="settings-account-avatar-cancel"
                size="small"
                display="inverted"
                title={t('common.cancel')}
                disabled={props.disabled || busy !== null}
                onPress={() => { setCandidate(null); setError(null); }}
            />
            <RoundButton
                testID="settings-account-avatar-use"
                size="small"
                display="secondary"
                title={t('settingsAccount.avatarUse')}
                loading={busy === 'upload'}
                disabled={props.disabled || busy !== null}
                onPress={() => void confirmUpload()}
            />
        </SectionButtonRow>
    ) : (
        <SectionButtonRow>
            {preview}
            {props.onRemove ? (
                <RoundButton
                    testID="settings-account-avatar-remove"
                    size="small"
                    display="inverted"
                    title={t('settingsAccount.avatarRemove')}
                    loading={busy === 'remove'}
                    disabled={props.disabled || busy !== null}
                    onPress={() => void confirmRemove()}
                />
            ) : null}
            <RoundButton
                testID="settings-account-avatar-set"
                size="small"
                display="secondary"
                title={props.currentAvatarUrl ? t('settingsAccount.avatarReplace') : t('settingsAccount.avatarUpload')}
                disabled={props.disabled || busy !== null}
                onPress={() => void pick()}
            />
        </SectionButtonRow>
    );

    return (
        <Item
            testID="settings-account-avatar-preview"
            title={t('settingsAccount.avatarTitle')}
            subtitle={error ?? t('settingsAccount.avatarSubtitle')}
            subtitleLines={0}
            subtitleStyle={error ? { color: theme.colors.text.destructive } : undefined}
            showChevron={false}
            rightElement={actions}
        />
    );
});
