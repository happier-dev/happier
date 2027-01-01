import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '../plugins/actions/protocolComposableSchema.js';

// Its own module: saved results and Tasks both use it, and the Task module already imports the saved results.
const identity = defineProtocolString({ minLength: 1 });
export const SessionAcceptanceActorV1ProtocolSchema = defineProtocolObject({
  kind: defineProtocolLiteral('session'), sessionId: identity,
}, { policy: 'closed' });
export const WorkflowRunAcceptanceActorV1ProtocolSchema = defineProtocolObject({
  kind: defineProtocolLiteral('workflowRun'), runId: identity,
}, { policy: 'closed' });
export const NonPersonAcceptanceActorV1ProtocolSchema = defineProtocolUnion([
  SessionAcceptanceActorV1ProtocolSchema, WorkflowRunAcceptanceActorV1ProtocolSchema,
]);
export type NonPersonAcceptanceActorV1 = ReturnType<typeof NonPersonAcceptanceActorV1ProtocolSchema.parse>;
