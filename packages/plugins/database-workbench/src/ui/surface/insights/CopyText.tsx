import * as React from 'react';
import { Button, Icon, useHappierCopyFeedback, usePluginTranslation } from '@happier-dev/plugin-ui';
import { usePluginHostApi } from '@happier-dev/plugin-ui/hostApi';

/** The copy gesture and its feedback, whether a button or a menu row presents it. */
export function useCopyText(text: string | undefined, title: string) {
  const translate = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const feedback = useHappierCopyFeedback();
  const copied = feedback.isCopied();
  return {
    label: copied ? translate('plugins.database.insights.copied', 'Copied') : title,
    icon: copied ? 'check' as const : 'copy' as const,
    copy: () => { if (text !== undefined) void feedback.copy(() => hostApi.writeClipboard(text)); },
  };
}

export function CopyText({ text, title, glyph }: Readonly<{ text: string; title: string; glyph?: boolean }>) {
  const action = useCopyText(text, title);
  return <Button variant="plain"
    {...(glyph ? { size: 'small' as const, icon: <Icon name={action.icon} size="small" /> } : {})}
    title={action.label} onPress={action.copy} />;
}
