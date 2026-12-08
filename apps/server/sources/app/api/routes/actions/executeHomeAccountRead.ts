import type { FastifyRequest } from "fastify";
import { createActionExecutor, createWorkflowAccountRunActionOwner, type ActionExecuteResult, type ActionExecutorContext } from "@happier-dev/protocol/actions";
import { parseActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import { SessionListActionInputV1Schema } from "@happier-dev/protocol/actions/actionSpecs";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import { DeploymentEnvironmentListInputV1Schema } from "@happier-dev/protocol/deployments/deploymentActionsV1";
import { DiscussionListInputV1Schema, DiscussionListResultV1Schema } from "@happier-dev/protocol/discussions/actions";
import { DiscussionMessageContentV1StoredSchema, DiscussionTitleV1StoredSchema } from "@happier-dev/protocol/discussions/content";
import { createDiscussionMessageRefV1 } from "@happier-dev/protocol/discussions/messageRefs";
import { projectSessionSummaryV1 } from "@happier-dev/protocol/sessions/control/contract";
import { WorkflowActionInputSchemasV1 } from "@happier-dev/protocol/workflows/actionsV1";

import { listHomeActionArtifacts } from "@/app/artifacts/listHomeActionArtifacts";
import { listDeploymentEnvironmentsInTx } from "@/app/deployments/deploymentReadService";
import { listDiscussions } from "@/app/discussions/queries";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { SessionListCredentialScopeDeniedError, SessionListInvalidCursorError, SessionListUnavailableQueryError,
    listSessionsForAccount } from "@/app/session/listing/service";
import { createV2SessionListServerTiming } from "@/app/session/listing/timing";
import { isSessionMetadataPrivacyUpgradeRequiredError } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { listMachineControlWorkflowRuns, listWorkflowRuns } from "@/app/workflows/workflowRunService";
import { inReadSnapshot } from "@/storage/inTx";

async function listHomeSessions(request: FastifyRequest, rawInput: unknown): Promise<ActionExecuteResult> {
    const input = SessionListActionInputV1Schema.parse(rawInput);
    if (input.project || input.query || input.underSessionId || input.view === "awareness"
        || input.includeLastMessagePreview || input.resumableOnly || input.includeRows) {
        return { ok: false, errorCode: "action_unavailable", error: "This Session list selection requires a keyholding host." };
    }
    if (input.activeOnly && input.archivedOnly) {
        return { ok: false, errorCode: "invalid_parameters", error: "activeOnly and archivedOnly cannot be combined." };
    }
    try {
        const page = await listSessionsForAccount({
            userId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
            source: { kind: "legacy", storage: input.archivedOnly ? "archived" : "active",
                activeOnly: input.activeOnly, cursor: input.cursor ?? undefined, limit: input.limit },
            rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming(request),
        });
        if (!page || !("sessions" in page)) {
            return { ok: false, errorCode: "action_unavailable", error: "Session listing is unavailable." };
        }
        const { sessions, nextCursor, hasNext, metadataUpgradeRequiredCount } = page;
        return { ok: true, result: { sessions: sessions.flatMap(row => {
            const projection = row.displayProjectionV1;
            const shared = projection?.shared.t === "plain" ? projection.shared.v.display : undefined;
            const owner = projection?.owner?.t === "plain" ? projection.owner.v.display : undefined;
            if (owner?.hiddenSystemSession && !input.includeSystem) return [];
            const metadata = { bot: shared?.bot, botFace: shared?.botFace, summary: { text: shared?.summaryText } };
            return [projectSessionSummaryV1({ row, metadata, encryption: null })];
        }), nextCursor, hasNext, metadataUpgradeRequiredCount } };
    } catch (error) {
        const errorCode = error instanceof SessionListInvalidCursorError ? "invalid_parameters"
            : error instanceof SessionListCredentialScopeDeniedError ? error.code
            : error instanceof SessionListUnavailableQueryError ? "action_unavailable"
            : isSessionMetadataPrivacyUpgradeRequiredError(error) ? "metadata_privacy_upgrade_required" : null;
        if (errorCode) return { ok: false, errorCode, error: errorCode };
        throw error;
    }
}

type HomeAccountRead = (input: unknown, request: FastifyRequest, context: ActionExecutorContext) => Promise<ActionExecuteResult>;

async function listHomeWorkflowRuns(input: unknown, request: FastifyRequest, context: ActionExecutorContext): Promise<ActionExecuteResult> {
    const actionId = "workflow.run.list";
    const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => request.userId,
        resolveReadEncryption: async () => ({ witness: { mode: "plain" } }),
        // The list port cannot start work, open a Machine workspace, or prepare recipient keys.
        resolveEncryption: async () => { throw new Error("workflow_run_list_requires_read_encryption"); },
        definitions: { get: async () => null },
        normalizeAbsolutePath: () => null,
        randomBytes: () => { throw new Error("workflow_run_list_has_no_write_port"); },
        storage: { execute: async operation => {
            if (operation.operation !== "list") throw new Error("workflow_run_list_has_no_write_port");
            const { projection, ...selection } = operation.request;
            const listInput = { ...selection, accountId: request.userId, pageByteLimit: operation.pageByteLimit,
                subjectIndex: operation.subjectIndex, includeActiveWaits: operation.includeSubjectActiveWaits ?? selection.includeActiveWaits,
            };
            return projection === "machine_control"
                ? await listMachineControlWorkflowRuns(listInput)
                : await listWorkflowRuns({ ...listInput, projection });
        } },
    });
    try {
        return { ok: true, result: await owner.execute({ actionId,
            input: WorkflowActionInputSchemasV1[actionId].parse(input), context,
        }) };
    } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (failure) return failure;
        throw error;
    }
}

async function listHomeDiscussions(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const serverId = await readCurrentServerIdentityId();
    if (!serverId) return { ok: false, errorCode: "server_identity_unavailable", error: "server_identity_unavailable" };
    const page = await listDiscussions({ ...DiscussionListInputV1Schema.parse(input),
        actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
    });
    if (!page.ok) return { ok: false, errorCode: page.error, error: page.error };
    const discussions = page.value.discussions.map(({ titleContent, firstMessage, taskKey: _taskKey, latestMessage, ...row }) => {
        const title = DiscussionTitleV1StoredSchema.safeParse(titleContent.t === "plain" ? titleContent.v : null);
        const readMessage = (content: typeof titleContent | undefined) => {
            const parsed = DiscussionMessageContentV1StoredSchema.safeParse(content?.t === "plain" ? content.v : null);
            return parsed.success ? parsed.data : null;
        };
        const openedFirst = firstMessage && { ...firstMessage, content: readMessage(firstMessage.content),
            messageRef: createDiscussionMessageRefV1({ serverId, discussionId: row.id }, firstMessage) };
        return { ...row, title: title.success ? title.data.title : null,
            ...(firstMessage !== undefined ? { firstMessage: openedFirst } : {}),
            latestMessage: { ...latestMessage,
                ...(latestMessage.content !== undefined ? { content: readMessage(latestMessage.content) } : {}),
            },
        };
    });
    return { ok: true, result: DiscussionListResultV1Schema.parse({ v: 1, serverId, discussions,
        nextCursor: page.value.nextCursor, hasArchived: page.value.hasArchived,
        incomplete: discussions.some(row => row.title === null || row.firstMessage?.content === null || row.latestMessage.content === null),
    }) };
}

async function listHomeDeploymentEnvironments(input: unknown, request: FastifyRequest): Promise<ActionExecuteResult> {
    const selection = DeploymentEnvironmentListInputV1Schema.parse(input);
    const result = await inReadSnapshot(tx => listDeploymentEnvironmentsInTx(
        tx, request.userId, selection, readTeamOperationAuthenticationFromRequest(request),
    ));
    return result.ok ? { ok: true, result } : { ok: false, errorCode: result.error, error: result.error };
}

function listHomeArtifacts(input: unknown, request: FastifyRequest, context: ActionExecutorContext): Promise<ActionExecuteResult> {
    return createActionExecutor({
        artifactAction: async invocation => {
            if (invocation.actionId !== "artifact.list") throw new Error("artifact_list_has_no_write_port");
            const result = await listHomeActionArtifacts(request, invocation.input, invocation.signal);
            return result.ok ? result.result : result;
        },
    }).execute("artifact.list", input, context);
}

const accountReadPorts = new Map<ActionId, HomeAccountRead>([
    ["session.list", (input, request) => listHomeSessions(request, input)],
    ["discussion.list", listHomeDiscussions],
    ["artifact.list", listHomeArtifacts],
    ["workflow.run.list", listHomeWorkflowRuns],
    ["deployments.environments.list", listHomeDeploymentEnvironments],
    ["action.spec.search", (input, _request, context) => createActionExecutor({}).execute("action.spec.search", input, context)],
    ["action.spec.get", (input, _request, context) => createActionExecutor({}).execute("action.spec.get", input, context)],
]);

/** Select a Home execution port after placement has been resolved by the Action spec. */
export function resolveHomeAccountRead(actionId: ActionId): HomeAccountRead | undefined {
    return accountReadPorts.get(actionId);
}
