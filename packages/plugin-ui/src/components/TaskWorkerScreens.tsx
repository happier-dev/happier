import type { ReactNode } from 'react';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type TaskWorkerScreensProps = Readonly<{
  /** The Tasks agents work on now, each with the Session that took it. */
  workers: readonly Readonly<{ key: string; title: string; sessionId: string; onOpen(): void }>[];
  /** What stands there instead where the host draws none. */
  otherwise: ReactNode;
}>;

/** A few agents at work side by side: each one's Session, small and live, over its Task's name. */
export function TaskWorkerScreens(props: TaskWorkerScreensProps): ReactNode {
  const host = useOptionalPluginUiPresentationHost();
  return host?.renderTaskWorkerScreens ? host.renderTaskWorkerScreens(props) : props.otherwise;
}
