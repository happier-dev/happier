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

function tryParseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/** Opens a Machine's answer: the Action's own execution, or the whole body when it carries none. */
export function readRemoteMcpExecution({ prepared }: DispatchedResponse): Readonly<{ body: unknown; execution?: RemoteMcpExecution }> {
    const body: unknown = "response" in prepared ? prepared.response : tryParseJson(prepared.body);
    const execution = body !== null && typeof body === "object" && "execution" in body ? body.execution : null;
    return execution !== null && typeof execution === "object" ? { body, execution } : { body };
}
