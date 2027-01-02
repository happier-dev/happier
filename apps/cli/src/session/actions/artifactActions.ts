import { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, ArtifactActionInputSchemasV1, STORAGE_INVENTORY_READ_ACTION_ID_V1, ArtifactQuotaExceededV1Schema, projectArtifactDocumentV1, projectArtifactListItemV1, type ArtifactActionInputV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1, artifactSavedByFromActionContextV1, artifactWriteAttributionFromActionContextV1, readArtifactBodyEditionFactsV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { createHash } from 'node:crypto';
import { readArtifactExportContentV1 } from '@happier-dev/protocol/artifacts/artifactExportV1';
import { createActionExecuteFailureError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { CREW_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { artifactActionListSelectionV1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { projectMachineActionRpcFailure, readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { PROJECT_SETUP_SET_ACTION_ID_V1, isProjectSetupSetChildActionIdV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import type { WorkflowArtifactRevisionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { ActionExecutorContext, ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol';
import type { ArtifactSignedInLinkOpenedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import type { ReviewLinkMaterialResolverV1 } from '@happier-dev/protocol/actions/executor/reviewLinkMaterialStore';
import { DocEditAcceptHostInputV1Schema, DocEditDeclineInputV1Schema, type ArtifactHostActionInvocationV1, type LockedArtifactDocumentV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { ArtifactEncryptionMaterialUnavailableError, type createAccountArtifactStore, type ArtifactRequestAuthorizationHeaders, type ArtifactUpdateWriteOutcome, type ArtifactWriteContent } from '@/api/artifacts/accountArtifactStore';
import { getRandomBytes } from '@/api/encryption';
import { logger } from '@/ui/logger';
import { prepareScheduledMediaKeyHandoff } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { checkArtifactWorkspaceDestination, publishArtifactFromWorkspaceFile, readArtifactWorkspaceFile, writeArtifactWorkspaceFile,
  type ArtifactWorkspaceCaller } from './publishArtifactFromWorkspaceFile';

type WorkspaceSource = NonNullable<ArtifactActionInputV1<'artifact.publish_from_file'>['workspace']>;

/** Account content stays in the existing Artifact store; only the host resolves publication authority. */
export function createCliArtifactActions(params: Readonly<{
  store: ReturnType<typeof createAccountArtifactStore>;
  beforeDelete: (input: Readonly<{
    artifactId: string; expectedRevision: WorkflowArtifactRevisionV1; admittedArtifactKind?: string; signal?: AbortSignal;
  }>) => Promise<void>;
  resolvePublishCaller: (context: ActionExecutorContext, workspace?: WorkspaceSource) => Promise<ArtifactWorkspaceCaller | null>;
  forwardWorkspacePublication?: (input: ArtifactActionInputV1<'artifact.publish_from_file'> & Readonly<{ workspace: WorkspaceSource }>,
    context: ActionExecutorContext, signal?: AbortSignal) => Promise<unknown>;
  onPublicLinkIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
  resolveReviewLinkMaterial?: ReviewLinkMaterialResolverV1;
  consumeArtifactSignedInLinkSecret?: (lookupId: string) => Promise<string | null>;
  consumeSavedArtifactSignedInLinkSecret?: (selection: NonNullable<ArtifactActionInputV1<'artifact.public_link.join'>['openingSecret']>,
    signal?: AbortSignal) => Promise<string>;
  onArtifactSignedInLinkOpened?: (opened: ArtifactSignedInLinkOpenedV1) => void | Promise<void>;
  authorizationHeaders?: (context: ActionExecutorContext, effectActionId: string) => ArtifactRequestAuthorizationHeaders;
  refreshDesignCloudPublication?: (input: Extract<ArtifactActionInputV1<'artifact.public_link.update'>, { refreshContent: true }>
    & { cloudDestination: NonNullable<ArtifactActionInputV1<'artifact.public_link.update'>['cloudDestination']> },
    context: ActionExecutorContext, signal?: AbortSignal, authorizationHeaders?: ArtifactRequestAuthorizationHeaders) => Promise<unknown>;
  signedPluginArtifact?: boolean;
}>) {
  const readUpload = async (context: ActionExecutorContext, input: Readonly<{ uploadPath: string; mime?: string; header: Readonly<Record<string, unknown>> }>, signal?: AbortSignal) => {
    const caller = await params.resolvePublishCaller(context);
    if (!caller) throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
    const { bytes } = await readArtifactWorkspaceFile({ caller, path: input.uploadPath, signal });
    return { binary: { bytes, mime: input.mime ?? (isArtifactHtmlHeaderV1(input.header)
      ? typeof input.header.mime === 'string' ? input.header.mime : 'text/html' : 'application/octet-stream') } };
  };
  return async (args: ArtifactHostActionInvocationV1 & Readonly<{ context: ActionExecutorContext; signal?: AbortSignal;
    retainLockedArtifact?: (artifact: LockedArtifactDocumentV1) => void }>): Promise<unknown> => {
    const signal = args.signal ?? args.context.signal;
    const projectThrownFailure = (error: unknown) => {
      const failure = readActionFailureEnvelope(error);
      if (failure) return failure;
      const known: unknown = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
      const code = typeof known === 'string' ? known : 'artifact_action_failed';
      if (typeof known !== 'string') logger.warnLocalFile('[ArtifactActions] Unexpected failure', { actionId: args.actionId, ...readUnexpectedActionErrorDiagnosticV1(error) });
      return { ok: false as const, errorCode: code, error: code,
        ...(code === 'quota_exceeded' && error && typeof error === 'object' ? { details: Reflect.get(error, 'details') } : {}) };
    };
    const resolveAuthorization = args.actionId === 'doc.edit.accept' || args.actionId === 'doc.edit.decline'
      || args.context.externalActionCredential || args.context.externalActionExecutionAuthorization
      ? params.authorizationHeaders : undefined;
    // A Bot handles ordinary agent reads with its own Account key material. The
    // requester proof is effect authority only after the approval owner has
    // admitted this exact replay; using it for an earlier read selects the
    // requester's E2EE envelope, which the Bot cannot and must not open.
    const approvedReplayActionId = args.context.approvedActionReplay
      ? args.context.externalActionExecutionAuthorization?.binding.actionId : undefined;
    const setupDecision = args.context.externalActionExecutionAuthorization?.binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1;
    // A digest reads the View to show it. Handing its key to the View's recipients stays with opening or sharing the View.
    const digestRead = args.context.externalActionExecutionAuthorization?.binding.actionId === REPORTS_BOARD_DIGEST_ACTION_ID_V1;
    const useRequesterEffectAuthorization = params.signedPluginArtifact || Boolean(args.context.externalActionCredential)
      || Boolean(args.context.externalActionExecutionAuthorization
        && (args.context.surface !== 'agent' || args.context.approvedActionReplay
          || setupDecision || args.context.artifactBinaryTransfer?.expectedHomeServerId !== undefined));
    const effectAuthorization = args.actionId === 'doc.edit.accept' || args.actionId === 'doc.edit.decline'
      || useRequesterEffectAuthorization ? resolveAuthorization : undefined;
    const reviewDocumentRead = args.actionId === 'artifact.get'
      && args.context.externalActionExecutionAuthorization?.binding.reviewDocumentSubject !== undefined;
    const setupReplayChild = approvedReplayActionId === PROJECT_SETUP_SET_ACTION_ID_V1
      && isProjectSetupSetChildActionIdV1(args.actionId);
    const readAuthorization = reviewDocumentRead ? resolveAuthorization
      : params.signedPluginArtifact || args.context.artifactBinaryTransfer?.scheduledMediaHandoff
        || args.context.artifactBinaryTransfer?.expectedHomeServerId !== undefined ? effectAuthorization
        : args.actionId === 'artifact.get' && approvedReplayActionId
          && approvedReplayActionId !== args.actionId && !setupReplayChild ? undefined : effectAuthorization;
    signal?.throwIfAborted();
    try {
      if ((args.context.externalActionCredential || args.context.externalActionExecutionAuthorization) && !resolveAuthorization) {
        return { ok: false, errorCode: 'execution_not_authorized', error: 'execution_not_authorized' };
      }
      switch (args.actionId) {
        case 'doc.edit.accept':
          return await params.store.decideDocEditProposal({ actionId: args.actionId, input: DocEditAcceptHostInputV1Schema.parse(args.input), signal,
            savedBy: artifactSavedByFromActionContextV1(args.context),
            ...(resolveAuthorization ? { authorizationHeaders: async request => resolveAuthorization(args.context,
              request.method === 'GET' ? 'artifact.get' : args.actionId)(request) } : {}) });
        case 'doc.edit.decline':
          return await params.store.decideDocEditProposal({ actionId: args.actionId, input: DocEditDeclineInputV1Schema.parse(args.input), signal,
            ...(resolveAuthorization ? { authorizationHeaders: resolveAuthorization(args.context, args.actionId) } : {}) });
        case 'artifact.public_link.create': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          return await params.store.publicLinks({ actionId: args.actionId,
            input: input.audience === 'signed_in' ? input : { ...input, commentMode: input.commentMode ?? 'off' },
            signal, context: args.context },
          params.onPublicLinkIssued, effectAuthorization?.(args.context, args.actionId), params.resolveReviewLinkMaterial);
        }
        case 'artifact.public_link.update': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const authorizationHeaders = effectAuthorization?.(args.context, args.actionId);
          if ('refreshContent' in input && input.cloudDestination && params.refreshDesignCloudPublication) {
            return await params.refreshDesignCloudPublication({ ...input, cloudDestination: input.cloudDestination }, args.context, signal, authorizationHeaders);
          }
          return await params.store.publicLinks({ actionId: args.actionId, input, signal }, params.onPublicLinkIssued,
            authorizationHeaders, params.resolveReviewLinkMaterial);
        }
        case 'artifact.public_link.comments.list':
        case 'artifact.public_link.comments.set_hidden':
        case 'artifact.public_link.comments.delete':
        case 'artifact.public_link.comments.reply':
        case 'artifact.public_link.list':
        case 'artifact.public_link.revoke':
        case 'artifact.public_link.audit':
          return await params.store.publicLinks({ actionId: args.actionId, input: args.input, signal }, params.onPublicLinkIssued,
            effectAuthorization?.(args.context, args.actionId), params.resolveReviewLinkMaterial);
        case 'artifact.public_link.join': {
          const { lookupId, openingSecret } = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const consumeSavedSecret = params.consumeSavedArtifactSignedInLinkSecret;
          if (openingSecret && consumeSavedSecret) {
            return await params.store.joinSignedInLink({ input: { lookupId }, signal }, {
              consumeSecret: () => consumeSavedSecret(openingSecret, signal),
              authorizationHeaders: resolveAuthorization?.(args.context, args.actionId),
            });
          }
          if (openingSecret || !params.consumeArtifactSignedInLinkSecret || !params.onArtifactSignedInLinkOpened)
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return await params.store.joinSignedInLink({ input: { lookupId }, signal }, {
            consumeSecret: params.consumeArtifactSignedInLinkSecret, onOpened: params.onArtifactSignedInLinkOpened });
        }
        case 'artifact.create': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          if ('visualSnapshot' in input && input.visualSnapshot) {
            return { ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden', effectAttempted: false };
          }
          let content: ArtifactWriteContent;
          if ('uploadHandle' in input) {
            const binary = args.context.artifactBinaryTransfer?.consume?.(input);
            if (!binary) return { ok: false, errorCode: 'artifact_blob_stage_unavailable', error: 'artifact_blob_stage_unavailable', effectAttempted: false };
            content = { binary };
          } else {
            content = 'uploadPath' in input ? await readUpload(args.context, input, signal) : { body: input.body };
          }
          const { savedBy } = artifactWriteAttributionFromActionContextV1(args.context, true);
          return await params.store.create({ artifactId: input.artifactId, ...(input.owner ? { owner: input.owner } : {}), header: input.header, checks: input.checks, filing: input.filing, ...content, savedBy, ...(signal ? { signal } : {}),
            ...(effectAuthorization ? { authorizationHeaders: effectAuthorization(args.context, args.actionId) } : {}) });
        }
        case 'artifact.get': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const handoff = args.context.artifactBinaryTransfer?.scheduledMediaHandoff;
          if (handoff && (input.artifactId !== handoff.request.artifactId || !input.revision
            || input.revision.headerVersion !== handoff.request.revision.headerVersion
            || input.revision.bodyVersion !== handoff.request.revision.bodyVersion)) {
            throw Object.assign(new Error('artifact_revision_unavailable'), { code: 'artifact_revision_unavailable' });
          }
          const opened = args.context.artifactBinaryTransfer?.opened;
          if (opened || input.revision) {
            const result = await params.store.readRevisionContent(input.artifactId, {
              signal, projectSourceId: input.projectSourceId,
              bodyVersion: input.revision?.bodyVersion, minimumHeaderVersion: input.revision?.headerVersion, openBinary: !!opened,
              ...(reviewDocumentRead ? { retainedBodyOnly: true } : {}),
              ...(readAuthorization ? { authorizationHeaders: readAuthorization(args.context, args.actionId) } : {}),
            });
            if (input.revision && !result) {
              return { ok: false, errorCode: 'not_found', error: 'No document with this id was found.' };
            }
            const artifact = result ? projectArtifactDocumentV1(result.artifact) : null;
            if (handoff && artifact) {
              const resource = await params.store.readKeyholdingContent(input.artifactId, { signal,
                ...(readAuthorization ? { authorizationHeaders: readAuthorization(args.context, args.actionId) } : {}) });
              if (!resource) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
              const recipient = resource.encryptionMode === 'e2ee'
                ? await params.store.readScheduledMediaRecipient({ signal,
                  ...(readAuthorization ? { authorizationHeaders: readAuthorization(args.context, args.actionId) } : {}) })
                : undefined;
              const prepared = await prepareScheduledMediaKeyHandoff({ handoff,
                accountId: args.context.externalActionExecutionAuthorization?.binding.accountId ?? args.context.runtimeAccountId ?? '',
                artifact: { ...resource, body: artifact.body }, recipient, randomBytes: getRandomBytes });
              signal?.throwIfAborted();
              handoff.prepared(prepared);
            }
            if (artifact && result?.bytes && opened) {
              const edition = readArtifactBodyEditionFactsV1(result.artifact.provenance);
              if (edition.previousPictureMayRemain) opened(artifact.artifactId, result.bytes, edition);
              else opened(artifact.artifactId, result.bytes);
            }
            return { artifact };
          }
          const readOptions = { signal, ...(readAuthorization ? { authorizationHeaders: readAuthorization(args.context, args.actionId) } : {}) };
          const artifact = await params.store.read(input.artifactId, { ...readOptions, includeSharedAudience: false,
            projectSourceId: input.projectSourceId,
            ...(params.signedPluginArtifact || setupDecision || digestRead || 'readOnly' in args && args.readOnly ? { prepareRecipients: false } : {}),
          }).catch(async (error: unknown) => {
            // Only a Delete takes the locked item over; the refusal itself stays the answer of this read.
            if (args.retainLockedArtifact && error instanceof ArtifactEncryptionMaterialUnavailableError) {
              const locked = await params.store.readLockedDocument(input.artifactId, readOptions).catch(() => null);
              signal?.throwIfAborted();
              if (locked) args.retainLockedArtifact(locked);
            }
            throw error;
          });
          return { artifact: artifact ? projectArtifactDocumentV1(artifact) : null };
        }
        case 'artifact.export': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          // Client downloads and portable save/share belong to the answering client selected by the catalog.
          if ('portable' in input || 'destination' in input) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:artifact.export' };
          const caller = await params.resolvePublishCaller(args.context);
          if (!caller?.sessionId) throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
          const checkOnly = 'readOnly' in args && args.readOnly === true;
          const opened = await params.store.readRevisionContent(input.artifactId, { signal,
            ...(input.bodyVersion !== undefined ? { bodyVersion: input.bodyVersion } : {}),
            ...(checkOnly ? { openBinary: false } : {}),
            admitBinary: artifact => {
              if (!getArtifactKindPolicyV1(artifact.header.kind).browserListed) {
                throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_kind_internal',
                  error: "Happier keeps this kind of document for its own use, so it can't be saved as a file." });
              }
            } });
          if (!opened) return { ok: false, errorCode: 'not_found', error: 'No document with this id was found.' };
          const { artifact } = opened;
          const content = await readArtifactExportContentV1({ ...artifact, id: input.artifactId }, signal);
          if (!content.ok) return content;
          const destination = { caller, path: input.path, overwrite: input.overwrite, signal };
          if (checkOnly) {
            await checkArtifactWorkspaceDestination({ ...destination,
              sizeBytes: 'reference' in content ? content.reference.sizeBytes : content.bytes.byteLength });
            return null;
          }
          const bytes = 'reference' in content ? opened.bytes : content.bytes;
          if (!bytes) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
          return { artifactId: input.artifactId,
            ...(input.bodyVersion !== undefined ? { bodyVersion: artifact.revision.bodyVersion } : {}),
            ...await writeArtifactWorkspaceFile({ ...destination, bytes,
            sha256: 'reference' in content ? content.reference.sha256 : createHash('sha256').update(bytes).digest('hex') }) };
        }
        case 'artifact.list': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          if (input.artifactIds !== undefined) {
            const results = await params.store.readHeaders(input.artifactIds, { signal, prepareRecipients: false,
              ...(readAuthorization ? { authorizationHeaders: readAuthorization(args.context, args.actionId) } : {}) });
            return { items: results.flatMap(result => {
              if (result.status === 'rejected') throw result.reason;
              return result.value ? [projectArtifactListItemV1(result.value, { includeBodyVersion: true })] : [];
            }) };
          }
          const page = await params.store.list({ ...artifactActionListSelectionV1({ ...input, ...(signal ? { signal } : {}) }), includeStoredSize: true },
            undefined, readAuthorization?.(args.context, args.actionId), { includeProvenance: false });
          const items = page.items.map(item => projectArtifactListItemV1(item, { includeReturned: input.returned !== undefined }));
          return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
              ...(input.sharedFolderId === undefined ? {} : { sharedFolder: { id: input.sharedFolderId, coverage: page.coverage } }) };
        }
        case 'artifact.update': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          let content: ArtifactWriteContent | undefined;
          if ('uploadHandle' in input) {
            const binary = args.context.artifactBinaryTransfer?.consume?.(input);
            if (!binary) return { ok: false, errorCode: 'artifact_blob_stage_unavailable', error: 'artifact_blob_stage_unavailable' };
            content = { binary };
          } else if ('uploadPath' in input) {
            content = await readUpload(args.context, input, signal);
          } else if ('body' in input) {
            content = { body: input.body };
          }
          const { savedBy, authorityCeiling } = artifactWriteAttributionFromActionContextV1(args.context, content !== undefined);
          const write: { outcome?: ArtifactUpdateWriteOutcome } = {};
          const result = await params.store.update({ artifactId: input.artifactId, header: input.header, checks: input.checks, filing: input.filing,
            expectedRevision: input.expectedRevision, ...content, savedBy, ...(signal ? { signal } : {}),
            onWriteOutcome: outcome => { write.outcome = outcome; },
            restoredFromBodyVersion: 'restoredFromBodyVersion' in input ? input.restoredFromBodyVersion : undefined,
            authorityCeiling,
            ...(args.crewMutation ? { crewMutation: args.crewMutation } : {}),
            ...((params.signedPluginArtifact || args.crewMutation) && readAuthorization
              ? { authorizationHeaders: request => readAuthorization(args.context,
                request.path.endsWith('/access/recipients') ? 'artifact.update' : 'artifact.get')(request) } : {}),
            ...(effectAuthorization ? { mutationAuthorizationHeaders: effectAuthorization(args.context, args.actionId) } : {}) })
            .catch((error: unknown) => {
              const { outcome } = write;
              if (!outcome) throw error;
              if (outcome.kind === 'acknowledged') {
                logger.warnLocalFile('[ArtifactActions] Edit committed before recipient preparation failed',
                  readUnexpectedActionErrorDiagnosticV1(error));
                return { ok: true as const, revision: outcome.revision };
              }
              return projectThrownFailure(error);
            });
          if (result.ok) return { artifactId: input.artifactId, revision: result.revision };
          return write.outcome?.kind === 'unknown'
            ? { ...result, effectAttempted: true }
            : result;
        }
        case 'artifact.delete': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const admittedArtifactKind = 'admittedDeleteKind' in args ? args.admittedDeleteKind : undefined;
          await params.beforeDelete({ artifactId: input.artifactId, expectedRevision: input.expectedRevision,
            admittedArtifactKind: admittedArtifactKind ?? undefined, ...(signal ? { signal } : {}) });
          const result = await params.store.delete(input.artifactId, { expectedRevision: input.expectedRevision, ...(signal ? { signal } : {}),
            // Home checks that a Crew root deletes a stored Crew.
            ...(effectAuthorization && args.context.externalActionExecutionAuthorization?.binding.actionId === CREW_DELETE_ACTION_ID_V1
              ? { authorizationHeaders: effectAuthorization(args.context, args.actionId) } : {}) });
          return result.ok ? { artifactId: input.artifactId, deleted: true } : result;
        }
        case 'artifact.publish_from_file': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const caller = await params.resolvePublishCaller(args.context, input.workspace);
          if (!caller && input.workspace && params.forwardWorkspacePublication) {
            const projectRefusal = (failure: Parameters<typeof projectMachineActionRpcFailure>[0]) => ({
              ...projectMachineActionRpcFailure(failure),
              // The Artifact owner already knows this closed sentence; every other text stays on that Machine.
              ...(failure.errorCode === 'artifact_source_forbidden' && failure.error === ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1
                ? { error: failure.error } : {}),
            });
            let result: unknown;
            try {
              result = await params.forwardWorkspacePublication({ ...input, workspace: input.workspace }, args.context, signal);
            } catch (error) {
              const failure = readActionFailureEnvelope(error);
              if (!failure) throw error;
              return projectRefusal(failure);
            }
            const failure = readActionFailureEnvelope(result);
            if (!failure) return result;
            // The Artifact owner already declares this closed quota shape; opaque
            // Machine details have no such declaration and stay off the public Action.
            const quota = ArtifactQuotaExceededV1Schema.safeParse(failure.errorCode === 'quota_exceeded'
              && failure.details && typeof failure.details === 'object'
              ? { ...failure.details, error: failure.errorCode } : null);
            const projected = projectRefusal(failure);
            if (!quota.success) return projected;
            const { error: _quotaCode, ...details } = quota.data;
            return { ...projected, details };
          }
          if (!caller) return { ok: false, errorCode: 'artifact_source_unavailable', error: 'artifact_source_unavailable' };
          const savedBy = artifactSavedByFromActionContextV1(args.context);
          const returnPublication = 'returnPublication' in args ? args.returnPublication : undefined;
          return await publishArtifactFromWorkspaceFile({ store: params.store, caller, input, savedBy, returnPublication, signal });
        }
        case 'artifact.revisions.list': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const retained = args.context.artifactBinaryTransfer?.retained;
          return input.projection === 'headers'
            ? await params.store.listRevisionHeaders(input.artifactId, signal, readAuthorization?.(args.context, args.actionId))
            : await params.store.revisions.list(input, signal, retained ? {
              retained, ...(readAuthorization ? { authorizationHeaders: readAuthorization(args.context, args.actionId) } : {}),
            } : undefined);
        }
        case 'artifact.revisions.restore': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          const { savedBy } = artifactWriteAttributionFromActionContextV1(args.context, true);
          const result = await params.store.revisions.restore({ ...input, savedBy }, signal);
          return result.ok ? { artifactId: input.artifactId, revision: result.revision } : result;
        }
        case ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1:
          return await params.store.acceptRevision(args.input, args.acceptanceActor, signal, resolveAuthorization?.(args.context, args.actionId));
        case 'artifact.revisions.trim': {
          const input = ArtifactActionInputSchemasV1[args.actionId].parse(args.input);
          return await params.store.trimRevisions(input.artifactId, signal);
        }
        case STORAGE_INVENTORY_READ_ACTION_ID_V1: {
          return await params.store.storageInventory(ArtifactActionInputSchemasV1[args.actionId].parse(args.input), signal,
            readAuthorization?.(args.context, args.actionId));
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      return projectThrownFailure(error);
    }
  };
}
