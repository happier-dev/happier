import { projectSessionAllowedItems, sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { isPersonalSavedSecretReadActionIdV1, VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 } from '../../account/settings/personalSavedSecretActionIdsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { SavedSecretExternalSourceV1Schema } from '../../account/settings/savedSecretResourceContentSchemaV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1 as inputs, PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 as outputs,
  SavedSecretVaultTargetV1Schema, type PersonalSavedSecretActionIdV1 } from '../../account/settings/personalSavedSecretActionsV1.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
function secretSpec<TId extends PersonalSavedSecretActionIdV1>(id: TId, title: string, description?: string): PreNormalizedActionSpec & Readonly<{
  id: TId; inputSchema: typeof inputs[TId]; outputSchema: typeof outputs[TId];
}> {
  const read = isPersonalSavedSecretReadActionIdV1(id);
  const observe = (raw: unknown) => { const value = readRecord(raw); return {
    ...(typeof value.secretId === 'string' ? { secretId: value.secretId } : {}),
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(typeof value.kind === 'string' ? { kind: value.kind } : {}),
    ...(typeof value.storage === 'string' ? { storage: value.storage } : {}),
  }; };
  return { id, title, safety: read ? 'safe' : 'danger', approval: { result: read ? 'none' : 'required' },
    // Deleting loses the value; creating and editing your own secret are reversible.
    approvalPolicy: id === 'secrets.create' || id === 'secrets.update' ? { uiConfirmation: 'direct' } : {},
    ...(id === 'secrets.delete' ? { irreversible: true as const } : {}),
    sideEffectClass: read ? 'read' : 'write', changesAccount: !read, executionPlacement: 'account', placements: [], requiredAuthority: 'account_automation',
    surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
    ...(id === 'secrets.export' ? { sessionAllowedOutcome: sessionAllowedReceipt(outputs['secrets.export'], receipt =>
      projectSessionAllowedItems(receipt.results, item => item.status === 'exported' ? 'done' : undefined)) } : {}),
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_') }, inputSchema: inputs[id], outputSchema: outputs[id], inputHints: {
      ...(description === undefined ? {} : { description }), fields: [
      { path: 'secretId', title: 'Saved Secret', widget: 'text' }, { path: 'name', title: 'Name', widget: 'text' },
      { path: 'kind', title: 'Kind', widget: 'select', options: [
        { value: 'apiKey', label: 'API key' }, { value: 'token', label: 'Token' }, { value: 'password', label: 'Password' }, { value: 'other', label: 'Other' },
      ] },
      ...(id === 'secrets.create' || id === 'secrets.update' ? [{ path: 'value', title: 'Secret value', widget: 'secret' as const,
        ...(id === 'secrets.create' ? { required: true,
          visibleWhen: { op: 'not' as const, predicate: { op: 'truthy' as const, path: 'source' } },
        } : {}),
      }] : []),
      ...(id === 'secrets.update' ? [{ path: 'storage', title: 'Storage', widget: 'select' as const,
        description: 'Needed with a new value for a Home-managed key of an encrypted Account. Without it a rename keeps the form.',
        options: [{ value: 'home_managed', label: 'Home-managed: the Home can use it, schedules go on' },
          { value: 'encrypted', label: 'Encrypted: work on the Home that uses it stops' }],
      }] : []),
    ] },
    ...(id === 'secrets.create' || id === 'secrets.update' ? { approvalInputCustody: 'live_only' as const } : {}),
    ...(id === 'secrets.delete' ? { approvalPresentation: { summary: () => null, retainInputOnSettlement: true,
      inputSchema: inputs['secrets.delete'], projectInput: (input: unknown) => inputs['secrets.delete'].parse(input),
    } } : {}),
    projectObservationInput: observe, projectObservationOutput: observe,
    cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
  };
}
// Values are admitted only by the stdin/hidden-prompt adapter after argv parsing.
const secretCli = z.strictObject({ secretId: z.string().check(z.minLength(1)), rename: inputs['secrets.update'].shape.name, storage: inputs['secrets.update'].shape.storage,
  source: z.optional(SavedSecretExternalSourceV1Schema) });
function createPersonalSavedSecretActionSpecsV1() {
  return [
  { ...secretSpec('secrets.list', 'List Saved Secrets', 'See the Saved Secrets in your account.'),
    description: 'List the Saved Secrets in the caller Account, without their values. An entry in older with the status unreadable exists but cannot be opened on this computer. It may be fine on the person\'s own devices, so do not suggest deleting or replacing it.' },
  { ...secretSpec('secrets.usedBy', 'Read Saved Secret Used-by'),
    description: 'List value-free references to a managed Saved Secret in the caller Account. Null means census coverage is unavailable.',
    inputHints: { description: 'See where this Account references the selected Saved Secret, with its value hidden.', fields: [{ path: 'ref', title: 'Saved Secret reference', widget: 'text' }] },
    cli: { acceptsServerId: true, commands: [{ path: ['secrets', 'used-by'], visibility: 'canonical' as const }] } },
  { ...secretSpec(VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1, 'Test Saved Secret source connection'),
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }] as const,
    description: 'Check the configured account or vault from the selected Machine without fetching any secret value.',
    executionPlacement: 'machine' as const,
    requesterAccountContentDemandForInput: () => true,
    inputHints: { description: 'Check the selected Machine’s connection to the configured account or vault without reading secret values.', fields: [{ path: 'machineId', title: 'Reading Machine', widget: 'text' },
      { path: 'subject', title: 'Saved Secret or source', widget: 'json' }] },
    projectObservationOutput: raw => outputs[VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1].safeParse(raw).data ?? {},
  },
  { ...secretSpec('secrets.create', 'Create private Saved Secret', 'Save a new private secret or link it to a value in your vault.'), cli: { acceptsServerId: true,
    inputSchema: z.strictObject({ name: inputs['secrets.create'].shape.name, kind: inputs['secrets.create'].shape.kind,
      source: z.optional(SavedSecretExternalSourceV1Schema), storeIn: z.optional(SavedSecretVaultTargetV1Schema), passkeyFormat: z.optional(z.enum(['chromium-cdp'])) }),
    commands: [{ path: ['secrets', 'create'], positionals: ['name'], visibility: 'canonical' as const }] } },
  { ...secretSpec('secrets.update', 'Update private Saved Secret', 'Change a Saved Secret’s name, value or source.'), cli: { acceptsServerId: true, inputSchema: secretCli,
    commands: [{ path: ['secrets', 'update'], positionals: ['secretId'], visibility: 'canonical' as const }] } },
  { ...secretSpec('secrets.delete', 'Delete private Saved Secret', 'Delete a private Saved Secret from your account.'),
    projectObservationOutput: raw => outputs['secrets.delete'].safeParse(raw).data ?? {},
    cli: { acceptsServerId: true,
    inputSchema: z.extend(z.omit(secretCli, { rename: true, source: true, storage: true }), {
      confirmedUnreadableReferences: inputs['secrets.delete'].shape.confirmedUnreadableReferences,
    }),
    commands: [{ path: ['secrets', 'delete'], positionals: ['secretId'], visibility: 'canonical' as const }] } },
  secretSpec('secrets.link', 'Link vault fields as Saved Secrets', 'Use fields from a connected vault as Saved Secrets.'),
  secretSpec('secrets.export', 'Export Saved Secrets to vault', 'Copy Saved Secrets to a connected vault.'),
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const PERSONAL_SAVED_SECRET_ACTION_SPECS_V1: ReturnType<typeof createPersonalSavedSecretActionSpecsV1> = lazyActionSpecArray(createPersonalSavedSecretActionSpecsV1);
