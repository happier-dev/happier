import { readExternalActionResponseExecutionV1 } from "@happier-dev/protocol/actions/externalActionApi";
import type { ExternalActionDaemonDispatchResult } from "@/app/api/socket/externalActionDispatcher";

type DispatchedResponse = Extract<ExternalActionDaemonDispatchResult, { kind: "response" }>;

/** Opens a Machine's answer: the Action's own execution, or the whole body when it carries none. */
export function readRemoteMcpExecution({ prepared }: DispatchedResponse) {
    const body = prepared.response;
    return body.v === 1 ? { body, execution: readExternalActionResponseExecutionV1(body) } : { body };
}
