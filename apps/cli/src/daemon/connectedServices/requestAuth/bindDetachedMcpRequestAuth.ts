import { prepareAdmittedAccountOperationMaterial, prepareRequesterOperationMaterial } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import type { RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { issueMcpRequestAuthCapability, type McpRequestAuthIssuanceContext } from '@/mcp/runtime/issueMcpRequestAuthCapability';
import type { OpenDetachedMcpRequestAuth } from '@/mcp/runtime/mcpRequestAuth';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { logger } from '@/ui/logger';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

type RunSettingsCustody = Readonly<{
  savedSecretOperationContext: SavedSecretOperationContextV1;
  accountId: string;
  machineId: string;
  homeServerIdentityId: string | Promise<string | null>;
}>;

/** The Run's Account snapshot owner supplies the same admitted requester for Settings and sign-in. */
export function bindDetachedMcpRequestAuth(params: Pick<McpRequestAuthIssuanceContext, 'materializationBaseDir' | 'registry'> & { getHttpPort(): number },
  requester: RequesterAccountActionContext | RunSettingsCustody): OpenDetachedMcpRequestAuth {
  return async (request, lifetime, signal, admittedPluginRemote) => {
    const operationContext = requester.savedSecretOperationContext;
    const material = 'authorization' in requester
      ? await prepareRequesterOperationMaterial({ requesterAccount: requester, reloadController: pluginReloadController, signal: lifetime })
      : prepareAdmittedAccountOperationMaterial({
        operationContext, accountId: requester.accountId, machineId: requester.machineId,
        homeServerIdentityId: requester.homeServerIdentityId, reloadController: pluginReloadController, signal: lifetime,
        isCustodyCurrent: () => operationContext.isCurrent(lifetime),
      });
    let retire: (() => Promise<void>) | undefined;
    let disposal: Promise<void> | undefined;
    const dispose = () => disposal ??= (async () => {
      try { await retire?.(); } finally { await material.dispose(); }
    })();
    try {
      const runtime = await material.readRuntime(signal);
      const isCurrent = () => !lifetime.aborted;
      const capability = await issueMcpRequestAuthCapability(request, {
        materializationBaseDir: params.materializationBaseDir,
        establishedOwner: runtime.established, activatePurposeBindings: runtime.purposes.activatePurposeBindings,
        registry: params.registry, httpPort: params.getHttpPort(),
        operationContext, admittedPluginRemote, readAccountSettingsSnapshot: operationContext.readSnapshot, isCurrent,
        async assertCurrent(requestSignal) {
          if (!await material.isCurrent(requestSignal) || !await operationContext.isCurrent(requestSignal)) {
            throw new Error('mcp_request_auth_not_active');
          }
        },
        registerLifetimeCleanup: cleanup => { retire = cleanup; return () => undefined; },
      }, signal);
      signal.throwIfAborted();
      return { capability, dispose };
    } catch (error) {
      await dispose().catch(() => logger.debug('[mcp] Detached Run request-auth cleanup failed'));
      throw error;
    }
  };
}
