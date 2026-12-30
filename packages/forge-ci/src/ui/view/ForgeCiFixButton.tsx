import * as React from 'react';
import { Button, Icon, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { ForgeCiBindingV1 } from './binding.js';

type Fix = NonNullable<ForgeCiBindingV1['fix']>;

export function ForgeCiFixButton({ fix, target, agentLabel, variant, size }: Readonly<{
  fix: Fix;
  target: Parameters<Fix>[0];
  agentLabel?: string | undefined;
  variant: 'primary' | 'secondary';
  size: 'small' | 'normal';
}>): React.ReactElement {
  const t = usePluginTranslation();
  const { onButtonMount } = fix;
  React.useEffect(() => onButtonMount?.(), [onButtonMount]);
  return (
    <Button
      title={agentLabel === undefined ? t('forgeCi.run.fix', 'Fix in a session')
        : t('forgeCi.run.fixWithAgent', 'Fix with {agent}', { agent: agentLabel })}
      icon={<Icon name="send" size="small" />}
      variant={variant}
      size={size}
      onPress={() => fix(target)}
    />
  );
}
