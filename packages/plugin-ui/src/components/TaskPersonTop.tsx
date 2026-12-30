import type { ReactNode } from 'react';
import type { TodoItemV1, TodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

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
  canEdit: boolean;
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
