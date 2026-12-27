import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionPoint, defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

const input = defineProtocolObject({ key: defineProtocolString() }, { policy: 'closed' });
const result = defineProtocolObject({ key: defineProtocolString(), machine: defineProtocolLiteral(true) }, { policy: 'closed' });
const protocol = defineContributionProtocol({ id: 'account-machine-read', version: 1, operations: {
    read: { required: true, input: { kind: 'protocolDefined', schema: input }, resultSchema: result,
        action: { surfaces: ['plugin'], dangerLevel: 'safe' } },
} });
const plugin = definePlugin({ id: 'acme.account-admitted', version: '1.0.0',
    contributionPoints: { sources: defineContributionPoint([protocol]) },
    actions: { diagnostics: { title: 'Read source admission diagnostic', surfaces: ['ui'], placementBindings: [],
        execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        inputSchema: input, resultSchema: result, dangerLevel: 'safe', run: async (input, context): Promise<{ key: string; machine: true }> => {
            const observation = context.services.targetedContributions.observeForSelf(plugin.contributionPoints.sources, { onInvalidated() {} });
            try {
                const current = await observation.readCurrent({ signal: context.signal });
                return { key: current.unavailablePlugins?.find(source => source.pluginId === input.key)?.code ?? 'missing', machine: true as const };
            } finally { observation.dispose(); }
        } }, source: { title: 'Read admitted Machine source', surfaces: ['ui'], placementBindings: [],
        execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        inputSchema: input, dangerLevel: 'safe', run: async (input, context): Promise<{ key: string; machine: true }> => {
            const observation = context.services.targetedContributions.observeForSelf(plugin.contributionPoints.sources,
                { onInvalidated: () => {} });
            try {
                const current = await observation.readCurrent({ signal: context.signal });
                const source = current.contributions[0];
                if (!source) throw new Error('Expected admitted Machine source');
                return await context.services.actions.executeAdmittedTargetedOperation(source.operations.read, input);
            } finally { observation.dispose(); }
        } },
        'read-pinned': { title: 'Read and watch a pinned Machine source', surfaces: ['ui'], placementBindings: [],
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
            inputSchema: input, dangerLevel: 'safe', run: async ({ key }, { services: { actions }, signal }) => {
                const source = { pluginId: 'acme.account-source-provider', localId: 'read' };
                const operand = { key: 'series' };
                const options = { machineId: key, signal };
                const read = await actions.execute(source, operand, options);
                const invalidated = Promise.withResolvers<void>();
                let invalidations = 0;
                const watch = await actions.observe(source, operand, () => {
                    invalidations++;
                    invalidated.resolve();
                }, options);
                try {
                    await invalidated.promise;
                } finally {
                    await watch.dispose();
                }
                return { read: read ?? null, invalidations };
            },
        },
    },
});
export const manifest = plugin.manifest;
export const activateAccount = plugin.activateAccount;
