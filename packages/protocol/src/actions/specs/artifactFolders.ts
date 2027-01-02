import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { ARTIFACT_FOLDER_ACTION_IDS_V1, SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1, type ArtifactFolderActionIdV1 } from '../../prompts/library/artifactFolderActionIdsV1.js';
import { ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 } from '../../prompts/library/artifactFolderOptionsV1.js';
import { ARTIFACT_FOLDER_ACTION_INPUT_SCHEMAS_V1, ARTIFACT_FOLDER_ACTION_OUTPUT_SCHEMAS_V1 } from '../../prompts/library/promptFolderActionSchemasV1.js';
import {
  ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1,
  ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1,
  ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1,
  ARTIFACT_SHARED_FOLDER_GRANT_CHOICES_V1,
} from '../../artifacts/artifactSharedFolderV1.js';
import type { ActionSpecProjectionMetadata, PreNormalizedActionSpec } from '../actionSpecs.js';

type ArtifactFolderActionSpec = ActionSpecProjectionMetadata & {
  id: ArtifactFolderActionIdV1;
  approval: { result: 'required' | 'none' };
  requiredAuthority: 'account_automation';
  inputSchema: (typeof ARTIFACT_FOLDER_ACTION_INPUT_SCHEMAS_V1)[ArtifactFolderActionIdV1];
  outputSchema: (typeof ARTIFACT_FOLDER_ACTION_OUTPUT_SCHEMAS_V1)[ArtifactFolderActionIdV1];
};

/** What a person reads in Settings, approvals and the form. Agents read `description`. */
const ARTIFACT_FOLDER_ACTION_COPY = {
  'artifact.folders.list': ['List library folders', 'Read your personal folder tree, including empty folders and placements for requested Artifacts.'],
  'artifact.folders.read': ['Read library folder', 'Read a folder by its id, with its current catalog revision.'],
  'artifact.folders.create': ['Create document folder', 'Add a folder to keep documents in.'],
  'artifact.folders.rename': ['Rename document folder', 'Change a folder\'s name.'],
  'artifact.folders.move': ['Move document folder', 'Put a folder inside another folder, or back at the top.'],
  'artifact.folders.delete': ['Delete document folder', 'Remove a folder. The documents in it are kept.'],
  'artifact.folder.set': ['Move document to folder', 'Put a document in a folder, or take it out of one.'],
} as const satisfies Record<ArtifactFolderActionIdV1, readonly [title: string, summary: string]>;

const PERSONAL_ARTIFACT_FOLDER_ACTION_SPECS_V1: ArtifactFolderActionSpec[] = lazyActionSpecArray(() => ARTIFACT_FOLDER_ACTION_IDS_V1.map(id => ({
  id, approval: { result: id === 'artifact.folders.list' || id === 'artifact.folders.read' ? 'none' : 'required' }, title: ARTIFACT_FOLDER_ACTION_COPY[id][0],
  description: ARTIFACT_FOLDER_ACTION_COPY[id][1],
  safety: 'safe', sideEffectClass: id === 'artifact.folders.list' || id === 'artifact.folders.read' ? 'read' : 'write', changesAccount: id !== 'artifact.folders.list' && id !== 'artifact.folders.read',
  requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: true },
  bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_'), voiceClientToolName: id.replaceAll('.', '_') },
  inputSchema: ARTIFACT_FOLDER_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: ARTIFACT_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[id],
  ...(id === 'artifact.folder.set' ? { contextualDefaults: { artifactId: 'current_artifact' as const } } : {}),
  ...(id === 'artifact.folders.delete'
    ? { approvalPresentation: { summary: () => ARTIFACT_FOLDER_ACTION_COPY[id][1] } }
    : id === 'artifact.folder.set' ? { approvalPresentation: { clearInputPaths: ['folderId'] } } : {}),
  inputHints: { description: ARTIFACT_FOLDER_ACTION_COPY[id][1], fields: id === 'artifact.folder.set'
    ? [{ path: 'folderId', title: 'Folder', widget: 'select' as const, optionsSourceId: ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1,
      unsetLabel: 'No folder' }] : id === 'artifact.folders.list'
      ? [{ path: 'artifactIds', title: 'Artifact IDs', widget: 'json' as const }] : [] },
  cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
}) satisfies PreNormalizedActionSpec));

const SHARED_FOLDER_SUBJECT_ACTION_IDS: ReadonlySet<string> = new Set([
  SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setGrant, SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.removeGrant, SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.reparent,
]);

const SHARED_ARTIFACT_FOLDER_ACTION_SPECS_V1 = lazyActionSpecArray(() =>
  Object.values(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1).map(id => {
    const operation = ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1[id];
    const read = operation.method === 'GET' || id === SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.previewPlacement;
    return {
      id, title: operation.title, description: id === SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setGrant
        ? `${operation.description} Choose ${ARTIFACT_SHARED_FOLDER_GRANT_CHOICES_V1.join(', ')}.`
        : operation.description,
      approval: { result: read ? 'none' : 'required' },
      sessionAllowedOutcome: false,
      ...(read ? {} : { approvalPolicy: { uiConfirmation: 'direct' } }),
      safety: operation.prepared ? 'danger' : 'safe', sideEffectClass: read ? 'read' : 'write', changesAccount: !read,
      requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
      surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: true },
      bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_'), voiceClientToolName: id.replaceAll('.', '_') },
      inputSchema: ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[id],
      // The folder leads: it is what a request is about, before the person or its new place.
      ...(SHARED_FOLDER_SUBJECT_ACTION_IDS.has(id) ? {
        inputHints: {
          fields: [{ path: 'folderId', title: 'Folder', widget: 'text' as const, required: true },
            ...(id === SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setGrant ? [{
              path: 'accessLevel',
              title: 'Access level',
              widget: 'select' as const,
              required: true,
              options: ARTIFACT_SHARED_FOLDER_GRANT_CHOICES_V1.map(value => ({ value, label: value })),
            }] : [])],
        },
      } : {}),
      // Taking a document out of its folder, or a folder to the top level, is what such a request does.
      ...(id === SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setPlacement ? { approvalPresentation: { clearInputPaths: ['folderId'] } }
        : id === SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.reparent ? { approvalPresentation: { clearInputPaths: ['parentId'] } } : {}),
      serverTransport: { method: operation.method, path: operation.path },
      cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
    } satisfies PreNormalizedActionSpec;
  }));

export const ARTIFACT_FOLDER_ACTION_SPECS_V1 = lazyActionSpecArray(() => [
  ...PERSONAL_ARTIFACT_FOLDER_ACTION_SPECS_V1,
  ...SHARED_ARTIFACT_FOLDER_ACTION_SPECS_V1,
]);
