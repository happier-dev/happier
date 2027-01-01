import { Icon, Status } from '@happier-dev/plugin-ui';

export function TriageTaskStopped({ word }: Readonly<{ word: string }>) {
  return <Status presentation="inline" tone="secondary" indicator={false} label={word}
    leading={<Icon name="stop" tone="secondary" size="small" />} />;
}
