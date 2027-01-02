import { projectSessionAllowedBatchOutcome, sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import {
  CreateOrUpdateSessionOrganizationTagRequestSchema, CreateOrUpdateSessionOrganizationTagResponseSchema,
  DeleteSessionOrganizationTagRequestSchema, DeleteSessionOrganizationTagResponseSchema, SessionOrganizationTagCreateActionInputSchema,
} from '../../sessions/organization/mutations.js';
import { SessionOrganizationSnapshotResponseSchema } from '../../sessions/organization/snapshot.js';
import { SESSION_ORGANIZATION_TAG_DELETE_ASSIGNMENTS_DEFAULT } from '../../sessions/organization/constants.js';
import { ResourceSpaceMembershipMutationV1Schema, ResourceSpaceMembershipMutationResultV1Schema } from '../../collections/spaces/resourceSpaceMembershipV1.js';
import { isSessionSectionActionIdV1, SessionSectionRefV1Schema, SessionSectionsCreateInputV1Schema, SessionSectionsUpdateInputV1Schema,
  SessionSectionsReorderInputV1Schema, SessionSectionsListResultV1Schema, SessionSectionResultV1Schema,
  SessionSectionsReorderResultV1Schema, SessionSectionsDeleteResultV1Schema, SessionSectionsArchiveResultV1Schema } from '../sessionFolders.js';
import { homeDomainActionRow } from './homeDomainRow.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';

const listInput = z.strictObject({});
const tagRenameInput = lazyZodSchema(() => z.extend(CreateOrUpdateSessionOrganizationTagRequestSchema, { tagId: z.string().check(z.trim(), z.minLength(1)) }));

// Resource creation and rename use the incumbent upsert contract and display
// envelopes. This is an Action projection, never an organization store.
function row<
  const TActionId extends PreNormalizedActionSpec['id'],
  const TInputSchema extends z.ZodMiniType,
  const TOutputSchema extends z.ZodMiniType,
>(spec: Parameters<typeof homeDomainActionRow<TActionId, TInputSchema, TOutputSchema>>[0] &
  Pick<PreNormalizedActionSpec, 'requesterAccountContentDemandForInput' | 'sessionAllowedOutcome'>) {
  const declared = homeDomainActionRow(spec);
  const voice = spec.id.startsWith('session.tags.') || isSessionSectionActionIdV1(spec.id);
  const toolName = spec.id.replaceAll('.', '_');
  // Keep this literal family's schema/authority projection exact. The shared
  // row's broad registry type also permits unrelated surface-schema overrides;
  // those are not authored by these resource rows.
  return { id: spec.id, approval: spec.approval, title: declared.title, description: declared.description,
    ...(spec.sessionAllowedOutcome === undefined ? {} : { sessionAllowedOutcome: spec.sessionAllowedOutcome }),
    ...(spec.irreversible === undefined ? {} : { irreversible: spec.irreversible }),
    ...(spec.approvalPolicy ? { approvalPolicy: spec.approvalPolicy } : {}),
    safety: spec.safety, sideEffectClass: spec.sideEffectClass,
    ...(spec.changesAccount === undefined ? {} : { changesAccount: spec.changesAccount }),
    cli: spec.id === 'session.tags.create' && declared.cli ? { ...declared.cli,
      commands: declared.cli.commands.map(command => ({ ...command, positionals: ['name'] })) } : declared.cli, placements: declared.placements, inputHints: declared.inputHints,
    serverTransport: declared.serverTransport, inputSchema: spec.inputSchema, outputSchema: spec.outputSchema,
    requiredAuthority: declared.requiredAuthority, executionPlacement: declared.executionPlacement,
    ...(spec.requesterAccountContentDemandForInput ? { requesterAccountContentDemandForInput: spec.requesterAccountContentDemandForInput } : {}),
    surfaces: { ui: true, voice, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: toolName, ...(voice ? { voiceClientToolName: toolName } : {}) } } as const;
}

function createSessionOrganizationResourceActionSpecs() {
  return [
  row({ id: 'collection.space.membership.set', approval: {result: 'none'}, title: 'Set collection space membership',
    description: 'Add, move, remove or reset an Artifact space association, or clear associations when removing a space.',
    inputHints: { description: 'Move material into or out of a collection space, or clear its space assignment.', fields: [], },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, path: '/v2/session-organization/resource-space-memberships',
    cliPath: ['collection', 'space', 'membership', 'set'], inputSchema: lazyZodSchema(() => ResourceSpaceMembershipMutationV1Schema),
    outputSchema: lazyZodSchema(() => ResourceSpaceMembershipMutationResultV1Schema) }),
  row({ id: 'session.folders.list', approval: {result: 'none'}, title: 'List Session folders', description: 'List every folder on the selected Home with its parent and Project scope.',
    inputHints: { description: 'List every folder on the selected Home with its parent and Project scope.', fields: [], },
    safety: 'safe', sideEffectClass: 'read', method: 'GET', path: '/v2/session-organization', cliPath: ['session', 'folders', 'list'],
    requesterAccountContentDemandForInput: () => 'own-account',
    inputSchema: listInput, outputSchema: lazyZodSchema(() => SessionSectionsListResultV1Schema) }),
  row({ id: 'session.folders.create', approval: {result: 'none'}, title: 'Create Session folder', description: 'Create a Section, a folder under a parent, or a root folder scoped to a Project.',
    inputHints: { description: 'Create a Section, a folder under a parent, or a root folder scoped to a Project.', fields: [], },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, path: '/v2/session-organization/folders', cliPath: ['session', 'folders', 'create'], requesterAccountContentDemandForInput: () => true,
    inputSchema: lazyZodSchema(() => SessionSectionsCreateInputV1Schema), outputSchema: lazyZodSchema(() => SessionSectionResultV1Schema) }),
  row({ id: 'session.folders.update', approval: {result: 'none'}, title: 'Update Session folder', description: 'Change a folder name or icon, or move the folder to a new parent.',
    inputHints: { description: 'Change a folder name or icon, or move the folder to a new parent.', fields: [], },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, path: '/v2/session-organization/folders', cliPath: ['session', 'folders', 'update'], requesterAccountContentDemandForInput: () => true,
    inputSchema: lazyZodSchema(() => SessionSectionsUpdateInputV1Schema), outputSchema: lazyZodSchema(() => SessionSectionResultV1Schema) }),
  row({ id: 'session.folders.reorder', approval: {result: 'none'}, title: 'Reorder Session folder', description: 'Move a folder before a sibling. Use null to append among siblings.',
    inputHints: { description: 'Move a folder before a sibling. Use null to append among siblings.', fields: [], },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, path: '/v2/session-organization/folders', cliPath: ['session', 'folders', 'reorder'], requesterAccountContentDemandForInput: () => true,
    inputSchema: lazyZodSchema(() => SessionSectionsReorderInputV1Schema), outputSchema: lazyZodSchema(() => SessionSectionsReorderResultV1Schema) }),
  // Remove and Archive all cannot be taken back (the Folder is gone; active Sessions stop), so Voice reads
  // them back before running. The Sessions list asks with its own counted confirmation (F5, Q2, Q3).
  row({ id: 'session.folders.delete', approval: {result: 'none'}, irreversible: true, approvalPolicy: { uiConfirmation: 'direct' },
    sessionAllowedOutcome: sessionAllowedReceipt(SessionSectionsDeleteResultV1Schema, receipt => receipt.removed ? 'done' : undefined),
    title: 'Remove Session folder', description: 'Remove the folder and move its direct child folders and assignments up one level.',
    inputHints: { description: 'Remove the folder and move its direct child folders and assignments up one level.', fields: [{ path: 'folderId', title: 'Folder ID', prompt: 'Use session.folders.list on the selected Home to find the folder.', widget: 'text', required: true }] },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, method: 'DELETE', path: '/v2/session-organization/folders/:folderId', cliPath: ['session', 'folders', 'delete'], inputSchema: lazyZodSchema(() => SessionSectionRefV1Schema), outputSchema: lazyZodSchema(() => SessionSectionsDeleteResultV1Schema) }),
  row({ id: 'session.folders.archive', approval: {result: 'none'}, irreversible: true, approvalPolicy: { uiConfirmation: 'direct' },
    sessionAllowedOutcome: sessionAllowedReceipt(SessionSectionsArchiveResultV1Schema, receipt =>
      projectSessionAllowedBatchOutcome(receipt.archivedSessionIds.length, receipt.failures.length, receipt.unknownSessionIds.length)),
    title: 'Archive Sessions in folder', description: 'Archive sessions in this folder and its descendants, including unloaded sessions.',
    inputHints: { description: 'Archive sessions in this folder and its descendants, including unloaded sessions.', fields: [], },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, method: 'GET', path: '/v2/session-organization', cliPath: ['session', 'folders', 'archive'], inputSchema: lazyZodSchema(() => SessionSectionRefV1Schema), outputSchema: lazyZodSchema(() => SessionSectionsArchiveResultV1Schema) }),
  row({ id: 'session.tags.list', approval: {result: 'required'}, title: 'List Session tags', description: 'Read the existing organization snapshot, including tag and folder identities and display envelopes.',
    inputHints: { description: 'See the existing Session tags, folders and their display details.', fields: [], },
    safety: 'safe', sideEffectClass: 'read', method: 'GET', path: '/v2/session-organization', cliPath: ['session', 'tags', 'list'], inputSchema: listInput, outputSchema: SessionOrganizationSnapshotResponseSchema }),
  row({ id: 'session.tags.create', approval: {result: 'required'}, title: 'Create Session tag', description: 'Create a tag for labelling sessions.',
    inputHints: { description: 'Create a tag for labelling sessions.', fields: [{ path: 'name', title: 'Tag name', widget: 'text' }] },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, path: '/v2/session-organization/tags', cliPath: ['session', 'tags', 'create'],
    requesterAccountContentDemandForInput: input => {
      const parsed = SessionOrganizationTagCreateActionInputSchema.parse(input);
      return parsed.name !== undefined || parsed.display?.t === 'plain';
    },
    inputSchema: SessionOrganizationTagCreateActionInputSchema, wireInputSchema: CreateOrUpdateSessionOrganizationTagRequestSchema,
    outputSchema: CreateOrUpdateSessionOrganizationTagResponseSchema }),
  row({ id: 'session.tags.rename', approval: {result: 'required'}, title: 'Rename Session tag', description: 'Change a session tag\'s name. Retain its current key and order fields in the request.',
    inputHints: { description: 'Change a session tag\'s name.', fields: [] },
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, path: '/v2/session-organization/tags', cliPath: ['session', 'tags', 'rename'],
    requesterAccountContentDemandForInput: input => tagRenameInput.parse(input).display?.t === 'plain',
    inputSchema: tagRenameInput, outputSchema: CreateOrUpdateSessionOrganizationTagResponseSchema }),
  row({ id: 'session.tags.delete', approval: {result: 'required'}, title: 'Delete Session tag', description: 'Delete an organization tag using the existing assignment disposition contract.',
    irreversible: true,
    preservePathFieldsInBody: true,
    inputHints: { description: 'Delete a Session tag and review what happens to its assignments.', fields: [
      { path: 'tagId', title: 'Tag ID', prompt: 'Use session.tags.list on the selected Home to find the tag ID.', widget: 'text', required: true },
      { path: 'assignmentBehavior', title: 'Assignment behavior', widget: 'select', options: [
        { value: SESSION_ORGANIZATION_TAG_DELETE_ASSIGNMENTS_DEFAULT, label: 'Remove tag assignments' },
      ] },
    ] },
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, method: 'DELETE', path: '/v2/session-organization/tags/:tagId', cliPath: ['session', 'tags', 'delete'], inputSchema: DeleteSessionOrganizationTagRequestSchema, outputSchema: DeleteSessionOrganizationTagResponseSchema }),
] as const;
}

export const SESSION_ORGANIZATION_RESOURCE_ACTION_SPECS: ReturnType<typeof createSessionOrganizationResourceActionSpecs> = lazyActionSpecArray(createSessionOrganizationResourceActionSpecs);
