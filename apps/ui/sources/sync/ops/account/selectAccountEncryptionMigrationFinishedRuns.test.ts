import { describe, expect, it } from 'vitest';
import type { AccountEncryptionMigrateAutomationsDirective, AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { selectAccountEncryptionMigrationFinishedRuns } from './selectAccountEncryptionMigrationFinishedRuns';

type ConvertedRun = Extract<AccountEncryptionMigrateAutomationsDirective, { action: 'migrate' }>['runs'][number];

function run(runId: string): ConvertedRun {
    return {
        runId, expectedRunRevision: 1, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
        executionInputEnvelope: null, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null,
    };
}

describe('the Account encryption request body history budget', () => {
    it.each(['plain', 'e2ee'] as const)('leaves the oldest Runs in their prior form when converting to %s', async toMode => {
        const live = run('live');
        const newest = run('newest-é');
        const next = run('second-🚀');
        const oversized = run('third');
        const required = {
            expectedAccountVersion: 1, expectedSigningKeyFingerprint: null, expectedContentKeyFingerprint: null,
            expectedSettingsVersion: 1,
            connectedServices: { action: 'assert_empty' },
            automations: { action: 'migrate', templates: [], runs: [live] },
            machines: { action: 'assert_empty' }, todos: { action: 'assert_empty' }, artifacts: { action: 'assert_empty' },
            sessions: { action: 'assert_empty' }, reviewComments: { action: 'assert_empty' },
            sessionOrganization: { action: 'assert_empty' }, pets: { action: 'assert_empty' },
        } as const;
        const request: AccountEncryptionMigrateRequest = toMode === 'plain'
            ? { ...required, toMode, settingsContent: { t: 'plain', v: { fixture: '' } }, automations: { ...required.automations, runs: [live], templates: [] } }
            : { ...required, toMode, settingsContent: { t: 'encrypted', c: '' },
                automations: { ...required.automations, runs: [live], templates: [] },
                keyProof: { v: 1, publicKey: 'key', contentPublicKey: 'content', contentPublicKeySig: 'key-signature', signature: 'account-signature' } };
        const emptySettingsBody = {
            ...request, automations: { ...request.automations, runs: [live, newest, next],
                retainedFinishedRuns: { afterRunId: next.runId, count: 10 } },
        };
        // Account-wide content plus a JSON-escaped multibyte string leaves room for exactly two finished Runs.
        const padding = '"é';
        const bytes = SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 - Buffer.byteLength(JSON.stringify(emptySettingsBody))
            - (Buffer.byteLength(JSON.stringify(padding)) - 2);
        const settingsContent = 'a'.repeat(bytes) + padding;
        if (request.toMode === 'plain') request.settingsContent = { t: 'plain', v: { fixture: settingsContent } };
        else request.settingsContent = { t: 'encrypted', c: settingsContent };

        async function* finishedRuns() {
            yield newest;
            yield next;
            yield oversized;
            throw new Error('The App fetched older history after hitting the body limit');
        }
        const selected = await selectAccountEncryptionMigrationFinishedRuns({ request, total: 12, finishedRuns: finishedRuns() });
        expect(selected.map(row => row.runId)).toEqual([newest.runId, next.runId]);
        expect(Buffer.byteLength(JSON.stringify({ ...request, automations: { ...request.automations,
            runs: [live, ...selected], retainedFinishedRuns: { afterRunId: next.runId, count: 10 },
        } }))).toBe(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1);
    });
});
