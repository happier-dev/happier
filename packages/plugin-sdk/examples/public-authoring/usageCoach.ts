import { definePlugin, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { UsageCoachFindingProtocolSchema, type UsageCoachFinding } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { PUBLIC_TOOLCHAIN_SCAFFOLD_BINDINGS_V1 } from '@happier-dev/plugin-sdk/ui/build';

/**
 * A standalone author example: ordinary Resources and Actions carry findings.
 * These illustrative plugin-owned observations contain no host transcript or
 * path. A real integration supplies its own authorized, witnessed facts here.
 */
export const finding = {
    detectorId: 'repeated_file_reads',
    evidenceKey: 'same-selection-same-version',
    queryKey: 'plugin-local-read-evidence',
    period: { startMs: 1, endMs: 3 },
    asOfMs: 3,
    currentness: 'current',
    coverage: 'complete',
    severity: 'info',
    classification: 'informational',
    basis: {
        method: 'unchanged_selection_without_compaction_v1',
        kind: 'observation',
        citations: [{ url: 'https://arxiv.org/abs/2509.23586', sourceKind: 'research_paper', asOf: '2026-10-10' }],
        limitations: ['Repeated unchanged selections are observed, not a measured dollar saving.'],
        advice: ['Review redundant reads; changed files and reads after compaction are not counted.'],
    },
    summaryCode: 'redundant_unchanged_read_observed',
    evidence: [
        { kind: 'file_read', id: 'read-one', observedAtMs: 1 },
        { kind: 'file_read', id: 'read-two', observedAtMs: 2 },
    ],
    measurements: [{ metric: 'unchanged_reads', value: 1, unit: 'count' }],
    remedy: null,
    action: null,
    state: { dismissed: false, snoozedUntilMs: null, applied: null },
} satisfies UsageCoachFinding;

export const { manifest, activate } = definePlugin({
    id: 'acme.live-resources',
    version: '1.0.0',
    displayName: 'Coach finding example',
    runtime: { apiVersion: Number(PUBLIC_TOOLCHAIN_SCAFFOLD_BINDINGS_V1.toolchain.runtime) as 1 },
    entrypoints: { daemon: './daemon.mjs' },
    activation: { events: [{ kind: 'startup' }] },
    resources: {
        findings: {
            source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'global',
            valueContract: 'usage.coach.finding.v1',
            runtime: {
                read({ signal }) {
                    signal.throwIfAborted();
                    return JSON.stringify(finding);
                },
                // This example is immutable. A changing producer subscribes to
                // its observations here and disposes that subscription.
                observe() { return { dispose() {} }; },
            },
        },
    },
    actions: {
        'inspect-finding': {
            title: 'Inspect finding', scopes: ['global'], surfaces: ['cli'],
            execution: { target: 'daemon' }, placementBindings: ['commandPalette'], dangerLevel: 'safe',
            inputSchema: defineProtocolObject({}, { policy: 'closed' }),
            resultSchema: UsageCoachFindingProtocolSchema,
            async run(_input, context) {
                context.signal.throwIfAborted();
                return finding;
            },
        },
    },
});

/** The ordinary qualified Action reference; it grants no execution authority. */
export const inspectAction = { pluginId: manifest.id, localId: 'inspect-finding' } satisfies PluginContributionRef;
