import { test, expect, type Page } from '@playwright/test';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION, CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { execFileSync } from 'node:child_process';
import { GITHUB_PLUGIN_ID, GITHUB_CONNECTED_ACCOUNT_SERVICE } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../plugins/scm-github/src/adapter';
import { startGithubCliBoundary } from '../../src/testkit/githubCliBoundary';
import { prepareSourceCliPluginUiArtifacts } from '../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs';
import { prepareNativeCustody } from '../../../../apps/cli/src/test-setup';
import { writeExecutableShim } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { repoRootDir } from '../../src/testkit/paths';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { z } from 'zod';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExternalActionMachineRuntimeDemandV1, readExternalActionRequesterAccountContentDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { allowsApiTokenContentDelegation } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createClientCredential } from '../../../sdk/src/clientCredential';
import { connectExternalMcp, parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { recordCanvasPngText } from '../../src/testkit/uiE2e/recordCanvasPngText';
import { createUsageWidgetPresets, flattenWidgetLayoutWidgetsV1, readWidgetSurfaceArtifactHeaderV1, readWidgetSurfaceArtifactV1, WidgetAreaLayoutV1Schema, WidgetAreaPresetV1Schema, type UsageWidgetPresetId } from '@happier-dev/protocol/widgets';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, projectSessionSharedMetadataV1 } from '@happier-dev/protocol';
import { seedUsageQaQuota } from '../../src/testkit/usageQa/seedUsageQaQuota';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { AccountEncryptionCurrentnessResponseSchema, AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import {
  UsageSourceDismissResultV1Schema, UsageSourcesActionListV1Schema, UsageSourceResultV1Schema,
  type UsageSourceActionId, type UsageSourceActionInputById,
} from '@happier-dev/protocol/usage/usageSources';
import {
  USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID,
  USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID,
} from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { usageViewReadyExpression } from '../../../../apps/stack/scripts/perf/journeys/usage.mjs';
import { createRunDirs } from '../../src/testkit/runDir';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { writeUsageEvent } from '../../src/testkit/usageAnalytics';
import {
  gotoDomContentLoadedWithRetries,
  normalizeLoopbackBaseUrl,
  waitForAuthenticatedRouteUi,
} from '../../src/testkit/uiE2e/pageNavigation';
import { buildAuthBootstrapStorageSnapshot, buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { createSession } from '../../src/testkit/sessions';
import { registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount, seedCliTokenOnlyAuthForServer } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, fakeClaudeFixturePath, readFakeClaudeSessionMcpToolOutcome } from '../../src/testkit/fakeClaude';
import { waitForTerminalConnectReadySurface } from '../../src/testkit/uiE2e/terminalConnectApprovalFlow';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const storageScope = `e2e-usage-dashboard-${run.runId}`;
const presets = createUsageWidgetPresets();
const overview = 'overview' satisfies UsageWidgetPresetId;
const recap = 'recap' satisfies UsageWidgetPresetId;
const CLIErrorCode = z.object({ code: z.string() });
const sources = 'sources' satisfies UsageWidgetPresetId;

function widget(layout: UsageWidgetPresetId, definition?: string) {
  const preset = presets.find(preset => preset.id === layout);
  const placement = preset && flattenWidgetLayoutWidgetsV1(WidgetAreaPresetV1Schema.parse(preset).items).find(({ instance }) =>
    !definition || (instance.definition.kind === 'builtin' && instance.definition.id === definition));
  if (!placement) throw new Error(`Missing Usage fixture widget for ${layout}/${definition ?? 'lead'}`);
  return `usage-area.widget.${placement.instance.id}`;
}

const summary = widget(overview, 'usage_period_summary');
const daily = widget(overview, 'usage_daily');
const privateModel = 'recap-private-model-witness';
const summaryHeroId = `${summary}.body.hero-value`;

async function selectSavedUsageView(page: Page, id: string) {
  const picker = page.getByTestId('usage-views.current');
  if (await picker.isVisible()) {
    await picker.click();
    await page.getByTestId(`usage-views.current.option.${id}`).click();
  } else {
    await page.getByTestId(`usage-views.tabs:${id}`).click();
  }
  await expect(page).toHaveURL(url => url.searchParams.get('layoutId') === id);
}

async function selectView(page: Page, id: UsageWidgetPresetId) {
  await selectSavedUsageView(page, id);
  await expect(page.getByTestId(`${widget(id)}.frame.title`)).toBeVisible();
}

async function openSessionComposer(page: Page, webUrl: string, session: string) {
  const expectedPathname = `/session/${session}`;
  const targetUrl = `${webUrl}${expectedPathname}?happier_hmr=0`;
  await gotoDomContentLoadedWithRetries(page, targetUrl);
  await waitForAuthenticatedRouteUi({ page, targetUrl, expectedPathname, requiredTestIds: ['session-composer-input'] });
}

async function openWidgetMenu(page: Page, id: string) {
  await page.getByTestId(id).hover();
  await page.getByTestId(`${id}.menuTrigger`).click();
}

test.describe('ui e2e: usage dashboard', () => {
  test.use({ viewport: { width: 1200, height: 900 } });

  const suiteDir = run.testDir('usage-dashboard-suite');

  let server: StartedServer | null = null;
  let plainHome: Promise<StartedServer> | undefined;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  async function startUsageHome(mode: 'plain' | 'e2ee', testDir: string) {
    const port = await reserveAvailablePort();
    return startServerLight({
      testDir,
      port,
      dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
        HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1',
      },
    });
  }

  function selectUsageHome(mode: 'plain' | 'e2ee') {
    if (mode === 'e2ee') {
      if (!server) throw new Error('Missing encrypted Home fixture');
      return server;
    }
    return plainHome ??= startUsageHome('plain', run.testDir('usage-dashboard-plain-home'));
  }

  test('protects native source dismissal across signed Plain Accounts', { tag: '@usage' }, async () => {
    test.setTimeout(540_000);
    const home = await startUsageHome('plain', run.testDir('usage-sources-signed-plain-home'));
    try {
      await exerciseSources({ mode: 'plain', serverUrl: home.baseUrl, webUrl: home.baseUrl });
    } finally {
      await home.stop();
    }
  });

  test.describe('mounted', () => {
    test.beforeAll(async () => {
      const uiWebEnv = {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
        HAPPIER_E2E_UI_WEB_MODE: process.env.HAPPIER_E2E_UI_WEB_MODE ?? 'export',
        HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
        HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS:
          process.env.HAPPIER_E2E_UI_WEB_EXPORT_STARTUP_STALL_TIMEOUT_MS ?? '600000',
        HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
        HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
      };
      test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
      await mkdir(suiteDir, { recursive: true });

      server = await startUsageHome('e2ee', suiteDir);

      ui = await startUiWeb({
        testDir: suiteDir,
        env: {
          ...uiWebEnv,
          EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        },
      });

      uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterAll(async () => {
      test.setTimeout(120_000);
      await ui?.stop().catch(() => {});
      await server?.stop().catch(() => {});
      await plainHome?.then(plain => plain.stop()).catch(() => {});
    });

    test('reads and customizes Usage, admits an outside source, and saves a private Recap', readsAndCustomizesUsage);
    let githubAccountRuntime: ReturnType<typeof prepareSourceCliPluginUiArtifacts> | undefined;
    let nativeSessionRuntime: ReturnType<typeof prepareNativeCustody> | undefined;
    for (const mode of ['plain', 'e2ee'] as const) {
      test(`links the merged change to the cost of the Session that produced it (${mode})`, { tag: '@usage' }, async ({ page }) => {
        test.setTimeout(540_000);
        if (!uiBaseUrl) throw new Error('missing Web fixture');
        if (process.platform === 'linux') {
          nativeSessionRuntime ??= prepareNativeCustody(join(repoRootDir(), 'apps', 'cli'), undefined, { sessionTargets: false });
          await nativeSessionRuntime;
        }
        const { baseUrl: serverUrl } = await selectUsageHome(mode);
        const webUrl = uiBaseUrl;
        const account = await createUsageAccount(serverUrl, mode);
        const { headers, authSnapshot } = account;
        const testDir = run.testDir(`merged-usage-work-${mode}`);
        // This fixture launches the CLI from source. Prepare the real bundled Account graph before authentication.
        githubAccountRuntime ??= prepareSourceCliPluginUiArtifacts({
          repoRoot: repoRootDir(), workspaceNames: ['plugins-scm-github'],
          inputCacheDir: join(testDir, 'plugin-graph-cache'),
        });
        expect(await githubAccountRuntime).toMatchObject({ pluginFailures: [] });
        const cliHomeDir = join(testDir, 'cli-home');
        const directory = join(testDir, 'workspace');
        const file = join(directory, 'release.txt');
        const fixtureScript = join(repoRootDir(), 'packages/tests/src/fixtures/fake-grok-usage-work.mjs');
        const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
        const isWindows = process.platform === 'win32';
        const vendorPath = await writeExecutableShim({
          dir: testDir,
          fileName: isWindows ? 'grok.cmd' : 'grok',
          contents: isWindows
            ? `@echo off\r\n"${process.execPath}" "${fixtureScript}" %*\r\n`
            : `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(fixtureScript)} "$@"\n`,
        });
        const repository = 'usage-fixture/merged-work';
        const repositoryPath = `/repos/${repository}`;
        const title = 'Fix the reconnect report';
        const sessionTitle = 'Release report Session';
        await initGitRepo({ repoDir: directory });
        await writeFile(file, 'original\n');
        execGit(directory, ['add', '--', 'release.txt']);
        execGit(directory, ['commit', '-m', 'Initial work']);
        execGit(directory, ['branch', '-M', 'main']);
        execGit(directory, ['remote', 'add', 'origin', `https://github.com/${repository}.git`]);
        const sha = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim();
        const baseSha = sha();
        execGit(directory, ['branch', 'work']);
        execGit(directory, ['symbolic-ref', 'HEAD', 'refs/heads/work']);
        let merged: { headSha: string; mergeSha: string; at: string } | undefined;
        const github = await startGithubCliBoundary({ responseForRequest: request => {
          const path = new URL(request.path, 'https://api.github.com');
          if (path.pathname === repositoryPath) return { statusCode: 200, body: {
            full_name: repository, html_url: `https://github.com/${repository}`, default_branch: 'main', private: true,
          } };
          if (path.pathname !== `${repositoryPath}/pulls`) return undefined;
          return { statusCode: 200, body: merged && path.searchParams.get('state') !== 'open' ? [{
            number: 1, title, state: 'closed', merged: true, draft: false, merged_at: merged.at,
            html_url: `https://github.com/${repository}/pull/1`, merge_commit_sha: merged.mergeSha,
            base: { ref: 'main', sha: baseSha }, head: { ref: 'work', sha: merged.headSha },
          }] : [] };
        } });
        try {
          await installAuthBootstrapStorageSnapshot(page, authSnapshot);
          const { machineId } = await enrollUsageTerminal(page, testDir, cliHomeDir, account);
          const env = {
            ...withWorkspaceSourceRuntime({ ...process.env, ...github.env }), CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            PATH: [testDir, process.env.PATH].filter(Boolean).join(delimiter),
            HAPPIER_GROK_PATH: vendorPath,
            GROK_CONNECTED_ACCOUNT_MODE: 'api-key', XAI_API_KEY: 'synthetic-only', XAI_BASE_URL: 'http://127.0.0.1:1',
            GH_CONFIG_DIR: join(testDir, 'gh'), GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '',
          };
          const daemon = await startTestDaemon({
            testDir, happyHomeDir: cliHomeDir, env, requireMachineControlReady: true,
          });
          try {
            const invoke = async (action: string, input: unknown, options?: { local?: boolean; acceptHeld?: boolean }) => {
              const result = await runCliJson({
                testDir, cliHomeDir, serverUrl, webappUrl: webUrl, env,
                label: `usage-work-${action}-${randomUUID()}`, acceptedExitCodes: [1],
                args: ['actions', 'invoke', action, ...(options?.local ? [] : ['--machine-id', machineId]),
                  '--input-json', JSON.stringify(input), '--yes', '--json'],
              });
              const error = result.error;
              if (options?.acceptHeld && !result.ok && error && typeof error === 'object' && 'code' in error && error.code === 'approval_result_held') {
                return;
              }
              if (!result.ok) {
                const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                  && /^[a-z][a-z0-9_.-]+$/u.test(error.code) ? error.code : 'unknown';
                throw new Error(`Fixture Action ${action} refused (${code})`);
              }
              return result.data;
            };
            const service = GITHUB_CONNECTED_ACCOUNT_SERVICE;
            const readConnected = async () => {
              const value = await invoke(CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1, { service });
              return CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1[CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1].parse(value).accounts;
            };
            expect(await readConnected()).toHaveLength(0);
            const authentication = CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION;
            const begun = ConnectedAccountAttemptResponseSchema.parse(await invoke(authentication.beginConnect, {
              service, modeId: 'fine-grained-pat',
            }));
            if (begun.status !== 'awaitingManual') throw new Error(`Fixture forge connection settled as ${begun.status}`);
            await invoke(authentication.submitManual, {
              attemptId: begun.attemptId, fields: { token: 'constructed-usage-work-forge-credential' },
            }, { acceptHeld: true });
            const accounts = await readConnected();
            expect(accounts).toHaveLength(1);
            const connected = accounts[0];
            if (!connected) throw new Error('Fixture forge Account was not connected');
            const { purpose } = resolveScmHostingConnectedAccountPurposeV1({
              pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID,
            }, GITHUB_CONNECTED_ACCOUNT_SERVICE);
            expect(await invoke('connectedServices.purposes.default.set', {
              purpose, machineId, target: { kind: 'account', account: connected.account.ref },
            })).toMatchObject({ applied: true });

            const session = await startUsageSession({
              testDir, cliHomeDir, serverUrl, webappUrl: webUrl, env,
            }, directory, ['--machine-id', machineId, '--prompt', 'Write the release report.']);
            const readTurn = async () => {
              const reply = await fetchJson<unknown>(`${serverUrl}/v1/sessions/${session}/turns`, { headers });
              expect(reply.status).toBe(200);
              return SessionTurnsProjectionV1Schema.parse(reply.data).turns[0];
            };
            await expect.poll(async () => (await readTurn())?.status, { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toBe('completed');
            const turn = await readTurn();
            if (!turn?.terminalAt) throw new Error('Scripted Work turn did not finish');
            expect(await readFile(file, 'utf8')).toBe('Written by the Work provider');
            await invoke('session.title.set', { sessionId: session, title: sessionTitle });
            execGit(directory, ['add', '--', 'release.txt']);
            execGit(directory, ['commit', '-m', title]);
            const headSha = sha();
            // The daemon remains on the feature checkout. The fixture forge observes its real merge into main.
            const mergeSha = execFileSync('git', ['commit-tree', `${headSha}^{tree}`, '-p', baseSha, '-p', headSha, '-m', title], {
              cwd: directory, encoding: 'utf8',
            }).trim();
            execGit(directory, ['update-ref', 'refs/heads/main', mergeSha, baseSha]);
            const mergeAndParents = execFileSync('git', ['rev-list', '--parents', '-1', mergeSha], { cwd: directory, encoding: 'utf8' }).trim();
            expect(mergeAndParents.split(' ')).toEqual([mergeSha, baseSha, headSha]);
            const query = { queries: [{
              session, period: { relative: '30days' }, includeWorkEvidence: true, includeSessionEvidence: true,
              includeContributions: true, includeComparison: false, includeQuota: false, includeQuotaHistory: false,
            }] };
            const readUsage = async (local: boolean) =>
              UsageQueryBatchResultSchema.parse(await invoke(USAGE_QUERY_ACTION_ID_V1, query, { local })).results[0];
            await expect.poll(async () => {
              const rows = (await readUsage(false))?.accounting?.contributions ?? [];
              return rows.filter(row => row.turnId === turn.turnId && row.cost.costSource === 'provider_reported')
                .map(row => row.cost.reportedUsd);
            }, { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toEqual([1.25]);
            const readOutcome = async () => {
              const result = await readUsage(true);
              const outcome = result?.work?.outcomes.find(candidate => candidate.pullRequest.mergeCommitSha === mergeSha);
              const linkedContributions = new Set(outcome?.contributionIds);
              const allocatedCost = (result?.accounting?.contributions ?? [])
                .filter(row => linkedContributions.has(row.id) && row.turnId === turn.turnId && row.cost.costSource === 'provider_reported')
                .reduce((total, row) => total + (row.cost.reportedUsd ?? 0), 0);
              return { state: outcome?.pullRequest.state, allocatedCost };
            };
            expect(await readOutcome()).toEqual({ state: undefined, allocatedCost: 0 });
            merged = { headSha, mergeSha, at: new Date().toISOString() };
            await expect.poll(readOutcome, { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS })
              .toEqual({ state: 'merged', allocatedCost: 1.25 });

            const workUrl = `${webUrl}/settings/usage?happier_hmr=0&layoutId=work&metric=cost`;
            const valueWidget = widget('work', 'usage_session_value');
            await gotoDomContentLoadedWithRetries(page, workUrl, 420_000);
            await waitForAuthenticatedRouteUi({
              page, targetUrl: workUrl, expectedPathname: '/settings/usage',
              requiredTestIds: ['usage-page.header', `${valueWidget}.frame.title`],
            });
            await page.getByTestId(valueWidget).scrollIntoViewIfNeeded();
            const mergedSession = page.getByTestId(/\.body\.merged-row-[0-9]+$/u).filter({ hasText: sessionTitle });
            await expect(mergedSession.getByText('$1.25', { exact: true })).toBeVisible({ timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
            expect(await readOutcome()).toEqual({ state: 'merged', allocatedCost: 1.25 });
            await expect(mergedSession.getByText(sessionTitle, { exact: true })).toBeVisible();
          } finally {
            await daemon.stop();
          }
        } finally {
          await github.stop();
        }
      });
    }

    test('reopens saved Resets bindings and reads accepted queue inputs and quota observations from Home', { tag: '@usage' }, async ({ page }) => {
      test.setTimeout(540_000);
      if (!uiBaseUrl) throw new Error('Missing Usage Web fixture');
      const { baseUrl } = await selectUsageHome('plain');
      const account = await createUsageAccount(baseUrl, 'plain');
      const headers = { ...account.headers,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
      const request = async <T>(path: string, method = 'GET', body?: unknown): Promise<T> => {
        const response = await fetchJson<T>(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body) });
        if (response.status !== 200 || response.data === undefined) throw new Error(`${method} ${path.split('?')[0]} returned ${response.status}`);
        return response.data;
      };
      const metadata = { path: '/saved-resets', flavor: 'codex' };
      const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
      if (!ownerMetadata.ok) throw new Error('Invalid Resets fixture Session metadata');
      const { session: { id: sessionId } } = await request<{ session: { id: string } }>('/v1/sessions', 'POST', {
        tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState: null })) },
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
        agentState: null, dataEncryptionKey: null,
      });
      await seedUsageQaQuota({ request, material: null,
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), nowMs: Date.now() });
      await installAuthBootstrapStorageSnapshot(page, account.authSnapshot);
      const usageUrl = `${uiBaseUrl}/settings/usage?happier_hmr=0&layoutId=overview`;
      await gotoDomContentLoadedWithRetries(page, usageUrl);
      await waitForAuthenticatedRouteUi({ page, targetUrl: usageUrl, expectedPathname: '/settings/usage',
        requiredTestIds: ['usage-page.header', 'usage-views.create'] });
      const fixtures = [
        { name: 'Resets single', session: sessionId, period: {}, exact: true },
        { name: 'Resets duplicate', session: [sessionId, sessionId], period: {}, exact: true },
        { name: 'Resets all', session: sessionId, period: { relative: 'all' }, exact: false },
        { name: 'Resets year', session: sessionId, period: { relative: 'year' }, exact: false },
      ];
      const views: Array<{ layoutId: string; exact: boolean }> = [];
      for (const { name, session, period, exact } of fixtures) {
        await page.getByTestId('usage-views.create').click();
        await page.getByTestId('web-prompt-input').fill(name);
        await page.getByTestId('web-prompt-confirm').click();
        await expect(page.getByTestId('web-prompt-input')).toHaveCount(0);
        const artifacts = await request<Array<{ id: string; header: string }>>('/v1/artifacts');
        const artifact = artifacts.find(row => readWidgetSurfaceArtifactHeaderV1({ artifactId: row.id,
          header: decodePlainArtifactStoredContent(row.header) })?.title === name);
        if (!artifact) throw new Error(`Home did not return ${name}`);
        const path = `/v1/artifacts/${artifact.id}`;
        const stored = await request<{ body: string; bodyVersion: number }>(path);
        const body = decodePlainArtifactStoredContent(stored.body);
        const saved = readWidgetSurfaceArtifactV1({ artifactId: artifact.id,
          header: z.record(z.string(), z.unknown()).parse(decodePlainArtifactStoredContent(artifact.header)),
          body: body && typeof body === 'object' && 'body' in body && typeof body.body === 'string' ? body.body : '' });
        if (!saved) throw new Error(`Home did not return the saved layout body for ${name}`);
        const { owner } = saved.surface;
        if (owner.kind !== 'corePage' || !owner.layoutId) throw new Error(`Missing saved layout ID for ${name}`);
        const { layoutId } = owner;
        await expect(page).toHaveURL(url => url.searchParams.get('layoutId') === layoutId);
        const layout = WidgetAreaLayoutV1Schema.parse({ ...saved, items: [{
          kind: 'widget', size: 'full', instance: { v: 1, id: layoutId, definition: { kind: 'builtin', id: 'usage_resets' },
            bindings: { session: { kind: 'value', value: session }, period: { kind: 'value', value: period },
              costBasis: { kind: 'value', value: 'auto' } } },
        }] });
        const updated = await request<{ success: boolean }>(path, 'POST', {
          expectedBodyVersion: stored.bodyVersion,
          body: encodePlainArtifactStoredContent({ body: JSON.stringify(layout) }),
        });
        expect(updated.success).toBe(true);
        views.push({ layoutId, exact });
      }

      const localId = randomUUID();
      const pendingText = 'Run the saved follow-up';
      const queued = await request<{ didWrite: boolean; pending?: { localId: string } }>(`/v2/sessions/${sessionId}/pending`, 'POST', {
        localId, messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: pendingText } } },
      });
      expect(queued).toMatchObject({ didWrite: true, pending: { localId } });
      await openSessionComposer(page, uiBaseUrl, sessionId);
      await expect(page.getByText(pendingText, { exact: true })).toBeVisible();

      const usage = page.getByTestId('app-rail-usage');
      if (await usage.isVisible()) {
        await usage.click();
      } else {
        await page.getByTestId('app-rail-more.trigger').click();
        await page.getByTestId('app-rail-more:app-rail-usage').click();
      }
      for (const { layoutId, exact } of views) {
        await expect(page.getByTestId('usage-views.current').or(page.getByTestId(`usage-views.tabs:${layoutId}`)).first()).toBeVisible();
        await selectSavedUsageView(page, layoutId);
        const frame = `usage-area.widget.${layoutId}`;
        await expect(page.getByTestId(`${frame}.body.calendarExport`)).toBeVisible();
        const reset = page.getByTestId(`${frame}.body.resetStart.${localId}.open`);
        if (exact) {
          await expect(reset).toBeEnabled();
          await reset.click();
          const quotaOption = page.getByRole('button', { name: /^Codex Studio · Five-hour\. resets / });
          await expect(quotaOption).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(quotaOption).toBeHidden();
        } else {
          await expect(reset).toHaveCount(0);
        }
      }
    });

    test('generates a story from native Usage and exports the same total as PNG', { tag: '@usage' }, async ({ page }) => {
      test.setTimeout(540_000);
      if (!server || !uiBaseUrl) throw new Error('missing fixtures');
      const serverUrl = server.baseUrl;
      const webUrl = uiBaseUrl;
      const account = await createUsageAccount(serverUrl, 'e2ee');
      await installAuthBootstrapStorageSnapshot(page, account.authSnapshot);

      const testDir = run.testDir('usage-recap-story');
      const cliHomeDir = join(testDir, 'cli-home');
      const workspace = join(testDir, 'workspace');
      await mkdir(workspace, { recursive: true });
      const paired = await enrollUsageTerminal(page, testDir, cliHomeDir, account);
      const nativeExecutable = await writeFakeCodexAppServerScript({
        dir: testDir, requestLogPath: join(testDir, 'vendor-requests.jsonl'),
        turnResponseUsage: { inputTokens: 17, outputTokens: 7, totalTokens: 24 },
      });
      const env = {
        ...withWorkspaceSourceRuntime(process.env), CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
        HAPPIER_CODEX_APP_SERVER_BIN: nativeExecutable, HAPPIER_CODEX_PATH: nativeExecutable, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
      };
      const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, env, requireMachineControlReady: true });
      try {
        // Only the vendor response is scripted. The native runtime is
        // responsible for accounting, Home for reading it, and Usage for the story.
        const startMs = Date.now();
        const session = await runCliJson({ testDir, cliHomeDir, serverUrl, webappUrl: webUrl, env, label: 'recap-native-turn', acceptedExitCodes: [1],
          args: ['session', 'create', '--path', workspace, '--agent', 'codex', '--machine-id', paired.machineId,
            '--terminal-json', '{"mode":"plain"}', '--prompt', 'Count this turn in Recap.', '--json'],
        });
        if (!session.ok) {
          const error = session.error;
          const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code : 'unknown';
          const cause = ActionFailureCauseV1Schema.safeParse(
            error && typeof error === 'object' && 'failureCause' in error ? error.failureCause : undefined,
          );
          const reason = cause.success ? [cause.data.phase, cause.data.errorCode].filter(Boolean).join(' ') : '';
          throw new Error(`Could not start the Recap witness turn (${[code, reason].filter(Boolean).join(', ')})`);
        }
        await expect.poll(async () => {
          const response = await fetchJson<unknown>(`${serverUrl}/v2/usage/query`, {
            method: 'POST', headers: account.headers,
            body: JSON.stringify({ dateRange: { startMs, endMs: Date.now() } }),
          });
          expect(response.status).toBe(200);
          return UsageAnalyticsQueryResponseSchema.parse(response.data).totals.tokens.total;
        }, { timeout: 60_000 }).toBe(24);

        await test.step('Read the downloaded story PNG', async () => {
          const recapUrl = `${webUrl}/settings/usage?happier_hmr=0&layoutId=${recap}&metric=tokens`;
          await gotoDomContentLoadedWithRetries(page, recapUrl);
          await waitForAuthenticatedRouteUi({ page, targetUrl: recapUrl, expectedPathname: '/settings/usage',
            requiredTestIds: ['usage-page.header', `${widget(recap, 'usage_recap')}.frame.title`],
          });
          const recapBody = `${widget(recap, 'usage_recap')}.body`;
          await page.getByTestId(`${recapBody}.play`).click();
          const story = page.getByTestId('usage-recap-story-slide-usage');
          await expect(story.getByTestId('usage-recap-story-facts')).toHaveAccessibleName(/\b24\b/u);
          await page.getByTestId('usage-recap-story-share').click();
          await expect(story).toHaveCount(0);
          await page.getByTestId('usage-recap-format:story').click();
          for (const field of ['names', 'dollars']) {
            await expect(page.getByTestId(`usage-recap-field-${field}.switch`)).toHaveAttribute('aria-checked', 'false');
          }
          const readPaintedText = await recordCanvasPngText(page);
          const save = page.getByTestId('usage-recap-composer.save');
          const saveImage = async () => {
            const [download] = await Promise.all([
              page.waitForEvent('download'),
              save.click(),
            ]);
            expect(download.suggestedFilename()).toMatch(/-story-.*\.png$/u);
            const imagePath = await download.path();
            if (!imagePath) throw new Error('Recap download has no local PNG');
            const png = await readFile(imagePath);
            expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
            const text = await readPaintedText(png);
            await expect(page.getByTestId('usage-recap-image.modal')).toHaveCount(0);
            await expect(save).toBeEnabled();
            return { png, text };
          };
          const exported = await saveImage();
          expect(exported.text).toMatch(/\b24\b/u);
          expect(exported.text).not.toContain('gpt-5.4');
          expect(exported.text).not.toMatch(/[$€£]/u);
          expect(exported.png.readUInt32BE(16)).toBeLessThan(exported.png.readUInt32BE(20));
        });
      } finally {
        await daemon.stop();
      }
    });

    let paritySessionRuntime: ReturnType<typeof prepareNativeCustody> | undefined;
    for (const mode of ['plain', 'e2ee'] as const) {
      test(`reads and dismisses the same source through App, CLI, SDK, both MCP origins and HTTP (${mode})`, { tag: '@usage' }, async ({ page }) => {
        test.setTimeout(540_000);
        if (!uiBaseUrl) throw new Error('missing Web fixture');
        if (process.platform === 'linux') {
          paritySessionRuntime ??= prepareNativeCustody(join(repoRootDir(), 'apps', 'cli'), undefined, { sessionTargets: false });
          await paritySessionRuntime;
        }
        const { baseUrl: serverUrl } = await selectUsageHome(mode);
        await exerciseSourceParity({ mode, serverUrl, webUrl: uiBaseUrl, page });
      });
      test(`imports, stops and deletes one source while keeping another (${mode})`, { tag: '@usage' }, async ({ page }) => {
        test.setTimeout(540_000);
        if (!uiBaseUrl) throw new Error('missing Web fixture');
        const { baseUrl: serverUrl } = await selectUsageHome(mode);
        await exerciseSources({ mode, serverUrl, webUrl: uiBaseUrl, page });
      });
    }
  });

  async function createUsageAccount(serverUrl: string, mode: 'e2ee' | 'plain') {
    const requestHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
    const features = await fetchJson<unknown>(`${serverUrl}/v1/features`);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('Missing fixture Home identity');
    if (mode === 'plain') {
      const signing = await createTestAuth(serverUrl, { allowPlain: true });
      if ('accountMachineKey' in signing) throw new Error('Plain fixture unexpectedly acquired an Account key');
      const auth = await createTestAccountRecoveryAuth(serverUrl, signing);
      const headers = requestHeaders(auth.token);
      const reply = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption`, {
        headers,
      });
      expect(reply.status).toBe(200);
      expect(AccountEncryptionModeResponseSchema.parse(reply.data).mode).toBe('plain');
      const terminal = await createTestTerminalAuth(serverUrl, auth);
      const authSnapshot = buildCredentialsAuthBootstrapStorageSnapshot({
        serverUrl, serverIdentityId: homeId, credentials: { token: auth.token }, storageScope,
      });
      return { serverUrl, homeId, auth, terminal, headers, authSnapshot, authMode: 'tokenOnly' as const };
    }

    const signing = await createTestAuth(serverUrl);
    const enrollment = await createTestAccountRecoveryAuth(serverUrl, signing);
    const enrollmentHeaders = requestHeaders(enrollment.token);
    const profile = await fetchJson<{ id: string }>(`${serverUrl}/v1/account/profile`, { headers: enrollmentHeaders });
    if (profile.status !== 200 || !profile.data?.id) throw new Error('Missing fixture Account identity');
    await enrollAccountFromRecoverySecretV1({
      homeId,
      accountId: profile.data.id,
      recoverySecret: enrollment.accountSigningSeed,
      randomBytes,
      credentialIsCurrent: async () => true,
      mutate: async body => {
        const reply = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption`, {
          method: 'PATCH', headers: enrollmentHeaders, body: JSON.stringify(body),
        });
        expect(reply.status).toBe(200);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(reply.data);
      },
    });
    const auth = await createTestAccountRecoveryAuth(serverUrl, signing, 'ml-dsa-65');
    const authMode = 'dataKey' as const;
    const authSnapshot = buildAuthBootstrapStorageSnapshot({
      serverUrl,
      serverIdentityId: homeId,
      auth,
      mode: authMode,
      storageScope,
    });
    return { serverUrl, homeId, auth, headers: requestHeaders(auth.token), authSnapshot, authMode };
  }

  function enrollUsageTerminal(page: Page | undefined, testDir: string, cliHome: string, account: Awaited<ReturnType<typeof createUsageAccount>>) {
    if (account.authMode === 'tokenOnly') {
      return seedCliTokenOnlyAuthForServer({ cliHome, serverUrl: account.serverUrl, token: account.terminal.token });
    }
    if (!page || !uiBaseUrl) throw new Error('Missing Web fixture for terminal enrollment');
    const sourceEnv = withWorkspaceSourceRuntime(process.env);
    return enrollProjectDaemonHome({
      testDir, homeDir: cliHome, serverUrl: account.serverUrl, webappUrl: uiBaseUrl, serverId: account.homeId,
      sourceOptions: sourceEnv.NODE_OPTIONS ?? '',
      account: { auth: account.auth, uiCredentials: buildTestAccountCliAuthCredentials({ auth: account.auth, mode: account.authMode }) },
      completeTerminalConnect: async ({ connectUrl, waitForSuccess }) => {
        await gotoDomContentLoadedWithRetries(page, connectUrl);
        expect(await waitForTerminalConnectReadySurface(page)).toBe('approve');
        await page.getByTestId('terminal-connect-approve').click();
        await waitForSuccess();
      },
    });
  }

  async function invokeNativeUsage<Action extends UsageSourceActionId>(
    params: Omit<Parameters<typeof runCliJson>[0], 'label' | 'args'>,
    action: Action, target: UsageSourceActionInputById[Action],
  ) {
    const result = await runCliJson({ ...params, label: `usage-native-${action}-${randomUUID()}`,
      args: ['actions', 'invoke', action, '--machine-id', target.machineId,
        '--yes', '--json', '--input-json', JSON.stringify(target)],
    });
    expect(result.ok, action).toBe(true);
    return result.data;
  }

  async function startUsageSession(
    params: Omit<Parameters<typeof runCliJson>[0], 'label' | 'args'>,
    directory: string,
    options: readonly string[],
  ): Promise<string> {
    const result = await runCliJson({ ...params, label: 'usage-session-create', acceptedExitCodes: [1],
      args: ['session', 'create', '--path', directory, '--agent', 'grok', '--terminal-json', '{"mode":"plain"}',
        '--json', ...options],
    });
    if (!result.ok) {
      const error = result.error;
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : 'unknown';
      const cause = ActionFailureCauseV1Schema.safeParse(
        error && typeof error === 'object' && 'failureCause' in error ? error.failureCause : undefined,
      );
      const reason = cause.success && cause.data.errorCode ? `, ${cause.data.phase} ${cause.data.errorCode}` : '';
      throw new Error(`CLI could not start the Usage Session (${code}${reason})`);
    }
    const sessionId = (result.data as { session?: { id?: unknown } } | undefined)?.session?.id;
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new Error('CLI did not return a created Session');
    return sessionId;
  }


  async function readsAndCustomizesUsage({ page }: { page: Page }) {
    test.setTimeout(540_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');

    const serverUrl = server.baseUrl;
    const webUrl = uiBaseUrl;
    const diagnostics = collectBrowserDiagnostics({ page });
    const auth = await createTestAccountRecoveryAuth(serverUrl, await createTestAuth(serverUrl));
    const terminal = await createTestTerminalAuth(serverUrl, auth);
    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
    const profile = await fetchJson<{ id: string }>(`${serverUrl}/v1/account/profile`, { headers });
    const features = await fetchJson<unknown>(`${serverUrl}/v1/features`, { headers });
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (profile.status !== 200 || !profile.data?.id || !homeId) throw new Error('Missing fixture Account or Home identity');
    await enrollAccountFromRecoverySecretV1({
      homeId,
      accountId: profile.data.id,
      recoverySecret: auth.accountSigningSeed,
      randomBytes,
      credentialIsCurrent: async () => true,
      mutate: async body => {
        const reply = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption`, { method: 'PATCH', headers, body: JSON.stringify(body) });
        expect(reply.status).toBe(200);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(reply.data);
      },
    });
    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
      serverUrl,
      serverIdentityId: homeId,
      auth,
      mode: 'dataKey',
      storageScope,
    }));

    const token = auth.token;
    const sessionAlpha = await createSession(serverUrl, token);
    const sessionBeta = await createSession(serverUrl, token);
    const machine = await registerMachineIdentity({ baseUrl: serverUrl, token });
    expect(machine.status).toBe(200);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionAlpha.sessionId,
        observedAt: now - 10 * day,
        agentId: 'claude',
        backendMode: 'claude:remote',
        modelId: 'claude-3.7-sonnet',
        projectKey: 'project-a',
        workspaceId: 'workspace-a',
        source: 'claude_sdk',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-alpha-turn-1',
        turnId: 'turn-1',
        isCumulative: false,
        tokens: { input: 90, output: 30, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 120 },
        cost: { reportedUsd: 1.75, estimatedUsd: 1.25, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
      },
    });
    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionAlpha.sessionId,
        observedAt: now - day,
        agentId: 'claude',
        backendMode: 'claude:remote',
        modelId: privateModel,
        machineId: machine.machineId,
        projectKey: 'project-a',
        workspaceId: 'workspace-a',
        source: 'claude_sdk',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-alpha-turn-2',
        turnId: 'turn-2',
        isCumulative: false,
        tokens: { input: 42, output: 18, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 60 },
        cost: { reportedUsd: 0.85, estimatedUsd: 0.55, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
      },
    });
    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionAlpha.sessionId,
        observedAt: now,
        agentId: 'codex',
        backendMode: 'codex:app-server',
        modelId: 'gpt-5-codex',
        machineId: machine.machineId,
        projectKey: 'project-b',
        workspaceId: 'workspace-a',
        source: 'codex_app_server',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-alpha-turn-3',
        turnId: 'turn-3',
        isCumulative: false,
        tokens: { input: 30, output: 14, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 44 },
        cost: { reportedUsd: 0.5, estimatedUsd: 0.42, currency: 'USD', costSource: 'pricing_estimate', billingContext: 'api_usage' },
      },
    });
    await writeUsageEvent({
      baseUrl: serverUrl,
      token,
      request: {
        sessionId: sessionBeta.sessionId,
        observedAt: now,
        agentId: 'claude',
        backendMode: 'claude:remote',
        modelId: 'claude-3.7-sonnet',
        projectKey: 'project-b',
        workspaceId: 'workspace-b',
        source: 'claude_sdk',
        scope: 'turn_delta',
        externalKey: 'usage-dashboard-beta-turn-1',
        turnId: 'turn-1',
        isCumulative: false,
        tokens: { input: 18, output: 12, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
        cost: { reportedUsd: 0.45, estimatedUsd: 0.33, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
      },
    });

    try {
      await test.step('Cold Overview reserves the measured cards and settles with seeded accounting', async () => {
        const accounting = (url: URL) => url.pathname === '/v2/usage/query-batch';
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route(accounting, async route => {
          await held;
          await route.continue();
        });
        const cards = [daily, summary];
        const heldGeometry: Array<{ x: number; y: number; width: number; height: number }> = [];
        try {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '30days', metric: 'tokens' });
          await Promise.all([
            page.waitForRequest(request => request.method() === 'POST' && accounting(new URL(request.url()))),
            gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000),
          ]);
          await waitForAuthenticatedRouteUi({
            page,
            expectedPathname: '/settings/usage',
            requiredTestIds: ['usage-page.header', 'usage-views', 'usage-filters'],
            reloadOnFailure: false,
            timeoutMs: 180_000,
          });
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          for (const card of cards) {
            await expect(page.getByTestId(`${card}.body.loading`)).toBeVisible();
            const box = await page.getByTestId(card).boundingBox();
            expect(box?.height).toBeGreaterThan(0);
            heldGeometry.push(box!);
          }
        } finally {
          release();
          await page.unrouteAll({ behavior: 'wait' });
        }
        await page.waitForFunction(usageViewReadyExpression([{ testId: summaryHeroId, text: '254' }], overview));
        for (const [index, card] of cards.entries()) {
          await expect(page.getByTestId(`${card}.body.loading`)).toHaveCount(0);
          const settled = (await page.getByTestId(card).boundingBox())!;
          const placeholder = heldGeometry[index]!;
          for (const edge of ['x', 'y', 'width'] as const) {
            expect(Math.abs(settled[edge] - placeholder[edge]), `${card} ${edge} shift`).toBeLessThanOrEqual(1);
          }
          // Allow one frame-title line for text in the settled presentation.
          const title = await page.getByTestId(`${card}.frame.title`).boundingBox();
          expect(Math.abs(settled.height - placeholder.height), `${card} height shift`).toBeLessThanOrEqual(title!.height);
        }
      });

      await test.step('Switch each requested preset and narrow to seven days', async () => {
        for (const id of ['costs', 'plans', 'coach', 'work', 'how-you-work', recap, overview] as const) {
          await selectView(page, id);
        }
        const periodOption = page.getByTestId('usage-filters.period:7days');
        if (!(await periodOption.isVisible())) await page.getByTestId('usage-filters.period').click();
        await periodOption.click();
        await page.waitForFunction(usageViewReadyExpression([{ testId: summaryHeroId, text: '134' }], overview));
        await expect(page).toHaveURL(url => url.searchParams.get('period') === '7days'
          || JSON.parse(url.searchParams.get('scope') ?? '{}').period?.relative === '7days');
      });

      await test.step('Open the chart’s exact values using its keyboard menu', async () => {
        const trigger = page.getByTestId(`${daily}.menuTrigger`);
        await trigger.press('Enter');
        const exactValues = page.getByRole('button').and(page.getByTestId(/^values/u));
        await expect(exactValues).toBeVisible();
        const tabStops = await page.locator('[tabindex="0"], button, input, a[href]').count();
        for (let index = 0; index < tabStops && !(await exactValues.evaluate(el => el === document.activeElement)); index++) {
          await page.keyboard.press('Tab');
        }
        await expect(exactValues).toBeFocused();
        await page.keyboard.press('Enter');
        const values = page.getByTestId(`${daily}.frame`).getByRole('table');
        await expect(values).toBeVisible();
        await expect(values).toContainText('60');
      });

      await test.step('Read Agent, Machine and source scopes and explicitly retry a refused Usage read', async () => {
        const readScope = async (filters: Record<string, string[]>, tokens: number) => {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '7days', metric: 'tokens',
            scope: JSON.stringify(filters) });
          await gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000);
          await expect(page.getByTestId(summaryHeroId)).toContainText(String(tokens));
        };
        await readScope({ agents: ['claude'] }, 90);
        await readScope({ machines: [machine.machineId] }, 104);
        await readScope({ sources: ['codex_app_server'] }, 44);

        const accounting = (url: URL) => url.pathname === '/v2/usage/query-batch';
        let refused = 0;
        let forwarded = 0;
        let retrying = false;
        await page.route(accounting, async route => {
          if (route.request().method() !== 'POST') {
            await route.continue();
          } else if (retrying) {
            forwarded++;
            await route.continue();
          } else {
            refused++;
            await route.fulfill({
              status: 503,
              headers: { 'access-control-allow-origin': new URL(webUrl).origin },
              json: { error: 'service_unavailable' },
            });
          }
        });
        try {
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: overview, period: '7days', metric: 'tokens',
            scope: JSON.stringify({ agents: ['claude'], machines: [machine.machineId], sources: ['claude_sdk'] }) });
          await gotoDomContentLoadedWithRetries(page, `${webUrl}/settings/usage?${query}`, 420_000);
          const retry = page.getByTestId('usage-page.unread.retry')
            .or(page.getByTestId('usage-page.header.retry')).first();
          await expect(retry).toBeVisible();
          expect(refused).toBeGreaterThan(0);
          await expect(page.getByTestId(summaryHeroId)).toHaveCount(0);
          retrying = true;
          await retry.click();
          await expect(page.getByTestId(summaryHeroId)).toContainText('60');
          expect(forwarded).toBeGreaterThan(0);
          await expect(retry).toHaveCount(0);
        } finally {
          await page.unrouteAll({ behavior: 'wait' });
        }
        await readScope({}, 134);
      });

      await test.step('Persist an edit, add and remove placements, then undo a preset reset', async () => {
        const title = page.getByTestId(`${summary}.frame.title`);
        await openWidgetMenu(page, summary);
        await page.getByTestId('rename').click();
        const renamed = 'Seeded review summary';
        const field = page.getByTestId(`${summary}-title-input`);
        await field.fill(renamed);
        await field.press('Enter');
        await expect(title).toHaveText(renamed);

        const cardTitles = page.getByTestId(/^usage-area\.widget\.[^.]+\.frame\.title$/u);
        const originalCards = await cardTitles.evaluateAll(elements => elements.map(el => el.getAttribute('data-testid')));
        const before = originalCards.length;
        await page.getByTestId('usage-area.add').click();
        await page.getByTestId('usage-area.addPopover.entry.plugin-builtin:usage_flow').click();
        await page.getByTestId('usage-area.addPopover.detail.submit').click();
        await expect(cardTitles).toHaveCount(before + 1);
        const added = (await cardTitles.evaluateAll(elements => elements.map(el => el.getAttribute('data-testid'))))
          .find(id => id !== null && !originalCards.includes(id));
        if (!added) throw new Error('The widget addition did not create a new placement');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('usage-area.addPopover')).toBeHidden();
        await openWidgetMenu(page, daily);
        await page.getByTestId('remove').click();
        await expect(page.getByTestId(daily)).toHaveCount(0);
        await page.getByTestId('usage-area.preset.reset').click();
        await expect(page.getByTestId(daily)).toBeVisible();
        await expect(title).not.toHaveText(renamed);
        await page.getByTestId('current-session-presentation-notice-undo').click();
        await expect(page.getByTestId(daily)).toHaveCount(0);
        await expect(title).toHaveText(renamed);
        await expect(cardTitles).toHaveCount(before);
        await expect(page.getByTestId(added)).toBeVisible();
      });

      await test.step('Consent to one native source and dismiss another discovered source', async () => {
        const cliHome = join(suiteDir, 'usage-cli');
        const claudeHome = join(suiteDir, 'claude-native');
        const codexHome = join(suiteDir, 'codex-native');
        const claudeProject = join(claudeHome, 'projects', 'seeded-project');
        const codexSessions = join(codexHome, 'sessions');
        await mkdir(claudeProject, { recursive: true });
        await mkdir(codexSessions, { recursive: true });
        await writeFile(join(claudeProject, 'seeded.jsonl'), '{}\n');
        await writeFile(join(codexSessions, 'rollout-seeded.jsonl'), '{}\n');
        const enrollment = await seedCliAuthForTestAccount({ cliHome, serverUrl, auth: terminal, mode: 'dataKey' });
        const daemon = await startTestDaemon({ testDir: suiteDir, happyHomeDir: cliHome, env: {
          ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome,
        } });
        try {
          await selectView(page, sources);
          const machine = `${widget(sources, 'usage_sources')}.body.machine.${enrollment.machineId}`;
          const add = page.getByTestId(new RegExp(`^${machine.replaceAll('.', '\\.')}\\.source\\..+\\.add$`));
          const claude = add.and(page.getByRole('button', { name: /\bclaude-native(?:[/\\]|,)/u }));
          const codex = add.and(page.getByRole('button', { name: /\bcodex-native(?:[/\\]|,)/u }));
          await page.getByTestId(machine).scrollIntoViewIfNeeded();
          await claude.waitFor();
          await codex.waitFor();
          const claudeSource = (await claude.getAttribute('data-testid'))!.slice(0, -'.add'.length);
          const codexSource = (await codex.getAttribute('data-testid'))!.slice(0, -'.add'.length);
          const counted = page.getByTestId(`${claudeSource}.counted`);
          const showClaudeFolders = page.getByTestId(`${machine}.agent.claude.more.toggle`);
          await claude.click();
          const consent = page.getByTestId('actions.confirmation-review.decision-approve');
          await consent.click();
          await expect(consent).toBeHidden();
          await claude.waitFor({ state: 'detached' });
          await expect(counted.or(showClaudeFolders).first()).toBeVisible();
          if (await showClaudeFolders.isVisible() && await showClaudeFolders.getAttribute('aria-expanded') === 'false') {
            await showClaudeFolders.click();
          }
          await expect(counted).toHaveAttribute('aria-checked', 'true');
          await page.getByTestId(`${codexSource}.options`).click();
          await page.getByTestId(`${codexSource}.notNow`).click();
          await expect(page.getByTestId(`${codexSource}.add`)).toHaveCount(0);
          await page.getByTestId(`${machine}.dismissed.toggle`).click();
          await expect(page.getByTestId(`${codexSource}.restore`)).toBeVisible();
          await expect(counted).toHaveAttribute('aria-checked', 'true');
        } finally {
          await daemon.stop();
        }
      });

      await test.step('Inspect the text painted into both downloaded Recap PNGs', async () => {
        await selectView(page, recap);
        const recapBody = `${widget(recap, 'usage_recap')}.body`;
        await page.getByTestId(`${recapBody}.share`).click();
        for (const field of ['names', 'dollars']) {
          await expect(page.getByTestId(`usage-recap-field-${field}.switch`)).toHaveAttribute('aria-checked', 'false');
        }
        const modelMix = page.getByTestId('usage-recap-field-modelMix.switch');
        await modelMix.click();
        await expect(modelMix).toHaveAttribute('aria-checked', 'true');
        const readPaintedText = await recordCanvasPngText(page);
        const save = page.getByTestId('usage-recap-composer.save');
        const saveImage = async () => {
          const [download] = await Promise.all([
            page.waitForEvent('download'),
            save.click(),
          ]);
          expect(download.suggestedFilename()).toMatch(/\.png$/u);
          const imagePath = await download.path();
          if (!imagePath) throw new Error('Recap download has no local PNG');
          const png = await readFile(imagePath);
          expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
          const text = await readPaintedText(png);
          await expect(page.getByTestId('usage-recap-image.modal')).toHaveCount(0);
          await expect(save).toBeEnabled();
          return { png, text };
        };
        const privateRecap = await saveImage();
        expect(privateRecap.text).not.toContain(privateModel);
        expect(privateRecap.text).not.toMatch(/[$€£]/u);
        for (const field of ['names', 'dollars']) {
          const toggle = page.getByTestId(`usage-recap-field-${field}.switch`);
          await toggle.click();
          await expect(toggle).toHaveAttribute('aria-checked', 'true');
        }
        const explicitRecap = await saveImage();
        expect(explicitRecap.text).toContain(privateModel);
        expect(explicitRecap.text).toMatch(/[$€£]/u);
        expect(privateRecap.png.equals(explicitRecap.png)).toBe(false);
      });
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  }

  async function exerciseSourceParity({ mode, serverUrl, webUrl, page }: {
    mode: 'plain' | 'e2ee';
    serverUrl: string;
    webUrl: string;
    page: Page;
  }) {
    const account = await createUsageAccount(serverUrl, mode);
    if (mode === 'e2ee') {
      const restoreUrl = new URL('/restore/manual', webUrl);
      restoreUrl.search = new URLSearchParams({ happier_hmr: '0', server: serverUrl, returnTo: '/' }).toString();
      await gotoDomContentLoadedWithRetries(page, restoreUrl.href);
      const recoveryInput = page.getByTestId('restore-manual-secret-input');
      await recoveryInput.fill(formatRecoveryKey(account.auth.accountSigningSeed));
      await page.getByTestId('restore-manual-submit').click();
      await recoveryInput.waitFor({ state: 'detached' });
    } else {
      await installAuthBootstrapStorageSnapshot(page, account.authSnapshot);
    }
    const testDir = run.testDir(`usage-source-surface-parity-${mode}`);
    const cliHomeDir = join(testDir, 'cli-home');
    const codexHome = join(testDir, 'codex-parity-source');
    const directory = join(testDir, 'workspace');
    await mkdir(directory, { recursive: true });
    await mkdir(join(codexHome, 'sessions'), { recursive: true });
    const timestamp = new Date().toISOString();
    const events = [
      { type: 'session_meta', timestamp, payload: { id: 'usage-source-parity' } },
      { type: 'token_usage_record', timestamp, payload: { thread_id: 'usage-source-parity',
        response_id: 'usage-source-parity-turn', model: 'gpt-5.4', usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } },
    ];
    await writeFile(join(codexHome, 'sessions', 'rollout-parity.jsonl'), `${events.map(row => JSON.stringify(row)).join('\n')}\n`);
    const { machineId, serverId } = await enrollUsageTerminal(page, testDir, cliHomeDir, account);
    const vendor = await createIsolatedFakeClaudeControlShim({
      testDir, scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false,
    });
    const env = {
      ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1', CODEX_HOME: codexHome,
      HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_CLAUDE_PATH: vendor.executablePath, CLAUDE_CONFIG_DIR: vendor.configDir,
    };
    const cliLaunch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    const daemon = await startTestDaemon({ testDir, happyHomeDir: cliHomeDir, env, requireMachineControlReady: true, cliLaunchSpec: cliLaunch });
    try {
      const cliContext = { testDir, cliHomeDir, serverUrl, webappUrl: webUrl, env, cliLaunchSpec: cliLaunch };
      const discovered = await invokeNativeUsage(cliContext, USAGE_SOURCE_DISCOVER_ACTION_ID, { serverId, machineId });
      const inventory = UsageSourcesActionListV1Schema.parse(discovered).sources;
      const codexSource = inventory.find(source => source.accountingSources?.includes('codex-native-accounting'));
      if (!codexSource) throw new Error('The Machine did not discover the Codex usage source');
      expect(codexSource.discoveredFileCount).toBe(1);
      const { sourceId } = codexSource;
      const machine = `${widget(sources, 'usage_sources')}.body.machine.${machineId}`;
      const source = `${machine}.source.${sourceId}`;
      const add = page.getByTestId(`${source}.add`);
      const created = await runCliJson({
        ...cliContext, label: 'usage-parity-session',
        args: ['session', 'create', '--path', directory, '--agent', 'claude', '--machine-id', machineId,
          '--terminal-json', '{"mode":"plain"}', '--json'],
      });
      if (!created.ok) throw new Error(`Session refused (${CLIErrorCode.safeParse(created.error).data?.code ?? 'unknown'})`);
      const session = z.object({ session: z.object({ id: z.string().min(1) }) }).parse(created.data).session.id;
      const target = { kind: 'machine', machineId } as const;
      async function mintToken(allowEncryption: boolean) {
        const approvalNotice = Promise.withResolvers<string>();
        const envelope = z.object({ data: ActionApprovalRequestCreatedResultSchema });
        const command = runCliJson({
          ...cliContext, label: allowEncryption ? 'usage-parity-content-token' : 'usage-parity-action-token',
          args: ['auth', 'api-tokens', 'create', '--label', 'Usage source parity', '--yes', '--json',
            ...(allowEncryption ? ['--encryption'] : [])],
          echoStderrLine(line) {
            try {
              const notice = envelope.safeParse(JSON.parse(line));
              if (notice.success && notice.data.data.actionId === ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1) {
                approvalNotice.resolve(notice.data.data.artifactId);
              }
            } catch {
              // Other CLI diagnostics are not approval notices.
            }
            return false;
          },
        });
        try {
          // The CLI holds the effect and returns the credential only after the person decides in the Inbox.
          const artifactId = await Promise.race([
            approvalNotice.promise,
            command.then(result => {
              const code = result.ok ? 'approval_missing' : CLIErrorCode.safeParse(result.error).data?.code ?? 'unknown';
              throw new Error(`API token creation settled before its App approval (${code})`);
            }),
          ]);
          const path = `/inbox/approvals/${encodeURIComponent(artifactId)}`;
          const review = new URL(path, webUrl);
          review.searchParams.set('happier_hmr', '0');
          await gotoDomContentLoadedWithRetries(page, review.href);
          await waitForAuthenticatedRouteUi({ page, expectedPathname: path, targetUrl: review.href,
            requiredTestIds: ['approvals.approve'] });
          await page.getByTestId('approvals.approve').click();
          const result = await command;
          if (!result.ok) throw new Error(`API token creation refused (${CLIErrorCode.safeParse(result.error).data?.code ?? 'unknown'})`);
          return z.object({ token: z.string().min(1) }).parse(result.data).token;
        } finally {
          await command.catch(() => undefined);
        }
      }
      const token = await mintToken(mode === 'e2ee');
      const { connect } = await import('../../../sdk/src/index.public');
      const sdk = connect({ endpoint: serverUrl, token });
      try {
        const external = await connectExternalMcp({ cliLaunch, cliHome: cliHomeDir, serverBaseUrl: serverUrl, sessionId: session });
        try {
          type SourceAction = typeof USAGE_SOURCE_GET_ACTION_ID | typeof USAGE_SOURCE_DISMISS_ACTION_ID;
          const inventoryTarget = { serverId, machineId };
          const read = { ...inventoryTarget, sourceId };
          const dismiss = { ...read, dismissed: true };
          type SourceInput = typeof inventoryTarget | typeof read | typeof dismiss;
          const receipt = (value: unknown) => {
            const result = ActionExecuteResultSchema.parse(value);
            if (!result.ok) throw new Error(`Usage Action refused (${result.errorCode})`);
            return result.result;
          };
          const cli = <Action extends SourceAction>(id: Action, input: UsageSourceActionInputById[Action]) =>
            invokeNativeUsage(cliContext, id, input);
          const rawPlain = async (bearer: string, id: SourceAction, input: SourceInput) => {
            const response = await fetchJson<unknown>(`${serverUrl}${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${id}`, {
              method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ v: 1, requestId: randomUUID(), input, target }),
            });
            expect(response.status, id).toBe(200);
            return ExternalActionResponseEnvelopeV1Schema.parse(response.data).execution;
          };
          const credential = createClientCredential(token);
          try {
            const encryption = credential.encryption;
            const requestHeaders = { Authorization: `Bearer ${credential.bearer}`, 'Content-Type': 'application/json' };
            const material = encryption && await encryption.getMaterial(async () => {
              const response = await fetchJson<unknown>(`${serverUrl}${ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1}`, {
                method: 'POST', headers: requestHeaders, body: '{}',
              });
              expect(response.status).toBe(200);
              return response.data;
            });
            const writePolicy = encryption && await (async () => {
              const response = await fetchJson<unknown>(`${serverUrl}/v1/account/encryption/currentness`, { headers: requestHeaders });
              expect(response.status).toBe(200);
              const { mode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse(response.data);
              expect(mode).toBe('e2ee');
              return admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountScopedWriteV2At ?? null });
            })();
            const http = async (id: SourceAction, input: SourceInput) => {
              if (!encryption || !material || !writePolicy) return receipt(await rawPlain(token, id, input));
              const binding = {
                serverIdentityId: encryption.pins.serverIdentityId, accountId: encryption.pins.accountId,
                credentialId: encryption.pins.tokenId, actionId: id, requestId: randomUUID(), target,
              };
              const demand = readExternalActionRequesterAccountContentDemandV1({ actionId: id, input, target });
              const access = allowsApiTokenContentDelegation(demand, true) ? encryption.apiTokenContentAccess(true) : null;
              const request = sealExternalActionRequestV2({
                binding, input, material, writePolicy, randomBytes,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                ...(access ? { apiTokenContentAccess: access } : {}),
              });
              const response = await fetchJson<unknown>(`${serverUrl}${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${id}`, {
                method: 'POST', headers: requestHeaders, body: JSON.stringify(request),
              });
              expect(response.status, id).toBe(200);
              return receipt(openExternalActionResponseV2({ binding, request, material, envelope: response.data }));
            };
            const externalTool = async (id: SourceAction, input: SourceInput) =>
              receipt(parseMcpActionExecuteResult(await external.client.callTool({
                name: 'action_execute', arguments: { actionId: id, input, machineId },
              })));
            const sessionTool = async (id: SourceAction, input: SourceInput) => {
              const commandId = randomUUID();
              const prompted = await runCliJson({
                ...cliContext,
                label: `usage-parity-session-mcp-${commandId}`,
                args: ['actions', 'invoke', SESSION_MESSAGE_SEND_ACTION_ID_V1, '--machine-id', machineId, '--yes', '--json',
                  '--input-json', JSON.stringify({ sessionId: session, reply: 'none',
                    message: JSON.stringify({ id: commandId, name: 'action_execute', arguments: { actionId: id, input } }) })],
              });
              expect(prompted.ok).toBe(true);
              const find = () => readFakeClaudeSessionMcpToolOutcome(vendor.logPath, commandId);
              await expect.poll(async () => Boolean(await find()), { timeout: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS }).toBe(true);
              return receipt(parseMcpActionExecuteResult(CallToolResultSchema.parse((await find())?.result)));
            };
            const projected = (value: unknown) => {
              const inventory = UsageSourcesActionListV1Schema.parse(value);
              return inventory.sources.filter(entry => entry.sourceId === sourceId).map(entry => ({
                sourceId: entry.sourceId, consent: entry.consent, status: entry.status,
                accountingSources: entry.accountingSources,
              }));
            };
            const expected = projected(await cli(USAGE_SOURCE_GET_ACTION_ID, read));
            expect(expected).toEqual([{ sourceId, consent: 'disabled', status: 'found', accountingSources: ['codex-native-accounting'] }]);
            const verifyDismissal = async () => {
              const inventory = UsageSourcesActionListV1Schema.parse(await cli(USAGE_SOURCE_GET_ACTION_ID, inventoryTarget));
              expect(inventory.sources.some(entry => entry.sourceId === sourceId)).toBe(false);
              expect(inventory.dismissedSources?.some(entry => entry.sourceId === sourceId)).toBe(true);
            };
            if (mode === 'e2ee') {
              const actionOnly = await mintToken(false);
              expect(projected(receipt(await rawPlain(actionOnly, USAGE_SOURCE_GET_ACTION_ID, read)))).toEqual(expected);
              expect(await rawPlain(actionOnly, USAGE_SOURCE_DISMISS_ACTION_ID, dismiss)).toMatchObject({
                ok: false, errorCode: 'credential_scope_denied',
              });
              const readOnlySdk = connect({ endpoint: serverUrl, token: actionOnly });
              try {
                expect(projected(await readOnlySdk.actions.execute(USAGE_SOURCE_GET_ACTION_ID, read, { target }))).toEqual(expected);
                await expect(readOnlySdk.actions.execute(USAGE_SOURCE_DISMISS_ACTION_ID, dismiss, { target }))
                  .rejects.toMatchObject({ code: 'credential_scope_denied' });
              } finally {
                await readOnlySdk.close();
              }
              expect(projected(await cli(USAGE_SOURCE_GET_ACTION_ID, read))).toEqual(expected);
            }
            for (const [label, get, change] of [
              ['CLI', () => cli(USAGE_SOURCE_GET_ACTION_ID, read), () => cli(USAGE_SOURCE_DISMISS_ACTION_ID, dismiss)],
              ['SDK', () => sdk.actions.execute(USAGE_SOURCE_GET_ACTION_ID, read, { target }),
                () => sdk.actions.execute(USAGE_SOURCE_DISMISS_ACTION_ID, dismiss, { target })],
              ['HTTP', () => http(USAGE_SOURCE_GET_ACTION_ID, read), () => http(USAGE_SOURCE_DISMISS_ACTION_ID, dismiss)],
              ['Session MCP', () => sessionTool(USAGE_SOURCE_GET_ACTION_ID, read), () => sessionTool(USAGE_SOURCE_DISMISS_ACTION_ID, dismiss)],
              ['external MCP', () => externalTool(USAGE_SOURCE_GET_ACTION_ID, read), () => externalTool(USAGE_SOURCE_DISMISS_ACTION_ID, dismiss)],
            ] as const) {
              await test.step(label, async () => {
                expect(projected(await get())).toEqual(expected);
                expect(UsageSourceDismissResultV1Schema.parse(await change()).status).toBe('dismissed');
                await verifyDismissal();
                expect(UsageSourceDismissResultV1Schema.parse(await cli(USAGE_SOURCE_DISMISS_ACTION_ID,
                  { ...read, dismissed: false })).status).toBe('restored');
              });
            }
            await test.step('App', async () => {
              const targetUrl = `${webUrl}/settings/usage?happier_hmr=0&layoutId=${sources}`;
              await gotoDomContentLoadedWithRetries(page, targetUrl);
              await waitForAuthenticatedRouteUi({ page, targetUrl, expectedPathname: '/settings/usage',
                requiredTestIds: ['usage-page.header', `${widget(sources, 'usage_sources')}.frame.title`],
              });
              await page.getByTestId(machine).scrollIntoViewIfNeeded({ timeout: 0 });
              await expect(add).toBeVisible();
              await page.getByTestId(`${source}.options`).click();
              await page.getByTestId(`${source}.notNow`).click();
              await expect(add).toHaveCount(0);
              await verifyDismissal();
              await page.getByTestId(`${machine}.dismissed.toggle`).click();
              await page.getByTestId(`${source}.restore`).click();
              await expect(add).toBeVisible();
              expect(projected(await cli(USAGE_SOURCE_GET_ACTION_ID, read))).toEqual(expected);
            });
          } finally {
            credential.dispose();
          }
        } finally {
          await external.client.close();
        }
      } finally {
        await sdk.close();
      }
    } finally {
      await daemon.stop();
    }
  }

  async function exerciseSources({ mode, serverUrl, webUrl, page }: {
    mode: 'plain' | 'e2ee';
    serverUrl: string;
    webUrl: string;
    page?: Page;
  }) {
    const testDir = run.testDir(page ? `usage-sources-${mode}` : 'usage-sources-signed-plain');
    const now = Date.now();
    const day = 86_400_000;
    const account = await createUsageAccount(serverUrl, mode);
    const { headers, authSnapshot } = account;
    const signIn = async (browserPage: Page) => {
      if (mode === 'plain') {
        await installAuthBootstrapStorageSnapshot(browserPage, authSnapshot);
        return;
      }
      await test.step('Sources: sign in through Account recovery', async () => {
        const restoreUrl = new URL('/restore/manual', webUrl);
        restoreUrl.search = new URLSearchParams({ happier_hmr: '0', server: serverUrl, returnTo: '/' }).toString();
        await gotoDomContentLoadedWithRetries(browserPage, restoreUrl.href);
        const recoveryInput = browserPage.getByTestId('restore-manual-secret-input');
        await recoveryInput.fill(formatRecoveryKey(account.auth.accountSigningSeed));
        await browserPage.getByTestId('restore-manual-submit').click();
        await recoveryInput.waitFor({ state: 'detached' });
      });
    };
    const cliHome = join(testDir, 'usage-cli');
    const claudeHome = join(testDir, 'claude-native');
    const codexHome = join(testDir, 'codex-native');
    const claudeProject = join(claudeHome, 'projects', 'seeded-project');
    const codexSessions = join(codexHome, 'sessions');
    await mkdir(claudeProject, { recursive: true });
    await mkdir(codexSessions, { recursive: true });
    const timestamp = new Date(now - 60_000).toISOString();
    await writeFile(join(claudeProject, 'seeded.jsonl'), `${JSON.stringify({
      type: 'assistant', timestamp, sessionId: 'claude-native-fixture', uuid: 'claude-native-record',
      message: { id: 'claude-native-inference', model: 'claude-sonnet-4-20250514',
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    })}\n`);
    const nativeId = 'usage-dashboard-native';
    const nativeLog = [
      { type: 'session_meta', timestamp, payload: { id: nativeId } },
      { type: 'token_usage_record', timestamp, payload: {
        thread_id: nativeId, response_id: 'usage-dashboard-native-inference', model: 'gpt-5.4',
        usage: { input_tokens: 41, output_tokens: 23, total_tokens: 64 },
      } },
    ].map(record => JSON.stringify(record)).join('\n');
    await writeFile(join(codexSessions, 'rollout-seeded.jsonl'), `${nativeLog}\n`);

    const totals = async () => {
      const response = await fetchJson<unknown>(`${serverUrl}/v2/usage/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ dateRange: { startMs: now - 30 * day, endMs: Date.now() }, breakdowns: ['source'] }),
      });
      expect(response.status).toBe(200);
      const { totals, breakdowns } = UsageAnalyticsQueryResponseSchema.parse(response.data);
      const sourceTokens = (source: string) => breakdowns?.source?.find(row => row.key === source)?.tokens.total ?? 0;
      return {
        total: totals.tokens.total,
        claudeNative: sourceTokens('claude-assistant-usage'),
        codexNative: sourceTokens('codex-native-accounting'),
      };
    };
    const beforeImport = { total: 0, claudeNative: 0, codexNative: 0 };
    if (page) await signIn(page);
    const enrollment = await enrollUsageTerminal(page, testDir, cliHome, account);
    const daemonEnv = {
      ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: webUrl,
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
      CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome,
    };
    const daemon = await startTestDaemon({
      testDir, happyHomeDir: cliHome, env: daemonEnv, requireMachineControlReady: true,
    });
    try {
      const cli = {
        testDir, cliHomeDir: cliHome, serverUrl, webappUrl: webUrl, env: daemonEnv,
      };
      const target = { serverId: enrollment.serverId, machineId: enrollment.machineId };
      const inventory = UsageSourcesActionListV1Schema.parse(await invokeNativeUsage(cli, USAGE_SOURCE_DISCOVER_ACTION_ID, target)).sources;
      const claudeSource = inventory.find(source => source.accountingSources?.includes('claude-assistant-usage'));
      const codexSource = inventory.find(source => source.accountingSources?.includes('codex-native-accounting'));
      if (!claudeSource || !codexSource) throw new Error('The Machine did not discover both native usage sources');
      expect(claudeSource.discoveredFileCount).toBe(1);
      expect(codexSource.discoveredFileCount).toBe(1);
      const codex = { ...target, sourceId: codexSource.sourceId };
      const claude = { ...target, sourceId: claudeSource.sourceId };
      await test.step('Keep source disposition on the requesting Account through read, dismissal and reopening', async () => {
        async function expectDismissed(dismissed: boolean) {
          const current = UsageSourcesActionListV1Schema.parse(await invokeNativeUsage(cli, USAGE_SOURCE_GET_ACTION_ID, target));
          expect(current.sources.some(row => row.sourceId === codex.sourceId)).toBe(!dismissed);
          expect(current.sources.some(row => row.sourceId === claude.sourceId)).toBe(true);
          expect(current.dismissedSources?.some(row => row.sourceId === codex.sourceId) ?? false).toBe(dismissed);
        }
        if (mode === 'plain') {
          const step = page ? 'Sources: dismiss using the signed requester'
            : 'Sources: prove signed requester isolation and owner readback';
          await test.step(step, async () => {
            async function mintScopedToken(accountHeaders: typeof headers) {
              const response = await fetchJson<unknown>(`${serverUrl}${ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1}`, {
                method: 'POST', headers: accountHeaders, body: JSON.stringify({ tokenId: randomUUID(),
                  label: { content: { t: 'plain', v: 'Scoped Sources fixture' }, recipients: [] },
                  grant: { v: 1, actions: { families: [], ids: [USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_DISMISS_ACTION_ID] },
                    targets: null, approve: true, origins: [], models: null, permissionModes: null, create: null },
                }),
              });
              expect(response.status).toBe(200);
              return AccountApiTokensCreateActionOutputV1Schema.parse(response.data).token;
            }
            async function scoped<Action extends typeof USAGE_SOURCE_GET_ACTION_ID | typeof USAGE_SOURCE_DISMISS_ACTION_ID>(
              token: string, action: Action, input: UsageSourceActionInputById[Action],
            ) {
              const response = await fetchJson<unknown>(`${serverUrl}${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${action}`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ v: 1, requestId: randomUUID(), input,
                  target: { kind: 'machine', machineId: enrollment.machineId } }),
              });
              expect(response.status, action).toBe(200);
              return ExternalActionResponseEnvelopeV1Schema.parse(response.data).execution;
            }
            const token = await mintScopedToken(headers);
            const read = await scoped(token, USAGE_SOURCE_GET_ACTION_ID, codex);
            if (!read.ok) throw new Error(`Scoped Sources ${USAGE_SOURCE_GET_ACTION_ID} refused: ${read.errorCode}`);
            expect(UsageSourcesActionListV1Schema.parse(read.result).sources.map(row => row.sourceId)).toEqual([codex.sourceId]);
            const dismiss = await scoped(token, USAGE_SOURCE_DISMISS_ACTION_ID, { ...codex, dismissed: true });
            if (!dismiss.ok) throw new Error(`Scoped Sources ${USAGE_SOURCE_DISMISS_ACTION_ID} refused: ${dismiss.errorCode}`);
            expect(UsageSourceDismissResultV1Schema.parse(dismiss.result).status).toBe('dismissed');

            if (page) return;

            const other = await createUsageAccount(serverUrl, 'plain');
            const [installed, requester] = await Promise.all([headers, other.headers].map(accountHeaders =>
              fetchJson<{ id: string }>(`${serverUrl}/v1/account/profile`, { headers: accountHeaders })));
            expect(installed.status).toBe(200);
            expect(requester.status).toBe(200);
            expect(installed.data.id).toBeTruthy();
            expect(requester.data.id).toBeTruthy();
            expect(requester.data.id).not.toBe(installed.data.id);
            const otherToken = await mintScopedToken(other.headers);
            const foreignRead = await scoped(otherToken, USAGE_SOURCE_GET_ACTION_ID, codex);
            const foreignRestore = await scoped(otherToken, USAGE_SOURCE_DISMISS_ACTION_ID, { ...codex, dismissed: false });
            for (const result of [foreignRead, foreignRestore]) {
              expect(result).toMatchObject({ ok: false, errorCode: 'target_not_local' });
              expect(result).not.toHaveProperty('result');
            }

            const scopedInventory = await scoped(token, USAGE_SOURCE_GET_ACTION_ID, target);
            if (!scopedInventory.ok) throw new Error(`Scoped Sources inventory refused: ${scopedInventory.errorCode}`);
            const retained = UsageSourcesActionListV1Schema.parse(scopedInventory.result);
            expect(retained.dismissalReadWarning).toBeUndefined();
            expect(retained.dismissedSources?.map(row => row.sourceId)).toContain(codex.sourceId);
            expect(retained.sources.map(row => row.sourceId)).toContain(claude.sourceId);
            await expectDismissed(true);
          });
        }

        if (!page) return;
        const query = new URLSearchParams({ happier_hmr: '0', layoutId: sources, server: serverUrl });
        const targetUrl = `${webUrl}/settings/usage?${query}`;
        const sourcesWidget = widget(sources, 'usage_sources');
        const machine = `${sourcesWidget}.body.machine.${enrollment.machineId}`;
        const source = `${machine}.source.${codex.sourceId}`;
        const openSources = async () => {
          const title = `${sourcesWidget}.frame.title`;
          await test.step('Sources: open the signed route', async () => {
            await gotoDomContentLoadedWithRetries(page, targetUrl);
            await waitForAuthenticatedRouteUi({ page, targetUrl, expectedPathname: '/settings/usage',
              requiredTestIds: ['usage-page.header', title] });
          });
          await test.step('Sources: scroll the frame and reveal its Machine row', async () => {
            await page.getByTestId(title).scrollIntoViewIfNeeded();
            await page.getByTestId(machine).scrollIntoViewIfNeeded({ timeout: 0 });
          });
        };
        if (mode === 'e2ee') {
          await openSources();
          await test.step('Sources: dismiss on the App and verify through the CLI', async () => {
            await page.getByTestId(`${source}.options`).click();
            await page.getByTestId(`${source}.notNow`).click();
            await expect(page.getByTestId(`${source}.add`)).toHaveCount(0);
            await expectDismissed(true);
          });
        }
        await openSources();
        await test.step('Sources: reveal the dismissed row after reopening', async () => {
          await page.getByTestId(`${machine}.dismissed.toggle`).click();
          await expect(page.getByTestId(`${source}.restore`)).toBeVisible();
        });
        await test.step('Sources: restore on the App and verify through the CLI', async () => {
          await page.getByTestId(`${source}.restore`).click();
          await expect(page.getByTestId(`${source}.add`)).toBeVisible();
          await expectDismissed(false);
        });
      });
      if (!page) return;
      expect(await totals()).toEqual(beforeImport);
      const imported = { ...beforeImport, total: 64, codexNative: 64 };
      await test.step('Sources: cancel consent, then import from the same found row', async () => {
        const sourcesWidget = widget(sources, 'usage_sources');
        const source = `${sourcesWidget}.body.machine.${enrollment.machineId}.source.${codex.sourceId}`;
        const add = page.getByTestId(`${source}.add`);
        const confirm = page.getByTestId('actions.confirmation-review.decision-approve')
          .or(page.getByTestId('web-modal-confirm')).filter({ visible: true });
        const cancel = page.getByTestId('actions.confirmation-review.decision-reject')
          .or(page.getByTestId('web-modal-cancel')).filter({ visible: true });

        await add.click();
        await expect(confirm).toBeVisible();
        await cancel.click();
        await expect(confirm).toBeHidden();
        await expect(add).toBeVisible();
        const stillFound = UsageSourcesActionListV1Schema.parse(await invokeNativeUsage(cli, USAGE_SOURCE_GET_ACTION_ID, codex));
        expect(stillFound.sources).toMatchObject([{ sourceId: codex.sourceId, consent: 'disabled', status: 'found' }]);
        expect(await totals()).toEqual(beforeImport);

        await add.click();
        await confirm.click();
        await expect.poll(totals).toEqual(imported);

        const browser = page.context().browser();
        if (!browser) throw new Error('Missing browser for the independent source read');
        const cold = await browser.newContext({ viewport: { width: 390, height: 844 } });
        try {
          const reopened = await cold.newPage();
          await signIn(reopened);
          const query = new URLSearchParams({ happier_hmr: '0', layoutId: sources, server: serverUrl });
          const targetUrl = `${webUrl}/settings/usage?${query}`;
          await gotoDomContentLoadedWithRetries(reopened, targetUrl);
          await waitForAuthenticatedRouteUi({ page: reopened, targetUrl, expectedPathname: '/settings/usage',
            requiredTestIds: ['usage-page.header', `${sourcesWidget}.frame.title`] });
          const counted = reopened.getByTestId(`${source}.counted`);
          await counted.scrollIntoViewIfNeeded({ timeout: 0 });
          await expect(counted).toHaveAttribute('aria-checked', 'true');
          expect(await totals()).toEqual(imported);
        } finally {
          await cold.close();
        }
      });
      await invokeNativeUsage(cli, USAGE_SOURCE_CONSENT_SET_ACTION_ID, { ...claude, enabled: true });
      const bothSources = { ...imported, total: 79, claudeNative: 15 };
      await expect.poll(totals).toEqual(bothSources);

      const stopped = await invokeNativeUsage(cli, USAGE_SOURCE_STOP_ACTION_ID, codex);
      expect(UsageSourceResultV1Schema.parse(stopped).source.consent).toBe('disabled');
      expect(await totals()).toEqual(bothSources);

      await invokeNativeUsage(cli, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, codex);
      await expect.poll(totals).toEqual({ ...beforeImport, total: 15, claudeNative: 15 });
    } finally {
      await daemon.stop();
    }
  }
});
