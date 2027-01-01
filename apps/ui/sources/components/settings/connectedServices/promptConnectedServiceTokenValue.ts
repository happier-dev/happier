import { Modal } from '@/modal';
import { t } from '@/text';

import type { ConnectedServiceTokenCopy } from '@/sync/domains/connectedServices/connectedServiceRegistry';

export async function promptConnectedServiceTokenValue(copy?: ConnectedServiceTokenCopy): Promise<string | null> {
  const token = await Modal.prompt(
    copy ? t(copy.promptTitleKey) : t('connectedServices.detail.actions.replaceToken'),
    copy ? t(copy.promptBodyKey) : undefined,
    {
      placeholder: copy ? t(copy.promptPlaceholderKey) : undefined,
      confirmText: t('common.save'),
      cancelText: t('common.cancel'),
    },
  );
  const value = typeof token === 'string' ? token.trim() : '';
  return value || null;
}
