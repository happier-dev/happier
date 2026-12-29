import { HomeComputeAccessV1Schema, HomeComputeProviderKeysV1Schema, HomeComputeProvidersV1Schema,
    type HomeComputeAccessV1, type HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { parseServerConfigRaw, readServerConfig, readServerConfigRaw } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { resolveLimitTable } from '@/app/plans/accountLimits';

export const HOME_COMPUTE_SETTINGS = [SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDERS, SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDER_KEYS,
    SERVER_CONFIG.HAPPIER_COMPUTE_ACCESS, SERVER_CONFIG.HAPPIER_COMPUTE_DAILY_SPEND_USD] as const;

export function isHomeComputeDeploymentLocked(env: NodeJS.ProcessEnv): boolean {
    return HOME_COMPUTE_SETTINGS.some(entry => Boolean(readServerConfigRaw(env, entry)));
}

/** A configured plan catalog owns computer funding. Base account limits alone leave it to the operator. */
export function resolveHomeComputerPlans(env: NodeJS.ProcessEnv, now: Date) {
    const table = resolveLimitTable(env, now);
    return { table, plansDecide: table.ok && table.plans.size > 0 };
}

/** The compute providers this Home makes computers with, in the order they are tried. */
export function readHomeComputeProviders(env: NodeJS.ProcessEnv): readonly HomeComputeProviderV1[] {
    return HomeComputeProvidersV1Schema.parse(readServerConfig(env, SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDERS));
}

export function readHomeComputeProviderKeys(env: NodeJS.ProcessEnv): Readonly<Record<string, string>> {
    return HomeComputeProviderKeysV1Schema.parse(readServerConfig(env, SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDER_KEYS) ?? {});
}

export function readHomeComputeAccess(env: NodeJS.ProcessEnv): HomeComputeAccessV1 {
    const setting = SERVER_CONFIG.HAPPIER_COMPUTE_ACCESS;
    const found = readServerConfigRaw(env, setting);
    // An unreadable deployment override lets nobody start one until corrected. An absent or blank one means everyone.
    if (found && parseServerConfigRaw(setting, found.raw).kind !== 'value') return { who: 'nobody' };
    return HomeComputeAccessV1Schema.parse(readServerConfig(env, setting));
}

export function readHomeComputeDailySpendUsd(env: NodeJS.ProcessEnv): number | undefined {
    const setting = SERVER_CONFIG.HAPPIER_COMPUTE_DAILY_SPEND_USD;
    const amount = readServerConfig(env, setting);
    // An invalid deployment override stops spending until corrected. An absent or blank limit is unlimited.
    return amount ?? (readServerConfigRaw(env, setting) ? 0 : undefined);
}
