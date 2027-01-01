import { readMachineActionAnswerV1 } from '@happier-dev/protocol/actions/executor/readMachineActionAnswerV1';
import { readExternalActionResponseExecutionV1 } from "@happier-dev/protocol/actions/externalActionApi";
import { projectActionAnswerForRequester } from "@/app/session/access/embedVisitorFailureProjection";
import type { ExternalActionDaemonDispatchResult } from "@/app/api/socket/externalActionDispatcher";

type DispatchedResponse = Extract<ExternalActionDaemonDispatchResult, { kind: "response" }>;

/** Opens a Machine's answer: the Action's own execution, or the whole body when it carries none. */
export function readRemoteMcpExecution({ prepared }: DispatchedResponse, request: Parameters<typeof projectActionAnswerForRequester>[0] = {}) {
    if (prepared.response.v !== 1) return { body: prepared.response };
    const body = projectActionAnswerForRequester(request, prepared.response);
    const execution = readMachineActionAnswerV1(body.actionId, readExternalActionResponseExecutionV1(body), body.requestId);
    return { body, execution };
}
