import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { EntityDragScopeV1Schema } from '../plugins/ui/entityDragDrop.js';
import { ComposerRefV1Schema, ComposerTransactionV1Schema, ComposerTransactionResultV1Schema } from '../plugins/ui/composer.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import type { PreNormalizedActionSpec } from './actionSpecs.js';

const composerAddress = { scope: EntityDragScopeV1Schema, ref: asProtocolZod(ComposerRefV1Schema) };
export const ComposerTransactionApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...composerAddress, transaction: ComposerTransactionV1Schema,
  attachmentContributor: zMini.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
}));
export const ComposerAttachmentsPickInputV1Schema = lazyZodSchema(() => z.strictObject(composerAddress));
export const ComposerAttachmentsPickResultV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['opened', 'notEditable', 'unavailable']),
}));
export const RepositoryUploadPickInputV1Schema = lazyZodSchema(() => z.strictObject({
  scope: EntityDragScopeV1Schema,
  workspace: z.strictObject({ serverId: z.string().check(z.trim(), z.minLength(1)), machineId: z.string().check(z.trim(), z.minLength(1)), rootPath: z.string().check(z.trim(), z.minLength(1)) }),
  destinationDir: z.string(),
  kind: z.enum(['files', 'folder']),
}).check(z.refine(input => input.scope.serverId === input.workspace.serverId, { path: ['workspace', 'serverId'] })));
export const RepositoryUploadPickResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['requested', 'unavailable', 'cancelled']) }),
  z.strictObject({ status: z.literal('refused'), reason: z.string().check(z.minLength(1)) }),
]));
export type ComposerTransactionApplyInputV1 = z.infer<typeof ComposerTransactionApplyInputV1Schema>;
export type ComposerAttachmentsPickInputV1 = z.infer<typeof ComposerAttachmentsPickInputV1Schema>;
export type RepositoryUploadPickInputV1 = z.infer<typeof RepositoryUploadPickInputV1Schema>;
export type RepositoryUploadPickResultV1 = z.infer<typeof RepositoryUploadPickResultV1Schema>;

const client = { executionPlacement: 'client', placements: [],
  surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false } } as const;
const addressHints = [
  { path: 'scope', title: 'Account scope', widget: 'json', required: true },
  { path: 'ref', title: 'Mounted composer', widget: 'json', required: true },
] as const;
function createComposerIngressActionSpecs() {
  return [{
  ...client, id: 'composer.transaction.apply', approval: {result: 'required'}, title: 'Apply composer transaction',
  clientPresenter: 'session',
  cli: { commands: [{ path: ['composer', 'transaction', 'apply'], visibility: 'canonical' }] },
  description: 'Apply a revision-bound transaction to the exact mounted editable composer. Mention in composer uses the text insertion and reference.insert operations from the shared composer reference insertion owner, at the current caret or the end without a selection. reviewComment.add adds anchored review context to the Session workspace draft; attachment selection is validated against its current composition. Never submits input or grants staged-media custody.',
  safety: 'safe', sideEffectClass: 'external', bindings: { mcpToolName: 'composer_transaction_apply' },
  inputSchema: ComposerTransactionApplyInputV1Schema, outputSchema: ComposerTransactionResultV1Schema,
  inputHints: { description: 'Apply the reviewed set of edits to the current composer.', title: 'Apply composer transaction', fields: [...addressHints,
    { path: 'transaction', title: 'Revision-bound transaction', widget: 'json', required: true,
      prompt: 'For Mention in composer, use the text and reference.insert operations from planComposerReferenceInsertion with at.kind=caret. For attachment.add, mentionAt is the captured caret or drop range {start,end}; the host inserts its chip after minting the attachment identity.' },
    { path: 'attachmentContributor', title: 'Current attachment selection', widget: 'json', required: false }] },
  examples: { mcp: { argsExample: '{"scope":{"serverId":"home-a","accountId":"account-a"},"ref":{"kind":"newSession","instanceId":"composer-a"},"transaction":{"expectedRevision":1,"operations":[{"kind":"text.insert","position":{"offset":0},"text":"Context"}]}}' } },
}, {
  ...client, id: 'composer.attachments.pick', approval: {result: 'required'}, title: 'Pick composer attachments',
  clientPresenter: 'session',
  cli: { commands: [{ path: ['composer', 'attachments', 'pick'], visibility: 'canonical' }] },
  description: 'Open the exact mounted composer file picker. Selected files use its existing staging custody and never auto-send. OS file handles and bytes cannot be authored in Action input.',
  safety: 'safe', sideEffectClass: 'external', bindings: { mcpToolName: 'composer_attachments_pick' },
  inputSchema: ComposerAttachmentsPickInputV1Schema, outputSchema: ComposerAttachmentsPickResultV1Schema,
  inputHints: { description: 'Open the attachment picker for the current composer.', title: 'Pick composer attachments', fields: [...addressHints] },
  examples: { mcp: { argsExample: '{"scope":{"serverId":"home-a","accountId":"account-a"},"ref":{"kind":"newSession","instanceId":"composer-a"}}' } },
}, {
  ...client, id: 'repository.upload.pick', approval: {result: 'required'}, title: 'Pick repository upload',
  cli: { commands: [{ path: ['repository', 'upload', 'pick'], visibility: 'canonical' }] },
  description: 'Request the mounted repository file or folder picker for the exact workspace and destination. Existing transfer progress, conflicts and partial failure remain authoritative; requested does not acknowledge upload completion.',
  safety: 'danger', sideEffectClass: 'danger', bindings: { mcpToolName: 'repository_upload_pick' },
  inputSchema: RepositoryUploadPickInputV1Schema, outputSchema: RepositoryUploadPickResultV1Schema,
  inputHints: { description: 'Choose a local file to upload for the current repository.', title: 'Pick repository upload', fields: [
    addressHints[0],
    { path: 'workspace', title: 'Workspace', prompt: 'Which workspace?', widget: 'json', required: true },
    { path: 'destinationDir', title: 'Destination directory', widget: 'text', required: true },
    { path: 'kind', title: 'Files or folder', widget: 'text', required: true },
  ] },
  examples: { mcp: { argsExample: '{"scope":{"serverId":"home-a","accountId":"account-a"},"workspace":{"serverId":"home-a","machineId":"machine-a","rootPath":"/repo"},"destinationDir":"src","kind":"files"}' } },
}] as const satisfies readonly PreNormalizedActionSpec[];
}

export const COMPOSER_INGRESS_ACTION_SPECS: ReturnType<typeof createComposerIngressActionSpecs> = lazyActionSpecArray(createComposerIngressActionSpecs);
