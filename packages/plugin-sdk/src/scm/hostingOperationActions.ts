/** @moduleRealm any */
import { z } from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { ScmHostingOperationSchemasV1 } from '@happier-dev/protocol/scm/hostingProviderOperations';
import { ScmRepositoryProvisioningRemediationSchema } from '@happier-dev/protocol/scm/repositoryProvisioning';
import type { ScmHostingOperationActionsV1, ScmHostingOperationV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginAccountActionContext } from '../actions/contracts.js';
import type { ConnectedAccountsService } from '../connectedAccounts.js';
import type { PluginActionDeclaration, PluginActionDefinition } from '../definePlugin.js';
import type { PluginContributionRef } from '../identity.js';
import { ActionFailureCauseV1Schema, PluginError, isPluginError } from '../errors.js';
import type { HostingProviderRuntimeAdapter, HostingProviderRuntimeServices } from './hostingProvider.js';
import type { ScmHostingProviderRef } from './hostingProvider.js';
import { readScmHostingBearerToken, readScmHostingBasicCredentials } from './hostingCredentials.js';

const publicRemediationSchema = lazyZodSchema(() => z.object(ScmRepositoryProvisioningRemediationSchema.shape));

/** Same method owner for legacy in-process hosting and declared remote Actions. */
function readHostingProviderOperationHandler(adapter: HostingProviderRuntimeAdapter, operation: ScmHostingOperationV1):
  ((input: unknown) => Promise<unknown>) | undefined {
  for (const capability of [adapter.pullRequests, adapter.pullRequestCheckout, adapter.repositoryPublishing, adapter.repositoryClone]) {
    if (!capability) continue;
    const handler: unknown = Reflect.get(capability, operation);
    if (typeof handler === 'function') return async input => await Reflect.apply(handler, capability, [input]);
  }
  return undefined;
}

type AccountActionDefinition = PluginActionDefinition<Extract<PluginActionDeclaration,
  Readonly<{ execution: Readonly<{ target: 'account' }> }>>>;
type HostingAccountActionDefinition = AccountActionDefinition & Required<Pick<AccountActionDefinition, 'run'>>;

const operationTitles: Readonly<Record<ScmHostingOperationV1, Readonly<{ key: string; fallback: string }>>> = {
  listPullRequests: { key: 'bundledPlugins.shared.listPullRequests', fallback: 'List pull requests' },
  getPullRequest: { key: 'bundledPlugins.shared.readPullRequest', fallback: 'Read pull request' },
  createPullRequest: { key: 'bundledPlugins.shared.createPullRequest', fallback: 'Create pull request' },
  resolvePullRequestCheckoutReference: { key: 'bundledPlugins.shared.findPullRequestBranch', fallback: 'Find a pull request’s branch' },
  describePublishTargets: { key: 'bundledPlugins.shared.findWhereToPublish', fallback: 'Find where a repository can be published' },
  createRepository: { key: 'bundledPlugins.shared.createRepository', fallback: 'Create repository' },
  getRepository: { key: 'bundledPlugins.shared.readRepository', fallback: 'Read repository' },
  describeCloneTargets: { key: 'bundledPlugins.shared.findCloneAddresses', fallback: 'Find a repository’s clone addresses' },
};

/**
 * Declares the existing provider HTTP methods as Account Actions. Credentials
 * remain inside the executor's admitted Connected Account purpose; no material
 * is included in Action input or output. Provider parsers and recovery stay with
 * the existing adapters.
 */
export function createHostingProviderOperationActions<const TOperations extends ScmHostingOperationActionsV1>(input: Readonly<{
  operationActions: TOperations;
  adapter: HostingProviderRuntimeAdapter;
  purpose: string;
  service: PluginContributionRef;
  hostAccess: readonly string[];
  execution: Extract<PluginActionDeclaration, Readonly<{ execution: Readonly<{ target: 'account' }> }>>['execution'];
}>): Readonly<Record<Extract<TOperations[keyof TOperations], string>, HostingAccountActionDefinition>> {
  return Object.fromEntries(Object.entries(input.operationActions).map(([operationKey, localId]) => {
    const operation = operationKey as ScmHostingOperationV1;
    const schemas = ScmHostingOperationSchemasV1[operation];
    // Every finite operation input is an object. Retain that common parser
    // contract when selecting from the heterogeneous schema union.
    const operationInputSchema: Readonly<{ parse(value: unknown): object }> = schemas.input;
    const handler = readHostingProviderOperationHandler(input.adapter, operation);
    if (!handler) throw new TypeError(`scm_hosting_operation_unavailable:${operation}`);
    const writes = operation === 'createPullRequest' || operation === 'createRepository';
    const definition: HostingAccountActionDefinition = {
      title: operationTitles[operation],
      description: `Execute the hosting provider ${operation} operation.`,
      surfaces: ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin'],
      placementBindings: [], dangerLevel: writes ? 'writesRemote' : 'safe', readOnly: !writes,
      ...(writes ? {} : { returnsContent: 'none' as const }),
      // The person's own press is the yes; Agents, tokens and a saved Ask still ask.
      ...(writes ? { confirmationWhen: { presentUserUi: false }, confirmation: operation === 'createRepository'
        ? { title: { key: 'bundledPlugins.shared.createThisRepositoryQuestion', fallback: 'Create this repository?' }, body: { key: 'bundledPlugins.shared.createTheRequestedRepositoryOnTheSelected', fallback: 'Create the requested repository on the selected hosting provider with the reviewed owner, name and visibility.' }, confirmLabel: { key: 'bundledPlugins.shared.createRepository', fallback: 'Create repository' } }
        : { title: { key: 'bundledPlugins.shared.createThisPullRequestQuestion', fallback: 'Create this pull request?' }, body: { key: 'bundledPlugins.shared.createTheRequestedPullRequestOnThe', fallback: 'Create the requested pull request on the selected hosting provider with the reviewed branches, title and description.' }, confirmLabel: { key: 'bundledPlugins.shared.createPullRequest', fallback: 'Create pull request' } } } : {}),
      execution: input.execution,
      hostAccess: input.hostAccess,
      inputSchema: schemas.input.jsonSchema,
      resultSchema: schemas.result.jsonSchema,
      async run(raw, context: PluginAccountActionContext) {
        const operationInput = operationInputSchema.parse(raw);
        // The native and portable hosts forward their service intact. Older hosts may omit selection.
        const connectedAccounts: PluginAccountActionContext['services']['connectedAccounts']
          & Pick<ConnectedAccountsService, 'resolveSelection'> = context.services.connectedAccounts;
        const selection = operation === 'describeCloneTargets'
          ? await connectedAccounts.resolveSelection?.(input.purpose, { signal: context.signal })
          : undefined;
        const binding = selection
          ? (selection.credentialSource === 'connectedAccount' ? selection.binding : null)
          : await connectedAccounts.getBinding(input.purpose, { signal: context.signal });
        const materializeHeaders = async (provider: ScmHostingProviderRef, signal: AbortSignal) => {
          try {
            return await connectedAccounts.materialize(input.purpose,
              { kind: 'httpHeaders', origin: new URL(provider.baseUrl).origin, headerNames: ['authorization'] },
              { signal, ...(binding ? { expectedAccount: binding.account } : { nativeService: input.service }) });
          } catch (error) {
            // Only a positively unselected clone can proceed without credentials.
            if (selection?.credentialSource === 'machineLogin' && isPluginError(error)
              && (error.code === 'plugin_connected_account_native_unavailable'
                || error.code === 'plugin_connected_account_binding_out_of_scope')) return null;
            throw error;
          }
        };
        const runtimeServices: HostingProviderRuntimeServices = {
          async resolveScmHostingTokenMaterialization(request, options) {
            const material = await materializeHeaders(request.provider, options?.signal ?? context.signal);
            if (!material) return { kind: 'missing', reason: 'account_unbound' };
            if (material.kind !== 'httpHeaders') return { kind: 'missing', reason: 'unsupported_materialization' };
            const token = readScmHostingBearerToken(material.headers);
            return token ? { kind: 'available', token, ...(binding ? { account: binding.account } : {}) }
              : { kind: 'missing', reason: 'credential_unavailable' };
          },
          async resolveScmHostingBasicAuthMaterialization(request, options) {
            const material = await materializeHeaders(request.provider, options?.signal ?? context.signal);
            if (!material) return { kind: 'missing', reason: 'account_unbound' };
            if (material.kind !== 'httpHeaders') return { kind: 'missing', reason: 'unsupported_materialization' };
            const credentials = readScmHostingBasicCredentials(material.headers);
            return credentials ? { kind: 'available', ...credentials } : { kind: 'missing', reason: 'credential_unavailable' };
          },
        };
        try {
          return projectNativeJsonValueForTransport(await handler({ ...operationInput, signal: context.signal, runtimeServices }));
        } catch (error) {
          context.signal.throwIfAborted();
          if (isPluginError(error)) throw error;
          if (!(error instanceof Error)) throw error;
          const errorCode: unknown = Reflect.get(error, 'errorCode');
          if (typeof errorCode !== 'string') throw error;
          const effectNotApplied: unknown = Reflect.get(error, 'effectNotApplied');
          const retryNotBeforeMs: unknown = Reflect.get(error, 'retryNotBeforeMs');
          const failureCause = ActionFailureCauseV1Schema.safeParse(Reflect.get(error, 'failureCause')).data;
          const remediation = publicRemediationSchema.safeParse(Reflect.get(error, 'remediation')).data;
          throw new PluginError({ code: errorCode, message: error.message,
            ...(failureCause ? { failureCause } : {}),
            details: { ...(effectNotApplied === true ? { effectNotApplied: true } : {}),
              ...(typeof retryNotBeforeMs === 'number' ? { retryNotBeforeMs } : {}),
              ...(remediation ? { remediation: projectNativeJsonValueForTransport(remediation) } : {}) } }, { cause: error });
        }
      },
    };
    return [localId, definition];
  })) as Readonly<Record<Extract<TOperations[keyof TOperations], string>, HostingAccountActionDefinition>>;
}
