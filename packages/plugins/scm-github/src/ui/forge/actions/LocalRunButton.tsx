import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { Action, Button, Stack, type PluginActionExecution } from '@happier-dev/plugin-ui';
import type { GithubLocalRunOpenV1 } from './localRun.js';

/** Opens the local-run form, and says it under the button when the form could not open (a phone has no place for it). */
export function GithubLocalRunButton({ open, facts, title, size }: Readonly<{
  open: GithubLocalRunOpenV1;
  facts: Parameters<GithubLocalRunOpenV1>[0];
  title: string;
  size?: 'small';
}>): React.ReactElement {
  const [opening, setOpening] = React.useState<PluginActionExecution<JsonValue>>({ status: 'idle' });
  return (
    <Stack gap="small">
      <Button variant="secondary" size={size} title={title} onPress={async () => setOpening(await open(facts))} />
      <Action.Failure execution={opening} />
    </Stack>
  );
}
