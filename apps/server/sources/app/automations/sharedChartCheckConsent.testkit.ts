import { randomBytes, randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent,
    sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema,
    readOwnedNoticeMetricCurveV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sharedChartCheckConsentPathV1, SharedChartCheckConsentSuccessV1Schema,
    type SharedChartCheckConsentMutationV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { commitArtifactRecipientKeyEnvelopesInTx, removeArtifactAccessGrantInTx, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

export async function createSharedChartCheckConsentFixture(
    mode: 'plain' | 'e2ee', options: Readonly<{ harness?: LightSqliteHarness }> = {},
) {
    const harness = options.harness ?? await createLightSqliteHarness({ tempDirPrefix: 'happier-shared-chart-check-', initAuth: true, initEncrypt: true });
    const close = async () => { if (!options.harness) await harness.close(); };
    try {
        const owner = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount()
            : await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' }, select: { id: true } });
        const ownerId = owner.id;
        const encryptedViewers = new Map<string, Awaited<ReturnType<typeof createEnrolledE2eeFixtureAccount>>>();
        const createViewer = async (viewerMode = mode): Promise<string> => {
            if (viewerMode === 'plain') return (await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } })).id;
            const viewer = await createEnrolledE2eeFixtureAccount();
            encryptedViewers.set(viewer.id, viewer);
            return viewer.id;
        };
        const viewerId = await createViewer();

        async function createDocument(kind: string, title: string) {
            const artifactId = randomUUID();
            const key = mode === 'e2ee' ? randomBytes(32) : null;
            const ownerEnvelope = key ? await sealResourceRecipientEnvelopeFixture(ownerId, 'artifact', key) : null;
            const dataEncryptionKey = ownerEnvelope?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER;
            const storeContent = async (value: unknown) => key
                ? await sealSessionDataKeyBundleV0(value, key)
                : Buffer.from(encodePlainArtifactStoredContent(value), 'base64');
            const header = await storeContent({ kind, title });
            const body = await storeContent({ body: '{}' });
            const row = await db.artifact.create({
                data: {
                    id: artifactId, accountId: ownerId, kind: deriveArtifactStoredKindV1({ kind }), header, body,
                    headerVersion: 1, bodyVersion: 1, dataEncryptionKey: Buffer.from(dataEncryptionKey, 'base64'),
                },
            });
            return { artifactId, revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion }, key, dataEncryptionKey };
        }

        const chart = await createDocument(ANALYTICS_VIEW_ARTIFACT_KIND_V1, 'Shared Chart');
        const chartRef = { artifactId: chart.artifactId, revision: chart.revision };
        const workflow = await createDocument(WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, 'Owner Workflow');
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const checkRef = { automationId, triggerId };
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Owner Workflow' });
        if (recipe.workflow.t !== 'plain') throw new Error('Expected the authored fixture definition');
        const executionRecipe = 'cliEncryption' in owner ? { ...recipe, workflow: {
            t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                kind: 'automation_template_payload', material: owner.cliEncryption,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                payload: recipe.workflow.v, randomBytes,
            }),
        } } : recipe;
        await db.automation.create({ data: {
            id: automationId, accountId: ownerId, name: 'Owner Check',
            templateVersion: 1,
            templateCiphertext: JSON.stringify(executionRecipe),
            workflowDefinitionId: workflow.artifactId,
            triggers: { create: {
                id: triggerId, kind: 'schedule', scheduleKind: 'interval', everyMs: 60_000,
                nextRunAt: new Date('2027-01-01T10:00:00Z'),
                chartArtifactId: chartRef.artifactId, chartHeaderVersion: chartRef.revision.headerVersion,
                chartBodyVersion: chartRef.revision.bodyVersion,
            } },
        } });

        const principalFor = (accountId: string) => ({ kind: 'account' as const, accountId });
        const grantDocument = async (document: typeof chart, accountId: string, accessLevel: 'view' | 'edit') => {
            await makeShareEligibleForTest(ownerId, accountId);
            const granted = await inTx(tx => setArtifactAccessGrantInTx(tx, {
                actorAccountId: ownerId, artifactId: document.artifactId, principal: principalFor(accountId), accessLevel,
            }));
            if (!granted.ok) throw new Error(granted.error);
            if (document.key) {
                const envelope = await sealResourceRecipientEnvelopeFixture(accountId, 'artifact', document.key);
                const committed = await inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, {
                    actorAccountId: ownerId, artifactId: document.artifactId, expectedDataEncryptionKey: document.dataEncryptionKey,
                    recipientKeyEnvelopes: [envelope],
                }));
                if (!committed.ok) throw new Error(committed.error);
            }
        };
        const grant = (accountId = viewerId) => grantDocument(chart, accountId, 'view');
        const grantEdit = (accountId: string) => grantDocument(workflow, accountId, 'edit');
        const revoke = async (accountId = viewerId) => {
            const revoked = await inTx(tx => removeArtifactAccessGrantInTx(tx, {
                actorAccountId: ownerId, artifactId: chart.artifactId, principal: principalFor(accountId),
            }));
            if (!revoked.ok) throw new Error(revoked.error);
        };
        const openNotices = async (accountId: string, field: 'header' | 'body') => {
            const rows = await db.artifact.findMany({
                where: { accountId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }), deletedAt: null },
            });
            const reader = accountId === ownerId && 'openDataKey' in owner ? owner : encryptedViewers.get(accountId);
            return Promise.all(rows.map(async row => {
                const bytes = openArtifactStoredContentBytes({
                    accountId, artifactId: row.id, field, mode: reader ? 'e2ee' : 'plain',
                    content: row[field], dataEncryptionKey: row.dataEncryptionKey,
                });
                if (!bytes) throw new Error('Inbox notice has no readable envelope');
                if (!reader) return { id: row.id, content: decodePlainArtifactStoredContent(bytes) };
                const key = await reader.openDataKey(row.dataEncryptionKey, 'account-notice');
                if (!key) throw new Error('The Account could not open this Inbox notice');
                const opened = await openSessionDataKeyBundle(bytes, key);
                if (opened.status !== 'authenticated') throw new Error('The Inbox notice did not authenticate');
                return { id: row.id, content: opened.value };
            }));
        };
        const readNotices = async (accountId: string) => (await openNotices(accountId, 'header'))
            .map(({ content }) => AccountNoticeArtifactHeaderV1Schema.parse(content));
        const readNumberNotices = async (accountId: string) => {
            const headers = new Map((await openNotices(accountId, 'header')).map(({ id, content }) => [id, content]));
            return (await openNotices(accountId, 'body')).map(({ id, content }) => {
                if (typeof content !== 'object' || content === null || !('body' in content) || typeof content.body !== 'string') {
                    throw new Error('Expected the Inbox body envelope');
                }
                const body = AccountNoticeArtifactBodyV1Schema.parse(JSON.parse(content.body));
                const curve = readOwnedNoticeMetricCurveV1({
                    artifactId: id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
                    header: headers.get(id), body: content.body,
                }, accountId);
                return { body, curve };
            }).filter(({ body }) => body.source.kind === 'host' && body.source.topic === 'shared_chart_check');
        };
        const consent = async (accountId: string, mutation: SharedChartCheckConsentMutationV1) => {
            const app = createAuthenticatedTestApp();
            try {
                registerAutomationV3Routes(app);
                const response = await app.inject({
                    method: 'POST', url: sharedChartCheckConsentPathV1(checkRef),
                    headers: { 'x-test-user-id': accountId }, payload: mutation,
                });
                if (response.statusCode !== 200) throw new Error(response.body);
                return SharedChartCheckConsentSuccessV1Schema.parse(response.json());
            } finally {
                await app.close();
            }
        };
        return { automationId, triggerId, chartRef, owner, ownerId, viewerId, createViewer, grant, grantEdit, revoke, readNotices, readNumberNotices, consent, close,
            createOtherChart: () => createDocument(ANALYTICS_VIEW_ARTIFACT_KIND_V1, 'Another Chart') };
    } catch (error) {
        await close();
        throw error;
    }
}
