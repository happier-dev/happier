import { createPluginInvocationLogger as createPortablePluginInvocationLogger } from '@happier-dev/agent-session-host/pluginLogger';
import { readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';

import type { PluginInvocationServicesSeed } from './types';

export { createPluginInvocationSecretRedactor } from '@happier-dev/agent-session-host/pluginLogger';
export type {
    PluginInvocationLogLevel,
    PluginInvocationLogRecord,
    PluginInvocationLogSink,
    PluginInvocationSecretRedactionScope,
    PluginInvocationSecretRedactor,
} from '@happier-dev/agent-session-host/pluginLogger';

export function createPluginInvocationLogger(params: Readonly<
    Omit<Parameters<typeof createPortablePluginInvocationLogger>[0], 'seed' | 'requesterAccountId'>
    & { seed: PluginInvocationServicesSeed }
>) {
    const requesterAccountId = params.seed.admittedRequesterAccountId === null ? undefined
        : params.seed.admittedRequesterAccountId
            ?? params.seed.hostEventAccountAudience?.accountId
            ?? params.seed.actionRequestAttributionV1?.requester?.accountId
            ?? readAdmittedActionRequesterAccountId(params.seed.approvalContext,
                params.seed.externalActionContext?.externalActionExecutionAuthorization);
    return createPortablePluginInvocationLogger({ ...params, requesterAccountId });
}
