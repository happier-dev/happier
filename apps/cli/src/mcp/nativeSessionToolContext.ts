import { createHappierMcpToolExecutor } from './createHappierMcpServer';
import { createMcpActionSettingsProvider } from './server/createMcpActionEnablement';
import { createSessionMcpToolInventory } from './server/sessionMcpToolInventory';
import type { HappyMcpSessionClient, HappySessionToolRuntimeOptions } from './startHappyServer';

export function createNativeToolContext(
    client: HappyMcpSessionClient,
    opts: HappySessionToolRuntimeOptions | undefined,
) {
    const actionSettingsProvider = opts?.actionsSettingsProvider ?? createMcpActionSettingsProvider({
        accountSettings: opts?.accountSettings ?? null,
        getAccountSettings: opts?.getAccountSettings ?? null,
        credentials: opts?.credentials,
        sessionCredentials: opts?.sessionCredentials,
        authorityScope: opts?.authorityScope,
    });
    const readToolInventory = createSessionMcpToolInventory({
        client, actionSettingsProvider,
        happierToolsEnabled: opts?.happierToolsEnabled,
        hasAuthenticatedRuntime: (opts?.sessionCredentials ?? opts?.credentials ?? null) !== null,
        readSessionToolsBootstrap: () => opts?.sessionToolsBridge?.codeMode?.bootstrap === true,
        authorityScope: opts?.authorityScope, requiredDirectActionIds: opts?.requiredDirectActionIds,
        pluginRuntimeRegistryLease: opts?.pluginRuntimeRegistryLease,
    });
    return { actionSettingsProvider, readToolInventory, createHappierMcpToolExecutor };
}
