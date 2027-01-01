import type { ReactElement, ReactNode } from 'react';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type SessionQuestionProps = Readonly<{
  /** Consider these addresses in order and draw the first readable, pending question. */
  candidates: readonly Readonly<{
    sessionId: string;
    /** Omit to use the first pending question in this Session. */
    requestId?: string;
    /** Only a question the Agent asked about exactly this Task; omit to take any question. */
    task?: Readonly<{ taskId: string; ownerAccountId: string }>;
    /** Drawn only beside this candidate's visible question. */
    detail?: ReactNode;
  }>[];
}>;

/** The host draws the Session's question and applies its existing read and answer grants. */
export function SessionQuestion(props: SessionQuestionProps): ReactElement {
  return <>{useOptionalPluginUiPresentationHost()?.renderSessionQuestion?.(props)}</>;
}
