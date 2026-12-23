import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod/mini';
import {
  ExecutionRunGetResponseSchema, PluginManifestV2Schema, ScmDiffSummaryGenerateOutputSchema, ScmDiffSummaryResultResponseSchema,
} from '@happier-dev/protocol';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SCM_DIFF_SUMMARY_SETTING_KEYS, ScmDiffSummaryModelCatalogObservationV1Schema } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';

import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { updateAccountSettingsV2OnceAgainstLatest } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createFirstConversationAgentFixture, writeFirstConversationAgentExecutable } from '@/daemon/testkit/firstConversationAgent.testkit';
import { startInstalledDaemonFixture } from '@/daemon/testkit/installedDaemon.composed.testkit';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';

it('runs an installed Agent offered by Auto at low effort and reopens its saved Summary', async () => {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-summary-installed-' });
  const cwd = repository.rootPath;
  onTestFinished(() => removeTempDir(cwd));
  const login = join(cwd, '.git', 'synthetic-native-login');
  const observations = join(cwd, '.git', 'native-open-efforts.jsonl');
  const executable = await writeFirstConversationAgentExecutable(join(cwd, '.git'), 'summary-installed-agent');
  const changedText = 'Saved installed Agent Summary evidence';
  await writeFile(login, 'signed in');
  await writeFile(join(cwd, repository.trackedPath), changedText + '\n');

  // The installed plugin and its executable stand in for the external Agent.
  // Account admission, catalog, Generate, Run and saved-result reads all run as shipped.
  const agent = createFirstConversationAgentFixture(changedText, {
    nativeReply: { executableNames: [executable], args: ['-e', `
      if (!process.argv[2]?.includes(${JSON.stringify(changedText)})) process.exit(1);
      console.log(JSON.stringify({ summaryMarkdown: ${JSON.stringify(changedText)} }));
    `, '--'] },
  });
  const cli = {
    executable: { binaryName: basename(executable), sourcePreference: 'system-first' },
    install: { managed: null, manual: { kind: 'none' } },
    auth: { support: 'status_only', nonInteractiveStatusProbe: true, loginLaunches: [] },
  } as const;
  const manifest = PluginManifestV2Schema.parse({
    ...agent.manifest,
    contributes: {
      ...agent.manifest.contributes,
      agents: agent.manifest.contributes.agents.map(definition => ({
        ...definition,
        cli,
        capabilities: { ...definition.capabilities,
          sessions: { ...definition.capabilities.sessions, workspaceWrites: 'deny' },
        },
      })),
    },
  });
  const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: manifest.id, localId: 'agent' } });
  agent.files['daemon.mjs'] = agent.files['daemon.mjs'].replace('sessionRunnerFactory: {', `
    cliAuth: {
      async detectAuthStatus(context) {
        const observed = await context.runDeclaredSystemToolCommand({ toolId: 'native-cli',
          args: ['-e', 'require("node:fs").accessSync(process.argv[1])', ${JSON.stringify(login)}] });
        return observed.ok ? { state: 'logged_in', method: 'credentials_file', source: 'file' }
          : { state: 'logged_out', reason: 'missing_credentials' };
      },
    },
    preflightSessionControls: { probeModels: async () => [{
      id: 'default', name: 'Installed model', costTier: 'low', capabilities: { structuredOutput: 'supported' },
      modelOptions: [{ id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }],
    }] },
    sessionRunnerFactory: {`);
  agent.files['agent.mjs'] = `import { appendFileSync } from 'node:fs';\n${agent.files['agent.mjs']}`
    .replace('async open(request, context) {', `async open(request, context) {
      appendFileSync(${JSON.stringify(observations)}, JSON.stringify(request.configuration?.options.reasoning_effort?.value) + '\\n');`)
    .replace('async openConversation(request, { services }) {', `async openConversation(request, { services }) {
      appendFileSync(${JSON.stringify(observations)}, JSON.stringify(request.configuration?.options.reasoning_effort?.value) + '\\n');`);

  const fixture = await startInstalledDaemonFixture({
    plugins: [{ ...agent, manifest }],
    env: { PATH: [dirname(executable), process.env.PATH].filter(Boolean).join(delimiter) },
  });
  try {
    const owner = fixture.createActionExecutor();
    const context = { surface: 'ui' as const, externalActionTarget: { kind: 'machine' as const, machineId: fixture.machineId,
      project: { machineId: fixture.machineId, directory: cwd } } };
    const catalogRead = await owner.execute('agents.models.list', { machineId: fixture.machineId, purpose: 'scm_diff_summary' }, context);
    expect(catalogRead).toMatchObject({ ok: true });
    if (!catalogRead.ok) throw new Error('Signed Machine refused the model inventory');
    const { scmDiffSummaryCatalog } = z.object({ scmDiffSummaryCatalog: ScmDiffSummaryModelCatalogObservationV1Schema }).parse(catalogRead.result);
    const offered = scmDiffSummaryCatalog.automaticProfiles.find(row => row.modelSelector?.backendTargetKey === targetKey);
    const exclusion = scmDiffSummaryCatalog.unavailableTargets?.find(row => row.backendTargetKey === targetKey);
    expect(exclusion?.reason, 'Installed fixture Agent credential readiness').toBeUndefined();
    expect(offered).toMatchObject({ structuredOutput: 'supported', costTier: 'low', effortValues: ['low', 'high'] });
    if (!offered?.modelSelector?.backendTargetKey) throw new Error('Installed Agent missing from Auto');

    const response = await owner.execute('scm.diffSummary.generate', { cwd, source: { kind: 'workingTree' },
      modelSelector: { backendTargetKey: offered.modelSelector.backendTargetKey }, cachePolicy: { mode: 'bypass' }, outputs: ['summary'] }, context);
    expect(response).toMatchObject({ ok: true });
    if (!response.ok) throw new Error('Signed Generate was refused');
    const generated = ScmDiffSummaryGenerateOutputSchema.parse(response.result);
    expect(generated).toMatchObject({ success: true, runId: expect.any(String), resultId: expect.any(String) });
    if (!generated.runId || !generated.resultId || !generated.comparison) throw new Error('Generate omitted its saved output identity');

    const run = await owner.execute('execution.run.get', { runId: generated.runId, includeStructured: true,
      waitForOutput: { kind: 'scm_diff_summary', comparisonId: generated.comparison.id, resultId: generated.resultId,
        output: 'summary', afterRevision: 0 } }, context);
    expect(run).toMatchObject({ ok: true });
    if (!run.ok) throw new Error('Signed Run read was refused');
    const observedRun = ExecutionRunGetResponseSchema.parse(run.result).run;
    const nativeOpens = await readFile(observations, 'utf8').then(text => text.trim().split('\n').map(line => JSON.parse(line)),
      (error: unknown) => {
        if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') return [];
        throw error;
      });
    const runOutcome = [observedRun.status, observedRun.error?.code, observedRun.error?.details?.reason].filter(Boolean).join(' / ');
    expect(nativeOpens, `Signed Summary Run outcome: ${runOutcome}`).toEqual(['low']);

    await writeFile(join(cwd, repository.trackedPath), 'Different workspace evidence on reopen\n');
    const freshOwner = fixture.createActionExecutor();
    const reopened = await freshOwner.execute('scm.diffSummary.result.read', { cwd, resultId: generated.resultId },
      { ...context, actionRequestId: randomUUID() });
    expect(reopened).toMatchObject({ ok: true });
    if (!reopened.ok) throw new Error('Fresh saved Summary read was refused');
    expect(ScmDiffSummaryResultResponseSchema.parse(reopened.result)).toMatchObject({ success: true, result: {
      resultId: generated.resultId,
      generator: { modelSelection: { agentTargetKey: targetKey },
        sessionConfigOptionOverrides: { overrides: { reasoning_effort: { value: 'low' } } } },
      output: { outputs: { summary: { state: 'complete', value: { summaryMarkdown: changedText } } } },
    } });

    // A qualified selection can outlive an installation, for example after a plugin is removed.
    for (const modelSelector of [
      { backendTargetKey: 'agent:acme.removed-agent/agent', modelId: 'default' },
      { backendTargetKey: 'agent:acme.removed-agent/agent' },
    ]) {
      const unavailable = await owner.execute('scm.diffSummary.generate', { cwd, source: { kind: 'workingTree' },
        modelSelector, outputs: ['summary'] }, { ...context, actionRequestId: randomUUID() });
      expect.soft(unavailable).toMatchObject({ ok: true, result: { success: false, errorCode: 'MODEL_UNAVAILABLE',
        outputs: { summary: { reasonCode: 'execution_run_target_unavailable' } } } });
    }

    const policy = configuration.organizationPolicy;
    try {
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 3, organization: 'Summary fixture', limits: { allowedAgents: ['codex'] },
      })) });
      const limitedInventory = await owner.execute('agents.models.list', { machineId: fixture.machineId, purpose: 'scm_diff_summary' }, context);
      expect(limitedInventory).toMatchObject({ ok: true });
      if (!limitedInventory.ok) throw new Error('Machine refused the restricted model inventory');
      const { scmDiffSummaryCatalog: limitedCatalog } = z.object({ scmDiffSummaryCatalog: ScmDiffSummaryModelCatalogObservationV1Schema }).parse(limitedInventory.result);
      expect.soft(limitedCatalog.automaticProfiles.some(row => row.modelSelector?.backendTargetKey === targetKey)).toBe(false);
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', { value: policy });
    }

    const written = await runWithServerHttpBaseUrl(fixture.home.baseUrl, () => updateAccountSettingsV2OnceAgainstLatest({
      credentials: fixture.ownerCredentials,
      mutate: current => ({ ...current, [SCM_DIFF_SUMMARY_SETTING_KEYS.runner]: {
        v: 1, modelSelection: { agentTargetKey: 'agent:acme.removed-agent/agent', providerConnectionId: null, modelId: 'default' },
        connectedServices: null,
      } }),
    }));
    expect(written).toMatchObject({ status: 'applied' });
    const savedChoice = await freshOwner.execute('scm.diffSummary.generate', { cwd, source: { kind: 'workingTree' }, outputs: ['summary'] }, context);
    expect(savedChoice).toMatchObject({ ok: true, result: { success: false, errorCode: 'MODEL_UNAVAILABLE',
      outputs: { summary: { reasonCode: 'execution_run_target_unavailable' } } } });
  } finally {
    await fixture.stop();
  }
}, 240_000);
