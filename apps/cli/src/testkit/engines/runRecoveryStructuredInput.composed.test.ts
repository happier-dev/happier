import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { buildMentionRefForKindV1, MENTION_KIND_V1, type HappierStructuredInputV1 } from '@happier-dev/protocol';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { withClaudeEngine } from '@/testkit/engines/claude';
import { withCodexEngine } from '@/testkit/engines/codex';
import { createRunParentSession, startRun } from '@/testkit/engines/host';

vi.mock('node:fs', async importOriginal => {
    const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
    return createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>());
});

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQazwCAAI8AWyGmJYeAAAAAElFTkSuQmCC', 'base64');
const sha256 = createHash('sha256').update(pixel).digest('hex');
const quote = 'The quoted review detail';

function screenshot(sessionId: string): NonNullable<HappierStructuredInputV1['browserContext']> {
    return {
        contexts: [{
            v: 1, contextId: 'screenshot', sourceViewId: 'browser', sourceAdapterKind: 'chromiumSidecar',
            fidelity: 'cdp', capturedAtMs: 1, navigationGeneration: 2, lifecycleState: 'available',
            redactionLevel: 'metadataOnly', kind: 'browserScreenshot',
            media: { mediaId: 'capture', mediaKind: 'image', width: 1, height: 1, sizeBytes: pixel.length,
                file: { sessionId, storage: 'session', path: `.happier/uploads/artifacts/${sessionId}/capture/screen.png`,
                    sha256, mimeType: 'image/png' } },
        }],
        attachments: [{
            v: 1, attachmentId: 'browser-attachment', contextId: 'screenshot', sourceViewId: 'browser',
            capturedNavigationGeneration: 2, currentNavigationGeneration: 2, state: 'available',
        }],
    };
}

it.each(['succeeded', 'failed'] as const)('sends a mention, a review quote and a screenshot once when a Session Run %s and is resumed', async prior => {
    await withCodexEngine(async engine => {
        const attached = createRunParentSession(engine);
        const sessionId = attached.session.sessionId;
        const path = join(engine.cwd, `.happier/uploads/artifacts/${sessionId}/capture/screen.png`);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, pixel);
        const run = await startRun(engine, 'First turn', {
            attached, bounded: 'resumable',
            resolveComposerAttachmentForDispatch: async ({ request }) => ({
                attachments: request.attachments.map(({ instanceId, value }) => ({
                    instanceId, status: 'ready' as const, context: value && typeof value === 'object' && !Array.isArray(value) ? String(value.comment) : '',
                })),
            }),
        });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
            if (prior === 'failed') engine.vendor.failTurn('First turn refused');
            else {
                await engine.vendor.say('First response');
                await engine.vendor.finishTurn();
            }
            await run.outcome().catch(() => undefined);
            await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: prior, lifecycle: { state: 'recoverable_with_input' } }));
            const submission = {
                localInputId: 'resume-with-context',
                structuredInput: {
                    v: 1,
                    mentions: [{ kind: MENTION_KIND_V1.session, ref: buildMentionRefForKindV1(MENTION_KIND_V1.session, 'release-session'),
                        token: '@Release plan', start: 0, end: 13 }],
                    composerAttachments: [{ v: 1, instanceId: 'review-quote', attachment: { pluginId: 'happier.review', localId: 'comment' },
                        key: 'quote', value: { comment: quote }, presentation: { label: 'Review', typeLabel: 'Comment' } }],
                    browserContext: screenshot(sessionId),
                } satisfies HappierStructuredInputV1,
            };
            const sent = await run.sendAppRun('@Release plan check this', true, submission);
            expect(sent.ok, sent.ok ? undefined : JSON.stringify(sent)).toBe(true);
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
            const input = JSON.stringify(engine.vendor.permissionRequests('turn/start').at(-1)?.input);
            expect(input.split('release-session')).toHaveLength(2);
            expect(input.split(quote)).toHaveLength(2);
            expect(input.split(`data:image/png;base64,${pixel.toString('base64')}`)).toHaveLength(2);
            await engine.vendor.say('Resumed response');
            await engine.vendor.finishTurn();
            await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'succeeded' }));
        } finally {
            await run.dispose();
        }
    });
}, 60_000);

it('sends a screenshot once to Claude when a finished Session Run is resumed', async () => {
    await withClaudeEngine(async engine => {
        const attached = createRunParentSession(engine);
        const sessionId = attached.session.sessionId;
        const path = join(engine.cwd, `.happier/uploads/artifacts/${sessionId}/capture/screen.png`);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, pixel);
        const run = await startRun(engine, 'First turn', { attached, bounded: 'resumable' });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
            await engine.vendor.say('First response');
            await engine.vendor.finishTurn();
            await run.outcome();
            await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'succeeded', lifecycle: { state: 'recoverable_with_input' } }));
            const sent = await run.sendAppRun('Please check the screenshot', true, {
                localInputId: 'claude-resume-with-screenshot',
                structuredInput: { v: 1, browserContext: screenshot(sessionId) },
            });
            expect(sent.ok, sent.ok ? undefined : JSON.stringify(sent)).toBe(true);
            const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pixel.toString('base64') } };
            await vi.waitFor(() => {
                const messages = engine.vendor.processes.flatMap(process => process.written);
                expect(JSON.stringify(messages).split(JSON.stringify(image))).toHaveLength(2);
            });
            await engine.vendor.say('Screenshot received');
            await engine.vendor.finishTurn();
            await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'succeeded' }));
        } finally {
            await run.dispose();
        }
    });
}, 60_000);

it('sends an issued file reference when a finished Session Run is resumed', async () => {
    await withCodexEngine(async engine => {
        const attached = createRunParentSession(engine);
        const uploads = new TransferSessionStore({ ttlMs: 60_000, expiryTrigger: 'owner' });
        const displayPath = '.happier/uploads/release-notes.txt';
        const filePath = join(engine.cwd, displayPath);
        const notes = 'Release notes';
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, notes);
        const handle = uploads.issueAttachment({ uploadId: 'release-notes', sessionId: attached.session.sessionId,
            filePath, displayPath, name: 'release-notes.txt', sizeBytes: Buffer.byteLength(notes) });
        const run = await startRun(engine, 'First turn', {
            attached, bounded: 'resumable', resolveSessionAttachment: handle => uploads.getIssuedAttachment(handle),
        });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
            await engine.vendor.say('First response');
            await engine.vendor.finishTurn();
            await run.outcome();
            const structuredInput = readHappierStructuredInputV1FromMeta({
                [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, sessionAttachments: [handle] },
            });
            expect(await run.sendAppRun('Please check the file', true, {
                localInputId: 'resume-with-file', structuredInput: structuredInput ?? undefined,
            })).toMatchObject({ ok: true });
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
            expect(JSON.stringify(engine.vendor.permissionRequests('turn/start').at(-1)?.input)).toContain(filePath);
        } finally {
            await run.dispose();
            await uploads.dispose();
        }
    });
}, 60_000);

it.each(['missing screenshot', 'unreadable upload', 'missing issued file'] as const)('refuses an attachment (%s) before the vendor sees the recovery message', async unavailable => {
    await withCodexEngine(async engine => {
        const attached = createRunParentSession(engine);
        const run = await startRun(engine, 'First turn', { attached, bounded: 'resumable' });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
            engine.vendor.failTurn('First turn refused');
            await run.outcome().catch(() => undefined);
            await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'failed', lifecycle: { state: 'recoverable_with_input' } }));
            const submission = {
                localInputId: 'unavailable-attachment',
                structuredInput: (unavailable === 'missing screenshot'
                    ? { v: 1, browserContext: screenshot(attached.session.sessionId) }
                    : unavailable === 'missing issued file'
                      ? { ...readHappierStructuredInputV1FromMeta({ [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: {
                          v: 1, sessionAttachments: [{ v: 1, sessionId: attached.session.sessionId, id: 'upload-1' }],
                      } }), v: 1 }
                      : { v: 1, imageInputs: [{ id: 'upload', kind: 'localImage', path: 'image.png', mimeType: 'image/png',
                        sha256, sizeBytes: pixel.length, provenance: { kind: 'sessionAttachmentUpload' } }] }) satisfies HappierStructuredInputV1,
            };
            expect(await run.sendAppRun('Please check the attachment', true, submission)).toMatchObject(unavailable === 'missing screenshot'
                ? { ok: false, errorCode: 'browser_media_unavailable' }
                : { ok: false, errorCode: 'session_structured_input_resolution_unavailable',
                    error: 'Send the recovery message without the attachment.' });
            expect(engine.vendor.prompts).toHaveLength(1);
            expect(run.readRunTranscriptSources().rows.some(row => row.localId === submission.localInputId)).toBe(false);
        } finally {
            await run.dispose();
        }
    });
}, 60_000);
