import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { EmptyStatePrimaryAction } from '@/components/ui/empty/EmptyState';
import { prepareWorkflowSentenceEditorEntry } from '@/components/workflows/authoring/workflowSentenceAuthoring';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t, tLoose } from '@/text';

/** "Watch a folder": the one way to make a first event, offered wherever the Events feed is empty. */
export function useWatchFolderAction(input: Readonly<{
  scope: ServerAccountScope | null;
  active: boolean;
  testID: string;
}>): EmptyStatePrimaryAction | undefined {
  const router = useRouter();
  const watchFolder = useEventCallback(() => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areServerAccountScopesEqual(input.scope, lifetime.scope)) return;
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'summarize-arrived-file');
    if (!starter?.eventSeed) return;
    const route = prepareWorkflowSentenceEditorEntry({ name: tLoose(starter.titleKey), definition: starter.definition,
      description: tLoose(starter.descriptionKey), eventSeed: starter.eventSeed }, lifetime);
    if (route) router.push(route as never);
  });
  return input.active && input.scope
    ? { testID: input.testID, label: t('workflows.triggers.guided.starter.folderWatch'), onPress: watchFolder }
    : undefined;
}
