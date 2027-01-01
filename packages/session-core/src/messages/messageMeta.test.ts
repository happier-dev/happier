import { describe, it, expect } from 'vitest';
import {
    buildProtectedSessionInputTextRecordV1,
    buildTrustedHostSessionInputAdmissionV1,
    projectSettledSessionInputMeta,
    settleSessionInputRequest,
    SESSION_MESSAGE_PROVENANCE_META_KEY,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { readPublishedSessionTranscript } from '../transcript/publishedTranscript.js';
import { isHostSentInput, isHostWrittenInput } from './hostAuthoredInput.js';
import { buildOutgoingMessageMeta } from "./messageMeta.js";

describe('host-authored input', () => {
    const localId = deriveManagerNoticeLocalId({ sessionId: 'child', version: 1, managerSessionId: null });
    const admission = buildTrustedHostSessionInputAdmissionV1('agent');
    const pending = buildProtectedSessionInputTextRecordV1({ text: 'You were detached from your manager.', admission });
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' };
    const authority = settleSessionInputRequest({ request: admission.request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
    const deliveredMeta = projectSettledSessionInputMeta({
        meta: pending.meta, request: admission.request, authority, inputAdmissionReceipt,
    });

    it('recognizes the real manager notice with its waiting request or delivered authority', () => {
        for (const meta of [pending.meta, deliveredMeta]) {
            expect(isHostSentInput({ localId, meta }, undefined)).toBe(true);
            expect(isHostWrittenInput({ localId, meta }, undefined, undefined)).toBe(true);
        }
    });

    it.each([
        undefined,
        { [SESSION_MESSAGE_PROVENANCE_META_KEY]: { v: 1, kind: 'happierSession', sourceSessionId: 'lead', via: 'mcp' } },
        { ...deliveredMeta, sentFrom: 'web' },
    ])('preserves ordinary words with a notice id in the published transcript (%j)', (meta) => {
        const raw = { ...pending, content: { type: 'text', text: 'Please continue with the review.' }, meta };
        const transcript = readPublishedSessionTranscript([{ id: 'ordinary', seq: 1, localId, createdAt: 1, raw }]);
        expect(transcript.messages).toMatchObject([{ kind: 'user-text', text: raw.content.text }]);
    });

    it('keeps the delivered manager prompt out of the published transcript', () => {
        const raw = { ...pending, meta: deliveredMeta };
        const transcript = readPublishedSessionTranscript([{ id: 'notice', seq: 1, localId, createdAt: 1, raw }]);
        expect(transcript.normalizedMessages).toHaveLength(1);
        expect(transcript.messages).toEqual([]);
    });
});

describe('buildOutgoingMessageMeta', () => {
    it('does not include model fields by default', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'default',
            appendSystemPrompt: 'PROMPT',
        });

        expect(meta.source).toBe('ui');
        expect(meta.sentFrom).toBe('web');
        expect(meta.permissionMode).toBe('default');
        expect(meta.appendSystemPrompt).toBe('PROMPT');
        expect('model' in meta).toBe(false);
        expect('fallbackModel' in meta).toBe(false);
    });

    it('includes model when explicitly provided', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'default',
            model: 'gemini-2.5-pro',
            appendSystemPrompt: 'PROMPT',
        });

        expect(meta.source).toBe('ui');
        expect(meta.model).toBe('gemini-2.5-pro');
        expect('model' in meta).toBe(true);
    });

    it('includes displayText when explicitly provided (including empty string)', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'default',
            appendSystemPrompt: 'PROMPT',
            displayText: '',
        });

        expect(meta.source).toBe('ui');
        expect('displayText' in meta).toBe(true);
        expect(meta.displayText).toBe('');
    });

    it('includes fallbackModel when explicitly provided', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'default',
            appendSystemPrompt: 'PROMPT',
            fallbackModel: 'gemini-2.5-flash',
        });

        expect(meta.source).toBe('ui');
        expect('fallbackModel' in meta).toBe(true);
        expect(meta.fallbackModel).toBe('gemini-2.5-flash');
    });

    it('normalizes legacy provider permission tokens to canonical intents', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'acceptEdits' as any,
            appendSystemPrompt: 'PROMPT',
        });

        expect(meta.permissionMode).toBe('safe-yolo');
    });

    it('falls back to default permission mode for unknown tokens', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'unknown-mode' as any,
            appendSystemPrompt: 'PROMPT',
        });

        expect(meta.permissionMode).toBe('default');
    });

    it('omits appendSystemPrompt when undefined', () => {
        const meta = buildOutgoingMessageMeta({
            sentFrom: 'web',
            permissionMode: 'default',
            appendSystemPrompt: undefined,
        });

        expect(Object.prototype.hasOwnProperty.call(meta, 'appendSystemPrompt')).toBe(false);
    });
});
