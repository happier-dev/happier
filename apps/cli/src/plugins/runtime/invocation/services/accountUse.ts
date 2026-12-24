import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { PluginInvocationServicesSeed } from './types';

/** Asked by the services that change what the executing Account keeps, or start work for it. */
export function assertMayUseAccount(seed: Pick<PluginInvocationServicesSeed, 'accountUseRefusal'>): void {
    const refusal = seed.accountUseRefusal;
    if (refusal) throw new PluginError({ code: refusal.errorCode, message: refusal.error });
}
