import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { parseUnrotatedRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { readWorkBoardArtifactV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home/homeHubArtifactV1';
import { HomeHubLayoutV1Schema } from '@happier-dev/protocol/home/homeHubLayoutV1';
import tweetnacl from 'tweetnacl';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareFirstOpenExternalFixture, resolveFirstOpenExternalFixture } from '../../src/testkit/uiE2e/firstOpenFixtureTarget';
import { buildTestAccountCliAuthCredentials, type TestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

const { BOARDS_ROUTE, readOpenBoardId }: typeof import('../../../../apps/ui/sources/components/boards/boardsRoutes') =
    createRequire(import.meta.url)('../../../../apps/ui/sources/components/boards/boardsRoutes.ts');

test.use({
    ...secretBearingBrowserCapturePolicy,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
});

const coldAppMs = 300_000;

async function openArtifactStore(page: Page, app: URL, home: string, token: string) {
    const headers = { Authorization: `Bearer ${token}` };
    const response = await page.request.get(new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, home).href, { headers });
    expect(response.ok(), 'Disposable Account mode is readable').toBe(true);
    const { mode } = AccountEncryptionCurrentnessResponseSchema.parse(await response.json());
    const [
        { createCredentialedAccountArtifactStore },
        { runWithServerHttpBaseUrl },
        { decodeStoredCredentials },
    ] = await Promise.all([
        import('../../../../apps/cli/src/api/artifacts/accountArtifactStore'),
        import('../../../../apps/cli/src/api/client/serverHttpBaseUrl'),
        import('../../../../apps/cli/src/persistence'),
    ]);
    let stored: TestAccountCliAuthCredentials = { token };
    if (mode === 'e2ee') {
        const settings = new URL(app);
        settings.pathname = '/settings/account';
        await gotoCommittedWithRetries(page, settings.href);
        const control = page.getByTestId('settings-account-recovery-key-reveal');
        await control.and(page.getByRole('button', { name: 'Show recovery key' })).click({ timeout: 60_000 });
        await page.getByTestId('web-modal-confirm').click();
        const hide = control.and(page.getByRole('button', { name: 'Hide recovery key' }));
        await hide.waitFor({ state: 'visible' });
        const recovery = parseUnrotatedRecoveryKey(await page.getByTestId('settings-account-recovery-key-value').innerText());
        await hide.click();
        if (!recovery.ok) throw new Error('Expected the fresh disposable Account’s recovery key');
        const accountMachineKey = deriveAccountMachineKeyFromRecoverySecret(recovery.bytes);
        const signer = tweetnacl.sign.keyPair.fromSeed(recovery.bytes);
        try {
            stored = buildTestAccountCliAuthCredentials({
                mode: 'dataKey',
                auth: {
                    token, accountSigningSeed: recovery.bytes, accountMachineKey,
                    publicKeyBase64: Buffer.from(signer.publicKey).toString('base64'),
                },
            });
        } finally {
            signer.secretKey.fill(0);
            recovery.bytes.fill(0);
            accountMachineKey.fill(0);
        }
    }
    const credentials = decodeStoredCredentials(stored);
    if (!credentials) throw new Error('Missing fixture Account credentials');
    const store = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: await resolveCanonicalServerIdForUi(home) });
    return {
        read: (id: string) => runWithServerHttpBaseUrl(home, () => store.read(id, { ownerOnly: true, prepareRecipients: false })),
        update: (input: Parameters<typeof store.update>[0]) => runWithServerHttpBaseUrl(home, () => store.update(input)),
    };
}

test('firstOpen.07.F5 | retains legacy Messages at Medium and copies it to a WorkBoard', async ({ page }) => {
    const target = resolveFirstOpenExternalFixture(process.env);
    test.skip(!target?.uiUrl, 'Requires the controlled First Open App and disposable QA Home URL');
    if (!target?.uiUrl) return;
    test.setTimeout(900_000);
    const { appUrl, homeUrl: home } = await prepareFirstOpenExternalFixture(target);
    const app = new URL(appUrl);
    const openHome = async () => {
        await gotoCommittedWithRetries(page, app.href);
        await expect(page.getByTestId('home-hub')).toBeVisible({ timeout: coldAppMs });
    };
    const frame = (id: string) => page.getByTestId(`home-hub.section.${id}.frame`);
    const services = frame('default:builtin:local_services_app');
    const emptyServices = () => expect(async () => {
        await services.scrollIntoViewIfNeeded();
        expect(await services.getByText('Nothing running', { exact: true }).isVisible()).toBe(true);
    }).toPass({ timeout: 30_000 });
    const selectedSize = async (control: string, size: 'small' | 'medium') => {
        const choice = page.getByTestId(`${control}.${size}`);
        const compact = page.getByTestId(`${control}.compact.trigger`);
        await expect(choice.or(compact)).toBeVisible();
        if (await compact.isVisible()) {
            await compact.click();
            await expect(page.getByTestId(`${control}.compact.${size}`)
                .and(page.getByRole('menuitemradio', { checked: true }))).toBeVisible();
            await page.keyboard.press('Escape');
        } else {
            await expect(choice.and(page.getByRole('radio', { checked: true }))).toBeVisible();
        }
    };
    const sections = async () => {
        await page.getByTestId('home-hub.customize').click();
        await page.getByTestId('home-hub.customizing.sections').click();
    };
    let token: string | undefined;
    let journeyFailure: unknown;
    try {
        await gotoCommittedWithRetries(page, app.href);
        await waitForInitialAppUi({ page, timeoutMs: coldAppMs, reloadOnFailure: false });
        const signup = page.waitForResponse(response => response.url() === new URL('/v1/auth', home).href
            && response.request().method() === 'POST' && response.ok(), { timeout: 150_000 });
        const ready = ensureAccountReadyForConnect({ page });
        const { token: issued } = await (await Promise.race([signup, ready.then(() => signup)])).json() as { token?: unknown };
        if (typeof issued !== 'string') throw new Error('Signup did not issue a fixture Account credential');
        const accountId = readAccountIdFromToken(issued);
        if (!accountId || accountId.startsWith('1df2f497')) throw new Error('Expected a new disposable Account');
        token = issued;
        await ready;
        await emptyServices();

        await page.getByTestId('home-hub.customize').click();
        await page.getByTestId('home-hub.customizing.add').click();
        const entry = 'home-hub.add.entry.plugin-happier.channels/conversations-widget';
        await page.getByTestId(entry).click();
        const sizeChoice = (size: string) => page.getByTestId(`home-hub.add.detail.size.${size}`);
        await expect(sizeChoice('small')).toBeVisible();
        await expect(sizeChoice('medium')).toBeVisible();
        for (const size of ['wide', 'full', 'tall', 'large']) await expect(sizeChoice(size)).toHaveCount(0);
        await sizeChoice('small').click();
        await page.getByTestId(/^home-hub\.add\..*\.submit$/).filter({ visible: true }).click();
        await expect(page.getByTestId(entry + '.added')).toBeVisible();

        await openHome();
        await emptyServices();
        const item = page.getByTestId(/^home-hub\.section\..*\.frame$/).filter({
            has: page.getByText('Channels', { exact: true }),
        });
        const frameId = await item.getAttribute('data-testid');
        if (!frameId) throw new Error('The acknowledged Messages placement did not reopen');
        const instanceId = frameId.slice('home-hub.section.'.length, -'.frame'.length);
        await sections();
        await selectedSize(`home-layout.${instanceId}.size`, 'small');
        await page.keyboard.press('Escape');
        await page.getByTestId('home-hub.customizing.done').click();
        await expect(async () => {
            await item.scrollIntoViewIfNeeded();
            expect(await item.getByTestId(/-machine-required$/).isVisible()).toBe(true);
        }).toPass({ timeout: 30_000 });

        const artifacts = await openArtifactStore(page, app, home, token);
        const artifactId = buildHomeHubArtifactIdV1(accountId);
        const stored = await artifacts.read(artifactId);
        if (typeof stored?.body !== 'string') throw new Error('The signed Home layout is unavailable');
        const layout = HomeHubLayoutV1Schema.parse(JSON.parse(stored.body));
        const original = layout.items.find(item => item.kind === 'widget' && item.instance.id === instanceId);
        if (original?.kind !== 'widget') throw new Error('The signed layout lacks the same Messages placement');
        expect(original.size).toBe('small');
        const items = layout.items.map(item => item === original ? { ...item, size: 'tall' as const } : item);
        const seeded = await artifacts.update({
            artifactId, header: stored.header, expectedRevision: stored.revision,
            body: JSON.stringify(HomeHubLayoutV1Schema.parse({ ...layout, items })),
        });
        if (!seeded.ok) throw new Error(`Legacy Tall fixture write refused: ${seeded.errorCode}`);
        expect(seeded.revision.bodyVersion).toBeGreaterThan(stored.revision.bodyVersion);
        const readHomeRevision = async () => (await artifacts.read(artifactId))?.revision;

        await openHome();
        await expect(frame(instanceId)).toBeVisible();
        await sections();
        await selectedSize(`home-layout.${instanceId}.size`, 'medium');
        expect(await readHomeRevision()).toEqual(seeded.revision);

        const boards = new URL(app);
        boards.pathname = BOARDS_ROUTE;
        await gotoCommittedWithRetries(page, boards.href);
        await page.getByTestId('boards-index-empty:new').or(page.getByTestId('boards-column:new'))
            .or(page.getByTestId('boards-column:new:header')).filter({ visible: true }).first()
            .click({ timeout: coldAppMs });
        await expect.poll(() => readOpenBoardId(new URL(page.url()).pathname)).not.toBeNull();
        const boardUrl = new URL(page.url());
        const boardId = readOpenBoardId(boardUrl.pathname);
        if (!boardId) throw new Error('Created WorkBoard did not open');
        const readBoard = async () => {
            const record = await artifacts.read(boardId);
            return record ? readWorkBoardArtifactV1(record) : null;
        };
        await expect.poll(async () => {
            const board = await readBoard();
            return board ? board.widgets?.length ?? 0 : -1;
        }).toBe(0);

        await openHome();
        await frame(instanceId).scrollIntoViewIfNeeded();
        await frame(instanceId).hover();
        await page.getByTestId(`home-hub.${instanceId}.menuTrigger`).click();
        await page.getByTestId('addTo').filter({ visible: true }).click();
        const copy = `home-hub.section.${instanceId}.addTo`;
        await page.getByTestId(`${copy}.destination.board:${boardId}`).click();
        await selectedSize(`${copy}.setup.size`, 'medium');
        await page.getByTestId(`${copy}.setup.submit`).click();
        const placements = async () => (await readBoard())?.widgets ?? [];
        await expect.poll(placements).toEqual([expect.objectContaining({
            size: 'medium', instance: expect.objectContaining({ definition: original.instance.definition }),
        })]);
        const [copied] = await placements();
        if (!copied) throw new Error('The confirmed WorkBoard placement is unavailable');
        expect(copied.instance.id).not.toBe(instanceId);

        await gotoCommittedWithRetries(page, boardUrl.href);
        const destination = page.getByTestId(`board-widget:${copied.instance.id}`);
        await expect(destination).toBeVisible({ timeout: coldAppMs });
        await expect(destination).toContainText('Channels');
        expect(await readHomeRevision()).toEqual(seeded.revision);
    } catch (error) {
        journeyFailure = error;
        throw error;
    } finally {
        if (token) {
            try {
                const headers = { Authorization: `Bearer ${token}` };
                const retired = await page.request.post(new URL('/v1/auth/account/delete', home).href, {
                    headers, data: { confirmation: 'DELETE' },
                });
                expect(retired.status(), 'Disposable Account erasure').toBe(200);
                expect(await retired.json()).toMatchObject({ status: 'deleted' });
                const profile = await page.request.get(new URL('/v1/account/profile', home).href, { headers });
                expect(profile.status(), 'Erased Account bearer refusal').toBe(401);
            } catch (cleanupFailure) {
                if (journeyFailure) throw new AggregateError([journeyFailure, cleanupFailure], 'Messages replay and fixture cleanup both failed');
                throw cleanupFailure;
            }
        }
    }
});
