import { describe, expect, it } from 'vitest';
import { Session } from 'node:inspector';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { AgentRuntimeRunnerBootstrapV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { readCurrentAgentDefinition, resolveCatalogAgentRequestCoverageOptions } from './registry';
import { resolveAgentDisplayTitle } from './agentDisplayTitle';
import { resolveCodingProviderBehaviorBlocks } from '@/agent/prompting/coding/providerPromptBehaviorRegistry';
import { resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { resolveAgentCliLaunchSpecForSession } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { PLUGIN_MANIFEST as claudeManifest } from '../../../../../packages/plugins/claude/src/manifest';

type Coverage = { result: Array<{ functions: Array<{ functionName: string; ranges: Array<{ count: number }> }> }> };

// Precise coverage resets its counters on every take: a take before and after counts the run.
async function countRegistryBuilds<T>(run: () => T | Promise<T>): Promise<{ value: T; builds: number }> {
    const inspector = new Session();
    const post = <R>(method: string, params?: Record<string, unknown>) => new Promise<R>((resolve, reject) => {
        inspector.post(method, params ?? {}, (error, result) => error ? reject(error) : resolve(result as R));
    });
    inspector.connect();
    try {
        await post('Profiler.enable');
        await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
        await post('Profiler.takePreciseCoverage');
        const value = await run();
        const coverage = await post<Coverage>('Profiler.takePreciseCoverage');
        const builds = coverage.result.flatMap(script => script.functions)
            .filter(fn => fn.functionName === 'getResolvedContributionRegistry')
            .reduce((sum, fn) => sum + (fn.ranges[0]?.count ?? 0), 0);
        return { value, builds };
    } finally {
        await new Promise<void>(resolve => inspector.post('Profiler.stopPreciseCoverage', () => resolve()));
        inspector.disconnect();
    }
}

// The daemon-admitted bootstrap a session host binds to the Session's scope (recorded producer shape).
function admittedClaudeBootstrap() {
    const definition = PluginAgentContributionV2Schema.parse(claudeManifest.contributes.agents?.[0]);
    return {
        definition,
        runnerBootstrap: {
            path: '/admitted/bootstrap.json',
            bootstrap: AgentRuntimeRunnerBootstrapV1Schema.parse({
                v: 1,
                descriptor: {
                    v: 1, pluginId: claudeManifest.id, pluginVersion: claudeManifest.version,
                    agentId: definition.id, backendId: definition.id, occurrenceId: 'recorded-admitted-runtime',
                    sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'pinned_runner_snapshot', snapshotId: 'recorded-admitted-runtime' } },
                    agentDeclaration: { provenance: 'first_party', source: { kind: 'bundled' }, definition },
                },
            }),
        },
    };
}

describe('Agent request coverage in a hosted Session', () => {
    it('resolves the selected Agent CLI runtime without building the full registry', async () => {
        const { definition, runnerBootstrap } = admittedClaudeBootstrap();
        const { value, builds } = await countRegistryBuilds(() => runAddedHostedSession({
            environment: {}, workingDirectory: '/admitted', end: () => {}, runnerBootstrap,
        }, () => resolveAgentCliRuntimeSpecForLookupId(definition.id)));
        expect(value.id).toBe(definition.id);
        expect(builds).toBe(0);
    });

    it('validates the selected Agent CLI launch without building the full registry', async () => {
        await import('@/agent/runtime/registry/engineRegistry/accountConfiguredAcp');
        const directory = createTempDirSync('happier-hosted-agent-cli-');
        try {
            const { definition, runnerBootstrap } = admittedClaudeBootstrap();
            const cli = writeExecutableShimSync({
                dir: directory, fileName: process.platform === 'win32' ? 'claude.exe' : 'claude',
                contents: 'fixture native executable',
            });
            const processEnv = { PATH: directory, HOME: directory, USERPROFILE: directory, HAPPIER_HOME_DIR: directory };
            const { value, builds } = await countRegistryBuilds(() => runAddedHostedSession({
                environment: processEnv, workingDirectory: directory, end: () => {}, runnerBootstrap,
            }, () => resolveAgentCliLaunchSpecForSession(definition.id, { processEnv, options: { directory } })));
            expect(value).toMatchObject({ command: cli, source: 'system' });
            expect(builds).toBe(0);
        } finally {
            removeTempDirSync(directory);
        }
    });

    it('reads the Session\'s admitted Agent declaration without building the full registry', async () => {
        const { definition, runnerBootstrap } = admittedClaudeBootstrap();
        expect(definition.requestCoverage).toBeDefined();
        const { value, builds } = await countRegistryBuilds(() => runAddedHostedSession({
            environment: {}, workingDirectory: '/admitted', end: () => {}, runnerBootstrap,
        }, () => resolveCatalogAgentRequestCoverageOptions({ agentId: definition.id })));
        expect(value).toEqual(definition.requestCoverage);
        expect(builds).toBe(0);
    });

    it('reads the selected catalog declaration for an Agent other than the admitted one', async () => {
        const { runnerBootstrap } = admittedClaudeBootstrap();
        const { value, builds } = await countRegistryBuilds(() => runAddedHostedSession({
            environment: {}, workingDirectory: '/admitted', end: () => {}, runnerBootstrap,
        }, () => readCurrentAgentDefinition('codex')));
        expect(value?.id).toBe('codex');
        expect(builds).toBe(0);
    });

    // A host serving one Session reads its own Agent's prompt behavior and title on the first turn;
    // only a catalog-wide reader (or the New Session hold's prewarm) builds the full registry.
    it('reads the admitted Agent\'s coding prompt behavior and title without building the full registry', async () => {
        const { definition, runnerBootstrap } = admittedClaudeBootstrap();
        const declaredBlocks = definition.catalog?.codingPromptBehavior?.blocks ?? [];
        expect(declaredBlocks.length).toBeGreaterThan(0);
        const { value, builds } = await countRegistryBuilds(() => runAddedHostedSession({
            environment: {}, workingDirectory: '/admitted', end: () => {}, runnerBootstrap,
        }, () => ({
            blocks: resolveCodingProviderBehaviorBlocks({ agentId: definition.id, disableTodos: true }),
            title: resolveAgentDisplayTitle(definition.id),
        })));
        expect(value.blocks.map(block => block.id)).toEqual(declaredBlocks.map(block => block.id));
        expect(value.title).toBe(definition.title);
        expect(builds).toBe(0);
    });
});
