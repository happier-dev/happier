/**
 * From the repository root, route the live replay through the normal executor.
 *
 * ./apps/stack/bin/hstack-exec -- pnpm --filter @happier-dev/tests exec node \
 *   scripts/runTsxEntrypoint.mjs src/testkit/liveQa/vercelD2.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=HOME_ID --app-sha=LOADED_SHA \
 *   --repository=OWNER/REPO --ref=PINNED_REF --commit=GIT_SHA \
 *   --vercel-team=team_ID --vercel-project=prj_ID --team-label=TEAM --project-label=PROJECT \
 *   --token-file=/private/disposable-project.token --deploy-to-disposable-project
 *
 * Supply a compatible, independently identified App and an approved disposable
 * Vercel project. The job issues one production deploy on that project. It
 * detaches its Happier target, leaves the provider receipt for readback, erases
 * its disposable Happier Account and closes its one Chromium browser.
 *
 * Add --check-config to validate arguments without reading credentials or
 * contacting the App, Home or Vercel.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';

import type { TestSigningAuth } from '../auth';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'storage-scope': { type: 'string', default: '' },
        repository: { type: 'string' }, ref: { type: 'string' }, commit: { type: 'string' },
        'vercel-team': { type: 'string' }, 'vercel-project': { type: 'string' },
        'team-label': { type: 'string' }, 'project-label': { type: 'string' },
        'token-file': { type: 'string' }, 'deploy-to-disposable-project': { type: 'boolean' },
        'check-config': { type: 'boolean' },
    } });
    function read(name: keyof typeof values, pattern = /\S/) {
        const value = values[name];
        if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid or missing --${name}`);
        return value;
    }
    function origin(name: 'bed-url' | 'home-url') {
        const url = new URL(read(name));
        if (url.protocol !== 'https:' || url.href !== `${url.origin}/`) throw new Error(`Expected HTTPS origin for --${name}`);
        return url.origin;
    }
    const tokenFile = read('token-file');
    if (!isAbsolute(tokenFile)) throw new Error('Use an absolute credential locator');
    if (!values['check-config'] && !values['deploy-to-disposable-project']) {
        throw new Error('This live replay needs --deploy-to-disposable-project');
    }
    return {
        bedUrl: origin('bed-url'), homeUrl: origin('home-url'), homeId: read('home-id'),
        appSha: read('app-sha', /^[0-9a-f]{40}$/i), storageScope: values['storage-scope'],
        repository: read('repository', /^[\w.-]+\/[\w.-]+$/), ref: read('ref'),
        commit: read('commit', /^[0-9a-f]{40}$/i), teamId: read('vercel-team', /^team_\w+$/),
        projectId: read('vercel-project', /^prj_\w+$/), teamLabel: read('team-label'), projectLabel: read('project-label'),
        tokenFile, checkOnly: values['check-config'],
    };
}

function requireOutcome(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}

async function replay(config: ReturnType<typeof configuration>) {
    const token = (await readFile(config.tokenFile, 'utf8')).trim();
    requireOutcome(token, 'The Vercel credential file is empty');
    async function vercel(path: string) {
        const url = new URL(path, 'https://api.vercel.com');
        url.searchParams.set('teamId', config.teamId);
        return fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' });
    }
    const projectResponse = await vercel(`/v9/projects/${config.projectId}`);
    requireOutcome(projectResponse.ok, `Vercel project read returned HTTP ${projectResponse.status}`);
    const project: { id?: string; accountId?: string; name?: string; link?: { org?: string; repo?: string; type?: string } } =
        await projectResponse.json();
    requireOutcome(project.id === config.projectId && project.accountId === config.teamId
        && project.name === config.projectLabel && project.link?.type === 'github'
        && `${project.link.org}/${project.link.repo}` === config.repository,
    'The approved Vercel project and its GitHub link must match the replay fixture');

    const refResponse = await fetch(`https://api.github.com/repos/${config.repository}/commits/${encodeURIComponent(config.ref)}`, {
        headers: { Accept: 'application/vnd.github+json' }, redirect: 'error',
    });
    requireOutcome(refResponse.ok, `GitHub ref read returned HTTP ${refResponse.status}`);
    const ref: { sha?: string } = await refResponse.json();
    requireOutcome(ref.sha === config.commit, 'The fixture ref has moved from its approved commit');

    const [
        { chromium, expect },
        {
            DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
            DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
            DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1,
        },
        {
            DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentCancelResultV1Schema,
            DeploymentEnvironmentGetResultV1Schema, DeploymentObservationGetResultV1Schema,
            DeploymentReceiptGetResultV1Schema, DeploymentTargetCheckResultV1Schema,
            DeploymentTargetHostedCheckInputV1Schema, DeploymentTargetUnlinkResultV1Schema,
        },
        { DeploymentReceiptAcceptedResultV1Schema },
        { createTestAccountRecoveryAuth, createTestAuth },
        { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount },
        { buildCredentialsAuthBootstrapStorageSnapshot },
        { runCliJson },
        { installAuthBootstrapStorageSnapshot },
    ] = await Promise.all([
        import('@playwright/test'),
        import('@happier-dev/protocol/deployments/deploymentActionIdsV1'),
        import('@happier-dev/protocol/deployments/deploymentActionsV1'),
        import('@happier-dev/protocol/deployments/deploymentReceiptResultV1'),
        import('../auth'),
        import('../cliAuth'),
        import('../uiE2e/buildAuthBootstrapStorageSnapshot'),
        import('../uiE2e/cliJson'),
        import('../uiE2e/readLegacyAuthSecretFromLocalStorage'),
    ]);
    const testDir = await mkdtemp(join(tmpdir(), 'happier-vercel-d2-'));
    const cliHomeDir = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let auth: TestSigningAuth | undefined;
    let environmentId: string | undefined;
    const cleanupFailures: string[] = [];
    let failed = false;
    let stage = 'create disposable Account';
    async function invoke(actionId: string, input: Readonly<Record<string, unknown>>) {
        const result = await runCliJson({
            testDir, cliHomeDir, serverUrl: config.homeUrl, webappUrl: config.bedUrl,
            env: process.env, label: actionId, timeoutMs: null, acceptedExitCodes: [0, 1],
            launchOptions: { preferSourceEntrypoint: true },
            args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify({ serverId: config.homeId, ...input }),
                '--server-id', config.homeUrl, '--yes', '--json'],
        });
        requireOutcome(result.ok && result.kind === 'actions_invoke', 'Signed CLI Action refused');
        return result.data;
    }
    async function accountRequest(path: string, body?: Readonly<Record<string, string>>) {
        requireOutcome(auth, 'Account is missing');
        return fetch(new URL(path, config.homeUrl), {
            method: body ? 'POST' : 'GET', redirect: 'error',
            headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
    }
    try {
        const created = await createTestAuth(config.homeUrl, { allowPlain: true });
        auth = created;
        const recovered = await createTestAccountRecoveryAuth(config.homeUrl, created);
        auth = recovered;
        const account = 'accountMachineKey' in recovered && recovered.accountMachineKey instanceof Uint8Array
            ? { mode: 'dataKey' as const, auth: { ...recovered, accountMachineKey: recovered.accountMachineKey } }
            : { mode: 'tokenOnly' as const, auth: recovered };
        await seedCliAuthForTestAccount({ ...account, cliHome: cliHomeDir, serverUrl: config.homeUrl });
        async function assertZeroMachines() {
            const response = await accountRequest('/v1/machines');
            requireOutcome(response.ok, 'Signed Machine inventory refused');
            const inventory: unknown = await response.json();
            requireOutcome(Array.isArray(inventory) && inventory.length === 0, 'Expected zero Machines on the disposable Account');
        }
        await assertZeroMachines();

        stage = 'cold Browser paste and Vercel Connect';
        browser = await chromium.launch();
        const page = await browser.newPage({ locale: 'en-US' });
        await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
            serverUrl: config.homeUrl, credentials: buildTestAccountCliAuthCredentials(account),
            storageScope: config.storageScope, serverIdentityId: config.homeId,
        }));
        await page.goto(`${config.bedUrl}/projects/new-app`, { waitUntil: 'domcontentloaded' });
        const address = page.getByTestId('newApp.code.address');
        await address.fill(`https://github.com/${config.repository}`);
        await address.press('Enter');
        await page.getByTestId('newApp.continue').click();
        await page.getByRole('radio', { name: /Vercel/i }).click();
        await page.getByTestId('project-deployments.platform.connect.add').click();
        await page.getByTestId('connected-service-setup:method:token').click();
        await page.getByTestId('connected-account-configuration:teamId').fill(config.teamId);
        await page.getByTestId('connected-account-configuration:projectId').fill(config.projectId);
        await page.getByTestId('connected-account-manual:token').fill(token);
        stage = 'hosted Check and confirmation';
        const checked = page.waitForResponse(async response => {
            const url = new URL(response.url());
            if (url.origin !== config.homeUrl || url.pathname !== DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1
                || response.request().method() !== 'POST' || !response.ok()) return false;
            const request = DeploymentTargetHostedCheckInputV1Schema.safeParse(response.request().postDataJSON());
            if (!request.success || request.data.newProject?.repository?.repository.nameWithOwner !== config.repository) return false;
            const check = DeploymentTargetCheckResultV1Schema.safeParse(await response.json());
            return check.success && check.data.kind === 'ready'
                && check.data.provider.providerIdentity.providerResourceId === config.projectId
                && check.data.provider.providerIdentity.providerAccountId === config.teamId
                && check.data.provider.providerIdentity.providerEnvironment === 'production';
        });
        // The configured Team and project can be selected automatically when theirs are the only options.
        void checked.catch(() => undefined);
        await page.getByTestId('connected-account-manual:submit').click();
        async function selectIfNeeded(field: string, label: string) {
            const row = page.getByTestId(`project-deployments.platform.row:${field}`);
            await row.waitFor();
            if (await row.getByText(label, { exact: true }).isVisible()) return;
            await row.getByTestId(`project-deployments.platform.field:${field}`).click();
            await page.getByText(label, { exact: true }).last().click();
        }
        await selectIfNeeded('providerAccountId', config.teamLabel);
        await selectIfNeeded('projectId', config.projectLabel);
        await checked;
        await page.getByTestId('project-deployments.draft.continue').click();
        await page.getByTestId('project-deployments.draft.ref.trigger').click();
        await page.getByText('Other branch or revision…', { exact: true }).click();
        await page.getByTestId('web-prompt-input').fill(config.ref);
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await assertZeroMachines();

        stage = 'Browser Deploy';
        const [response] = await Promise.all([
            page.waitForResponse(candidate => {
                const url = new URL(candidate.url());
                return url.origin === config.homeUrl && candidate.request().method() === 'POST'
                    && /^\/v1\/deployments\/environments\/[^/]+\/deploy$/.test(url.pathname);
            }),
            page.getByTestId('project-deployments.draft.deploy').click(),
        ]);
        requireOutcome(response.ok(), `Browser Deploy returned HTTP ${response.status()}`);
        const accepted = DeploymentReceiptAcceptedResultV1Schema.parse(await response.json());
        environmentId = accepted.environmentId;
        requireOutcome('deploymentId' in accepted, 'Browser Deploy omitted a receipt');
        const addressInput = { environmentId, deploymentId: accepted.deploymentId };
        console.log(JSON.stringify({ stage: 'accepted', appSha: config.appSha, ...addressInput }));

        stage = 'signed CLI receipt and provider readback';
        async function receipt() {
            const result = DeploymentReceiptGetResultV1Schema.parse(await invoke(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, addressInput));
            requireOutcome(result.ok && result.deployment.environmentId === addressInput.environmentId
                && result.deployment.id === addressInput.deploymentId, 'Signed CLI returned a different receipt');
            return result.deployment;
        }
        const terminal = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'];
        await expect.poll(async () => terminal.includes((await receipt()).state), {
            timeout: 180_000, message: 'Wait for the issued receipt to settle',
        }).toBe(true);
        const beforeStop = await receipt();
        requireOutcome(beforeStop.state === 'succeeded', `Receipt settled as ${beforeStop.state}`);
        const environment = DeploymentEnvironmentGetResultV1Schema.parse(await invoke(
            DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { environmentId },
        ));
        requireOutcome(environment.ok && environment.environment.controllerMachineId === null
            && environment.targetLinks.length === 1, 'Expected the one controller-free Environment target');
        const observed = DeploymentObservationGetResultV1Schema.parse(await invoke(DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, {
            ...addressInput, targetLinkId: environment.targetLinks[0]!.id,
        }));
        requireOutcome(observed.ok && observed.receipt?.deployment.id === accepted.deploymentId,
            'Signed observation omitted the exact provider receipt');
        const providerDeploymentId = observed.receipt.providerDeploymentId;
        const providerResponse = await vercel(`/v13/deployments/${encodeURIComponent(providerDeploymentId)}`);
        requireOutcome(providerResponse.ok, `Vercel deployment read returned HTTP ${providerResponse.status}`);
        const provider: { id?: string; projectId?: string; readyState?: string; target?: string;
            gitSource?: { sha?: string }; meta?: { githubCommitSha?: string } } = await providerResponse.json();
        requireOutcome(provider.id === providerDeploymentId && provider.projectId === config.projectId
            && provider.readyState === 'READY' && provider.target === 'production'
            && (provider.gitSource?.sha ?? provider.meta?.githubCommitSha) === config.commit,
        'Vercel readback must confirm the same project, production deployment and pinned commit');

        stage = 'signed CLI late Stop';
        const stopped = DeploymentCancelResultV1Schema.parse(await invoke(DEPLOYMENT_CANCEL_ACTION_ID_V1, {
            ...addressInput, expectedReceiptRevision: beforeStop.revision,
        }));
        requireOutcome(stopped.ok, 'Late Stop refused');
        const afterStop = await receipt();
        requireOutcome(afterStop.state === beforeStop.state && afterStop.revision === beforeStop.revision,
            'Late Stop changed the settled receipt');
        await assertZeroMachines();
        console.log(JSON.stringify({ stage: 'verified', appSha: config.appSha, ...addressInput,
            providerDeploymentId, revision: afterStop.revision, state: afterStop.state, lateStop: 'unchanged' }));
    } catch {
        // Playwright diagnostics and CLI output can include credential input or storage.
        failed = true;
        console.error(`Vercel D2 failed during ${stage}`);
    } finally {
        if (environmentId) {
            try {
                const result = DeploymentEnvironmentGetResultV1Schema.parse(await invoke(
                    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { environmentId },
                ));
                requireOutcome(result.ok && result.targetLinks.length === 1, 'Expected the disposable Environment target');
                const targetLink = result.targetLinks[0]!;
                const unlinked = DeploymentTargetUnlinkResultV1Schema.parse(await invoke(DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1, {
                    environmentId, targetLinkId: targetLink.id, expectedRevision: result.environment.revision,
                    expectedTargetLinkRevision: targetLink.revision, requestKey: randomUUID(), detachKeepRunning: true,
                }));
                requireOutcome(unlinked.ok, 'Detach refused');
            } catch {
                cleanupFailures.push('detach the disposable Environment target');
            }
        }
        if (auth) {
            try {
                const response = await accountRequest('/v1/auth/account/delete', { confirmation: 'DELETE' });
                requireOutcome(response.ok, 'Account deletion refused');
                const after = await accountRequest('/v1/account/profile');
                requireOutcome(after.status === 401, 'Erased Account credentials are still accepted');
            } catch {
                cleanupFailures.push('erase or verify the disposable Account');
            }
        }
        await browser?.close().catch(() => cleanupFailures.push('close the managed Browser'));
        await rm(testDir, { recursive: true, force: true }).catch(() => cleanupFailures.push('remove the disposable CLI home'));
        for (const failure of cleanupFailures) console.error(`Vercel D2 cleanup could not ${failure}`);
    }
    if (failed || cleanupFailures.length) process.exitCode = 1;
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch (error) {
    // Invalid URLs can include credentials. Let argument validation disclose only this fixed message.
    console.error(error instanceof Error && error.constructor === Error ? error.message : 'Invalid Vercel D2 configuration');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Vercel D2 configuration valid. No live operations ran.');
if (config && !config.checkOnly) {
    await replay(config).catch(() => {
        console.error('Vercel D2 could not qualify its credential locator and exact provider fixture');
        process.exitCode = 1;
    });
}
