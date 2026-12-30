import * as React from 'react';
import { Button, Stack, usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';

type TaskDiscussion = NonNullable<TriageTaskFieldsV1['discussion']>;

/**
 * The Discussion a task came from. The task keeps only its address, so its name is read with this reader's own
 * access; whoever may not read it sees that there is one, and the Discussion's page says the rest.
 */
export function TriageTaskDiscussionLink({ discussion }: Readonly<{ discussion: TaskDiscussion }>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const context = useSurfaceContext();
  const { serverId, discussionId } = discussion;
  const readable = context.accountScope?.serverId === serverId;
  const [title, setTitle] = React.useState<string | null>(null);
  React.useEffect(() => {
    setTitle(null);
    if (!readable) return;
    const controller = new AbortController();
    void host.executeAction('discussion.get', { discussionId }, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && !isPluginActionApprovalRequestCreated(result)) setTitle(result.discussion.title);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [host, discussionId, readable]);
  return <Stack align="flex-start"><Button variant="plain" size="small"
    title={title === null ? text('plugins.triage.tasks.fromADiscussion', 'From a discussion')
      : text('plugins.triage.tasks.draft.fromDiscussion', 'From {discussion}', { discussion: title })}
    onPress={async () => {
      try { await host.openResource({ kind: 'discussion', serverId, discussionId }); }
      catch (error: unknown) { await presentTriageMountedUiActionFailure(host, error, text); }
    }} /></Stack>;
}
