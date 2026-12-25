import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { AgentSignInPrepareRequest, AgentSignInPrepareResponse, AgentSignInStatusResponse } from '@happier-dev/protocol';
import { readConfiguredAcpLoginCommandV1, readConfiguredAcpLoginSupportV1, type AcpBackendAuthConfigV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { readAgentCatalogSnapshot, readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { resolveAgentCliLaunchSpecForRuntime } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { probeMemberAgentCliAuth, readMemberAgentCliLaunchContext } from '@/plugins/runtime/exec/system/tools/memberAgentCliLaunch';
import { agentRunsWithoutSignIn } from './agentRunsWithoutSignIn';
import { detectNativeAgentCliAuthStatus } from './detectNativeAgentCliAuthStatus';
import type { CliAuthNativeExecution, CliAuthStatus } from './types';
import { readSystemToolAuthentication, probeSystemToolAuthentication } from './systemToolAuthentication';

/** Manifest order is recommendation order; no host-maintained Agent/service table. */
export function getAgentSignInServices(agentId: string) {
  const registry = readCurrentContributionRegistry();
  const tool = readSystemToolAuthentication(agentId);
  const serviceIds = tool ? tool.authentication.connectedServices.map(buildQualifiedPluginContributionKey)
    : resolveCatalogAgentConnectedAccountServiceIds(agentId);
  return serviceIds.flatMap((serviceId) => {
    const identity = parseQualifiedPluginContributionKey(serviceId);
    const descriptor = registry.connectedAccountDescriptorsById?.get(serviceId)?.definition;
    if (!identity || !descriptor) return [];
    return [{ serviceId, service: identity, modeId: descriptor.authentication.defaultModeId,
      title: typeof descriptor.title === 'string' ? descriptor.title : identity.localId }];
  });
}

/** Fresh native facts, using exactly the same admitted probe as the inventory. */
export async function probeAgentSignInStatus(agentId: string, nativeExecution?: CliAuthNativeExecution | null): Promise<AgentSignInStatusResponse> {
  return (await probeAgentSignIn(agentId, nativeExecution)).signIn;
}

/** The same facts for the daemon's own launch, with whether the installed Agent starts without a sign-in. */
export async function probeAgentLaunchSignIn(agentId: string): Promise<Readonly<{ signIn: AgentSignInStatusResponse; runsWithoutSignIn: boolean }>> {
  const { signIn, auth } = await probeAgentSignIn(agentId);
  const spec = signIn.installed ? await readCurrentCatalogHook(agentId, entry => entry.getCliAuthSpec?.() ?? null).catch(() => null) : null;
  return { signIn, runsWithoutSignIn: signIn.installed === true && agentRunsWithoutSignIn(spec, auth) };
}

async function probeAgentSignIn(agentId: string, nativeExecution?: CliAuthNativeExecution | null): Promise<Readonly<{
  signIn: AgentSignInStatusResponse; auth: Pick<CliAuthStatus, 'signInRequired'> | null;
}>> {
  const tool = readSystemToolAuthentication(agentId);
  if (tool) {
    const { status, installed } = await probeSystemToolAuthentication(tool, nativeExecution);
    return { auth: null, signIn: {
      status, installed, credentialSource: nativeCredentialSource(status), accountLabel: null, checkedAt: Date.now(),
      nativeLogin: tool.authentication.loginLaunches.length ? 'login_terminal' : 'unsupported',
      connectedServices: getAgentSignInServices(agentId).map(({ serviceId, title }) => ({ serviceId, title })),
    } };
  }
  const agent = readAgentCatalogSnapshot().agentDefinitionsById.get(agentId);
  const authMetadata = agent?.cliMetadata?.auth;
  let auth: Pick<CliAuthStatus, 'state' | 'accountLabel' | 'checkedAt' | 'signInRequired'> | null = null;
  let installed: AgentSignInStatusResponse['installed'] = null;
  const isolatedMetadata = nativeExecution && (authMetadata?.nativeLoginRecord || authMetadata?.githubCliFallback)
    ? { authMetadata, execution: nativeExecution } : null;
  const memberLaunch = isolatedMetadata && readMemberAgentCliLaunchContext(isolatedMetadata.execution.agentIsolation, 'agent_sign_in_status');
  if (memberLaunch && isolatedMetadata && agent?.runtimeSpec) {
    const { authMetadata, execution } = isolatedMetadata;
    const checkedAt = Date.now();
    const native = await probeMemberAgentCliAuth({ runtimeSpec: agent.runtimeSpec, auth: authMetadata,
      processEnv: execution.processEnv, memberLaunch: { ...memberLaunch, signal: execution.signal } });
    installed = native.installed;
    auth = { state: native.state, checkedAt };
  } else if (nativeExecution !== null) {
    const launch = agent?.runtimeSpec ? resolveAgentCliLaunchSpecForRuntime(agent.runtimeSpec,
      nativeExecution ? { processEnv: nativeExecution.processEnv, cwd: nativeExecution.cwd } : {}) : null;
    installed = Boolean(launch);
    // Shared-agent launches use the normal executable resolver. Its result says
    // whether the tool is installed, while credential metadata needs that user's OS context.
    if (launch && !isolatedMetadata) auth = await detectNativeAgentCliAuthStatus({ agentId, resolvedPath: launch.resolvedPath,
      ...(nativeExecution ? { nativeExecution, processEnv: nativeExecution.processEnv } : {}) });
  }
  const status = auth?.state === 'logged_in' ? 'signedIn' : auth?.state === 'logged_out' ? 'signedOut' : 'unknown';
  return { auth, signIn: {
    credentialSource: nativeCredentialSource(status),
    installed,
    status,
    accountLabel: auth?.accountLabel ?? null,
    checkedAt: auth?.checkedAt ?? Date.now(),
    nativeLogin: agent?.cliMetadata?.auth.support ?? 'unsupported',
    connectedServices: getAgentSignInServices(agentId).map(({ serviceId, title }) => ({ serviceId, title })),
  } };
}

export function projectConfiguredAcpSignInStatus(auth: AcpBackendAuthConfigV1 | undefined): AgentSignInStatusResponse {
  return { status: 'unknown', checkedAt: Date.now(), nativeLogin: readConfiguredAcpLoginSupportV1(auth), connectedServices: [] };
}

/** Resolve intent only. Existing terminal/connect owners execute the returned operation. */
export function prepareAgentSignIn(request: AgentSignInPrepareRequest, configuredAuth?: AcpBackendAuthConfigV1): AgentSignInPrepareResponse {
  if (request.definitionId !== undefined) {
    if (request.method === 'connected') return { ok: false, errorCode: 'connected_service_unsupported', error: 'connected_service_unsupported' };
    if (!readConfiguredAcpLoginCommandV1(configuredAuth, request.launchId)) {
      return { ok: false, errorCode: 'agent_login_unsupported', error: 'agent_login_unsupported' };
    }
    return { method: 'native', launch: { kind: 'agent_login', agentId: request.agentId, definitionId: request.definitionId } };
  }
  const services = getAgentSignInServices(request.agentId);
  const method = request.method ?? (services.length > 0 ? 'connected' : 'native');
  if (method === 'connected') {
    const requestedService = request.serviceId
      ? readBuiltInLegacyConnectedAccountServiceKeyIngress(request.serviceId) : null;
    const selected = request.serviceId
      ? services.find((service) => service.serviceId === requestedService) : services[0];
    if (!selected) return { ok: false, errorCode: 'connected_service_unsupported', error: 'connected_service_unsupported' };
    return { method, command: { operation: 'beginConnect', service: selected.service, modeId: selected.modeId } };
  }
  const auth = readAgentCatalogSnapshot().agentDefinitionsById.get(request.agentId)?.cliMetadata?.auth;
  const tool = readSystemToolAuthentication(request.agentId);
  const launchId = request.launchId ?? 'primary';
  const supported = tool ? tool.authentication.loginLaunches.some(launch => launch.kind === launchId)
    : auth?.support === 'login_terminal' && auth.loginLaunches.some(launch => launch.kind === launchId);
  if (!supported) {
    return { ok: false, errorCode: 'agent_login_unsupported', error: 'agent_login_unsupported' };
  }
  return { method,
    launch: { kind: 'agent_login', agentId: request.agentId, launchId } };
}

function nativeCredentialSource(status: AgentSignInStatusResponse['status']): AgentSignInStatusResponse['credentialSource'] {
  return status === 'signedIn' ? 'machineLogin' : status === 'signedOut' ? 'none' : null;
}
