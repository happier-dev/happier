import type { ExternalActionDaemonDispatchResult } from "@/app/api/socket/externalActionDispatcher";

type DispatchedResponse = Extract<ExternalActionDaemonDispatchResult, { kind: "response" }>;

export type RemoteMcpExecution = Readonly<{
    ok?: boolean;
    result?: unknown;
    errorCode?: string;
    error?: string;
    details?: unknown;
    failureCause?: unknown;
}>;

/** Opens a Machine's answer: the Action's own execution, or the whole body when it carries none. */
export function readRemoteMcpExecution({ prepared }: DispatchedResponse): Readonly<{ body: unknown; execution?: RemoteMcpExecution }> {
    const body: unknown = prepared.response;
    const execution = body !== null && typeof body === "object" && "execution" in body ? body.execution : null;
    return execution !== null && typeof execution === "object" ? { body, execution } : { body };
}
