import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ApiTokenUuidV4Schema } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId, QualifiedPluginActionIdSchema } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { z } from 'zod/mini';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_INVOKE_ACTION_ID_V1, AGENT_MODELS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { BrokerApiKeyHostedJobV1Schema, BrokerApiKeyPressDetailsV1Schema, BrokerJobV1Schema, BrokerPressV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { PluginDiagnosticDataV1Schema } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { AgentSessionRuntimeEventV1Schema, AgentSessionSelectionV1Schema } from '@happier-dev/protocol/runtime';

export const BROKER_SESSIONS_PATH = '/v1/broker/sessions';

const id = z.string().check(z.minLength(1));
const target = { startOperationId: id, sessionId: id };
const turn = { turnId: id, agentTurnId: id };
export const privateBrokerStartedTurnSchema = z.strictObject({ ...turn, providerSessionId: id });
const checkpointTool = z.strictObject({ callId: id, status: z.enum(['running', 'completed']) });
const checkpointTools: z.ZodMiniType<readonly z.output<typeof checkpointTool>[], readonly z.input<typeof checkpointTool>[]> = z.array(checkpointTool);
const startRetryRead = z.strictObject({ previousJob: BrokerJobV1Schema });

const sendProof = { operationId: z.uuid(), pressDigest: id };
const sessionSelection = z.optional(AgentSessionSelectionV1Schema);
export const privateBrokerSendAdmissionSchema = z.strictObject({ ...sendProof, sessionSelection });
export type PrivateBrokerSendAdmission = z.output<typeof privateBrokerSendAdmissionSchema>;
export const privateBrokerSendAdmittedSchema = z.strictObject({ ok: z.literal(true), result: privateBrokerSendAdmissionSchema });

const accountSessionRequestSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('models'), job: BrokerJobV1Schema }),
    z.strictObject({ kind: z.literal('start'), job: BrokerJobV1Schema, turnId: id, inputId: id }),
    z.strictObject({ kind: z.literal('admit-start-retry'), job: BrokerJobV1Schema, previousJob: z.optional(BrokerJobV1Schema) }),
    z.strictObject({ kind: z.literal('attach'), ...target }),
    z.strictObject({ kind: z.literal('admit-send'), ...target, job: BrokerJobV1Schema }),
    z.strictObject({ kind: z.literal('send'), ...target, admission: z.strictObject(sendProof), localId: id, sessionSelection,
        message: z.string(), turnId: id, homePictureUploadIds: z.optional(HomePictureUploadIdsV1Schema) }),
    z.strictObject({ kind: z.literal('stop'), ...target, turnId: id }),
    z.strictObject({ kind: z.literal('take-up'), ...target, turn: z.strictObject({
        ...turn, providerStopAccepted: z.optional(z.literal(true)),
        transcriptCheckpoint: z.optional(z.strictObject({
            assistant: z.optional(z.string()),
            closedAssistant: z.optional(z.string()),
            reasoning: z.optional(z.string()),
            tools: z.optional(checkpointTools),
        })),
    }) }),
    z.strictObject({ kind: z.literal('read'), ...target, after: z.nullable(z.string()), retainedTurn: z.optional(z.strictObject(turn)),
        startRetry: z.optional(startRetryRead) }),
]);

export const privateBrokerApiKeyHintInputSchema = z.strictObject({
    homeId: id, accountId: id, tokenId: ApiTokenUuidV4Schema, actionId: BrokerPressV1Schema.shape.actionId,
    input: StrictJsonValueSchema,
});
export const privateBrokerApiKeyHintAnswerSchema = z.discriminatedUnion('hosted', [
    z.strictObject({ ok: z.literal(true), hosted: z.literal(false) }),
    z.strictObject({ ok: z.literal(true), hosted: z.literal(true), details: z.nullable(BrokerApiKeyPressDetailsV1Schema) }),
]);

export function readPrivateBrokerApiKeyHostedAction(actionId: string, input: unknown) {
    if (actionId !== ACTION_INVOKE_ACTION_ID_V1) {
        const qualified = QualifiedPluginActionIdSchema.safeParse(actionId);
        return qualified.success ? { actionId: qualified.data, input } : undefined;
    }
    const invoke = ActionInvokeInputSchema.safeParse(input);
    if (!invoke.success) return undefined;
    const { action, input: operand, ...machineContext } = invoke.data;
    if (Object.values(machineContext).some(value => value !== undefined)) return undefined;
    return { actionId: formatQualifiedPluginActionId(action), input: operand === undefined ? {} : operand };
}

// Written out: the inferred type of the whole union is too long for a declaration file.
type PrivateBrokerSessionRequest = z.output<typeof accountSessionRequestSchema>
    | (z.output<typeof BrokerApiKeyHostedJobV1Schema> & { kind: 'models' })
    | { kind: 'models-api-key-hint'; apiKeyHint: z.output<typeof privateBrokerApiKeyHintInputSchema> };
export const privateBrokerSessionRequestSchema: z.ZodMiniType<PrivateBrokerSessionRequest> = z.union([
    accountSessionRequestSchema,
    z.extend(BrokerApiKeyHostedJobV1Schema, { kind: z.literal('models') }),
    z.strictObject({ kind: z.literal('models-api-key-hint'), apiKeyHint: privateBrokerApiKeyHintInputSchema }),
]);

export const privateBrokerStartRetryAdmissionSchema = z.strictObject({
    kind: z.literal('cloud-session-start-admitted'), job: BrokerJobV1Schema,
});

export const privateBrokerStartRetryReadSchema = z.strictObject({
    ok: z.literal(true),
    result: z.nullable(z.discriminatedUnion('state', [
        z.strictObject({ state: z.literal('admitted'), operationId: z.uuid(), job: BrokerJobV1Schema }),
        z.strictObject({ state: z.literal('started'), operationId: z.uuid(), turn: z.optional(privateBrokerStartedTurnSchema) }),
        z.strictObject({ state: z.literal('uncertain'), operationId: z.uuid() }),
        z.strictObject({ state: z.literal('refused'), operationId: z.uuid(), failure: ActionExecuteFailureSchema }),
    ])),
});

// Broker replies can carry a code alone. Supply severity for the Home runtime without changing the wire reply.
export const privateBrokerSessionDiagnosticSchema = z.looseObject({
    ...PluginDiagnosticDataV1Schema.shape,
    severity: z._default(PluginDiagnosticDataV1Schema.shape.severity, 'error'),
});

const event = AgentSessionRuntimeEventV1Schema;
export const privateBrokerCloudTranscriptSchema = z.strictObject({
    ok: z.literal(true),
    result: z.discriminatedUnion('status', [
        z.strictObject({
            status: z.literal('replay'), nextCursor: z.nullable(z.string()),
            events: z.array(event), terminalTurn: z.optional(event),
        }),
        z.strictObject({
            status: z.enum(['unavailable', 'unsupported']), diagnostic: privateBrokerSessionDiagnosticSchema,
            retryAfterMs: z.optional(z.nullable(z.number())),
        }),
    ]),
});

export const privateBrokerSessionEventSchema = z.strictObject({ event: AgentSessionRuntimeEventV1Schema });
/** Sent before the first event when the vendor's own runtime asks its host to read a running Turn, and how often. */
export const privateBrokerSessionReadingSchema = z.strictObject({ reading: z.strictObject({ intervalMs: z.number(), spacingMs: z.optional(z.number()) }) });
export const privateBrokerModelInventorySchema = z.strictObject({
    ok: z.literal(true), result: PUBLIC_ACTION_OUTPUT_SCHEMAS[AGENT_MODELS_LIST_ACTION_ID_V1],
});
export const privateBrokerSessionAcceptedSchema = z.strictObject({ ok: z.literal(true), result: z.literal('admitted') });
export const privateBrokerSessionSendAcceptedSchema = z.strictObject({
    ...privateBrokerSessionAcceptedSchema.shape,
    modeObservation: z.optional(z.strictObject({
        observedAt: z.optional(z.number()),
        modes: z.nullable(z.array(z.strictObject({ id, name: z.string(), description: z.optional(z.string()) }))),
        currentModeId: z.optional(z.nullable(id)),
    })),
});
export const privateBrokerSessionConfigurationRefusalSchema = z.strictObject({ diagnostic: privateBrokerSessionDiagnosticSchema });
