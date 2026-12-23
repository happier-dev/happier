import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SECRET_REQUEST_ACTION_ID_V1 } from '../actionIds.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { redactObservationInputPaths } from './observationRedaction.js';

export const SecretRequestPublicInputV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.string().check(z.trim(), z.minLength(1)),
  delivery: z.strictObject({
    kind: z.literal('session_commands'),
    variable: z.string().check(z.regex(/^[A-Za-z_][A-Za-z0-9_]*$/u)),
  }),
}));

export const SecretRequestInputV1Schema = lazyZodSchema(() => z.extend(SecretRequestPublicInputV1Schema, {
  value: z.string().check(z.minLength(1)),
}));

const SecretRequestOutputV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('delivered'),
  locator: z.string().check(z.minLength(1)),
  variable: SecretRequestPublicInputV1Schema.shape.delivery.shape.variable,
}));

export const SECRET_REQUEST_ACTION_SPECS_V1 = lazyActionSpecArray(() => [{
  id: SECRET_REQUEST_ACTION_ID_V1,
  title: 'Request a secret',
  description: 'Ask the person to provide a secret for commands in the current Session. Omit the value. Delivery returns a private file locator and the requested variable name.',
  safety: 'danger', approval: { flow: 'deferred', result: 'required' }, approvalPolicy: { agentDefault: 'authority' },
  approvalInputCustody: 'live_only', projectObservationInput: redactObservationInputPaths('value'),
  sideEffectClass: 'write', changesAccount: false, requiredAuthority: 'account_automation',
  executionPlacement: 'session', placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false },
  originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
  bindings: { mcpToolName: 'secrets_request' },
  surfaceBindings: {
    agent: { inputSchema: SecretRequestPublicInputV1Schema },
    mcp: { inputSchema: SecretRequestPublicInputV1Schema },
    plugin: { inputSchema: SecretRequestPublicInputV1Schema },
  },
  inputSchema: SecretRequestInputV1Schema, outputSchema: SecretRequestOutputV1Schema,
  inputHints: { description: 'Ask the person in the current Session to provide a secret without putting its value in the conversation.', fields: [
    { path: 'purpose', title: 'Purpose', widget: 'text', required: true },
    { path: 'delivery.variable', title: 'Variable', widget: 'text', required: true },
    { path: 'value', title: 'Secret value', widget: 'secret', required: true },
  ] },
  cli: { commands: [], acceptsServerId: true, inputSchema: SecretRequestPublicInputV1Schema, wholeInputSchema: SecretRequestPublicInputV1Schema },
}] as const satisfies readonly PreNormalizedActionSpec[]);
