import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';

/** What work on the person's saved connections and queries needs. It runs on a computer, or in the App for a computer that can't open their Account. */
export type AccountDataContext = Pick<PluginInvocationContext, 'requesterAccount' | 'chosenMachine' | 'agentCaller' | 'authority' | 'signal' | 'invokedAtMs'> & Readonly<{
    services: Readonly<{ storage: Readonly<{ account?: PluginAccountStorageScope }> }>
        & Partial<Pick<PluginInvocationContext['services'], 'databaseEngines'>>
        & Readonly<{ logger?: Pick<PluginInvocationContext['services']['logger'], 'diagnostic'> }>;
}>;
