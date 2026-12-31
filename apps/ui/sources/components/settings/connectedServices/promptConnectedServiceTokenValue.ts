import { Modal } from '@/modal';
import { t } from '@/text';

export type ConnectedServiceTokenKind = 'setup-token' | 'access-token' | 'api-key' | null;

export type ConnectedServiceTokenPromptCopy = Readonly<{
  bodyKey?: 'connectedServices.detail.prompts.openAiApiKeyBody';
  placeholderKey?: 'connectedServices.detail.prompts.openAiApiKeyPlaceholder';
}>;

export async function promptConnectedServiceTokenValue(
  tokenKind: ConnectedServiceTokenKind,
  copy?: ConnectedServiceTokenPromptCopy,
): Promise<string | null> {
  const token = await Modal.prompt(
    tokenKind === 'setup-token'
      ? t('connectedServices.detail.prompts.setupTokenTitle')
      : tokenKind === 'access-token'
        ? t('connectedServices.detail.prompts.accessTokenTitle')
        : t('connectedServices.detail.prompts.apiKeyTitle'),
    copy?.bodyKey
      ? t(copy.bodyKey)
      : tokenKind === 'setup-token'
        ? t('connectedServices.detail.prompts.setupTokenBody')
        : tokenKind === 'access-token'
          ? t('connectedServices.detail.prompts.accessTokenBody')
          : t('connectedServices.detail.prompts.apiKeyBody'),
    {
      placeholder: copy?.placeholderKey
        ? t(copy.placeholderKey)
        : tokenKind === 'setup-token'
          ? t('connectedServices.detail.prompts.setupTokenPlaceholder')
          : tokenKind === 'access-token'
            ? t('connectedServices.detail.prompts.accessTokenPlaceholder')
            : t('connectedServices.detail.prompts.apiKeyPlaceholder'),
      confirmText: t('common.save'),
      cancelText: t('common.cancel'),
    },
  );
  const value = typeof token === 'string' ? token.trim() : '';
  return value || null;
}
