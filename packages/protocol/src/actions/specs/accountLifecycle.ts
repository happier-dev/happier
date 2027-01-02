import { sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { projectAccountErasureHistory } from '../accountErasureHistory.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '../accountLifecycleActionIdsV1.js';
import { ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS as inputs, ACCOUNT_LIFECYCLE_ACTION_OUTPUT_SCHEMAS as outputs } from '../accountLifecycleActionFamily.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import type { AccountLifecycleActionId } from '../accountLifecycleActionFamily.js';

export type AccountLifecycleActionSpec = {
  [Id in AccountLifecycleActionId]: PreNormalizedActionSpec & {
    id: Id;
    inputSchema: (typeof inputs)[Id];
    outputSchema: (typeof outputs)[Id];
    requiredAuthority: 'account_automation';
  };
}[AccountLifecycleActionId];

const cli = { acceptsServerId: true, commands: [] } satisfies NonNullable<PreNormalizedActionSpec['cli']>;
const common = {
  placements: [], executionPlacement: 'client', requiredAuthority: 'account_automation',
  surfaces: { ui: true, agent: true, mcp: true, voice: false, cli: true, rpc: false },
  cli,
  inputHints: { fields: [
    { path: 'serverId', title: 'Invoking Home', widget: 'text', required: true },
    { path: 'accountId', title: 'Your Account', widget: 'text', required: true },
  ] },
} as const;
export const ACCOUNT_LIFECYCLE_ACTION_SPECS: readonly AccountLifecycleActionSpec[] = lazyActionSpecArray(() => [
  { ...common, id: 'account.signOut', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'policy' }, title: 'Sign out of this Home',
    accountAuthorityRetirementStatuses: ['signed_out'],
    description: 'Forget this Account’s sign-in on this device. Other Homes and the sign-in service remain signed in.',
    inputHints: { ...common.inputHints, description: 'Remove this Account’s sign-in from this device. Other Homes stay signed in.', },
    safety: 'safe', sideEffectClass: 'write', bindings: { mcpToolName: 'account_sign_out' },
    inputSchema: inputs['account.signOut'], outputSchema: outputs['account.signOut'] },
  { ...common, id: 'account.credentials.forgetAll', approval: {result: 'required'}, title: 'Sign out everywhere on this device',
    irreversible: true, approvalPresentation: { technicalInputPaths: ['scope'] },
    accountAuthorityRetirementStatuses: ['forgotten'],
    description: 'Forget every Home and sign-in-service credential stored on this device.',
    safety: 'danger', sideEffectClass: 'danger', bindings: { mcpToolName: 'account_credentials_forget_all' },
    inputHints: { description: 'Remove every Home and sign-in-service credential stored on this device.', fields: [...common.inputHints.fields,
      { path: 'scope', title: 'All credentials on this device', widget: 'text', required: true }] },
    inputSchema: inputs['account.credentials.forgetAll'], outputSchema: outputs['account.credentials.forgetAll'],
    sessionAllowedOutcome: sessionAllowedReceipt(outputs['account.credentials.forgetAll'], receipt =>
      receipt.status === 'forgotten' ? (receipt.unconfirmedServerIds?.length ? 'partly' : 'done') : undefined) },
  { ...common, id: 'account.delete', approval: {result: 'required'}, approvalPolicy: { uiConfirmation: 'policy' }, title: 'Delete your Account on this Home',
    confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true,
    accountAuthorityRetirementStatuses: ['deleted', 'deleted_cleanup_pending', 'disabled_pending_completion'],
    description: 'Permanently erase your Account on this Home, reviewing retained resources before removing its local credentials.',
    inputHints: { ...common.inputHints, description: 'Permanently erase your Account on this Home after reviewing retained resources.', },
    safety: 'danger', sideEffectClass: 'danger', bindings: { mcpToolName: 'account_delete' },
    inputSchema: inputs['account.delete'], outputSchema: outputs['account.delete'],
    sessionAllowedOutcome: sessionAllowedReceipt(outputs['account.delete'], projectAccountErasureHistory) },
  { ...common, id: ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1, approval: { result: 'required' },
    approvalPolicy: { uiConfirmation: 'policy' }, irreversible: true,
    accountAuthorityRetirementStatuses: ['rotated'], title: 'Replace recovery key',
    description: 'Replace your recovery key after you save the new backup. This signs out existing devices and revokes Account API tokens.',
    inputHints: { ...common.inputHints, description: 'Replace your recovery key after you save its new backup. Existing devices are signed out and Account API tokens are revoked.', },
    safety: 'danger', sideEffectClass: 'danger', bindings: { mcpToolName: 'account_recovery_key_rotate' },
    inputSchema: inputs[ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1], outputSchema: outputs[ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1] },
] as const satisfies readonly PreNormalizedActionSpec[]);
