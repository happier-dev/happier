import { Readable } from 'node:stream';
import { rm } from 'node:fs/promises';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod/mini';
import { bindWorkflowRunFilmHttpPathV1, WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH, WORKFLOW_RUN_FILM_CONTENT_TYPE_V1, WORKFLOW_RUN_FILM_HTTP_PATH, WorkflowRunFilmUploadV1Schema,
    WORKFLOW_RUN_FILE_CANCEL_CONVERSION_HTTP_PATH, WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH,
    WorkflowRunFileUploadSegmentV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { decodeBinaryUploadMetadataV1, readBinaryUploadFrameV1, BinaryUploadFrameErrorV1 } from '@happier-dev/transfers';
import { createTransferSessionLifecycle, readFiniteTransferConfig, TransferSessionStore } from '@happier-dev/transfers/node';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import { requireNonMachinePresentUserSignIn } from '@/app/api/utils/requirePresentUser';
import { cancelWorkflowRunFileConversion, stageWorkflowRunFileConversion } from '@/app/workflows/workflowRunFileEncryptionConversion';
import { inspectWorkflowRunFilmUpload, writeWorkflowRunFilm, type WorkflowRunFilmWriteResult } from '@/app/workflows/workflowRunFileService';
import { WorkflowStoredContentError } from '@/app/workflows/runs/storedContent';
import { readArtifactPrivateStorageHttpRefusal } from '@/app/artifacts/artifactMutationHttpResponse';
import type { Fastify } from '../../types';
import { resolveWorkflowAutomationWorkerPublisher, type AutomationWorkerPublisherDependencies } from './automationWorkerPublisher';

type StagedBytes = Readonly<{ tempPath: string; sizeBytes: number; sha256: string }>;

export function registerWorkflowRunFilmUpload(app: Fastify, dependencies: AutomationWorkerPublisherDependencies): void {
    app.register(async plugin => {
        // A registered scope does not inherit the parent's schema type provider.
        const scoped = plugin.withTypeProvider<ZodTypeProvider>();
        const { ttlMs, chunkSizeBytes } = readFiniteTransferConfig(process.env);
        const store = new TransferSessionStore({ ttlMs });
        const lifecycle = createTransferSessionLifecycle({ store, chunkSizeBytes });
        scoped.addHook('onClose', async () => { await store.dispose(); });
        scoped.addContentTypeParser(WORKFLOW_RUN_FILM_CONTENT_TYPE_V1, (_request, payload, done) => done(null, payload));
        const params = z.strictObject({ runId: z.string().check(z.minLength(1)), invocationId: z.string().check(z.minLength(1)) });
        scoped.get(WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH,
            async () => ({ workflowRunFilm: 1, workflowRunOnStop: 1 }));
        const stageSegment = async (target: Readonly<{ accountId: string; fileId: string; storedSizeBytes: number }>,
            chunks: AsyncIterable<Uint8Array>, capture: (bytes: StagedBytes) => void) => {
            const session = await lifecycle.openUploadTransferSession({ target: {
                destPath: target.accountId, destDisplayPath: target.fileId, overwrite: false, expectedSizeBytes: target.storedSizeBytes,
                finalizeUpload: async ({ tempPath, sizeBytes, sha256 }) => {
                    capture({ tempPath, sizeBytes, sha256 });
                    return { success: true, path: target.fileId, sizeBytes };
                },
            } });
            const release = store.beginUploadSessionOperation(session.uploadId)?.release;
            try {
                let index = 0;
                for await (const chunk of chunks) {
                    for (let offset = 0; offset < chunk.length; offset += chunkSizeBytes) {
                        const result = await lifecycle.writeUploadTransferChunk({ uploadId: session.uploadId, index: index++,
                            contentBytes: chunk.subarray(offset, offset + chunkSizeBytes) });
                        if (!result.success) throw new Error('Run file upload chunk refused');
                    }
                }
                if (!(await lifecycle.finalizeUploadTransferSession(session)).success) throw new Error('Run file upload incomplete');
            } finally {
                release?.();
                await discardAfterRefusal(async () => { await lifecycle.abortUploadTransferSession(session); });
            }
        };
        scoped.post(WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH, {
            preHandler: [scoped.authenticate, requireNonMachinePresentUserSignIn],
            schema: { params: z.strictObject({ runId: z.string().check(z.minLength(1)), fileId: z.uuid() }) },
        }, async (request, reply) => {
            if (!(request.body instanceof Readable)) return reply.code(415).send({ error: 'invalid_input' });
            const { runId, fileId } = request.params;
            let storedSizeBytes = 0;
            let staged: StagedBytes | undefined;
            try {
                const metadata = await readBinaryUploadFrameV1(request.body, {
                    metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
                    decodeMetadata: bytes => WorkflowRunFileUploadSegmentV1Schema.parse(decodeBinaryUploadMetadataV1(bytes)),
                    onMetadata: async value => {
                        storedSizeBytes = value.storedSizeBytes;
                        return [value];
                    },
                    onSegment: async (_index, chunks) => {
                        await stageSegment({ accountId: request.userId, fileId, storedSizeBytes },
                            chunks, bytes => { staged = bytes; });
                    },
                });
                if (!staged) return reply.code(400).send({ error: 'invalid_input' });
                const result = await stageWorkflowRunFileConversion({ accountId: request.userId, runId, fileId,
                    content: { t: metadata.t, staged } });
                return result ? reply.send(result) : reply.code(404).send({ error: 'content_unavailable' });
            } catch (error) {
                if (readArtifactPrivateStorageHttpRefusal(error)) return reply.code(503).send({ error: 'storage_unavailable' });
                if (error instanceof BinaryUploadFrameErrorV1) return reply.code(413).send({ error: 'storage_unavailable' });
                return reply.code(400).send({ error: 'invalid_input' });
            } finally {
                const file = staged;
                if (file) await discardAfterRefusal(() => rm(file.tempPath, { force: true }));
            }
        });
        scoped.delete(WORKFLOW_RUN_FILE_CANCEL_CONVERSION_HTTP_PATH, {
            preHandler: [scoped.authenticate, requireNonMachinePresentUserSignIn],
            schema: { params: z.strictObject({ uploadId: z.uuid() }) },
        }, async (request, reply) => {
            await cancelWorkflowRunFileConversion(request.userId, request.params.uploadId);
            return reply.code(204).send();
        });
        scoped.post(WORKFLOW_RUN_FILM_HTTP_PATH, { schema: { params } }, async (request, reply) => {
            if (!(request.body instanceof Readable)) return reply.code(415).send({ error: 'invalid_input' });
            const { runId, invocationId } = request.params;
            const path = bindWorkflowRunFilmHttpPathV1(runId, invocationId);
            const sendFilmResult = (result: WorkflowRunFilmWriteResult) => {
                switch (result) {
                    case 'saved': return reply.send({ saved: true });
                    case 'quota_exceeded': return reply.code(413).send({ error: result });
                    case 'storage_unavailable': return reply.code(503).send({ error: result });
                    case 'invalid_input': return reply.code(400).send({ error: result });
                }
            };
            let staged: StagedBytes | undefined;
            try {
                const upload = await readBinaryUploadFrameV1(request.body, {
                    metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
                    decodeMetadata: bytes => {
                        request.body = decodeBinaryUploadMetadataV1(bytes);
                        return WorkflowRunFilmUploadV1Schema.parse(request.body);
                    },
                    onMetadata: async value => {
                        await scoped.authenticate(request, reply);
                        if (!reply.sent) {
                            const publisher = request.restrictedMachineRunAdmission?.publisher ?? await resolveWorkflowAutomationWorkerPublisher({
                                dependencies, accountId: request.userId, request, path, runId,
                                machineId: value.publisherMachineId,
                            });
                            if (!publisher) await reply.code(401).send(null);
                        }
                        if (reply.sent) throw new Error('Film upload authentication refused');
                        const result = await inspectWorkflowRunFilmUpload({ runId, invocationId, accountId: request.userId, upload: value });
                        if (result !== 'admitted') {
                            await sendFilmResult(result);
                            throw new Error('Film upload settled at metadata');
                        }
                        return value.file ? [value.file] : [];
                    },
                    onSegment: async (_index, chunks) => {
                        const { file } = WorkflowRunFilmUploadV1Schema.parse(request.body);
                        if (!file) throw new Error('Film upload segment is missing');
                        await stageSegment({ accountId: request.userId, fileId: file.id, storedSizeBytes: file.storedSizeBytes },
                            chunks, bytes => { staged = bytes; });
                    },
                });
                return sendFilmResult(await writeWorkflowRunFilm({ runId, invocationId, accountId: request.userId, upload }, staged));
            } catch (error) {
                if (reply.sent) return;
                const storage = readArtifactPrivateStorageHttpRefusal(error);
                if (storage || (error instanceof WorkflowStoredContentError && error.code === 'content_unavailable')) {
                    return reply.code(503).send({ error: 'storage_unavailable' });
                }
                if (error instanceof BinaryUploadFrameErrorV1) return reply.code(413).send({ error: 'storage_unavailable' });
                return reply.code(400).send({ error: 'invalid_input' });
            } finally {
                const file = staged;
                if (file) await discardAfterRefusal(() => rm(file.tempPath, { force: true }));
            }
        });
    });
}
