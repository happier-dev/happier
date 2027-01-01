import type { ReactNode } from 'react';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { TodoClaimAttemptBindingV1, TodoItemV1, TodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import type { HostTaskShareRef } from '../hostApi/taskShareSheet.public.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type TaskPersonTopProps = Readonly<{
  taskRef: HostTaskShareRef;
  title: string;
  state?: TodoStateV1;
  done: boolean;
  hold?: TodoItemV1['hold'];
  version: number;
  responsible?: string;
  ask?: TodoItemV1['ask'];
  hasAgentClaim: boolean;
  /** A job/group is accepted by hand before a lead is chosen. */
  group?: true;
  claim?: TodoClaimAttemptBindingV1;
  /** The claim still on the Task although its Session was lost with its computer. */
  releasedClaim?: TodoClaimAttemptBindingV1;
  /** The Sessions the viewer linked to this Task, for whatever reason. */
  linkedSessionIds?: readonly string[];
  takeAndDeliver?(input: Readonly<{
    executeAction(action: PluginContributionRef, input: JsonValue): Promise<unknown>;
    session: Readonly<{ serverId: string; sessionId: string }>;
    expectedVersion: number;
    idempotencyKey: string;
  }>): Promise<{ kind: 'taken' } | { kind: 'notTaken' | 'notDelivered'; reason: string }>;
  canEdit: boolean;
  onLeadChanged?(): void | Promise<void>;
  canChooseSavedLead?: true | undefined;
  /** What answers the question, for the page's pinned foot; `null` while there is none. A stable function. */
  onFoot(foot: ReactNode | null): void;
  /** The step that ends the Task, for the person's own returned result. */
  completion?: ReactNode;
  /** What the page shows while nothing a person brought back stands here (an agent's result with its own step). */
  otherwise?: ReactNode;
}>;

export function TaskPersonTop(props: TaskPersonTopProps): ReactNode {
  const host = useOptionalPluginUiPresentationHost();
  return host?.renderTaskPersonTop ? host.renderTaskPersonTop(props) : props.otherwise;
}
