import { sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { PUBLIC_SHARE_CREATE_EXPIRY_DESCRIPTION_V1 } from '../../sharing/storedContentPublicShareV1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import type { ActionExecutionPlacement, ActionSurfaces } from '../metadata.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { ARTIFACT_ACCESS_ACTION_IDS_V1, ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1, ArtifactAccessActionInputSchemasV1, ArtifactAccessActionOutputSchemasV1 } from '../../artifacts/artifactAccessV1.js';
import { ARTIFACT_ACTION_IDS_V1, ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1, STORAGE_INVENTORY_READ_ACTION_ID_V1 } from '../../artifacts/artifactActionIdsV1.js';
import { ARTIFACT_REVISION_ACCEPT_TRANSPORT_V1, ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, type ArtifactActionIdV1 } from '../../artifacts/artifactActionsV1.js';
import { ARTIFACT_HTML_BUNDLE_MIME_V1 } from '../../artifacts/artifactHtmlV1.js';
import { ARTIFACT_LIST_SORTS_V1, type ArtifactListSortV1 } from '../../artifacts/artifactListPageV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { PublicShareCommentModeV1Schema } from '../../sharing/storedContentPublicShareV1.js';


/** Saving a document to a Team's Project from the document's own page lets that Team read it; the page says so beside the button. Any other share asks. */
function letsProjectTeamRead(input: unknown): boolean {
  const grant = ArtifactAccessActionInputSchemasV1[ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1].safeParse(input);
  return grant.success && grant.data.projectSourceId !== undefined && grant.data.accessLevel === 'view' && grant.data.principal.kind === 'team';
}

export const ARTIFACT_ACCESS_ACTION_SPECS: readonly (PreNormalizedActionSpec & Readonly<{
  requiredAuthority: 'account_automation';
}>)[] = lazyActionSpecArray(() => ARTIFACT_ACCESS_ACTION_IDS_V1.map((id) => ({
  id, approval: { result: 'required' }, title: id === 'artifact.access.grants.list' ? 'List document sharing' : id === 'artifact.access.grants.set' ? 'Share document' : 'Remove document sharing',
  description: 'Manage sharing through the document kind owner and authenticated Artifact grants.',
  safety: id === 'artifact.access.grants.list' ? 'safe' : 'danger',
  sideEffectClass: id === 'artifact.access.grants.list' ? 'read' : 'write', changesAccount: id !== 'artifact.access.grants.list',
  // Anything a person can do here an agent can do too (owner rule; INT review F-18): the same
  // authority and approval policy as Session access grants, so widening access still asks. The
  // present user pressing Add or Remove in the share sheet is the confirmation, as for Session grants.
  ...(id === 'artifact.access.grants.list' ? {} : {
    approvalPolicy: { uiConfirmation: 'direct' as const,
      ...(id === ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1 ? { mountedHostedUiDirect: letsProjectTeamRead } : {}) },
    serverTransport: { method: id === ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1 ? 'PUT' as const : 'DELETE' as const,
      path: '/v1/artifacts/:artifactId/access/grants', preservePathFieldsInBody: true as const },
  }),
  requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
  bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_'), voiceClientToolName: id.replaceAll('.', '_') },
  surfaces: { ui: true, cli: true, rpc: true, agent: true, mcp: true, voice: true },
  inputSchema: ArtifactAccessActionInputSchemasV1[id], outputSchema: ArtifactAccessActionOutputSchemasV1[id],
  inputHints: {
    title: 'Document sharing',
    description: {
      'artifact.access.grants.list': 'See who has access to a document and what they can do.',
      'artifact.access.grants.set': 'Share a document with a chosen person or group and select what they can do.',
      'artifact.access.grants.remove': 'Remove the selected document sharing grant.',
    }[id],
    fields: [],
  },
  cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
})));

/** Only the person on a person surface receives a capability in their result. */
export function resolvePublicLinkCreationPlacement(
  _input: unknown,
  caller: Readonly<{ kind: string }> | undefined,
  surface: keyof ActionSurfaces,
): ActionExecutionPlacement {
  return (surface === 'cli' || surface === 'ui') && (!caller || caller.kind === 'host')
    ? 'account' : 'client';
}

export type PublicLinkCreationObservation = Readonly<{
  status: 'public_link_created';
  nextStep: 'artifact_share_sheet';
  message: string;
}>;

export function projectPublicLinkCreationObservation(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const result = value as Record<string, unknown>;
  if (result.updated !== true && typeof result.url !== 'string' && !(result.publicShare && typeof result.publicShare === 'object')
    && !(result.keyDerivation === 'fragment_v1' && typeof result.id === 'string')) return result;
  // Issued capability material stays with the person, never as an agent-openable template.
  const { url: _url, ...rest } = result;
  if (result.updated === true) return rest;
  return { ...rest, status: 'public_link_created', nextStep: 'artifact_share_sheet',
    message: 'Public link created. Copy or Open it from the Artifact Share sheet.',
  } satisfies PublicLinkCreationObservation;
}

// What a person reads in Settings, approvals and the form. Agents read `description`.
export const ARTIFACT_ACTION_COPY = {
  'artifact.create': ['Create document', 'Save a new document to your account.', { titleKey: 'workflows.actionTitles.artifactCreate' }],
  'artifact.get': ['Read document', 'Open one document and read what is in it.', { titleKey: 'workflows.actionTitles.artifactGet' }],
  'artifact.export': ['Export document file', 'Save this document into the Session’s folder or on your device. Existing files stay unless you allow replacing them.'],
  'artifact.list': ['List documents', 'See the documents saved in your account.', { titleKey: 'workflows.actionTitles.artifactList' }],
  'artifact.update': ['Update document', 'Save a new version of a document. Earlier versions are kept.', { titleKey: 'workflows.actionTitles.artifactUpdate' }],
  'artifact.delete': ['Delete document', 'Remove a document from your account. People it was shared with lose it too.', { titleKey: 'workflows.actionTitles.artifactDelete' }],
  'artifact.publish_from_file': ['Save a file as a document', 'Turn a file on a machine into a document in your account.'],
  'artifact.revisions.list': ['List document versions', 'See the earlier versions of a document.', { titleKey: 'workflows.actionTitles.artifactRevisions' }],
  'artifact.revisions.restore': ['Restore document version', 'Make an earlier version of a document the current one.', { titleKey: 'workflows.actionTitles.artifactRestore' }],
  [ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1]: ['Accept document version', 'Accept this saved version of a document.'],
  'artifact.revisions.trim': ['Clear old document versions', 'Delete old versions of a document, keeping the current version, the files it uses, and any versions pinned by a Project.'],
  [STORAGE_INVENTORY_READ_ACTION_ID_V1]: ['Read storage inventory', 'See scoped storage totals and one page of the largest stored items.', { titleKey: 'workflows.actionTitles.artifactUsage' }],
  'artifact.public_link.create': ['Create document link', 'Create an anonymous or signed-in link to a document.', { titleKey: 'workflows.actionTitles.artifactShare' }],
  'artifact.public_link.update': ['Update document link', 'Change who may comment, the expiry or the number of openings of an existing public link, or renew its copy.'],
  'artifact.public_link.comments.list': ['Read link comments', 'See guest comments on a public document link, with their owner-only email.'],
  'artifact.public_link.comments.set_hidden': ['Change comment visibility', 'Hide or show a comment on a public document link.'],
  'artifact.public_link.comments.delete': ['Delete link comment', 'Remove a comment from a public document link.'],
  'artifact.public_link.comments.reply': ['Reply to link comment', 'Reply as the owner of the document.'],
  'artifact.public_link.list': ['List document links', 'See a document’s links for the selected audience.', { titleKey: 'workflows.actionTitles.artifactLinks' }],
  'artifact.public_link.revoke': ['Turn off document link', 'The link stops working. People who already joined with it keep their access.', { titleKey: 'workflows.actionTitles.artifactRevoke' }],
  'artifact.public_link.audit': ['Read document public link activity', 'See when a document\'s public link was opened.', { titleKey: 'workflows.actionTitles.artifactAudit' }],
  'artifact.public_link.join': ['Open signed-in document link', 'Join a signed-in document link with Can copy access.'],
} as const satisfies Record<ArtifactActionIdV1, readonly [title: string, summary: string, localization?: Readonly<{ titleKey: string }>]>;

/** Where and in which format an Agent finds the file; a person reads the shorter sentence above. */
const ARTIFACT_EXPORT_AGENT_DESCRIPTION = 'Save the latest or a selected retained version into the invoking session’s workspace or on the answering client. Client text downloads use Markdown, HTML, or the document’s source code extension. Portable Role and Profile documents save on the answering client. Existing workspace files are preserved unless overwrite is approved.';

/** An Agent names its checks when it saves; a person has no field for them. */
const MAKER_CHECKS_AGENT_NOTE = 'Say in checks what you really tested on this version, each with its outcome.';

const ARTIFACT_SORT_LABELS = {
  updated_desc: 'Recently updated', created_desc: 'Recently created', title_asc: 'Title', size_desc: 'Largest first',
} satisfies Record<ArtifactListSortV1, string>;

/** Which document a link belongs to, and who can use it. */
const PUBLIC_LINK_SUBJECT_FIELDS = [
  { path: 'artifactId', title: 'approvals.publicLinkFields.document', widget: 'text', required: true },
  { path: 'audience', title: 'approvals.publicLinkFields.audience', widget: 'select', options: [
    { value: 'anonymous', label: 'Anyone with the link', labelKey: 'approvals.publicLinkFields.anonymous' },
    { value: 'signed_in', label: 'Signed-in viewers', labelKey: 'approvals.publicLinkFields.signedIn' },
  ] },
] satisfies NonNullable<PreNormalizedActionSpec['inputHints']>['fields'];

export function isAnsweringClientArtifactExport(input: unknown): boolean {
  return Object.hasOwn(readRecord(input), 'portable') || readRecord(input).destination === 'client';
}

// These fields can only describe a new Account document from the admitted Session's workspace.
// `filing` is ignored by this save. If it ever files the document, a shared Project has to ask.
const PRIVATE_WORKSPACE_PUBLICATION_FIELDS: ReadonlySet<string> =
  new Set(['path', 'title', 'mime', 'kind', 'checks', 'filing', 'expectedSha256']);

// A prepared page file can carry its own network permission, which this input doesn't show.
function isPreparedHtmlBundleMime(mime: unknown): boolean {
  return typeof mime === 'string' && mime.split(';', 1)[0].trim().toLowerCase() === ARTIFACT_HTML_BUNDLE_MIME_V1;
}

function privateWorkspacePublicationSafety(input: unknown): 'safe' | 'danger' {
  const fields = readRecord(input);
  return typeof fields.path === 'string' && fields.path.length > 0
    && Object.keys(fields).every(field => PRIVATE_WORKSPACE_PUBLICATION_FIELDS.has(field))
    && !isPreparedHtmlBundleMime(fields.mime) ? 'safe' : 'danger';
}

export const ARTIFACT_ACTION_SPECS: readonly (PreNormalizedActionSpec & Readonly<{
  requiredAuthority: 'account_automation';
}>)[] = lazyActionSpecArray(() => ARTIFACT_ACTION_IDS_V1.map((id): PreNormalizedActionSpec & Readonly<{ requiredAuthority: 'account_automation' }> => {
  const read = id === 'artifact.get' || id === 'artifact.list' || id === 'artifact.revisions.list' || id === STORAGE_INVENTORY_READ_ACTION_ID_V1 || id === 'artifact.public_link.audit'
    || id === 'artifact.public_link.comments.list';
  const voice = id !== 'artifact.export';
  return {
    id, approval: { result: 'required' },
    ...(id === 'artifact.get' || id === 'artifact.delete' || id === 'artifact.update'
      ? { contextualDefaults: { artifactId: 'current_artifact' as const,
        ...(id === 'artifact.delete' || id === 'artifact.update' ? { expectedRevision: 'current_artifact_revision' as const } : {}) } } : {}),
    ...(id === 'artifact.delete' || id === 'artifact.revisions.trim'
      ? { irreversible: true as const, confirmVerb: { key: 'common.delete', fallback: 'Delete' } } : {}),
    // The confirm's button repeats the Turn off control that opened it, matching the title.
    ...(id === 'artifact.public_link.comments.delete' ? { irreversible: true as const } : {}),
    ...(id === 'artifact.public_link.revoke' ? { irreversible: true as const,
      confirmVerb: { key: 'session.collaboration.pane.turnOff', fallback: 'Turn off' } } : {}),
    ...(id === 'artifact.public_link.create' ? { approvalNarrowing: {
      narrow(original: unknown, chosen: unknown) {
        const source = ArtifactActionInputSchemasV1['artifact.public_link.create'].safeParse(original);
        const selection = ArtifactActionInputSchemasV1['artifact.public_link.create'].safeParse(chosen);
        if (!source.success || !selection.success || selection.data.networkOff !== true) return null;
        const { networkOff: _originalOff, ...originalShare } = source.data;
        const { networkOff: _chosenOff, ...chosenShare } = selection.data;
        return sameStrictJsonValue(originalShare, chosenShare) ? selection.data : null;
      },
    } } : {}),
    ...(id === 'artifact.export' ? { approvalPolicy: {
      uiConfirmation: 'direct' as const,
      uiConfirmationForInput: (input: unknown) => !isAnsweringClientArtifactExport(input),
    }, executionPlacements: ['client', 'machine'] as const,
      executionPlacementForInput: (input: unknown) => isAnsweringClientArtifactExport(input) ? 'client' as const : 'machine' as const } : {}),
    // Guest comments carry owner-only email: the same agent egress default as link activity.
    ...(id === 'artifact.public_link.audit' ? { approvalPolicy: { agentDefault: 'egress' as const } } : {}),
    ...(id === 'artifact.public_link.comments.list' ? { approvalPolicy: { agentDefault: 'egress' as const, uiConfirmation: 'direct' as const } } : {}),
    // The share sheet and mounted review both read the document's links on the person's behalf.
    ...(id === 'artifact.public_link.list'
      ? { approvalPolicy: { uiConfirmation: 'direct' as const, mountedHostedUiDirect: true as const } } : {}),
    ...(id === 'artifact.public_link.join' ? {
      sessionAllowedOutcome: false,
      approvalPolicy: { uiConfirmation: 'direct' as const },
      requesterAccountContentDemandForInput: (input: unknown) => readRecord(input).openingSecret !== undefined,
    } : {}),
    // A mounted Resource can borrow this read through its authenticated plugin caller.
    ...(id === 'artifact.get' ? {
      pluginCallerPolicy: { kind: 'caller' as const },
      requesterAccountContentDemandForInput: () => true,
    } : {}),
    ...(id === ARTIFACT_CREATE_ACTION_ID_V1 || id === ARTIFACT_UPDATE_ACTION_ID_V1
      ? { approvalPolicy: { uiConfirmation: 'direct' as const, mountedHostedUiDirect: true as const } } : {}),
    ...(id === ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 ? {
      approvalPolicy: { uiConfirmation: 'direct' as const },
      serverTransport: ARTIFACT_REVISION_ACCEPT_TRANSPORT_V1,
    } : {}),
    ...(id === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1
      ? { originalExecution: { machineAdmission: 'requester_own_work' as const } } : {}),
    ...(id === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1
      ? { safetyForInput: privateWorkspacePublicationSafety } : {}),
    // Publishing from a file creates a private Account document.
    // Public-link creation carries its own in-page network choice (owner ruling
    // 2026-10-16); revocation keeps its destructive confirmation.
    ...(id === 'artifact.publish_from_file' || id === 'artifact.public_link.create'
      ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    // A person's Send or Hide on a link comment is the confirmation; Delete keeps its irreversible confirm.
    ...(id === 'artifact.public_link.update' ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    ...(id === 'artifact.public_link.comments.reply' || id === 'artifact.public_link.comments.set_hidden'
      ? { approvalPolicy: { uiConfirmation: 'direct' as const, mountedHostedUiDirect: true as const } } : {}),
    title: ARTIFACT_ACTION_COPY[id][0], ...ARTIFACT_ACTION_COPY[id][2],
    description: id === 'artifact.public_link.create' ? `${ARTIFACT_ACTION_COPY[id][1]} ${PUBLIC_SHARE_CREATE_EXPIRY_DESCRIPTION_V1}`
      : id === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1
        ? `${ARTIFACT_ACTION_COPY[id][1]} By default, a Session’s Agent can save a file from its own workspace as a private document without asking. ${MAKER_CHECKS_AGENT_NOTE}`
      : id === 'artifact.export' ? ARTIFACT_EXPORT_AGENT_DESCRIPTION
      : id === 'artifact.create' || id === 'artifact.update'
        ? `${ARTIFACT_ACTION_COPY[id][1]} ${MAKER_CHECKS_AGENT_NOTE}` : ARTIFACT_ACTION_COPY[id][1],
    safety: read ? 'safe' : 'danger', sideEffectClass: read || id === 'artifact.public_link.list' ? 'read' : 'write',
    // Every document lies in the executing Account. A copy saved to the Session's files or to the App changes none; it is refused where `artifact.get` is.
    changesAccount: !read && id !== 'artifact.public_link.list' && id !== 'artifact.export',
    // Agent issuance uses the answering App; a person at the CLI uses Account placement.
    requiredAuthority: 'account_automation', executionPlacement:
      id === 'artifact.publish_from_file' || id === 'artifact.export' ? 'machine' : 'account',
    ...(id === 'artifact.public_link.create' ? { executionPlacements: ['account', 'client'] as const,
      executionPlacementForInput: resolvePublicLinkCreationPlacement } : {}),
    placements: [], bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_'),
      ...(voice ? { voiceClientToolName: id.replaceAll('.', '_') } : {}) },
    surfaces: { ui: true, cli: true, rpc: true, agent: true, mcp: true,
      voice },
    inputSchema: ArtifactActionInputSchemasV1[id], outputSchema: ArtifactActionOutputSchemasV1[id],
    ...(id === 'artifact.public_link.create' ? {
      sessionAllowedOutcome: sessionAllowedReceipt(ArtifactActionOutputSchemasV1[id], (receipt, input) =>
        readRecord(input).preserveExisting !== true || receipt.url !== undefined ? 'done' : undefined),
    } : id === 'artifact.public_link.update' || id === 'artifact.public_link.revoke' ? {
      sessionAllowedOutcome: sessionAllowedReceipt(ArtifactActionOutputSchemasV1[id], () => 'done'),
    } : {}),
    ...(['artifact.public_link.create', 'artifact.create', 'artifact.update', 'artifact.publish_from_file', 'artifact.get', 'artifact.revisions.restore'].includes(id)
      ? { projectObservationOutput: projectPublicLinkCreationObservation } : {}),
    approvalPresentation: { summary: input => id === 'artifact.list' && readRecord(input).returned !== undefined
      ? 'See the documents and files returned for the chosen leads.'
      : ARTIFACT_ACTION_COPY[id][1],
      // The confirm already names the document; the link's raw share id stays exact under Technical details.
      ...(id === 'artifact.public_link.revoke' ? { technicalInputPaths: ['shareId'], inputHints: { fields: [...PUBLIC_LINK_SUBJECT_FIELDS,
        { path: 'shareId', title: 'Link', widget: 'text' }] } } : {}),
      ...(id === 'artifact.public_link.create' ? { inputHints: { fields: [
      ...PUBLIC_LINK_SUBJECT_FIELDS,
      { path: 'expiresAt', title: 'session.sharing.expiresOn', widget: 'number' },
      { path: 'maxUses', title: 'session.sharing.maxUsesLabel', widget: 'number' },
      { path: 'isConsentRequired', title: 'approvals.publicLinkFields.consent', widget: 'boolean' },
      { path: 'networkOff', title: 'approvals.publicLinkFields.networkOff', widget: 'boolean' },
      { path: 'preserveExisting', title: 'approvals.publicLinkFields.preserveExisting', widget: 'boolean' },
      ] } } : {}) },
    inputHints: { title: ARTIFACT_ACTION_COPY[id][0], description: id === 'artifact.public_link.create'
      ? `${ARTIFACT_ACTION_COPY[id][1]} ${PUBLIC_SHARE_CREATE_EXPIRY_DESCRIPTION_V1}` : ARTIFACT_ACTION_COPY[id][1], fields: id === 'artifact.publish_from_file' ? [
      { path: 'path', title: 'File path', widget: 'text', required: true,
        description: 'File within the source workspace. Without workspace, the admitted caller Session supplies the source.' },
      { path: 'workspace', title: 'Source workspace', widget: 'json',
        description: 'Explicit {machineId, rootPath} source. Overrides an ambient Session; the host must support this Machine workspace or refuse the operation.' },
      { path: 'title', title: 'Document title', widget: 'text' },
    ] : id === 'artifact.export' ? [
      { path: 'artifactId', title: 'Document', widget: 'text', description: 'Document to download on the answering client, or to write into a workspace.' },
      { path: 'destination', title: 'Destination', widget: 'text', description: 'Use client to download on the answering client, retaining its platform file chooser.' },
      { path: 'fileName', title: 'Download name', widget: 'text', description: 'Optional answering-client file name; otherwise the current document title is used.' },
      { path: 'bodyVersion', title: 'Saved version', widget: 'number', description: 'Exact retained body version to export. The latest version is used by default.' },
      { path: 'reference', title: 'File revision', widget: 'json', description: 'Optional exact binary reference. When a body version is selected, the reference must match its file.' },
      { path: 'path', title: 'Workspace path', widget: 'text', description: 'Workspace-relative destination of the file, name and extension included.' },
      { path: 'overwrite', title: 'Overwrite', widget: 'boolean', description: 'Allow replacing an existing workspace file.' },
      { path: 'portable', title: 'Portable document', widget: 'json', description: 'Role or Launch-profile document to save on the answering client.' },
    ] : id === 'artifact.public_link.create' ? [
      { path: 'preserveExisting', title: 'Keep the link that is already there', widget: 'boolean' },
    ] : id === 'artifact.public_link.update' ? [
      { path: 'artifactId', title: 'Artifact id', widget: 'text', required: true },
      { path: 'commentMode', title: 'Comment mode', widget: 'select',
        options: PublicShareCommentModeV1Schema.options.map(value => ({ value, label: value })) },
    ] : id === 'artifact.list' ? [{ path: 'sort', title: 'Sort', widget: 'select',
      options: ARTIFACT_LIST_SORTS_V1.map(value => ({ value, label: ARTIFACT_SORT_LABELS[value],
        labelKey: `artifacts.browser.sort.${value}` })),
    }, { path: 'audience', title: 'Show', widget: 'select', options: [{ value: 'received', label: 'Only what others shared with you' }] },
    { path: 'returned', title: 'Returned results', widget: 'json',
      description: 'Documents and files made by or returned to the selected lead Sessions.' }]
      : id === STORAGE_INVENTORY_READ_ACTION_ID_V1 ? [{ path: 'sort', title: 'Sort', widget: 'select',
        options: [{ value: 'size_desc', label: 'Largest first' }] }] : [] },
    cli: { acceptsServerId: true, commands: [{ path: id.split('.').map((segment) => segment.replaceAll('_', '-')), visibility: 'canonical' }] },
  };
}));
