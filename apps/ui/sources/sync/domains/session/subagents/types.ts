import type { SessionSubagent as SharedSessionSubagent } from '@happier-dev/session-core/transcript';

export type SessionSubagent = SharedSessionSubagent & Readonly<{
    outputLimit?: Readonly<{ code: string; text?: string }>;
}>;

export {
    type SessionSubagentKind,
    type SessionSubagentStatus,
    type SessionSubagentRunRef,
    type SessionSubagentActiveExecutionRunState,
} from '@happier-dev/session-core/transcript';
