import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export function presentSharedReadersEncryptionNotice(): void {
    fireAndForget(Modal.alertAsync(t('common.success'), t('settingsAccount.encryptionSetupRequiredForSharedReaders')), {
        tag: 'accountEncryption.sharedReadersNotice',
    });
}
