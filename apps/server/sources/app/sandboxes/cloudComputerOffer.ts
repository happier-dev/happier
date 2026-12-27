import { CLOUD_COMPUTER_OFFER_PATH_V1, CloudComputerOfferV1Schema, HomeComputeSizeV1Schema, type CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import type { Fastify } from '@/app/api/types';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { readHostedMachineProvisionerSizes } from '@/app/workers/hostedMachineProvisionerTargets';
import { inReadSnapshot } from '@/storage/inTx';
import type { Tx } from '@/storage/inTx';
import { readHomeComputeProviderKeys, readHomeComputeProviders } from './homeComputeSettings';
import { readHomeComputerSourcesInTx, readSandboxWalletInTx } from './sandboxLedger';

/** What a person can choose from before they start a computer the Home pays for. The start itself decides again. */
export async function readCloudComputerOfferInTx(tx: Tx, accountId: string, now: Date): Promise<CloudComputerOfferV1> {
    const env = await readHomeEffectiveEnv({ tx });
    const keys = readHomeComputeProviderKeys(env);
    const offered = readHomeComputeProviders(env).filter(({ id, state }) => state === 'active' && Object.hasOwn(keys, id))
        .map(({ provider }) => readHostedMachineProvisionerSizes(provider.pluginId, provider.localId) ?? {});
    const sizes = HomeComputeSizeV1Schema.options.filter(size => offered.some(choices => Object.hasOwn(choices, size)));
    if (sizes.length === 0) return { sizes, sources: [] };
    const sources: CloudComputerOfferV1['sources'] = [];
    for (const { team, allowance } of await readHomeComputerSourcesInTx(tx, accountId, env, now)) {
        const wallet = await readSandboxWalletInTx(tx, { accountId, teamId: team?.id ?? null }, allowance, now);
        const purchased = Math.max(0, wallet.availablePurchased);
        const available = Math.max(0, wallet.availableIncluded) + purchased;
        if (allowance.kind === 'disabled' && available === 0) continue;
        sources.push({ ...(team ? { team } : {}),
            includedMillicredits: allowance.kind === 'unlimited' ? null
                : allowance.kind === 'limited' ? allowance.value * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR : 0,
            availableMillicredits: Number.isFinite(available) ? available : null,
            ...(purchased > 0 ? { purchasedMillicredits: purchased } : {}) });
    }
    return { sizes, sources };
}

export function registerCloudComputerOfferRoute(app: Fastify): void {
    app.get(CLOUD_COMPUTER_OFFER_PATH_V1, { preHandler: app.authenticate, schema: { response: { 200: CloudComputerOfferV1Schema } } },
        async request => inReadSnapshot(tx => readCloudComputerOfferInTx(tx, request.userId, new Date())));
}
