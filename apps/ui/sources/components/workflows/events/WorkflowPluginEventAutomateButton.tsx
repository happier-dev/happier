import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

export function WorkflowPluginEventAutomateButton(props: Readonly<{
  testID: string;
  size: 'normal' | 'small';
  automate: (() => Promise<void>) | null;
}>) {
  return <RoundButton testID={props.testID} size={props.size} action={props.automate ?? undefined} disabled={props.automate === null}
    title={t('workflows.events.automatePluginEvent')} />;
}
