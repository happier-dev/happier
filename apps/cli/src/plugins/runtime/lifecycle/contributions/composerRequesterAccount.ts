import { COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

export const COMPOSER_REQUESTER_ACCOUNT_UNAVAILABLE = Object.freeze({
    code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE,
    message: 'The admitted Session requester Account is unavailable',
});

export type WithComposerRequesterAccount = <T>(
    run: (requesterAccount: SavedSecretOperationContextV1 | null) => Promise<T>,
) => Promise<T>;
