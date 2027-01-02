import { randomBytes, randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import { sealPublicShareDataKeyV1 } from '@happier-dev/protocol';
import {
    artifactPublicCopyIdentityV1,
    artifactPublicCopyWriterInputV1,
    readArtifactPublicCopyKindV1,
} from '@happier-dev/protocol/actions/executor/workflowPublicLinkCopy';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import type { ArtifactIdScopeV1 } from '@happier-dev/protocol/artifacts/idScope';
import { deriveArtifactStoredKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { StoredContentPublicShareCreateResponseV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { createPqEnrolledTestAccount } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'public-share-workflow-and-plugin' });
const homeId = 'srv_public_workflow_and_plugin_e2e';
const compatibility = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
let home: StartedServer;

test.use({ trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' });

test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    const port = await reserveAvailablePort();
    const origin = `http://127.0.0.1:${port}`;
    home = await startServerLight({
        testDir: run.testDir('home'),
        port,
        dbProvider: 'sqlite',
        extraEnv: {
            HAPPIER_SERVER_IDENTITY_ID: homeId,
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
            HAPPIER_CANONICAL_SERVER_URL: origin,
            HAPPIER_PUBLIC_SERVER_URL: origin,
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
            HAPPIER_FEATURE_HAPPIER_CLOUD_HOST_LINKS__ENABLED: '1',
            HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'localhost',
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
        },
    });
});

test.afterAll(async () => {
    await home?.stop();
});

async function verifyIssuedArtifact(
    page: Page,
    title: string,
    buildHeader: (artifactId: string, revision: Readonly<{ headerVersion: number; bodyVersion: number }>) => Readonly<Record<string, unknown>>,
    body: string,
    assertViewer: () => Promise<void>,
) {
    const { auth } = await createPqEnrolledTestAccount(home.baseUrl, homeId);
    const headers = { ...compatibility, Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
    const sourceKey = randomBytes(32);
    const copyKey = randomBytes(32);
    const fragmentSecret = randomBytes(32).toString('base64url');
    try {
        const request = (path: string, method = 'GET', payload?: unknown) => fetchJson<unknown>(`${home.baseUrl}${path}`, {
            method, headers, body: payload === undefined ? undefined : JSON.stringify(payload),
        });
        const profile = await request('/v1/account/profile');
        expect(profile.status).toBe(200);
        const { id: accountId } = AccountSelfProfileV1Schema.parse(profile.data);
        const current = await request('/v1/account/encryption/currentness');
        expect(current.status).toBe(200);
        const account = AccountEncryptionCurrentnessResponseSchema.parse(current.data);
        if (account.mode !== 'e2ee' || !account.signedXWingRecipient) {
            throw new Error('Public-share producer needs an enrolled encrypted Account');
        }
        const recipient = await requireOwnAccountSealRecipientV1({
            homeId, signedXWingRecipient: account.signedXWingRecipient, own: {
                accountId, xWingPublicKey: await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(auth.accountSigningSeed)),
            },
        });
        const create = async (
            artifact: { artifactId: string; header: Readonly<Record<string, unknown>>; body: string; idScope?: ArtifactIdScopeV1 },
            dataKey: Uint8Array,
        ) => {
            const envelope = await sealAccountRecipientDataKey({ recipient, purpose: 'artifact', dataKey, randomBytes });
            const seal = async (value: unknown) => Buffer.from(await sealSessionDataKeyBundleV0(value, dataKey)).toString('base64');
            const created = await request('/v1/artifacts', 'POST', {
                id: artifact.artifactId,
                idScope: artifact.idScope,
                kind: deriveArtifactStoredKindV1(artifact.header),
                header: await seal(artifact.header),
                body: await seal({ body: artifact.body }),
                dataEncryptionKey: envelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
            });
            expect(created.status).toBe(200);
        };
        const artifactId = randomUUID();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const source = {
            artifactId, header: buildHeader(artifactId, revision), body, revision,
            ownerAccountId: accountId, encryptionMode: 'e2ee' as const, dataKey: sourceKey,
        };
        await create(source, sourceKey);
        const copyKind = readArtifactPublicCopyKindV1(source);
        if (!copyKind) throw new Error('Expected the anonymous link to require a frozen copy');
        const copy = artifactPublicCopyWriterInputV1(source, copyKind, artifactPublicCopyIdentityV1(source, copyKind), undefined);
        await create(copy, copyKey);

        const lookupId = randomUUID();
        const issued = await request('/v1/public-shares', 'POST', {
            subject: { kind: 'artifact', id: copy.artifactId },
            workflowSourceArtifactId: artifactId,
            lookupId, keyDerivation: 'fragment_v1', commentMode: 'off',
            encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: copyKey, secret: fragmentSecret, randomBytes }),
        });
        expect(issued.status).toBe(200);
        const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(issued.data);
        expect(new URL(viewerOrigin).hostname.endsWith('.localhost')).toBe(true);
        const contentUrl = new URL(`/v1/public-shares/${lookupId}/content`, viewerOrigin);
        const link = new URL(`/s/${lookupId}`, viewerOrigin);
        link.hash = `k=${fragmentSecret}`;
        const [content, navigation] = await Promise.all([
            page.waitForResponse(response => response.url() === contentUrl.href),
            page.goto(link.href, { waitUntil: 'domcontentloaded' }),
        ]);
        expect(navigation?.status()).toBe(200);
        expect(content.status()).toBe(200);
        expect((await content.text()).includes(accountId)).toBe(false);
        await assertViewer();
        expect((await request(`/v1/public-shares/${publicShare.id}`, 'DELETE')).status).toBe(200);
        const [revoked] = await Promise.all([
            page.waitForResponse(response => response.url() === contentUrl.href),
            page.reload({ waitUntil: 'domcontentloaded' }),
        ]);
        expect(revoked.status()).toBe(404);
        await expect(page.getByText(/link is no longer available/iu)).toBeVisible();
        await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const sanitized = new Error(message.replaceAll(fragmentSecret, '[redacted]'));
        if (error instanceof Error && error.stack) {
            sanitized.stack = error.stack.replaceAll(fragmentSecret, '[redacted]');
        }
        throw sanitized;
    } finally {
        copyKey.fill(0);
        sourceKey.fill(0);
        auth.accountSigningSeed.fill(0);
        auth.accountMachineKey.fill(0);
    }
}

test('preserves selected Workflow step across viewer modes on a Home-issued encrypted link', async ({ page }) => {
    const title = 'Release checklist';
    const stepText = 'Write the announcement for the completed release.';
    const wait = (id: string, name: string) => ({ kind: 'wait', id, name, document: { text: name, references: [], attachments: [] } });
    const workflow = WorkflowDefinitionArtifactBodyV1Schema.parse({
        kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'parallel', id: 'release-checks', name: 'Release checks', failurePolicy: 'collect_outcomes', branches: [
                { id: 'availability', blocks: [wait('health', 'Approve service health')] },
                { id: 'docs', blocks: [wait('copy', 'Approve release notes')] },
            ] },
            { kind: 'step', id: 'announce', name: 'Write the announcement', input: [], result: { kind: 'text' },
                document: { text: stepText, references: [], attachments: [] } },
        ] },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    const workflowHeader = (definitionId: string, revision: Readonly<{ headerVersion: number; bodyVersion: number }>) => ({
        kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definitionId, revision, metadata: { title },
    });
    await verifyIssuedArtifact(page, title, workflowHeader, JSON.stringify(workflow), async () => {
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        const view = page.getByTestId('workflow-preview');
        await view.getByRole('button', { name: /write the announcement/iu }).click();
        const details = page.getByRole('complementary', { name: 'Step details' });
        await expect(details.getByText(stepText, { exact: true })).toBeVisible();
        await details.getByRole('button', { name: 'Previous step', exact: true }).click();
        const previousStep = details.getByRole('heading', { name: 'Approve release notes', exact: true });
        await expect(previousStep).toBeVisible();
        await page.getByRole('button', { name: 'Sentence', exact: true }).click();
        await expect(page.getByRole('button', { name: /approve release notes/iu, pressed: true })).toBeVisible();
        await expect(previousStep).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.getByRole('button', { name: 'Sentence', exact: true, pressed: true })).toBeVisible();
        await page.getByRole('button', { name: 'List', exact: true }).click();
        await expect(view).toHaveAttribute('data-layout', 'list');
        const selectedListItem = view.getByTestId('workflow-preview-item-copy');
        await expect(selectedListItem.getByRole('button', { name: 'Next step', exact: true })).toBeVisible();
        await view.getByRole('button', { name: /write the announcement/iu }).click();
        await expect(view.getByText(stepText, { exact: true })).toBeVisible();
    });
});

test('shows inert plugin fallback on a Home-issued encrypted link and refuses the withdrawn link', async ({ page }) => {
    const title = 'Shared plugin artifact';
    const text = 'Inert fallback from an unrecognized plugin';
    const pluginHeader = () => ({ kind: 'plugin_ui', title, mime: 'text/plain' });
    await verifyIssuedArtifact(page, title, pluginHeader, text, async () => {
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expect(page.getByText(text, { exact: true })).toBeVisible();
    });
});
