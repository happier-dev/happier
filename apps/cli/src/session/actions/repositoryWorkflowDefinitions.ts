import { createHash } from 'node:crypto';
import type { ActionExecutorContext, ActionExecutorDeps, WorkflowIngressContextV1 } from '@happier-dev/protocol';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { FilesystemListDirectoryOutputSchema, FilesystemReadFileOutputSchema,
  FilesystemWriteFileOutputSchema, isFilesystemWriteGuardErrorCode } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { resolveWorkflowRepositoryConsentV1, WorkflowRepositoryDefinitionUpdateResultV1Schema, type WorkflowRepositoryDefinitionGetResultV1,
  type WorkflowRepositoryDefinitionSummaryV1,
  type WorkflowRepositoryDefinitionUpdateRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1, WORKFLOW_REPOSITORY_DIRECTORY_V1,
  WorkflowRepositoryPathV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { editWorkflowYamlLocatorsV1, parseWorkflowDocumentIngressV1, parseWorkflowDocumentYamlIngressV1, readWorkflowDocumentAuthoredDetailsV1,
  readStoredWorkflowDocumentYamlV1, replaceStoredWorkflowDocumentYamlV1,
  serializeWorkflowDocumentYamlV1, type WorkflowDocumentParseResultV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { retainWorkflowSavedFromV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

type ManagedWorkspaceAddressV2 = Extract<WorkspaceAddressV2, { kind: 'managed' }>;
import { PROJECT_WORKFLOW_TRUST_PURPOSE_V1, type QualifiedProjectTrustProjectV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { prepareEditableWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRunWhenV1';
import type { ScmFileAtRevisionResponse } from '@happier-dev/protocol/scm/fileAtRevision';
import { runScmRoute } from '@/scm/rpc/dispatch';
import { workspacePathApi } from '@/workspaces/source/workspaceSource';
import { runScmCommand } from '@/scm/runtime';
import { runWithWorkspaceSourceDemand, type WorkspaceSource } from '@/workspaces/source/workspaceSource';

function refuse(code: string, details?: unknown): never {
  throw Object.assign(new Error(code), { code, ...(details === undefined ? {} : { details }) });
}

function workflowDocumentRefusalDetails({ code, issues, yamlLocation }: Extract<WorkflowDocumentParseResultV1, { ok: false }>) {
  return { code, issues, ...(yamlLocation === undefined ? {} : { yamlLocation }) };
}

function filesystemResult(value: unknown): unknown {
  const failure = ActionExecuteFailureSchema.safeParse(value);
  if (failure.success) throw createActionExecuteFailureError(failure.data);
  return value;
}

function readDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function repositoryIdentity(workflow: string) {
  const ref = parseWorkflowDefinitionRefV1(workflow);
  if (ref?.kind !== 'repo') return refuse('invalid_input');
  return { workflow, path: ref.path };
}

export function createRepositoryWorkflowDefinitions(params: Readonly<{
  rootPath: string;
  workspace?: ManagedWorkspaceAddressV2;
  project: QualifiedProjectTrustProjectV1;
  checkout?: WorkflowRepositoryDefinitionGetResultV1['checkout'];
  workspaceSource?: WorkspaceSource;
  trust: ReturnType<typeof createProjectSetupTrustClient>;
  executeFilesystem: NonNullable<ActionExecutorDeps['filesystemActionExecute']>;
  context: ActionExecutorContext;
  ingress?: WorkflowIngressContextV1;
}>) {
  const root = { rootPath: params.rootPath, ...(params.workspace ? { workspace: params.workspace } : {}) };
  const { context } = params;
  type FilesystemRequest = Parameters<NonNullable<ActionExecutorDeps['filesystemActionExecute']>>[0];
  const execute = async (actionId: FilesystemRequest['actionId'], input: object) =>
    filesystemResult(await params.executeFilesystem({ actionId, input: { ...root, ...input }, context }));
  let trustRead: ReturnType<typeof params.trust.readWorkflowTrust> | undefined;
  const readTrust = () => trustRead ??= params.trust.readWorkflowTrust(params.project);
  const readBytes = async (path: string) => {
    const result = FilesystemReadFileOutputSchema.parse(await execute('daemon.filesystem.readFile', { path }));
    if (!result.success) return refuse(result.errorCode ?? 'source_unavailable', result.details);
    return Buffer.from(result.content, 'base64');
  };
  const readCommitBytes = async (path: string, commit: string) => {
    const rootPolicy = { kind: 'restrictedRoots', roots: [params.rootPath] } as const;
    const unavailable = { success: false, errorCode: 'not_found' } as const;
    const readFileAtRevision = () => runScmRoute<{ cwd: string }, ScmFileAtRevisionResponse>({
      request: { cwd: params.rootPath },
      workingDirectory: params.rootPath,
      accessPolicy: rootPolicy,
      repositoryPolicy: rootPolicy,
      signal: context.signal,
      onNonRepository: () => unavailable,
      runWithBackend: async ({ context: scm, selection }) => {
        if (!scm.detection.rootPath || !selection.backend.fileAtRevision) return unavailable;
        const paths = workspacePathApi(scm.detection.rootPath);
        const repoPath = paths.relative(scm.detection.rootPath, paths.join(scm.cwd, path)).split(paths.sep).join('/');
        return selection.backend.fileAtRevision({
          context: scm, request: { path: repoPath, selector: { commit } }, fetchMissingCommit: true, signal: context.signal,
        });
      },
    });
    try {
      const result = await (params.workspaceSource
        ? runWithWorkspaceSourceDemand(params.workspaceSource, readFileAtRevision) : readFileAtRevision());
      context.signal?.throwIfAborted();
      if (result.success) return Buffer.from(result.contentBase64, 'base64');
    } catch (error) {
      context.signal?.throwIfAborted();
      if (readActionErrorCodeV1(error) === 'target_unavailable') throw error;
    }
    return refuse('source_unavailable');
  };
  const readBranch = async () => {
    const readHead = () => runScmCommand({ bin: 'git', cwd: params.rootPath, args: ['symbolic-ref', '--quiet', 'HEAD'], signal: context.signal });
    const head = await (params.workspaceSource ? runWithWorkspaceSourceDemand(params.workspaceSource, readHead) : readHead());
    context.signal?.throwIfAborted();
    if (head.exitCode === 1) return null;
    const branchRef = 'refs/heads/';
    if (head.success && head.stdout.startsWith(branchRef)) return head.stdout.slice(branchRef.length).replace(/\r?\n$/u, '');
    return undefined;
  };
  const read = async (workflow: string, commit?: string) => {
    const identity = repositoryIdentity(workflow);
    const bytes = await (commit === undefined ? readBytes(identity.path) : readCommitBytes(identity.path, commit));
    const digest = readDigest(bytes);
    let yaml: string;
    try { yaml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch {
      const failure: Extract<WorkflowDocumentParseResultV1, { ok: false }> = { ok: false, code: 'workflow_document_invalid_yaml', issues: [] };
      return { ...identity, digest, failure };
    }
    const parsed = await readStoredWorkflowDocumentYamlV1(yaml, params.ingress);
    return parsed.ok ? { ...identity, digest, document: parsed.document, yaml } : { ...identity, digest, yaml, failure: parsed };
  };
  const get = async (workflow: string, commit?: string): Promise<WorkflowRepositoryDefinitionGetResultV1> => {
    const file = await read(workflow, commit).catch((error: unknown) => {
      const code = readActionErrorCodeV1(error);
      if (code && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EISDIR', 'EIO', 'storage_unavailable'].includes(code)) {
        return refuse('source_unavailable', repositoryIdentity(workflow));
      }
      throw error;
    });
    if ('failure' in file) return refuse('invalid_input', {
      ...workflowDocumentRefusalDetails(file.failure), workflow: file.workflow, path: file.path, digest: file.digest,
      ...('yaml' in file ? { yaml: file.yaml } : {}),
    });
    const { checkout } = params;
    const [trust, branch] = await Promise.all([readTrust(), checkout === undefined || commit !== undefined ? undefined : readBranch()]);
    const reviewedDigest = commit !== undefined && trust.earlierDigestsByPath?.[file.path]?.includes(file.digest)
      ? file.digest : trust.digestsByPath[file.path];
    return { ...file, ...(commit === undefined ? {} : { commit }), consent: resolveWorkflowRepositoryConsentV1(reviewedDigest, file.digest),
      ...(checkout === undefined ? {} : { checkout }), ...(branch === undefined ? {} : { branch }) };
  };
  return {
    get: (workflow: string) => get(workflow),
    getAtCommit: (workflow: string, commit: string) => get(workflow, commit),
    async getEditable(workflow: string) {
      const file = await get(workflow);
      const { definition, editability } = prepareEditableWorkflowDefinitionV1(file.document.definition);
      return { ...file, document: { ...file.document, definition }, ...(editability ? { editability } : {}) };
    },
    captureTrust: readTrust,
    async list() {
      // The files are the answer; where they stand is read beside them and left out when Git can't say.
      const source = params.checkout === undefined ? undefined : readBranch()
        .then(branch => branch ? { branch, checkout: params.checkout! } : undefined, () => undefined);
      const listed = FilesystemListDirectoryOutputSchema.parse(await execute('daemon.filesystem.listDirectory', {
        path: WORKFLOW_REPOSITORY_DIRECTORY_V1,
      }));
      if (!listed.success) {
        if (listed.errorCode === 'ENOENT' || listed.errorCode === 'path_not_found') return { entries: [], truncated: false };
        return refuse(listed.errorCode ?? 'source_unavailable', listed.details);
      }
      const paths = listed.entries.filter(entry => entry.type === 'file').flatMap(entry => {
        const path = WorkflowRepositoryPathV1Schema.safeParse(`${WORKFLOW_REPOSITORY_DIRECTORY_V1}/${entry.name}`);
        return path.success ? [path.data] : [];
      });
      if (!paths.length) return { entries: [], truncated: listed.truncated === true };
      const trustPromise = readTrust();
      const entries = new Array<WorkflowRepositoryDefinitionSummaryV1>(paths.length);
      const concurrency = Math.min(8, paths.length);
      let nextIndex = 0;
      const runWorker = async () => {
        for (;;) {
          context.signal?.throwIfAborted();
          const index = nextIndex;
          nextIndex += 1;
          if (index >= paths.length) return;
          const path = paths[index]!;
          const workflow = formatWorkflowDefinitionRefV1({ kind: 'repo', path });
          try {
            const file = await read(workflow);
            entries[index] = 'failure' in file
              ? { workflow, path, status: 'invalid', failure: { ...file.failure, issues: [...file.failure.issues] } }
              : { workflow, path, status: 'available', digest: file.digest, consent: 'review_required',
                ...(file.document.definition.purpose === undefined ? {} : { purpose: file.document.definition.purpose }),
                ...(file.document.definition.savedFrom === undefined ? {} : { savedFrom: file.document.definition.savedFrom }),
                ...(file.document.title === undefined ? {} : { title: file.document.title }) };
          } catch (error) {
            context.signal?.throwIfAborted();
            entries[index] = { workflow, path, status: 'unavailable', errorCode: readActionErrorCodeV1(error) ?? 'source_unavailable' };
          }
        }
      };
      const [trust] = await Promise.all([
        trustPromise,
        ...Array.from({ length: concurrency }, () => runWorker()),
      ]);
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        if (entry.status === 'available') {
          entries[i] = { ...entry, consent: resolveWorkflowRepositoryConsentV1(trust.digestsByPath[entry.path], entry.digest) };
        }
      }
      return { entries, truncated: listed.truncated === true, source: await source };
    },
    async update(input: WorkflowRepositoryDefinitionUpdateRequestV1) {
      const identity = repositoryIdentity(input.workflow);
      const locatorEdits = 'definition' in input ? input.locatorEdits : undefined;
      const current = input.expectedHash !== null
        ? await read(input.workflow).catch((error: unknown) => {
          if (readActionErrorCodeV1(error) === 'ENOENT') {
            return refuse('currentness_conflict', { errorCode: 'expected_file_missing' });
          }
          throw error;
        }) : undefined;
      const currentDetails = current === undefined ? undefined : 'document' in current ? current.document : current.failure;
      const previousStoredYaml = current && 'document' in current && current.digest === input.expectedHash ? current.yaml : undefined;
      const parsed = 'yaml' in input ? await parseWorkflowDocumentYamlIngressV1(input.yaml, params.ingress, {
        forAuthoring: true, ...(previousStoredYaml === undefined ? {} : { previousStoredYaml }),
      })
        : parseWorkflowDocumentIngressV1({ kind: 'happier.workflow', version: 1,
          ...readWorkflowDocumentAuthoredDetailsV1({ ...readWorkflowDocumentAuthoredDetailsV1(currentDetails),
            ...readWorkflowDocumentAuthoredDetailsV1(input) }), definition: input.definition }, params.ingress, { forAuthoring: true });
      if (!parsed.ok) return refuse('invalid_input', workflowDocumentRefusalDetails(parsed));
      const previousDefinition = current === undefined ? undefined
        : 'document' in current ? current.document.definition : current.failure.normalizedDefinition;
      const authored = current === undefined || 'yaml' in input ? parsed.document.definition
        : retainWorkflowSavedFromV1(previousDefinition?.savedFrom, parsed.document.definition);
      const { definition, editability } = prepareEditableWorkflowDefinitionV1(authored);
      if (editability) return refuse('invalid_input', { issues: [editability.issue] });
      let yaml: string;
      if (locatorEdits) {
        if (!current || current.digest !== input.expectedHash) return refuse('currentness_conflict');
        if (!('document' in current)) return refuse('invalid_input', workflowDocumentRefusalDetails(current.failure));
        const edited = await editWorkflowYamlLocatorsV1(current.yaml, current.document.definition, definition, locatorEdits);
        if (edited === null) return refuse('invalid_input');
        const reopened = await readStoredWorkflowDocumentYamlV1(edited, params.ingress);
        if (!reopened.ok || !sameStrictJsonValue(readWorkflowDocumentAuthoredDetailsV1(reopened.document),
          readWorkflowDocumentAuthoredDetailsV1(parsed.document))
          || !sameStrictJsonValue(prepareEditableWorkflowDefinitionV1(reopened.document.definition).definition, definition)) {
          return refuse('invalid_input');
        }
        yaml = edited;
      } else {
        const authoredYaml = 'yaml' in input ? input.yaml : await serializeWorkflowDocumentYamlV1({ ...parsed.document, definition });
        yaml = previousStoredYaml === undefined ? authoredYaml
          : await replaceStoredWorkflowDocumentYamlV1(previousStoredYaml, authoredYaml);
      }
      const bytes = Buffer.from(yaml, 'utf8');
      // Grant refresh belongs to the present user's Workflow authoring Action.
      // A delegated effect retains its original authority even after a write approval.
      const author = isPresentUserHostInvocation(context)
        || isHomeAdmittedPresentUserHostInvocation(context, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1);
      const snapshot = await readTrust().catch(() => {
        context.signal?.throwIfAborted();
        return null;
      });
      const expectedHash = input.expectedHash;
      const unchanged = expectedHash !== null && readDigest(bytes) === expectedHash
        && await readBytes(identity.path).then(current => readDigest(current) === expectedHash, () => {
          context.signal?.throwIfAborted();
          return false;
        });
      let digest: string;
      if (unchanged) {
        digest = expectedHash;
      } else {
        const written = FilesystemWriteFileOutputSchema.parse(await execute('daemon.filesystem.writeFile', {
          path: identity.path, expectedHash, content: bytes.toString('base64'),
        }));
        if (!written.success) return isFilesystemWriteGuardErrorCode(written.errorCode)
          ? refuse('currentness_conflict', { errorCode: written.errorCode, ...(written.details ? { filesystem: written.details } : {}) })
          : refuse(written.errorCode ?? 'source_unavailable', written.details);
        digest = written.hash;
      }
      let consent = resolveWorkflowRepositoryConsentV1(snapshot?.digestsByPath[identity.path], digest);
      if (author && snapshot && consent !== 'trusted') {
        const granted = await params.trust.approveReviewedEffect({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1, snapshot,
          reviewedDigestsByPath: { [identity.path]: digest }, authority: 'present_user' }).catch(() => null);
        if (granted?.status === 'updated') consent = 'trusted';
      }
      return WorkflowRepositoryDefinitionUpdateResultV1Schema.parse({ ...identity, digest, consent });
    },
  };
}
