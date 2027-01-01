import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DOCUMENT_PREVIEWS_PLUGIN_ID, OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';
import { encodePlainArtifactStoredContent, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { readProjectRequestRowsScopeV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { inspectPptxPicture } from '../../../../../packages/plugins/document-previews/src/office/pptxPicture';
import { editOffice } from '../../../../../packages/plugins/document-previews/src/office/engine';
import { OfficeEditInputSchema } from '../../../../../packages/plugins/document-previews/src/office/contracts';
import { custodianId, homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

afterEach(() => vi.restoreAllMocks());

it.each([
  { entry: 'action.invoke', refusal: { errorCode: 'access_denied', failureCause: { nativeErrorReason: RESTRICTED_MACHINE_REASON } } },
  { entry: 'qualified id', refusal: { errorCode: 'invalid_action' } },
] as const)('refuses all Restricted guest Office page calls through $entry before touching files', async ({ entry, refusal }) => {
  const folder = await mkdtemp(join(tmpdir(), 'restricted-office-page-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'report.docx');
  const bytes = Buffer.from('The guest must never open this file');
  await writeFile(file, bytes);
  const opened: string[] = [];
  await onAnotherPersonsMachine({
    mode: 'plain', ask: async () => ({ request: {}, header: {} }),
    signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [DOCUMENT_PREVIEWS_PLUGIN_ID], openWorktreeCheckout: async ({ signal }) => {
      opened.push(folder);
      return await openLocalWorktreeCheckout({ rootPath: folder, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    } },
  }, async machine => {
    const source = { kind: 'workspaceFile', machineId, workspaceId: 'office', path: 'report.docx' };
    const beforeFiles = (await readdir(machine.pluginHome!, { recursive: true })).sort();
    const hash = 'a'.repeat(64);
    const cases = [
      { action: OFFICE_ACTION_REFS.inspect, input: { source } },
      { action: OFFICE_ACTION_REFS.edit, input: {
        address: { v: 1, source, place: { format: 'docx', paragraph: 0, text: 'Before' }, label: 'Paragraph 1', sha256: hash },
        operations: [{ kind: 'replaceText', text: 'After', place: { format: 'docx', paragraphNumber: 1, text: 'Before' } }],
      } },
      { action: OFFICE_ACTION_REFS.settle, input: { source, typedSave: { fromSha256: hash, toSha256: 'b'.repeat(64) } } },
    ];
    for (const {action, input} of cases) {
      const sealed = entry === 'action.invoke'
        ? await machine.sealAction('action.invoke', { action, input }, 'use', { restrictedTarget: true })
        : await machine.sealAction(formatQualifiedPluginActionId(action), input, 'manage', { restrictedTarget: true });
      const before = machine.requests.length;
      const result = await machine.deliver(sealed);
      expect(result, JSON.stringify(result)).toMatchObject({
        ok: false, ...refusal,
      });
      expect(opened).toEqual([]);
      expect(await readFile(file)).toEqual(bytes);
      expect(machine.requests.slice(before)).toEqual([]);
      expect((await readdir(machine.pluginHome!, { recursive: true })).sort()).toEqual(beforeFiles);
    }
  });
});

it.each([
  { mode: 'plain', projected: true, code: null },
  { mode: 'plain', projected: false, code: null },
  { mode: 'e2ee', projected: true, code: 'artifact_encryption_material_unavailable' },
] as const)('opens a kept Office file as the requester ($mode, projection: $projected)', async ({ mode, projected, code }) => {
  const readers: (string | null)[] = [];
  await onAnotherPersonsMachine({
    mode, mountInstalledExecutor: true, ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    homeRoutes(app) {
      app.addHook('onRequest', async request => {
        if (request.url.startsWith('/v1/artifacts/')) {
          readers.push(readAccountIdFromToken(request.headers.authorization?.replace(/^Bearer /, '') ?? ''));
        }
      });
    },
    bundledPlugins: { pluginIds: [DOCUMENT_PREVIEWS_PLUGIN_ID], openWorktreeCheckout: async () => {
      throw new Error('Artifact reads do not need a workspace');
    } },
  }, async machine => {
    const source = { kind: 'artifact', artifactId: machine.artifactId, revision: '1' };
    const sealed = await machine.sealAction('action.invoke', { action: OFFICE_ACTION_REFS.inspect, input: { source } },
      'use', projected ? {} : { withoutRequesterContext: true });
    const result = await machine.deliver(sealed);
    if (!projected) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'not_authenticated' });

      // Exercise the real plugin-to-Artifact gate even if an earlier root gate refuses.
      if (!machine.runtimeRegistry) throw new Error('Expected the published plugin registry');
      const nested = await executeContributedAction({
        runtimeRegistry: machine.runtimeRegistry,
        actionId: buildQualifiedPluginContributionKey(OFFICE_ACTION_REFS.inspect),
        input: { source },
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
        approvalContext: {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          runtimeAccountId: requesterId, serverIdentityId: homeId,
          externalActionTarget: { kind: 'machine', machineId },
          externalActionExecutionAuthorization: sealed.authorization,
        },
        context: { surface: 'ui', invocationSurface: 'ui' },
      });
      expect(nested, JSON.stringify(nested)).toMatchObject({
        matched: true, result: { ok: true, result: {
          kind: 'review', state: 'could_not_check', code: 'requester_account_material_unavailable',
        } },
      });
      expect(readers).toEqual([]);
      return;
    }
    if (code) {
      expect(result, JSON.stringify({ result, readers })).toMatchObject({
        ok: true, result: { kind: 'review', state: 'could_not_check', code },
      });
    } else {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'no_review' } });
    }
    expect(readers.length).toBeGreaterThan(0);
    expect(new Set(readers)).toEqual(new Set([requesterId]));
  });
});

it('lets the Restricted guest’s Agent inspect its Session checkout, with edit confirmation and no settlement', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'guest-office-session-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const workspaceId = 'guest-session-workspace';
  const sessionId = 'guest-session';
  const source = { kind: 'workspaceFile', machineId, workspaceId, path: 'report.pptx' } as const;
  const path = join(folder, source.path);
  const bytes = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/b.pptx', import.meta.url));
  await writeFile(path, bytes);
  const row = createPlainProjectAccountRefRow({ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 });
  await onAnotherPersonsMachine({
    mode: 'plain', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [DOCUMENT_PREVIEWS_PLUGIN_ID],
      openWorktreeCheckout: ({ rootPath, signal }) =>
        openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY }) },
    homeRoutes(app) {
      app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, async (request, reply) => {
        expect(readAccountIdFromToken(request.headers.authorization?.replace(/^Bearer /, '') ?? '')).toBe(requesterId);
        const response = projectAccountRowsReadHttpResponse([row], request.url, request.body);
        return reply.code(response.status).send(response.data);
      });
    },
  }, async machine => {
    const page = await machine.sealAction('action.invoke', { action: OFFICE_ACTION_REFS.inspect, input: { source } },
      'use', { restrictedTarget: true });
    expect(await machine.deliver(page)).toMatchObject({ ok: false, errorCode: 'access_denied' });

    const session = await machine.prepareGuestSession(sessionId);
    try {
      if (!machine.runtimeRegistry) throw new Error('Expected the published plugin registry');
      const actionsSettings = normalizeActionsSettingsV1({ v: 1, actions: {} });
      const invoke = async (action: typeof OFFICE_ACTION_REFS[keyof typeof OFFICE_ACTION_REFS], input: object) =>
        executeContributedAction({
          runtimeRegistry: machine.runtimeRegistry, actionId: buildQualifiedPluginContributionKey(action), input, actionsSettings,
          approvalContext: {
            surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            defaultSessionId: sessionId, defaultSessionMachineId: machineId, runtimeAccountId: requesterId,
            serverId: session.serverId, serverIdentityId: homeId, requesterSessionBootstrap: session.bootstrap, machineAdmission: session.admission,
          },
          context: { surface: 'agent', invocationSurface: 'agent', defaultSessionId: sessionId },
        });
      const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
      const address = { v: 1, source, place, sha256: createHash('sha256').update(bytes).digest('hex'), label: 'Picture 1' };
      const inspected = await invoke(OFFICE_ACTION_REFS.inspect, { address });
      expect(inspected, JSON.stringify(inspected)).toMatchObject({ matched: true, result: { ok: true, result: { kind: 'inspected' } } });
      if (!inspected.matched || !inspected.result.ok) throw new Error('Expected the inspected picture');
      const output = inspected.result.result as { operationPlace: unknown };
      const edit = await invoke(OFFICE_ACTION_REFS.edit, { address,
        operations: [{ kind: 'replacePicture', place: output.operationPlace, description: 'An Agent suggested a description' }] });
      // This Session fixture has no approval receiver. The real confirmation gate must still stop the edit.
      expect(edit, JSON.stringify(edit)).toMatchObject({ matched: true, result: {
        ok: false, errorCode: 'plugin_action_current_intent_unavailable', actionHandlerInvocation: 'notStarted',
      } });
      const settle = await invoke(OFFICE_ACTION_REFS.settle, { changeId: randomUUID(), operation: { kind: 'keep' } });
      expect(settle, JSON.stringify(settle)).toMatchObject({ matched: true, result: { ok: false, errorCode: expect.stringMatching(/^(present_user_required|plugin_action_unavailable)$/) } });
      expect(await readFile(path)).toEqual(bytes);
    } finally {
      await session.cleanup();
    }
  });
});

it('opens an encrypted Full Use guest checkout without letting the guest inspect or settle the owner’s change', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'guest-office-pages-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const workspaceId = 'office-guest-workspace';
  const source = { kind: 'workspaceFile', machineId, workspaceId, path: 'report.pptx' } as const;
  const path = join(folder, source.path);
  const bytes = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/b.pptx', import.meta.url));
  await writeFile(path, bytes);
  const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  const openFilesystem = (rootPath: string, signal?: AbortSignal) =>
    openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  const checkout = await openFilesystem(folder);
  if (!checkout) throw new Error('Temporary checkout unavailable');

  await onAnotherPersonsMachine({
    mode: 'e2ee', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [DOCUMENT_PREVIEWS_PLUGIN_ID],
      openWorktreeCheckout: ({ rootPath, signal }) => openFilesystem(rootPath, signal) },
  }, async machine => {
    const stage = join(resolvePluginStorePaths({ happyHomeDir: machine.pluginHome }).storageDir,
      DOCUMENT_PREVIEWS_PLUGIN_ID, 'fs', 'office');
    const unavailable = createUnavailablePluginServices();
    const services = createUnavailablePluginServices({ bindings: {
      fs: { ...unavailable.fs, getPluginDataDirectory: async () => stage },
      worktreeEnvironment: {
        admitCheckout: async () => checkout,
        readDotenv: async () => { throw new Error('Unexpected worktree dotenv read'); },
        listDotenv: async () => { throw new Error('Unexpected worktree dotenv listing'); },
      },
      logger: { ...unavailable.logger, warn() {} },
    } });
    const ownerContext: PluginInvocationContext = {
      plugin: { id: OFFICE_ACTION_REFS.edit.pluginId, version: '0.0.0-test' },
      contribution: { id: OFFICE_ACTION_REFS.edit.localId, qualifiedId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit) },
      surface: 'ui', invokedAtMs: Date.now(),
      requesterAccount: { accountId: custodianId }, services, signal: new AbortController().signal,
    };
    const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
    const picture = await inspectPptxPicture({ bytes, place });
    if (!picture.replaceable) throw new Error('Expected the first picture to be editable');
    const operationPlace = { format: place.format, shapeId: place.shapeId, slideNumber: 1, picture: picture.name };
    const edit = (sha256: string, description: string) => ({
      address: { v: 1, source, place, sha256, label: 'Picture 1' },
      operations: [{ kind: 'replacePicture', place: operationPlace, description }],
    });
    const owner = await editOffice(OfficeEditInputSchema.parse(edit(digest(bytes), 'The owner’s description')), ownerContext);
    if (owner.kind !== 'edited') throw new Error('Expected the owner to leave a change');
    const { changeId } = owner.change;
    const expected = await readFile(path);
    expect(expected).not.toEqual(bytes);
    const ownerReview = join(stage, digest(Buffer.from(custodianId)), changeId, 'change.json');
    const savedReview = await readFile(ownerReview);
    const invoke = async (action: typeof OFFICE_ACTION_REFS[keyof typeof OFFICE_ACTION_REFS], operand: object) => {
      const request = { action, input: operand };
      const scope = readProjectRequestRowsScopeV1('action.invoke', request, machineId);
      const projectRows = scope?.kind === 'checkouts' ? selectProjectRequestRowsV1({
        workspaceRefs: [{ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 }],
        organizations: [],
      }, machineId, scope.workspaceIds) : undefined;
      return machine.deliver(await machine.sealAction('action.invoke', request, 'use', { projectRows }));
    };

    const byFile = await invoke(OFFICE_ACTION_REFS.inspect, { source, observedSha256: digest(expected) });
    expect(byFile, JSON.stringify(byFile)).toMatchObject({ ok: true, result: { kind: 'no_review' } });
    expect(await invoke(OFFICE_ACTION_REFS.inspect, { changeId })).toMatchObject({ ok: true, result: { kind: 'no_review' } });
    expect(await invoke(OFFICE_ACTION_REFS.settle, { changeId, source, operation: { kind: 'undo' } })).toMatchObject({
      ok: false, errorCode: 'office_change_not_found',
    });
    expect(await readFile(path)).toEqual(expected);
    expect(await readFile(ownerReview)).toEqual(savedReview);

    const change = randomUUID();
    const guestPicture = await inspectPptxPicture({ bytes: expected, place });
    if (!guestPicture.replaceable) throw new Error('Expected the guest to see the picture');
    const newImage = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/new.png', import.meta.url));
    const editRequest = { ...edit(digest(expected), 'The guest’s description'), changeId: change,
      operations: [{ kind: 'replacePicture', place: { ...operationPlace, picture: guestPicture.name },
        image: { kind: 'sent', base64: newImage.toString('base64') } }] };
    const guestEdit = await invoke(OFFICE_ACTION_REFS.edit, editRequest);
    expect(guestEdit, JSON.stringify(guestEdit)).toMatchObject({ ok: true, result: { kind: 'edited', change: { changeId: change } } });
    expect(await readFile(path)).not.toEqual(expected);

    // Keep an existing Word change in the guest’s private store. The read uses the retained
    // pair and the live file, without invoking the Word editor as part of this fixture.
    const word = { ...source, path: 'report.docx' };
    const wordChangeId = randomUUID();
    const wordBefore = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/word-section-marks.docx', import.meta.url));
    const wordAfter = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/word-native-section-loss.docx', import.meta.url));
    const wordStage = join(stage, digest(Buffer.from(requesterId)), wordChangeId);
    await mkdir(wordStage, { recursive: true });
    await writeFile(join(folder, word.path), wordAfter);
    await writeFile(join(wordStage, 'before.docx'), wordBefore);
    await writeFile(join(wordStage, 'kept.json'), JSON.stringify({
      changeId: wordChangeId, source: word, before: { sha256: digest(wordBefore) }, after: { sha256: digest(wordAfter) },
      changes: [{ place: { format: 'docx', paragraph: 0, text: 'Before' }, label: 'Paragraph 1', before: 'Before', after: 'After' }], consequences: [], notices: [],
    }));
    const wordReview = await invoke(OFFICE_ACTION_REFS.inspect, { source: word, changeId: wordChangeId, observedSha256: digest(wordAfter) });
    expect(wordReview, JSON.stringify(wordReview)).toMatchObject({ ok: true, result: { trackedCopy: { changeId: wordChangeId } } });

    // A caller can name the row but cannot redirect these reads to the submitted path.
    const hint = { ...source, path: 'unused-row-hint.docx' };
    const before = await invoke(OFFICE_ACTION_REFS.inspect, { changeId: change, pictureBefore: place, source: hint });
    expect.soft(before, JSON.stringify(before).slice(0, 400)).toMatchObject({ ok: true, result: { kind: 'picture_before',
      contentType: guestPicture.image.contentType, base64: Buffer.from(guestPicture.image.bytes).toString('base64') } });
    const pair = await invoke(OFFICE_ACTION_REFS.inspect, {
      changeId: wordChangeId, copyPair: { afterSha256: digest(wordAfter) }, source: hint,
    });
    expect.soft(pair, JSON.stringify(pair).slice(0, 400)).toMatchObject({ ok: true, result: { kind: 'docx_copy_pair',
      beforeBase64: wordBefore.toString('base64'), afterBase64: wordAfter.toString('base64') } });

    const kept = await invoke(OFFICE_ACTION_REFS.settle, { changeId: change, source, operation: { kind: 'keep' } });
    expect(kept, JSON.stringify(kept)).toMatchObject({
      ok: true, result: { kind: 'kept' },
    });
    expect(await readFile(ownerReview)).toEqual(savedReview);
  });
});

it('writes and undoes a kept presentation in the plain guest’s Artifact History', async () => {
  const artifactId = 'guest-deck';
  const original = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/b.pptx', import.meta.url));
  const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  const firstBlob = randomUUID();
  const firstHeader = encodePlainArtifactStoredContent({ title: 'Guest.pptx' });
  const firstBody = encodePlainArtifactStoredContent({ body: {
    blobId: firstBlob, mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    sizeBytes: original.length, sha256: digest(original),
  } });
  const blobs = new Map<string, Buffer>([[firstBlob, original]]);
  const writes: string[] = [];
  let currentBlob: string = firstBlob;
  await onAnotherPersonsMachine({
    mode: 'plain', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [DOCUMENT_PREVIEWS_PLUGIN_ID] },
    homeRoutes(app, artifacts) {
      artifacts.seed(artifactId, firstHeader, firstBody);
      const current = artifacts.read(artifactId)!;
      app.addHook('onRequest', async (request, reply) => {
        if (!request.url.startsWith('/v1/artifacts/')) return;
        const actor = readAccountIdFromToken(request.headers.authorization?.replace(/^Bearer /, '') ?? '');
        if (actor !== requesterId) return reply.code(403).send({ error: 'wrong Account' });
      });
      app.get<{ Params: { blobId: string } }>(`/v1/artifacts/${artifactId}/blobs/:blobId`, async ({ params }, reply) => {
        const bytes = blobs.get(params.blobId);
        return bytes ? { blobId: params.blobId, content: { t: 'plain', v: bytes.toString('base64') } }
          : reply.code(404).send({ error: 'not_found' });
      });
      app.get(`/v1/artifacts/${artifactId}/revisions/1`, async () => ({
        bodyVersion: 1, body: firstBody, createdAt: 1, sizeBytes: firstBody.length,
      }));
      // The HTTP adapter serializes a Buffer as JSON before it reaches Fastify.
      app.addContentTypeParser(ARTIFACT_UPLOAD_CONTENT_TYPE_V1, { parseAs: 'buffer' }, (_request, body, done) => {
        const serialized = JSON.parse(body.toString()) as { type: 'Buffer'; data: number[] };
        done(null, Buffer.from(serialized.data));
      });
      app.post<{ Body: Buffer }>(ARTIFACT_UPLOAD_PATH_V1, async (request, reply) => {
        const frame = request.body;
        const split = frame.indexOf(10);
        const upload = decodeArtifactUploadMetadataV1(frame.subarray(0, split));
        if (upload.kind !== 'update' || upload.artifactId !== artifactId || upload.t !== 'plain'
          || upload.expectedHeaderVersion !== current.headerVersion || upload.expectedBodyVersion !== current.bodyVersion) {
          return reply.code(409).send({ success: false, error: 'version-mismatch' });
        }
        const stored = decodePlainArtifactStoredContent(upload.body) as { body: unknown };
        const reference = ArtifactBlobReferenceV1Schema.parse(stored.body);
        const bytes = frame.subarray(split + 1);
        expect(reference).toMatchObject({ blobId: upload.blobId, sha256: digest(bytes), sizeBytes: bytes.length });
        currentBlob = reference.blobId;
        blobs.set(currentBlob, bytes);
        Object.assign(current, { header: upload.header, body: upload.body, provenance: upload.provenance,
          provenanceDataEncryptionKey: upload.provenanceDataEncryptionKey, headerVersion: 2, bodyVersion: 2 });
        writes.push(request.url);
        return { success: true, headerVersion: 2, bodyVersion: 2 };
      });
      app.post<{ Body: { expectedHeaderVersion: number; expectedBodyVersion: number; header: string } }>(
        `/v1/artifacts/${artifactId}/revisions/1/restore`, async (request, reply) => {
          const { header, expectedHeaderVersion, expectedBodyVersion } = request.body;
          if (expectedHeaderVersion !== current.headerVersion || expectedBodyVersion !== current.bodyVersion) {
            return reply.code(409).send({ success: false, error: 'version-mismatch' });
          }
          currentBlob = firstBlob;
          Object.assign(current, { header, body: firstBody, headerVersion: 3, bodyVersion: 3 });
          writes.push(request.url);
          return { success: true, headerVersion: 3, bodyVersion: 3 };
        });
    },
  }, async machine => {
    const source = { kind: 'artifact', artifactId, revision: '1' } as const;
    const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
    const invoke = async (action: typeof OFFICE_ACTION_REFS[keyof typeof OFFICE_ACTION_REFS], operand: object) =>
      machine.deliver(await machine.sealAction('action.invoke', { action, input: operand }, 'use'));
    const address = { v: 1, source, place, sha256: digest(original), label: 'Picture 1' };
    const inspected = await invoke(OFFICE_ACTION_REFS.inspect, { address });
    expect(inspected, JSON.stringify(inspected)).toMatchObject({ ok: true, result: { kind: 'inspected' } });
    const output = inspected as { result: { operationPlace: unknown } };
    const changeId = randomUUID();
    const edited = await invoke(OFFICE_ACTION_REFS.edit, { address, changeId,
      operations: [{ kind: 'replacePicture', place: output.result.operationPlace, description: 'A guest changed the picture description' }],
    });
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true, result: { kind: 'edited', change: { changeId, after: { revision: '2' } } } });
    const saved = await inspectPptxPicture({ bytes: blobs.get(currentBlob)!, place });
    expect(saved).toMatchObject({ description: 'A guest changed the picture description' });
    const undone = await invoke(OFFICE_ACTION_REFS.settle, { changeId, operation: { kind: 'undo' } });
    expect(undone, JSON.stringify(undone)).toMatchObject({ ok: true, result: { kind: 'undone', change: { source: { revision: '3' } } } });
    expect(blobs.get(currentBlob)).toEqual(original);
    expect(writes).toEqual([ARTIFACT_UPLOAD_PATH_V1, `/v1/artifacts/${artifactId}/revisions/1/restore`]);
  });
});
