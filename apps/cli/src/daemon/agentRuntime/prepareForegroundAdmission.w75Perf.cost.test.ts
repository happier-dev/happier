import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QualifiedConnectedAccountPurposeBindingsV1Schema } from '@happier-dev/protocol';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { createExternalConnectedAccountForegroundFixture } from './prepareForegroundAdmission.connectedServices.testkit';

describe('Daemon prepareForegroundAdmission W75 perf cost contract', () => {
  it('resolves multiple authorizedPurposes connected-account bindings concurrently during claim', async () => {
    const service = { pluginId: 'acme.connected-account', localId: 'credential' } as const;
    const purposes = ['primary', 'secondary', 'tertiary', 'quaternary'] as const;
    const account = createExternalConnectedAccountForegroundFixture({
      service,
      materializationKinds: ['environment'],
      launch: {
        environmentUses: purposes.map((purpose, idx) => ({
          purpose,
          environmentKey: `ACME_TOKEN_${idx}`,
        })),
      },
      materializeAccount: async ({ account: selected, request }) => {
        if (request.kind !== 'environment') throw new Error('Unexpected materialization kind');
        return { kind: 'environment', env: Object.fromEntries(request.keys.map((k) => [k, selected.accountId])) };
      },
    });

    const agentPlugin = account.plugins[account.plugins.length - 1]!;
    const agentManifest = agentPlugin.manifest as {
      contributes: { agents: Array<{ connectedAccounts?: unknown }> };
    };
    agentManifest.contributes.agents[0]!.connectedAccounts = purposes.map((purpose) => ({
      purpose,
      service,
      required: false,
      materializationKinds: ['environment'],
    }));
    await account.store.update(() => QualifiedConnectedAccountPurposeBindingsV1Schema.parse({
      v: 1,
      bindings: purposes.map((purpose) => ({
        purpose: { consumer: account.purpose.consumer, purpose },
        target: account.binding.target,
      })),
    }));

    let getBindingInFlight = 0;
    let maxGetBindingInFlight = 0;
    const origGetBinding = account.owner.getBinding.bind(account.owner);
    const timedOwner = {
      ...account.owner,
      async getBinding(...args: Parameters<typeof account.owner.getBinding>) {
        getBindingInFlight += 1;
        if (getBindingInFlight > maxGetBindingInFlight) maxGetBindingInFlight = getBindingInFlight;
        await new Promise((r) => setTimeout(r, 20));
        try {
          return await origGetBinding(...args);
        } finally {
          getBindingInFlight -= 1;
        }
      },
    };

    await withRealForegroundAdmissionFixture(
      { plugins: account.plugins, runtimeOptions: { connectedAccounts: timedOwner } },
      async (fixture) => {
        const admitted = await fixture.prepare(
          account.requestFor(fixture.runtime.registry),
          {
            ...account.dependencies,
            connectedServicesMaterializationBaseDir: join(fixture.directory, 'materialized'),
          },
        );
        expect(admitted.ok, admitted.ok ? undefined : admitted.error.code).toBe(true);
        if (!admitted.ok) throw new Error(admitted.error.code);
        try {
          const claimed = await admitted.prepared.claim({
            canonicalSessionId: 'canonical-session-w75',
            httpPort: 40123,
            foregroundSatisfiedProfileSecretRequirementNames: [],
          });
          expect(claimed.ok, claimed.ok ? undefined : claimed.error.code).toBe(true);
          expect(maxGetBindingInFlight).toBeGreaterThanOrEqual(4);
        } finally {
          await admitted.prepared.cleanup();
        }
      },
    );
  });
});
