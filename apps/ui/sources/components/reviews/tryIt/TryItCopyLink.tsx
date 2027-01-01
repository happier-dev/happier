import * as React from 'react';

import { resolvePublicShareApplicationUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** Lab `player/expanded`: the link to the step on screen. */
export function TryItCopyLink(props: Readonly<{ path: string; scope: ServerAccountScope }>) {
  const { path, scope } = props;
  const write = useClipboardWrite(scope);
  const [copied, setCopied] = React.useState<string | null>(null);
  const isCopied = copied === path;
  return <RoundButton size="small" display="secondary" testID="review-try-it:big:copy-link" title={t(isCopied ? 'shareSheet.linkCopied' : 'shareSheet.copyLink')}
    leading={<Icon name={isCopied ? 'check' : 'link'} size={14} />} action={async () => {
      const url = resolvePublicShareApplicationUrl(path, scope.serverId);
      if (url && await write(url)) setCopied(path);
      else Modal.alert(t('common.error'), t('shareSheet.copyLinkFailed'));
    }} />;
}
