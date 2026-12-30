import { buildAttachmentMessageMeta, buildUploadedAttachment } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { PortableComposerAttachmentV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { SessionMediaMessageMetaV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { SessionTurnV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import type { Message } from '@happier-dev/session-core/messages';
import { describe, expect, it } from 'vitest';

import { readRepeatResultSources } from './repeatResultSources';

const shop = PortableComposerAttachmentV1Schema.parse({
    v: 1,
    instanceId: 'shop-source',
    attachment: { pluginId: 'example.commerce', localId: 'store' },
    key: 'main-store',
    value: { storeId: 'main' },
    presentation: { label: 'Main store', icon: 'database', typeLabel: 'Store' },
});

const file = PortableComposerAttachmentV1Schema.parse({
    v: 1,
    instanceId: 'stock-source',
    attachment: { pluginId: 'example.storage', localId: 'file' },
    key: 'stock-file',
    value: { fileId: 'stock' },
    presentation: { label: 'Stock ledger.csv', typeLabel: 'File' },
});

const childRef = 'b559d6d3-cd30-4508-a9ba-4c7521a597a7';

const turn = SessionTurnV1Schema.parse({
    turnId: 'monthly-turn',
    status: 'completed',
    startedAt: 1,
    updatedAt: 2,
    transcriptAnchors: { startUserMessageSeq: 10, userMessageSeqs: [12], startSeqInclusive: 10, endSeqInclusive: 13 },
});

function userMessage(seq: number, meta?: Message['meta']): Message {
    return {
        kind: 'user-text',
        id: `message-${seq}`,
        localId: null,
        seq,
        createdAt: seq,
        text: 'Read an unrecorded shop and unrecorded.csv.',
        ...(meta ? { meta } : {}),
    };
}

function fileMeta(name: string) {
    return buildAttachmentMessageMeta([buildUploadedAttachment({
        id: 'report-file',
        name,
        path: '.happier/uploads/report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 32,
    })]);
}

function sessionImage(id: string, name: string, role: 'input' | 'output') {
    return {
        id,
        name,
        role,
        category: role === 'input' ? 'attachment' : 'generated',
        mediaKind: 'image',
        mimeType: 'image/png',
        path: `.happier/uploads/${id}.png`,
        sizeBytes: 32,
        origin: { source: role === 'input' ? 'user-upload' : 'provider-generated' },
    };
}

describe('readRepeatResultSources', () => {
    it('projects named composer attachments from the accepted Workflow and its frozen child', () => {
        const definition = WorkflowDefinitionV1Schema.parse({
            version: 1,
            blocks: [{
                kind: 'group',
                id: 'review',
                body: [{
                    kind: 'step',
                    id: 'read-store',
                    document: { text: 'Read this shop and unrecorded.csv.', attachments: [shop] },
                }, { kind: 'workflow', id: 'child', workflowRef: childRef, input: {} }],
            }],
        });
        const child = WorkflowDefinitionV1Schema.parse({
            version: 1,
            blocks: [{
                kind: 'step',
                id: 'read-stock',
                document: { text: 'Read stock.', attachments: [file] },
            }],
        });

        expect(readRepeatResultSources({
            kind: 'workflow_run',
            run: {
                definition,
                acceptedContext: {
                    inputs: { connection: { name: 'Unrecorded shop', pluginId: 'example.unrecorded' } },
                    frozenChildren: { [childRef]: child },
                },
            },
        })).toEqual([
            { name: 'Main store', icon: 'database', pluginId: 'example.commerce' },
            { name: 'Stock ledger.csv', pluginId: 'example.storage' },
        ]);
    });

    it('reads uploads, named media, and composer records from only the turn’s anchored user messages', () => {
        const media = SessionMediaMessageMetaV1Schema.parse({
            kind: 'session_media.v1',
            payload: { media: [
                sessionImage('standalone', 'Receipt photo.png', 'input'),
                sessionImage('composer', 'Carrier for shop attachment.png', 'input'),
                sessionImage('generated', 'Generated chart.png', 'output'),
            ] },
        });

        expect(readRepeatResultSources({
            kind: 'session_turn',
            turn,
            messages: [
                userMessage(10, fileMeta('Receipt.pdf')),
                userMessage(11, fileMeta('Queued for another turn.pdf')),
                userMessage(12, {
                    happier: media,
                    happierStructuredInputV1: {
                        v: 1,
                        composerAttachments: [{ ...shop, content: { kind: 'sessionMedia', mediaId: 'composer' } }],
                    },
                }),
            ],
        })).toEqual([
            { name: 'Receipt.pdf', icon: 'file' },
            { name: 'Main store', icon: 'database', pluginId: 'example.commerce' },
            { name: 'Receipt photo.png', icon: 'file' },
        ]);
    });

    it('returns an empty list when no recorded input is available', () => {
        expect(readRepeatResultSources()).toEqual([]);
        expect(readRepeatResultSources({
            kind: 'session_turn',
            turn,
            messages: [userMessage(10), userMessage(11, fileMeta('Not part of this turn.pdf'))],
        })).toEqual([]);
    });
});
