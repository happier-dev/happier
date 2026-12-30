import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema } from "@happier-dev/protocol/broker/brokerJobV1";
import { WORKOS_BROKER_ACTIONS } from "@happier-dev/protocol/teams";
import type { z } from "zod/mini";

import type { PrivateBrokerStandingRead } from "@/app/deployments/privateBroker/privateBrokerStandingRead";
import { submitPrivateBrokerRequest } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import type { WorkosDirectoryReadContext } from "@/app/teams/directory/workosDirectoryReader";
import type { WorkosDirectoryBrokerBinding, WorkosDirectoryPageRequestSchema } from "./workosDirectoryAdapter";
import { WorkosDirectoryPageError, WorkosDirectoryPageProblemSchema } from "./workosDirectoryReadOutcome";

export function createWorkosDirectoryBrokerReadContext(
    binding: WorkosDirectoryBrokerBinding,
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
): WorkosDirectoryReadContext {
    const { organizationId, directoryId } = binding.link;
    const scopedRead = { v: 1 as const, ...binding.permission, actionId: WORKOS_BROKER_ACTIONS.readDirectory };
    const defaultSignal = signal ?? new AbortController().signal;

    async function read(page: z.output<typeof WorkosDirectoryPageRequestSchema>, requestSignal = defaultSignal) {
        const job: PrivateBrokerStandingRead = { scopedRead, input: { link: binding.link, page } };
        const response = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, BrokerJobSuccessV1Schema, requestSignal, env);
        if (!response.ok) {
            throw new WorkosDirectoryPageError({
                ok: false,
                code: response.errorCode === "workos_organization_link_required"
                    ? "directory_source_identity_mismatch"
                    : "directory_sync_unavailable",
            });
        }
        const problem = WorkosDirectoryPageProblemSchema.safeParse(response.result);
        if (problem.success) throw new WorkosDirectoryPageError(problem.data);
        return response.result;
    }

    return {
        organizationId,
        directoryId,
        listUsers: ({ after, group }, requestOptions) => read({
            kind: "users",
            ...(after == null ? {} : { after }),
            ...(group === undefined ? {} : { groupId: group }),
        }, requestOptions?.signal),
        listGroups: ({ after }) => read({
            kind: "groups",
            ...(after == null ? {} : { after }),
        }),
        listEvents: ({ after, rangeStart }) => read({
            kind: "events",
            ...(after === undefined ? {} : { after }),
            ...(rangeStart === undefined ? {} : { rangeStart }),
        }),
    };
}
