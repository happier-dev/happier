import { describe, expect, it } from 'vitest';
import type { ActionId } from './actionIds.js';
import { resolveSocketRpcSessionAuthorization } from '../rpc/index.js';

describe('Provider Settings present-user approval policy', () => {
  it('discovers the supported Profile conversion commands without the retired Provider preparation command', async () => {
    const { listActionCliCommandDeclarations } = await import('./actionSpecs.js');
    const paths = listActionCliCommandDeclarations().map(({ binding }) => binding.path.join(' '));
    expect(paths).toContain('launch_profiles legacy preview');
    expect(paths).toContain('launch_profiles legacy convert');
    expect(paths).toContain('launch_profiles legacy resolve_conflict');
    expect(paths).not.toContain('providers legacy prepare');
  }, 60_000);
  it('separates a destructive UI product confirmation from an agent approval request', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const actionId = 'mcp.servers.delete';
    const decision = resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
    expect(decision).toMatchObject({ required: false, uiConfirmationRequired: true });
  }, 60_000);
  it('keeps direct Provider, connected-service, pool and Saved Secret reviews local', async () => {
    const { PROVIDER_ACTION_IDS_V1 } = await import('../providers/providerActionIdsV1.js');
    const { CONNECTED_SERVICE_CONFIGURATION_ACTION_IDS_V1 } = await import('../connect/configurationActionIdsV1.js');
    const { PERSONAL_SAVED_SECRET_ACTION_IDS_V1 } = await import('../account/settings/personalSavedSecretActionIdsV1.js');
    const { SHARED_SAVED_SECRET_ACTION_IDS_V1 } = await import('../account/settings/savedSecretResourceActionIdsV1.js');
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const family = new Set<ActionId>([...PROVIDER_ACTION_IDS_V1, ...CONNECTED_SERVICE_CONFIGURATION_ACTION_IDS_V1,
      ...PERSONAL_SAVED_SECRET_ACTION_IDS_V1, ...SHARED_SAVED_SECRET_ACTION_IDS_V1]);
    const reached = [...family].filter(actionId => getActionSpec(actionId).surfaces.ui);
    expect(reached.length).toBeGreaterThan(0);
    for (const actionId of reached) {
      const spec = getActionSpec(actionId);
      const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
      const decision = resolveActionApprovalRouting({ actionId, spec, context });
      expect(decision.required, actionId).toBe(false);
      const confirmed = resolveActionApprovalRouting({ actionId, spec, context: {
        ...context, presentUserConfirmation: { actionId },
      } });
      expect(confirmed.required, actionId).toBe(false);
      // A decision reserved for a person needs their answer to this exact request, not only to the Action.
      const personOnly = spec.approvalPolicy?.uiConfirmation === 'policy'
        && spec.approvalPolicy.deciderRequirementForInput?.(undefined) === 'person';
      expect(confirmed.uiConfirmationRequired, actionId).toBe(personOnly ? true : undefined);
    }
  }, 60_000);
  it.each(['providers.connections.enable_detected', 'providers.connections.secrets.bind'] as const)(
    'runs %s on the person’s app press and presents their saved Ask', async actionId => {
      const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
      const { getActionSpec } = await import('./actionSpecs.js');
      const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
      const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
      const args = { actionId, spec: getActionSpec(actionId), context };
      expect(resolveActionApprovalRouting(args).uiConfirmationRequired).toBeUndefined();
      const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
      expect(resolveActionApprovalRouting({ ...args, settings }).uiConfirmationRequired).toBe(true);
    }, 60_000,
  );
  // A new address receives the saved key.
  it.each(['teams.credentials.delete', 'providers.connections.endpoint.set'] as const)('asks once for %s until that confirmation completes', async actionId => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const args = { actionId, spec: getActionSpec(actionId), context };
    expect(resolveActionApprovalRouting(args)).toMatchObject({ required: false, uiConfirmationRequired: true });
    const confirmed = resolveActionApprovalRouting({ ...args, context: {
      ...context, presentUserConfirmation: { actionId },
    } });
    expect(confirmed.required).toBe(false);
    expect(confirmed.uiConfirmationRequired).toBeUndefined();
  }, 60_000);
  it('confirms a custom Provider’s changed address and a gateway’s move, and no other edit of a connection', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
    const actionId = 'providers.connections.update';
    const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const update = { action: 'update', connectionId: 'pc_a', expectedRevision: 1 };
    const asks = (input: object, context: object = person, settings?: object) => resolveActionApprovalRouting({ actionId,
      spec: getActionSpec(actionId), input, context: context as typeof person,
      ...(settings ? { settings: ActionsSettingsV1Schema.parse(settings) } : {}) }).uiConfirmationRequired === true;
    for (const edit of [{ displayName: 'Renamed' }, { roleModels: null }, { modelSettings: { maxTokens: 128 } }]) {
      expect(asks({ ...update, ...edit })).toBe(false);
    }
    const template = { ...update, template: { endpointTemplates: [{ id: 'chat', baseUrl: 'https://new.example/v1' }] } };
    expect(asks(template)).toBe(true);
    expect(asks({ ...update, gatewayPlacement: { kind: 'machine', machineId: 'studio' } })).toBe(true);
    const saved = { ...person, presentUserConfirmation: { actionId } };
    expect(asks(template, saved)).toBe(false);
    expect(asks(template, saved, { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } })).toBe(true);
  }, 60_000);
  it.each(['providers.connections.create_custom', 'providers.probe'] as const)(
    'admits the person’s direct %s while retaining agent and MCP approval', async actionId => {
      const { getActionSpec } = await import('./actionSpecs.js');
      const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
      const spec = getActionSpec(actionId);
      expect(resolveActionApprovalRouting({ actionId, spec,
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
      for (const surface of ['agent', 'mcp'] as const) {
        expect(resolveActionApprovalRouting({ actionId, spec,
          context: { surface, authority: 'account_automation' } }).required).toBe(true);
      }
    }, 60_000,
  );
  it.each(['providers.connections.enabled.set', 'providers.connections.endpoint.set', 'providers.connections.create_contribution', 'connectedServices.pools.patch', 'machines.processes.stop', 'session.rollback', 'plugins.install'] as const)(
    'takes %s typed at the person’s own command line as their yes, unless their settings ask', async actionId => {
      const { getActionSpec } = await import('./actionSpecs.js');
      const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
      const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
      const spec = getActionSpec(actionId);
      const typed = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
      // The same command, delivered to a computer under the person's signed request.
      const delivered = { ...typed, externalActionExecutionAuthorization: { v: 1, token: 'signed-root', binding: {
        serverIdentityId: 'home', accountId: 'person', custodianAccountId: 'person', authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', actionId, requestId: 'typed', target: { kind: 'machine', machineId: 'theirs' }, machineId: 'theirs',
        installationId: 'installation', requestEnvelopeDigest: '0'.repeat(64) } } } as const;
      const asks = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } });
      for (const context of [typed, delivered]) {
        for (const settings of [undefined, ActionsSettingsV1Schema.parse({ v: 1 })]) {
          const decision = resolveActionApprovalRouting({ actionId, spec, context, settings });
          expect(decision.required).toBe(false);
          expect(decision.uiConfirmationRequired).toBeFalsy();
        }
        expect(resolveActionApprovalRouting({ actionId, spec, context, settings: asks }).required).toBe(true);
      }
      for (const context of [{ surface: 'agent', authority: 'account_automation' }, { surface: 'cli', authority: 'account_automation' },
        { ...typed, actionCaller: { kind: 'session', sessionId: 'asking', starterDepth: 0, turnDepth: 0 } }] as const) {
        expect(resolveActionApprovalRouting({ actionId, spec, context }).required).toBe(true);
      }
    }, 60_000,
  );
  it.each([
    ['can’t be undone', 'deployments.environments.delete'], ['can’t be undone', 'account.delete'],
    ['lets other people in', 'machines.access.grant.set'], ['lets other people in', 'session.access.grant.set'],
    ['lets other people in', 'teams.credentials.audience.set'], ['opens the Account to a token', 'account.apiTokens.create'],
    ['lets other people in', 'artifact.folders.shared.reparent'], ['lets other people in', 'teams.credentials.update'],
    ['lets other people in', 'teams.policy.set'], ['lets other people in', 'teams.restore'], ['lets other people in', 'teams.groups.restore'],
    ['adds a computer to the Account', 'machines.pairing.create'],
    ['is taken only from the App', 'machines.replacement.set'], ['shows what the host found', 'deployments.rollback'], ['shows what the host found', 'scm.change.discard'],
    ['shows the repository’s setup commands', 'projects.prepare'],
  ] as const)('still asks about a typed command that %s: %s', async (_reason, actionId) => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), settings: { v: 1, actions: {} },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(true);
  }, 60_000);
  it('does not promote Session RPC authority into the person’s direct UI decision', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const actionId = 'providers.connections.create_custom';
    const rpcSessionAuthorization = resolveSocketRpcSessionAuthorization('session:abort');
    expect(rpcSessionAuthorization).toBeTruthy();
    expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), context: {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, rpcSessionAuthorization,
    } }).required).toBe(true);
  }, 60_000);
  it.each(['providers.connections.create_contribution', 'providers.connections.create_custom',
    'providers.connections.enable_detected', 'providers.connections.start_local', 'providers.connections.update',
    'providers.connections.endpoint.set', 'providers.connections.duplicate', 'providers.connections.enabled.set',
    'providers.connections.secrets.bind', 'providers.models.load', 'providers.models.cancel_load', 'providers.models.unload',
    'providers.probe', 'providers.connections.delete',
    'connectedServices.configuration.replace',
    'connectedServices.accounts.revoke', 'secrets.delete'] as const)(
    'admits the person’s direct %s under Ask while retaining automation approval', async actionId => {
      const { getActionSpec } = await import('./actionSpecs.js');
      const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
      const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
      const spec = getActionSpec(actionId);
      const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
      const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
      expect(resolveActionApprovalRouting({ actionId, spec, context, settings }).required).toBe(false);
      for (const surface of ['agent', 'mcp', 'cli', 'ui'] as const) {
        expect(resolveActionApprovalRouting({ actionId, spec,
          context: { surface, authority: 'account_automation' } }).required, surface).toBe(true);
      }
      expect(resolveActionApprovalRouting({ actionId, spec, context: { ...context,
        actionCaller: { kind: 'plugin', pluginId: 'unrelated-plugin' } } }).required).toBe(true);
    }, 60_000,
  );
  it('admits direct configuration saves and preserves explicit, policy and automation review', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
    const actionId = 'connectedServices.configuration.replace';
    const spec = getActionSpec(actionId);
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
    for (const target of [
      { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, modeId: 'token' },
      { target: { kind: 'attempt', attemptId: 'attempt' } },
    ]) {
      const input = { ...target, expectedRevision: null, values: {}, secretValues: {} };
      expect(spec.inputSchema.safeParse(input).success).toBe(true);
      const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
      const firstWrite = resolveActionApprovalRouting({ actionId, spec, input, context });
      expect(firstWrite.required).toBe(false);
      expect(firstWrite.uiConfirmationRequired).toBeUndefined();
      const savedInput = { ...input, expectedRevision: 'existing' };
      const savedWrite = resolveActionApprovalRouting({ actionId, spec, input: savedInput, context });
      expect(savedWrite.required).toBe(false);
      expect(savedWrite.uiConfirmationRequired).toBeUndefined();
      expect(resolveActionApprovalRouting({ actionId, spec, input: savedInput, context, settings }).uiConfirmationRequired).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, input: savedInput, context, requiredByPolicy: true }).uiConfirmationRequired).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, input: savedInput, context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    }
  }, 60_000);
  it('uses the same safe label-write approval floor for connected-account rename and labels.set', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
    for (const actionId of ['connectedServices.accounts.rename', 'connectedServices.labels.set'] as const) {
      for (const surface of ['ui', 'agent', 'mcp', 'cli'] as const) {
        const spec = getActionSpec(actionId);
        const context = { surface, authority: surface === 'ui' ? 'present_user' as const : 'account_automation' as const };
        expect(resolveActionApprovalRouting({ actionId, spec, context }).required, `${actionId}/${surface}`).toBe(false);
        const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [surface] } } });
        expect(resolveActionApprovalRouting({ actionId, spec, context, settings }).required).toBe(surface !== 'ui');
      }
    }
  }, 60_000);
  it('keeps the reached preference approvals configurable and waivable', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
    for (const actionId of ['settings.set', 'providers.connections.update', 'models.favorite.set',
      'session.model.unarm'] as const) {
      for (const surface of ['ui', 'agent', 'mcp', 'cli'] as const) {
        const context = { surface, authority: surface === 'ui' ? 'present_user' as const : 'account_automation' as const };
        const spec = getActionSpec(actionId);
        const input = actionId === 'settings.set' ? { anchor: 'appearance.themeMode', value: 'dark' } : undefined;
        const waived = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
        const waivedDecision = resolveActionApprovalRouting({ actionId, spec, input, context, settings: waived });
        expect(waivedDecision.required, `${actionId}/${surface}`).toBe(false);
        expect(waivedDecision.uiConfirmationRequired, `${actionId}/${surface}`).toBeUndefined();
        const ask = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [surface] } } });
        expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings: ask }).required, `${actionId}/${surface}`).toBe(surface !== 'ui');
      }
    }
  }, 60_000);
  it('keeps display-only updates safe but fails malformed or consequential updates closed', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const actionId = 'providers.connections.update';
    const spec = getActionSpec(actionId);
    const rename = { action: 'update', connectionId: 'pc_gateway', expectedRevision: 2, displayName: 'My gateway' };
    for (const surface of ['agent', 'ui', 'cli', 'mcp'] as const) {
      const context = { surface, authority: 'account_automation' } as const;
      expect(resolveActionApprovalRouting({ actionId, spec, input: rename, context }).required).toBe(false);
      for (const input of [undefined, { ...rename, gatewayPlacement: null }, { ...rename, roleModels: {} },
        { ...rename, template: {} }, { ...rename, unexpected: true }]) {
        expect(resolveActionApprovalRouting({ actionId, spec, input, context }).required).toBe(true);
      }
    }
  }, 60_000);
  it('exposes every Provider and routing action family to agents with approval on credential and subscription mutations', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const dangerous = [
      'providers.connections.create_contribution', 'providers.connections.create_custom',
      'providers.connections.update', 'providers.connections.delete',
      'providers.connections.endpoint.set', 'providers.connections.secrets.bind',
      'providers.connections.enabled.set', 'connectedServices.configuration.replace',
    ] as const satisfies readonly ActionId[];
    const preferencesAndReads = [
      'providers.models.manual.add', 'providers.models.manual.remove',
      'providers.models.visibility.set', 'providers.models.source_visibility.set',
      'providers.defaults.set', 'connectedServices.configuration.get', 'session.model.set',
      'execution.run.start', 'review.start', 'subagents.plan.start',
      'subagents.delegate.start', 'voice_agent.start',
    ] as const satisfies readonly ActionId[];
    for (const id of [...dangerous, ...preferencesAndReads]) {
      const spec = getActionSpec(id);
      expect(spec.surfaces.agent, id).toBe(true);
      expect(spec.surfaces.cli, id).toBe(true);
      expect(spec.surfaces.mcp, id).toBe(true);
    }
    for (const id of dangerous) {
      expect(resolveActionApprovalRouting({ actionId: id, spec: getActionSpec(id),
        context: { surface: 'agent', authority: 'account_automation' } }), id)
        .toMatchObject({ required: true });
    }
    for (const id of preferencesAndReads) {
      expect(resolveActionApprovalRouting({ actionId: id, spec: getActionSpec(id),
        context: { surface: 'agent', authority: 'account_automation' } }), id)
        .toMatchObject({ required: false });
    }
  }, 60_000);

  it('requires approval for gateway routing changes and honors the existing per-surface waiver', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    const { ActionsSettingsV1Schema } = await import('./actionSettings.js');
    const actionId = 'providers.connections.update';
    const spec = getActionSpec(actionId);
    const input = spec.inputSchema.parse({ action: 'update', connectionId: 'pc_gateway', expectedRevision: 2,
      deployment: { kind: 'managedLocal', purposeBindingDefaults: {
        upstream: { kind: 'group', service: { pluginId: 'example.auth', localId: 'subscription' }, groupId: 'pool' },
      } }, gatewayPlacement: { kind: 'machine', machineId: 'hub' }, roleModels: { fast: 'fast-model' } });
    const context = { surface: 'agent', authority: 'account_automation' } as const;
    expect(resolveActionApprovalRouting({ actionId, spec, input, context }).required).toBe(true);
    expect(resolveActionApprovalRouting({ actionId, spec, input,
      context: { surface: 'ui', authority: 'present_user' } })).toMatchObject({ required: false });
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent'] } });
    expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings }).required).toBe(false);
  }, 60_000);

  it('shows the exact unload target privately and preserves a catalog warning after the effect', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { projectApprovalReviewInput } = await import('./actionApprovalPresentation.js');
    const { createProviderErrorV1 } = await import('../providers/errors.js');
    const spec = getActionSpec('providers.models.unload');
    const target = { action: 'unload', connectionId: 'connection-a', machineId: 'machine-a', instanceId: 'instance-a' };
    const input = spec.inputSchema.parse(target);

    expect(projectApprovalReviewInput(spec, input)).toEqual(target);
    expect(spec.projectObservationInput?.(input)).toEqual({
      action: 'unload', connectionId: 'connection-a', machineId: 'machine-a',
    });

    const catalogRefreshError = createProviderErrorV1('provider_endpoint_unavailable', {
      connectionId: 'connection-a', machineId: 'machine-a',
    });
    const output = spec.outputSchema.parse({ status: 'unloaded', instanceId: 'instance-a', catalogRefreshError });
    expect(spec.projectObservationOutput?.(output)).toEqual({ status: 'unloaded', catalogRefreshError });
  }, 60_000);

  it('retains declared local confirmation for irreversible and explicit Provider operations', async () => {
    const { getActionSpec } = await import('./actionSpecs.js');
    const { resolveActionApprovalRouting } = await import('./actionApprovalPolicy.js');
    for (const id of ['providers.connections.delete',
      'launch_profiles.legacy.convert', 'launch_profiles.legacy.resolve_conflict'] as const satisfies readonly ActionId[]) {
      expect(resolveActionApprovalRouting({ actionId: id, spec: getActionSpec(id),
        context: { surface: 'ui', authority: 'present_user' } })).toMatchObject({ required: false, uiConfirmationRequired: true });
    }
  }, 60_000);
});
