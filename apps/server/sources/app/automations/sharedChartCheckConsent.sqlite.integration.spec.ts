import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AutomationV3RunDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { openWorkflowFinalResultStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { sharedChartCheckConsentPathV1, SharedChartCheckConsentSuccessV1Schema,
    type SharedChartCheckConsentMutationV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { encodeScheduleTriggerPolicyEnvelopeV1 } from '@/app/workflows/workflowPreflightAndDedupe';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { encodeAutomationRunCause } from './automationRunCauseCodec';
import { createSharedChartCheckConsentFixture } from './sharedChartCheckConsent.testkit';
import { tellSharedChartCheckRecipients } from './sharedChartCheckNotices';

const occurredAtMs = 1_798_661_400_000;

async function createOccurrence(accountId: string, automationId: string, triggerId: string, scheduledFor = occurredAtMs) {
    const scheduledAt = new Date(scheduledFor);
    const run = await db.automationRun.create({
        data: {
            accountId, linkedAccountId: accountId, automationId, state: 'running', scheduledAt, dueAt: scheduledAt,
            executionInputEnvelope: '{}',
            ...encodeAutomationRunCause({
                kind: 'trigger', triggerKind: 'schedule', triggerId: AutomationTriggerIdSchema.parse(triggerId), triggerRevision: 0,
                occurredAt: scheduledFor, evidence: { scheduledFor }, occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor },
                }),
            }),
        },
        select: { id: true },
    });
    return { occurrenceId: run.id, occurredAtMs: scheduledFor };
}

describe('Shared chart Check consent', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-shared-chart-check-', initEncrypt: true }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('keeps questions private and tells consenting %s Accounts only while the Chart opens', async mode => {
        const fixture = await createSharedChartCheckConsentFixture(mode, { harness });
        const { ownerId, viewerId, automationId, triggerId, chartRef } = fixture;
        const editorId = await fixture.createViewer();
        const strangerId = await fixture.createViewer();
        const viewOnlyId = await fixture.createViewer();
        await fixture.grant(viewOnlyId);
        await fixture.grant();
        await fixture.grantEdit(editorId);
        await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: { v: 1, issuerMode: 'device' } } });
        await db.automationTrigger.update({ where: { id: triggerId }, data: {
            schedulePolicyEnvelope: encodeScheduleTriggerPolicyEnvelopeV1({ pausedUntil: Date.UTC(2027, 0, 1, 11) }),
        } });
        const loadSavedTrigger = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId },
            select: { revision: true, definitionEnvelope: true, schedulePolicyEnvelope: true, nextRunAt: true, updatedAt: true,
                automation: { select: { templateCiphertext: true, templateVersion: true, armedWorkflowGrant: true } } } });
        const original = await loadSavedTrigger();
        expect(JSON.parse(original.automation.templateCiphertext).workflow.t).toBe(mode === 'e2ee' ? 'encrypted' : 'plain');
        expect(original.schedulePolicyEnvelope).not.toBeNull();

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = sharedChartCheckConsentPathV1({ automationId, triggerId });
            const read = async (accountId: string) => {
                const response = await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': accountId } });
                expect(response.statusCode, response.body).toBe(200);
                return SharedChartCheckConsentSuccessV1Schema.parse(response.json()).consent;
            };
            const mutate = (accountId: string, operation: SharedChartCheckConsentMutationV1, agent = false) => app.inject({
                method: 'POST', url, payload: operation,
                headers: { 'x-test-user-id': accountId, ...(agent ? { 'x-test-auth-token-kind': 'terminal' } : {}) },
            });
            async function ask() {
                const response = await mutate(viewerId, { kind: 'ask' });
                expect(response.statusCode, response.body).toBe(200);
                const consent = SharedChartCheckConsentSuccessV1Schema.parse(response.json()).consent;
                if (consent.kind !== 'viewer' || consent.myConsent?.state !== 'asked') throw new Error('Expected the viewer question');
                return consent.myConsent.requestId;
            }

            const requestId = await ask();
            expect(await ask()).toBe(requestId);
            const record = { accountId: viewerId, state: 'asked', requestId };
            expect(await read(ownerId)).toEqual({ kind: 'owner', recipients: [record] });
            expect(await read(editorId)).toEqual({ kind: 'editor', recipients: [record] });
            expect(await read(viewerId)).toEqual({ kind: 'viewer', myConsent: { state: 'asked', requestId } });
            const forbiddenAsk = await mutate(strangerId, { kind: 'ask' });
            expect(forbiddenAsk.statusCode).toBe(404);
            expect(forbiddenAsk.json()).toEqual({ ok: false, error: 'check_not_found' });

            const questions = await fixture.readNotices(ownerId);
            expect(questions).toHaveLength(1);
            const [question] = questions;
            expect(question).toMatchObject({ type: 'decision', title: 'shared_chart_check_consent' });
            expect(question).not.toHaveProperty('body');
            expect(question?.source).toEqual({ kind: 'host', topic: 'shared_chart_check_consent', event: 'asked',
                requesterAccountId: viewerId, requestId, checkRef: { automationId, triggerId } });
            const answer = { kind: 'answer', decision: 'accept', requestId } as const;
            expect((await mutate(strangerId, answer)).statusCode).toBe(404);
            expect((await mutate(editorId, answer)).statusCode).toBe(404);
            const agent = await mutate(ownerId, answer, true);
            expect(agent.statusCode).toBe(403);
            expect(agent.json()).toEqual({ error: 'present_user_required' });
            const accepted = await mutate(ownerId, answer);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(await fixture.readNotices(ownerId)).toEqual([]);

            const originalOccurrence = await createOccurrence(ownerId, automationId, triggerId);
            const binding = { v: 1, purpose: 'final_result', accountId: ownerId, runId: originalOccurrence.occurrenceId } as const;
            const crypto = mode === 'e2ee' ? { mode, runDataKey: randomBytes(32), randomBytes } : { mode };
            const finalResult = { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Owner investigation' },
                producerInvocation: { recordId: randomUUID() } } as const;
            const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({ ...crypto, binding, finalResult }));
            await db.automationRun.update({ where: { id: originalOccurrence.occurrenceId }, data: {
                state: 'succeeded', finishedAt: new Date(occurredAtMs), workflowCustodyState: 'settled', resultEnvelope,
            } });
            const report = (accountId: string) => app.inject({ method: 'GET',
                url: `/v3/automations/${automationId}/runs/${originalOccurrence.occurrenceId}`, headers: { 'x-test-user-id': accountId } });
            const ownerReport = await report(ownerId);
            expect(ownerReport.statusCode, ownerReport.body).toBe(200);
            const returned = AutomationV3RunDetailSchema.parse(ownerReport.json());
            expect(openWorkflowFinalResultStoredEnvelopeV1({ ...crypto, binding, envelope: JSON.parse(returned.resultEnvelope!) }))
                .toEqual({ kind: 'available', content: finalResult });
            const tell = (occurrence = originalOccurrence, kind: 'noticed' | 'recovered' = 'noticed') => tellSharedChartCheckRecipients({
                automationId, triggerId, ...occurrence, kind, expectedChartArtifactId: chartRef.artifactId,
            });
            const crossingNotices = async () => (await fixture.readNotices(viewerId)).filter(
                notice => notice.source.kind === 'host' && notice.source.topic === 'shared_chart_check',
            );
            await tell();
            const lateViewerId = await fixture.createViewer();
            await fixture.grant(lateViewerId);
            const lateQuestion = await fixture.consent(lateViewerId, { kind: 'ask' });
            if (lateQuestion.consent.kind !== 'viewer' || !lateQuestion.consent.myConsent) throw new Error('Expected the later viewer question');
            await fixture.consent(ownerId, { ...answer, requestId: lateQuestion.consent.myConsent.requestId });
            await tell();
            expect((await fixture.readNotices(lateViewerId)).map(notice => notice.source))
                .not.toContainEqual(expect.objectContaining({ topic: 'shared_chart_check' }));
            await fixture.consent(ownerId, { kind: 'remove', accountId: lateViewerId });
            const crossings = await crossingNotices();
            expect(crossings).toHaveLength(1);
            expect(crossings[0]?.source).toEqual({ kind: 'host', topic: 'shared_chart_check', event: 'noticed',
                chartRef: { artifactId: chartRef.artifactId }, occurredAtMs });
            expect(crossings[0]).toMatchObject({ type: 'update', title: 'shared_chart_check' });
            expect(crossings[0]).not.toHaveProperty('body');
            expect(crossings[0]).not.toHaveProperty('page');
            expect(crossings[0]).not.toHaveProperty('investigation');
            expect(await fixture.readNotices(viewOnlyId)).toEqual([]);
            for (const accountId of [viewerId, viewOnlyId]) {
                const inaccessible = await report(accountId);
                expect(inaccessible.statusCode).toBe(404);
                expect(inaccessible.json()).toEqual({ error: 'automation_run_not_found' });
            }
            expect(await db.automationRun.count({ where: { OR: [{ automationId }, { accountId: viewerId }] } })).toBe(1);
            expect(await db.session.count({ where: { accountId: { in: [ownerId, viewerId, editorId, lateViewerId] } } })).toBe(0);
            expect(await fixture.readNotices(editorId)).toEqual([]);

            await fixture.revoke();
            await tell(await createOccurrence(ownerId, automationId, triggerId, occurredAtMs + 60_000), 'recovered');
            expect(await crossingNotices()).toHaveLength(1);
            expect(await read(ownerId)).toEqual({ kind: 'owner', recipients: [{ ...record, state: 'accepted' }] });
            await fixture.grant();
            await tell(originalOccurrence, 'recovered');
            expect(await crossingNotices()).toHaveLength(2);
            await fixture.revoke();
            expect((await mutate(viewerId, { kind: 'stop' })).statusCode).toBe(200);
            await fixture.grant();
            await tell(await createOccurrence(ownerId, automationId, triggerId, occurredAtMs + 120_000));
            expect(await crossingNotices()).toHaveLength(2);
            expect(await read(ownerId)).toEqual({ kind: 'owner', recipients: [] });

            const declinedRequestId = await ask();
            const declined = await mutate(ownerId, { kind: 'answer', decision: 'decline', requestId: declinedRequestId });
            expect(declined.statusCode, declined.body).toBe(200);
            expect(await read(viewerId)).toEqual({ kind: 'viewer', myConsent: null });
            await tell(await createOccurrence(ownerId, automationId, triggerId, occurredAtMs + 180_000));
            expect(await crossingNotices()).toHaveLength(2);
            expect(await fixture.readNotices(viewOnlyId)).toEqual([]);
            const removedRequestId = await ask();
            expect(removedRequestId).not.toBe(declinedRequestId);
            expect((await mutate(ownerId, { ...answer, requestId: removedRequestId })).statusCode).toBe(200);
            expect((await mutate(ownerId, { kind: 'remove', accountId: viewerId })).statusCode).toBe(200);
            expect(await read(viewerId)).toEqual({ kind: 'viewer', myConsent: null });
            expect(await loadSavedTrigger()).toEqual(original);
        });
    });

    it('erases a recipient from another Account’s Check while preserving its other consent and saved data', async () => {
        const fixture = await createSharedChartCheckConsentFixture('e2ee', { harness });
        const { ownerId, viewerId, automationId, triggerId } = fixture;
        const remainingViewerId = await fixture.createViewer();
        await fixture.grant();
        await fixture.grant(remainingViewerId);
        for (const accountId of [viewerId, remainingViewerId]) {
            const { consent } = await fixture.consent(accountId, { kind: 'ask' });
            if (consent.kind !== 'viewer' || consent.myConsent?.state !== 'asked') throw new Error('Expected a viewer question');
            await fixture.consent(ownerId, { kind: 'answer', requestId: consent.myConsent.requestId, decision: 'accept' });
        }
        await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: { v: 1, issuerMode: 'device' } } });
        await db.automationTrigger.update({ where: { id: triggerId }, data: {
            schedulePolicyEnvelope: encodeScheduleTriggerPolicyEnvelopeV1({ pausedUntil: Date.UTC(2027, 0, 1, 11) }),
        } });
        const loadCheck = async () => {
            const { sharedChartNoticeRecipientsJson, ...savedCheck } = await db.automationTrigger.findUniqueOrThrow({
                where: { id: triggerId }, include: { automation: true },
            });
            return { sharedChartNoticeRecipientsJson, savedCheck };
        };
        const before = await loadCheck();
        const originalRecipients = JSON.parse(before.sharedChartNoticeRecipientsJson ?? '[]');
        expect(originalRecipients).toEqual([
            expect.objectContaining({ accountId: viewerId, state: 'accepted' }),
            expect.objectContaining({ accountId: remainingViewerId, state: 'accepted' }),
        ]);

        await expect(deleteAccountForErasure({ accountId: viewerId }))
            .resolves.toMatchObject({ status: 'deleted' });
        await expect(db.account.findUnique({ where: { id: viewerId } })).resolves.toBeNull();

        const after = await loadCheck();
        expect(JSON.parse(after.sharedChartNoticeRecipientsJson ?? '[]')).toEqual([originalRecipients[1]]);
        expect(after.savedCheck).toEqual(before.savedCheck);
    });

    it('preserves consent through a Chart revision, clears it on a Check repoint or deletion, and omits it from a copy', async () => {
        const fixture = await createSharedChartCheckConsentFixture('plain', { harness });
        const { ownerId, viewerId, automationId, triggerId, chartRef } = fixture;
        await fixture.grant();
        const consent = await fixture.consent(viewerId, { kind: 'ask' });
        if (consent.consent.kind !== 'viewer' || !consent.consent.myConsent) throw new Error('Expected a question');
        await fixture.consent(ownerId, { kind: 'answer', requestId: consent.consent.myConsent.requestId, decision: 'accept' });
        const accepted = { accountId: viewerId, requestId: consent.consent.myConsent.requestId, state: 'accepted' };
        const newChart = await fixture.createOtherChart();
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { 'x-test-user-id': ownerId };
            const triggerUrl = `/v3/automations/${automationId}/triggers`;
            const consentUrl = sharedChartCheckConsentPathV1({ automationId, triggerId });
            const trigger = (linkedChart: typeof chartRef) => ({ kind: 'schedule', chartRef: linkedChart,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } });
            const copyId = randomUUID();
            const copy = await app.inject({ method: 'POST', url: triggerUrl, headers,
                payload: { triggerId: copyId, trigger: { ...trigger(chartRef), enabled: false } } });
            expect(copy.statusCode, copy.body).toBe(200);
            expect(copy.json()).not.toHaveProperty('sharedChartNoticeRecipientsJson');
            expect(copy.json().triggers.find((item: { id: string }) => item.id === copyId))
                .not.toHaveProperty('sharedChartNoticeRecipientsJson');
            expect((await app.inject({ url: sharedChartCheckConsentPathV1({ automationId, triggerId: copyId }), headers })).json())
                .toEqual({ ok: true, consent: { kind: 'owner', recipients: [] } });
            await db.artifact.update({ where: { id: chartRef.artifactId }, data: { bodyVersion: 2 } });
            const newerChart = { ...chartRef, revision: { ...chartRef.revision, bodyVersion: 2 } };
            const revise = await app.inject({ method: 'PATCH', url: triggerUrl, headers,
                payload: { triggerId, expectedRevision: 0, enabled: false, trigger: trigger(newerChart) } });
            expect(revise.statusCode, revise.body).toBe(200);
            expect((await app.inject({ url: consentUrl, headers })).json())
                .toEqual({ ok: true, consent: { kind: 'owner', recipients: [accepted] } });
            const repoint = await app.inject({ method: 'PATCH', url: triggerUrl, headers,
                payload: { triggerId, expectedRevision: 1, enabled: false, trigger: trigger({ artifactId: newChart.artifactId, revision: newChart.revision }) } });
            expect(repoint.statusCode, repoint.body).toBe(200);
            expect((await app.inject({ url: consentUrl, headers })).json())
                .toEqual({ ok: true, consent: { kind: 'owner', recipients: [] } });
            const copyConsentUrl = sharedChartCheckConsentPathV1({ automationId, triggerId: copyId });
            const copyQuestion = await app.inject({ method: 'POST', url: copyConsentUrl,
                headers: { 'x-test-user-id': viewerId }, payload: { kind: 'ask' } });
            expect(copyQuestion.statusCode, copyQuestion.body).toBe(200);
            const copyConsent = SharedChartCheckConsentSuccessV1Schema.parse(copyQuestion.json()).consent;
            if (copyConsent.kind !== 'viewer' || !copyConsent.myConsent) throw new Error('Expected the copied Check question');
            const copyAcceptance = await app.inject({ method: 'POST', url: copyConsentUrl, headers,
                payload: { kind: 'answer', decision: 'accept', requestId: copyConsent.myConsent.requestId } });
            expect(copyAcceptance.statusCode, copyAcceptance.body).toBe(200);
            const deletedOccurrence = await createOccurrence(ownerId, automationId, copyId);
            const deleted = await app.inject({ method: 'DELETE', url: triggerUrl, headers,
                payload: { triggerId: copyId, expectedRevision: 0 } });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect((await app.inject({ url: copyConsentUrl, headers })).statusCode).toBe(404);
            await tellSharedChartCheckRecipients({ automationId, triggerId: copyId, ...deletedOccurrence,
                kind: 'noticed', expectedChartArtifactId: chartRef.artifactId });
            const noticeSources = (await fixture.readNotices(viewerId)).map(notice => notice.source);
            expect(noticeSources).not.toContainEqual(expect.objectContaining({ topic: 'shared_chart_check' }));
        });
    });
});
