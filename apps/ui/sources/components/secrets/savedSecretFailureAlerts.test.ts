import { afterEach, describe, expect, it, vi } from 'vitest';

import { Modal } from '@/modal';
import { projectSavedSecretResourceDeleteFailure } from '@/sync/ops/settings/savedSecretDeletion';

import { alertSavedSecretDeleteRefusal } from './savedSecretFailureAlerts';

describe('alertSavedSecretDeleteRefusal', () => {
    afterEach(() => vi.restoreAllMocks());

    it('stays quiet when the person cancelled the deletion, and speaks when it failed', () => {
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const refuse = (code: string) => alertSavedSecretDeleteRefusal(projectSavedSecretResourceDeleteFailure({ kind: 'forbidden', retryable: false, code }));

        refuse('approval_canceled');
        expect(alert).not.toHaveBeenCalled();
        refuse('resource_not_found');
        expect(alert).toHaveBeenCalledTimes(1);
    });
});
