/**
 * From the repository root, route the live replay through the normal executor.
 *
 * ./apps/stack/bin/hstack-exec -- pnpm --filter @happier-dev/tests exec node \
 *   scripts/runTsxEntrypoint.mjs src/testkit/liveQa/vercelD2.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=HOME_ID --app-sha=LOADED_SHA \
 *   --repository=OWNER/REPO --ref=PINNED_REF --commit=GIT_SHA \
 *   --vercel-team=team_ID --vercel-project=prj_ID --project-label=PROJECT \
 *   --token-file=/private/disposable-project.token --deploy-to-disposable-project
 *
 * Supply a compatible, independently identified App and an approved disposable
 * Vercel project with an access token scoped to that single project. The job
 * issues one production deploy and checks late Stop by default. For Running
 * Stop, add --running-stop --home-sha=LOADED_SHA and use an unused Preview
 * branch with a deliberately slow build. The job
 * attempts to detach its Happier target, erase its disposable Account and close
 * its Chromium browser. It leaves the provider receipt for readback. The final
 * record reports the replay and fixture cleanup separately.
 *
 * Add --check-config to validate arguments without reading credentials or
 * contacting the App, Home or Vercel.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';

import type { BrowserContext } from '@playwright/test';
import type { TestSigningAuth } from '../auth';

import { reportVercelD2ReplayOutcome } from './vercelD2ReplayOutcome.ts';
import { fillSecretField } from '../uiE2e/fillSecretField';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' }, 'home-sha': { type: 'string' }, 'storage-scope': { type: 'string', default: '' },
        repository: { type: 'string' }, ref: { type: 'string' }, commit: { type: 'string' },
        'vercel-team': { type: 'string' }, 'vercel-project': { type: 'string' },
        'team-label': { type: 'string' }, 'project-label': { type: 'string' },
        'token-file': { type: 'string' }, 'deploy-to-disposable-project': { type: 'boolean' },
        'check-config': { type: 'boolean' }, 'running-stop': { type: 'boolean' },
    } });
    function read(name: keyof typeof values, pattern = /\S/) {
        const value = values[name];
        if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid or missing --${name}`);
        return value;
    }
    function origin(name: 'bed-url' | 'home-url') {
        const url = new URL(read(name));
        const forwardedHome = name === 'home-url' && url.protocol === 'http:'
            && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
        if ((url.protocol !== 'https:' && !forwardedHome) || url.href !== `${url.origin}/`) {
            throw new Error(`Expected an HTTPS origin or an SSH-forwarded loopback Home for --${name}`);
        }
        return url.origin;
    }
    const tokenFile = read('token-file');
    if (!isAbsolute(tokenFile)) throw new Error('Use an absolute credential locator');
    const cdpUrl = process.env.HAPPIER_QA_BROWSER_CDP;
    if (cdpUrl && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/.test(cdpUrl)) {
        throw new Error('Expected the managed Browser CDP loopback URL');
    }
    if (!values['check-config'] && !values['deploy-to-disposable-project']) {
        throw new Error('This live replay needs --deploy-to-disposable-project');
    }
    return {
        bedUrl: origin('bed-url'), homeUrl: origin('home-url'), homeId: read('home-id'),
        appSha: read('app-sha', /^[0-9a-f]{40}$/i), storageScope: values['storage-scope'],
        homeSha: values['running-stop'] ? read('home-sha', /^[0-9a-f]{40}$/i) : values['home-sha'],
        repository: read('repository', /^[\w.-]+\/[\w.-]+$/), ref: read('ref'),
        commit: read('commit', /^[0-9a-f]{40}$/i), teamId: read('vercel-team', /^team_\w+$/),
        projectId: read('vercel-project', /^prj_\w+$/), projectLabel: read('project-label'),
        tokenFile, cdpUrl, checkOnly: values['check-config'], runningStop: values['running-stop'],
    };
}

class ReplayRefusal extends Error {}

function requireOutcome(condition: unknown, message: string): asserts condition {
    if (!condition) throw new ReplayRefusal(message);
}

async function replay(config: ReturnType<typeof configuration>) {
    const token = (await readFile(config.tokenFile, 'utf8')).trim();
    requireOutcome(token, 'The Vercel credential file is empty');
    async function readVercel(path: string, parameters?: Readonly<Record<string, string>>) {
        const url = new URL(path, 'https://api.vercel.com');
        url.searchParams.set('teamId', config.teamId);
        for (const [key, value] of Object.entries(parameters ?? {})) url.searchParams.set(key, value);
        return fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' });
    }
    const projectResponse = await readVercel(`/v9/projects/${config.projectId}`);
    requireOutcome(projectResponse.ok, `Vercel project read returned HTTP ${projectResponse.status}`);
    const project: { id?: string; accountId?: string; name?: string; link?: { org?: string; repo?: string; type?: string } } =
        await projectResponse.json();
    requireOutcome(project.id === config.projectId && project.accountId === config.teamId
        && project.name === config.projectLabel && project.link?.type === 'github'
        && `${project.link.org}/${project.link.repo}` === config.repository,
    'The approved Vercel project and its GitHub link must match the replay fixture');

    type Preview = { uid?: string; target?: string | null; readyState?: string; meta?: { githubCommitSha?: string } };
    async function readPreviews() {
        const response = await readVercel('/v7/deployments', {
            projectId: config.projectId, 'meta-githubCommitSha': config.commit,
        });
        requireOutcome(response.ok, `Vercel Preview list returned HTTP ${response.status}`);
        const list: { deployments?: Preview[] } = await response.json();
        requireOutcome(Array.isArray(list.deployments), 'Expected an array of Vercel deployments');
        return list.deployments.filter(entry => entry.meta?.githubCommitSha === config.commit);
    }
    if (config.runningStop) {
        const branch = `refs/heads/${config.ref}`;
        const advertised = execFileSync('git', ['ls-remote', '--exit-code', '--refs', '--',
            `https://github.com/${config.repository}.git`, branch], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        requireOutcome(advertised.trim() === `${config.commit}\t${branch}`, 'The Preview branch has moved from its approved commit');
        requireOutcome((await readPreviews()).length === 0, 'This Preview commit already has a Vercel receipt');
    } else {
        const refResponse = await fetch(`https://api.github.com/repos/${config.repository}/commits/${encodeURIComponent(config.ref)}`, {
            headers: { Accept: 'application/vnd.github+json' }, redirect: 'error',
        });
        requireOutcome(refResponse.ok, `GitHub ref read returned HTTP ${refResponse.status}`);
        const ref: { sha?: string } = await refResponse.json();
        requireOutcome(ref.sha === config.commit, 'The fixture ref has moved from its approved commit');
    }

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
            DeploymentHostedTargetLinkInputV1Schema, DeploymentTargetHostedCheckInputV1Schema, DeploymentTargetUnlinkResultV1Schema,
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
    let browserContext: BrowserContext | undefined;
    let auth: TestSigningAuth | undefined;
    let cliServerProfileId: string | undefined;
    let accountId: string | undefined;
    let environmentId: string | undefined;
    let previewDispatched = false;
    let previewSettled = false;
    const cleanupFailures: string[] = [];
    let failed = false;
    let stage = 'create disposable Account';
    async function invoke(actionId: string, input: Readonly<Record<string, unknown>>) {
        requireOutcome(cliServerProfileId, 'The disposable CLI profile is missing');
        const result = await runCliJson({
            testDir, cliHomeDir, serverUrl: config.homeUrl, webappUrl: config.bedUrl,
            env: process.env, label: actionId, timeoutMs: null, acceptedExitCodes: [0, 1],
            launchOptions: { preferSourceEntrypoint: true },
            args: ['actions', 'invoke', actionId, '--input-json', JSON.stringify({ serverId: config.homeId, ...input }),
                '--server-id', cliServerProfileId, '--yes', '--json'],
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
        const profile = await accountRequest('/v1/account/profile');
        requireOutcome(profile.ok, `Disposable Account profile returned HTTP ${profile.status}`);
        const identity: { id?: unknown } = await profile.json();
        requireOutcome(typeof identity.id === 'string' && /^[a-z0-9_-]+$/i.test(identity.id), 'Missing disposable Account ID');
        accountId = identity.id;
        const account = 'accountMachineKey' in recovered && recovered.accountMachineKey instanceof Uint8Array
            ? { mode: 'dataKey' as const, auth: { ...recovered, accountMachineKey: recovered.accountMachineKey } }
            : { mode: 'tokenOnly' as const, auth: recovered };
        const cliProfile = await seedCliAuthForTestAccount({ ...account, cliHome: cliHomeDir, serverUrl: config.homeUrl });
        cliServerProfileId = cliProfile.serverId;
        async function assertZeroMachines() {
            const response = await accountRequest('/v1/machines');
            requireOutcome(response.ok, 'Signed Machine inventory refused');
            const inventory: unknown = await response.json();
            requireOutcome(Array.isArray(inventory) && inventory.length === 0, 'Expected zero Machines on the disposable Account');
        }
        await assertZeroMachines();

        stage = 'cold Browser paste and Vercel Where selection';
        browser = config.cdpUrl ? await chromium.connectOverCDP(config.cdpUrl) : await chromium.launch();
        browserContext = await browser.newContext({ locale: 'en-US' });
        const page = await browserContext.newPage();
        await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
            serverUrl: config.homeUrl, credentials: buildTestAccountCliAuthCredentials(account),
            storageScope: config.storageScope, serverIdentityId: config.homeId,
        }));
        if (config.runningStop) {
            await page.route(url => url.origin === config.homeUrl
                && /^\/v1\/deployments\/environments\/[^/]+\/(targets|deploy)$/.test(url.pathname), async route => {
                const request = route.request();
                if (request.method() !== 'POST') return route.continue();
                const body = request.postDataJSON();
                if (new URL(request.url()).pathname.endsWith('/targets')) {
                    const link = DeploymentHostedTargetLinkInputV1Schema.safeParse(body);
                    if (link.success && link.data.hostedProvider.v.providerEnvironment.selection.kind === 'preview'
                        && link.data.hostedProvider.v.providerIdentity.providerAccountId === config.teamId
                        && link.data.hostedProvider.v.providerIdentity.providerResourceId === config.projectId) return route.continue();
                } else if (!previewDispatched && body?.branch === config.ref) {
                    previewDispatched = true;
                    return route.continue();
                }
                await route.abort();
            });
        }
        await page.goto(`${config.bedUrl}/projects/new-app`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
        const address = page.getByTestId('newApp.code.address');
        await address.fill(`https://github.com/${config.repository}`, { timeout: 300_000 });
        await address.press('Enter');
        await page.getByTestId('newApp.code:pasted').waitFor();
        await page.getByTestId('newApp.continue').click();
        await page.getByTestId('project-deployments.draft.target:happier.deploy.vercel/runtime').click();
        const scope = config.runningStop ? 'preview' : 'production';
        const checked = page.waitForResponse(async response => {
            const url = new URL(response.url());
            if (url.origin !== config.homeUrl || url.pathname !== DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1
                || response.request().method() !== 'POST') return false;
            const request = DeploymentTargetHostedCheckInputV1Schema.safeParse(response.request().postDataJSON());
            if (!request.success || request.data.newProject?.repository?.repository.nameWithOwner !== config.repository) return false;
            const body: unknown = await response.json().catch(() => undefined);
            const check = DeploymentTargetCheckResultV1Schema.safeParse(body);
            const observedScope = check.success && check.data.kind !== 'alreadyLinked'
                ? check.data.provider.providerEnvironment.selection.kind : null;
            const errorCode = typeof body === 'object' && body !== null && 'errorCode' in body
                && typeof body.errorCode === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(body.errorCode) ? body.errorCode : null;
            console.log(JSON.stringify({ stage: 'hosted Check', status: response.status(),
                kind: check.success ? check.data.kind : null, observedScope, errorCode }));
            return response.ok() && check.success && check.data.kind === 'ready'
                && check.data.provider.providerIdentity.providerResourceId === config.projectId
                && check.data.provider.providerIdentity.providerAccountId === config.teamId
                && observedScope === scope;
        }, { timeout: 120_000 });
        void checked.catch(() => undefined);
        stage = 'save scoped Vercel token for Home deploy';
        await fillSecretField(page.getByTestId('project-deployments.platform.homeToken.form').locator('input'), token, 'the Vercel token');
        await page.getByTestId('project-deployments.platform.homeToken.information').waitFor();
        await page.getByTestId('project-deployments.platform.homeToken.save').click();
        // The editor resolves the token's sole Team and project without rendering choice rows.
        if (config.runningStop) {
            stage = 'choose Preview environment';
            await page.getByTestId('project-deployments.platform.field:providerEnvironment').click();
            await page.getByText('Preview', { exact: true }).last().click();
        }
        stage = 'wait for hosted Check';
        await checked;
        stage = 'continue after hosted Check';
        await page.getByTestId('project-deployments.draft.continue').click();
        const branch = page.getByTestId('project-deployments.draft.ref');
        await branch.click();
        await page.getByText('Other branch or revision…', { exact: true }).click();
        await page.getByTestId('web-prompt-input').fill(config.ref);
        await page.getByTestId('web-prompt-confirm').click();
        await expect(branch).toContainText(config.ref);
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
        const evidence = { appSha: config.appSha, homeSha: config.homeSha, ...addressInput };
        console.log(JSON.stringify({ stage: 'accepted', accountId, ...evidence }));

        stage = 'signed CLI receipt and provider readback';
        async function receipt() {
            const result = DeploymentReceiptGetResultV1Schema.parse(await invoke(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, addressInput));
            requireOutcome(result.ok && result.deployment.environmentId === addressInput.environmentId
                && result.deployment.id === addressInput.deploymentId, 'Signed CLI returned a different receipt');
            return result.deployment;
        }
        const terminal = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'];
        let providerDeploymentId: string;
        let beforeStop: Awaited<ReturnType<typeof receipt>>;
        if (config.runningStop) {
            stage = 'read the exact running Home receipt and active Vercel Preview';
            await expect.poll(async () => (await receipt()).state, { timeout: 90_000 }).not.toBe('queued');
            await expect.poll(async () => (await readPreviews()).length, { timeout: 90_000 }).toBe(1);
            const [preview] = await readPreviews();
            const providerState = preview?.readyState;
            requireOutcome(preview?.uid && (preview.target == null || preview.target === 'preview')
                && (providerState === 'INITIALIZING' || providerState === 'BUILDING'), 'Expected an active Vercel Preview');
            providerDeploymentId = preview.uid;
            beforeStop = await receipt();
            requireOutcome(beforeStop.state === 'running', 'Stop needs the issued receipt in running state');
            console.log(JSON.stringify({ stage: 'running', ...evidence, providerDeploymentId,
                providerState, revision: beforeStop.revision }));

            stage = 'Browser Running Stop';
            const stopResponse = page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === config.homeUrl && response.request().method() === 'POST'
                    && url.pathname === `/v1/deployments/environments/${environmentId}/deployments/${accepted.deploymentId}/transitions`
                    && response.request().postDataJSON()?.kind === 'cancel';
            }, { timeout: 180_000 });
            void stopResponse.catch(() => undefined);
            await page.getByTestId('newApp.deploy.live.cancel').click();
            const confirm = page.getByRole('button', { name: 'Cancel deploy', exact: true });
            const next = await Promise.race([stopResponse.then(() => 'submitted'), confirm.waitFor().then(() => 'confirm')]);
            if (next === 'confirm') await confirm.click();
            const response = await stopResponse;
            const stopped = DeploymentCancelResultV1Schema.parse(await response.json());
            console.log(JSON.stringify({ stage: 'stop response', ...evidence, http: response.status(), providerDeploymentId,
                state: stopped.ok && 'state' in stopped ? stopped.state : undefined, error: stopped.ok ? undefined : stopped.error }));
            requireOutcome(response.ok() && stopped.ok && 'deploymentId' in stopped && stopped.deploymentId === accepted.deploymentId
                && stopped.environmentId === addressInput.environmentId
                && (stopped.state === 'outcome_unknown' || stopped.state === 'cancelled'),
            'Browser Stop did not accept cancellation for the issued receipt');
            stage = 'wait for the hosted receipt to settle';
            // Home may acknowledge Stop before the provider reports its terminal state.
            await expect.poll(async () => {
                const current = await receipt();
                return current.settledAtMs !== undefined && terminal.includes(current.state);
            }, { timeout: 180_000 }).toBe(true);
        } else {
            await expect.poll(async () => terminal.includes((await receipt()).state), {
                timeout: 180_000, message: 'Wait for the issued receipt to settle',
            }).toBe(true);
            beforeStop = await receipt();
            requireOutcome(beforeStop.state === 'succeeded', `Receipt settled as ${beforeStop.state}`);
            const observed = DeploymentObservationGetResultV1Schema.parse(await invoke(DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, {
                ...addressInput, targetLinkId: beforeStop.targetLinkId,
            }));
            requireOutcome(observed.ok && observed.receipt?.deployment.id === accepted.deploymentId,
                'Signed observation omitted the exact provider receipt');
            providerDeploymentId = observed.receipt.providerDeploymentId;
        }

        stage = 'signed CLI and Vercel readback';
        const environment = DeploymentEnvironmentGetResultV1Schema.parse(await invoke(
            DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { environmentId },
        ));
        requireOutcome(environment.ok && environment.environment.controllerMachineId === null
            && environment.targetLinks.length === 1, 'Expected the one controller-free Environment target');
        const providerResponse = await readVercel(`/v13/deployments/${encodeURIComponent(providerDeploymentId)}`);
        requireOutcome(providerResponse.ok, `Vercel deployment read returned HTTP ${providerResponse.status}`);
        const provider: { id?: string; projectId?: string; readyState?: string; target?: string | null;
            gitSource?: { sha?: string }; meta?: { githubCommitSha?: string } } = await providerResponse.json();
        requireOutcome(provider.id === providerDeploymentId && provider.projectId === config.projectId
            && (provider.gitSource?.sha ?? provider.meta?.githubCommitSha) === config.commit,
        'Vercel readback must confirm the same project, deployment and pinned commit');

        if (config.runningStop) {
            previewSettled = ['READY', 'ERROR', 'CANCELED'].includes(provider.readyState ?? '');
            requireOutcome((provider.target == null || provider.target === 'preview') && provider.readyState === 'CANCELED',
                'Vercel did not settle the exact Preview as CANCELED');
        } else {
            requireOutcome(provider.target === 'production' && provider.readyState === 'READY', 'Expected a ready Vercel production deploy');
            stage = 'signed CLI late Stop';
            const stopped = DeploymentCancelResultV1Schema.parse(await invoke(DEPLOYMENT_CANCEL_ACTION_ID_V1, {
                ...addressInput, expectedReceiptRevision: beforeStop.revision,
            }));
            requireOutcome(stopped.ok, 'Late Stop refused');
        }
        const afterStop = await receipt();
        requireOutcome(config.runningStop ? afterStop.state === 'cancelled' && afterStop.revision > beforeStop.revision
            && afterStop.settledAtMs !== undefined : afterStop.state === beforeStop.state && afterStop.revision === beforeStop.revision,
        'Stop did not produce the expected Home receipt transition');
        await assertZeroMachines();
        console.log(JSON.stringify({ stage: 'verified', ...evidence, providerDeploymentId, providerState: provider.readyState,
            revision: afterStop.revision, state: afterStop.state }));
    } catch (error) {
        // Playwright diagnostics and CLI output can include credential input or storage.
        failed = true;
        console.error(`Vercel D2 failed during ${stage}`, error instanceof ReplayRefusal ? error.message : error instanceof Error ? error.name : 'Unknown error');
    } finally {
        if (previewDispatched && !previewSettled) {
            const exact = await readPreviews().catch(() => []);
            previewSettled = exact.length === 1 && ['READY', 'ERROR', 'CANCELED'].includes(exact[0]?.readyState ?? '');
        }
        const reconcilePreview = previewDispatched && !previewSettled;
        let accountErased = false;
        if (reconcilePreview) {
            cleanupFailures.push('reconcile the dispatched Preview before fixture cleanup');
            console.error(JSON.stringify({ stage: 'reconcile dispatched Preview before cleanup', accountId, environmentId }));
        }
        if (environmentId && !reconcilePreview) {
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
        if (auth && !reconcilePreview) {
            try {
                const response = await accountRequest('/v1/auth/account/delete', { confirmation: 'DELETE' });
                requireOutcome(response.ok, 'Account deletion refused');
                const after = await accountRequest('/v1/account/profile');
                requireOutcome(after.status === 401, 'Erased Account credentials are still accepted');
                accountErased = true;
                console.log(JSON.stringify({ stage: 'account erased', readbackHttp: after.status }));
            } catch {
                cleanupFailures.push('erase or verify the disposable Account');
            }
        }
        await browserContext?.close().catch(() => cleanupFailures.push('close the disposable Browser context'));
        await browser?.close().catch(() => cleanupFailures.push('close the managed Browser'));
        if (auth && !accountErased) {
            // The CLI credential cannot erase its Account. Preserve the present-user bearer only for cleanup.
            const accountTokenFile = join(testDir, 'account-cleanup.token');
            await writeFile(accountTokenFile, auth.token, { mode: 0o600, flag: 'wx' }).then(() => {
                console.error(JSON.stringify({ stage: 'Account cleanup pending', accountId, accountTokenFile, cliHomeDir }));
            }, () => cleanupFailures.push('save the protected Account cleanup locator'));
        } else {
            await rm(testDir, { recursive: true, force: true }).catch(() => cleanupFailures.push('remove the disposable CLI home'));
        }
    }
    process.exitCode = reportVercelD2ReplayOutcome(failed ? 'failed' : 'passed', cleanupFailures);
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
