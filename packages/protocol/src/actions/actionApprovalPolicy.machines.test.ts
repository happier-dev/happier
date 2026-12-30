import { describe, expect, it } from 'vitest';
import { ACTION_IDS, ActionIdSchema } from './actionIds.js';
import type { ActionExecutorContext } from './actionExecutor.js';
import { getActionSpec, PublicActionIdSchema } from './actionSpecs.js';
import { isActionDiscoverableOnToolSurface } from './actionToolExposure.js';
import { projectActionObservationInput } from './executor/approvalResults.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { isApprovalRequiredByActionsSettings, resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from './specs/machineConnectionActionIdsV1.js';

describe('unattended Machine preset preparation', () => {
  const actionId = 'machines.presets.prepare' as const;
  const input = { homeId: 'home', id: 'preset', expectedRevision: 7, machineId: 'controller' };
  const binding = { accountId: 'requester', custodianAccountId: 'installed', actionId,
    serverIdentityId: 'home', machineId: 'controller', installationId: 'installation',
    requestId: 'child', requestEnvelopeDigest: 'a'.repeat(43), presetPreparationAdmission: input,
    authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
    target: { kind: 'machine', machineId: 'controller' } };
  const local = { location: 'local', stoppedBilling: 'not-billed' } as const;

  it('refuses unattended preparation when Account approval settings are unavailable', () => {
    const decision = resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input,
      context: { surface: 'agent', authority: 'account_automation',
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
          v: 1, token: 'home-signed-child', binding,
        }) },
      unattendedPresetPreparation: { accountId: 'requester', installationId: 'installation',
        input, provisionerBilling: local, placement: 'controller-local', prices: [] },
    });
    expect(decision).toMatchObject({
      required: true, unattendedPresetPreparation: { kind: 'interactive_approval_required' },
    });
  });

  it('accepts a paid build only with saved rebuild consent bound to the exact admission', () => {
    const evidence = { accountId: 'requester', installationId: 'installation', input,
      provisionerBilling: { ...local, location: 'cloud' as const }, placement: 'remote' as const,
      prices: [{ amount: '1' }], savedRebuildConsent: true as const };
    const args = { actionId, spec: getActionSpec(actionId), input, settings: normalizeActionsSettingsV1({ v: 1 }),
      context: { surface: 'agent', authority: 'account_automation',
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
          v: 1, token: 'home-signed-child', binding,
        }) } satisfies ActionExecutorContext,
      unattendedPresetPreparation: evidence };
    expect(resolveActionApprovalRouting(args).required).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, input: { ...input, expectedRevision: 8 } }).required).toBe(true);
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({
      v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
    }) }).required).toBe(true);
  });

  it.each([
    ['local', local, 'controller-local', [], binding, 'unattended_local_preset_preparation'],
    ['cloud', { ...local, location: 'cloud' }, 'controller-local', [], binding, 'interactive_approval_required'],
    ['remote', local, 'remote', [], binding, 'interactive_approval_required'],
    ['priced', local, 'controller-local', [{ amount: '1' }], binding, 'interactive_approval_required'],
    ['different requester', local, 'controller-local', [], { ...binding, accountId: 'installed' }, 'stale_preparation_admission'],
    ['changed revision', local, 'controller-local', [], { ...binding, presetPreparationAdmission: { ...input, expectedRevision: 8 } }, 'stale_preparation_admission'],
    ['missing Manage', local, 'controller-local', [], { ...binding, presetPreparationAdmission: undefined }, 'stale_preparation_admission'],
  ] as const)('routes %s at the canonical approval owner', (_case, billing, placement, prices, admitted, kind) => {
    const evidence = { accountId: 'requester', installationId: 'installation', input,
      provisionerBilling: billing, placement, prices };
    const args = { actionId, spec: getActionSpec(actionId), input, settings: normalizeActionsSettingsV1({ v: 1 }),
      context: { surface: 'agent', authority: 'account_automation',
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
          v: 1, token: 'home-signed-child', binding: admitted,
        }) } satisfies ActionExecutorContext,
      unattendedPresetPreparation: evidence };
    const { unattendedPresetPreparation, ...ordinary } = args;
    expect(resolveActionApprovalRouting(ordinary).required).toBe(true);
    expect(resolveActionApprovalRouting({ ...ordinary, unattendedPresetPreparation })).toMatchObject({
      required: kind !== 'unattended_local_preset_preparation', unattendedPresetPreparation: { kind },
    });
    if (kind === 'unattended_local_preset_preparation') {
      expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({
        v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
      }) })).toMatchObject({ required: true, unattendedPresetPreparation: { kind: 'interactive_approval_required' } });
    }
  });
});

const corridorActionIds = ACTION_IDS.filter(id => /^machines\.(managed\.|presets\.|pools\.|access\.|provisioners\.|replacement\.|add\.ssh\.|environment\.apply$)/.test(id)
  || id.startsWith('connectedServices.authentication.'));

// Contract: docs/actions.md:1132-1143, 9124-9132; 02102e614e1 separates
// own-UI native confirmation from approval Artifacts. Automation still asks.
describe('Corridor C approval defaults', () => {
  it.each([
    ['localServices.launcher.start', { machineId: 'worker', targetId: 'service' }],
    ['machines.local.service.autostart.set', { serverId: 'home', autostart: 'at-login' }],
    ['settings.set', { anchor: 'desktop.startOnLogin', value: true }],
  ] as const)('asks the agent and keeps the present UI direct for %s', (actionId, input) => {
    const spec = getActionSpec(actionId);
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    const args = { actionId, spec, input, settings: normalizeActionsSettingsV1({ v: 1 }) };
    expect(resolveActionApprovalRouting({ ...args, context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    const ownUi = resolveActionApprovalRouting({ ...args, context: { surface: 'ui', authority: 'present_user' } });
    expect(ownUi.required).toBe(false);
    expect(ownUi.uiConfirmationRequired).not.toBe(true);
  });

  it('lets the Machine owner resolve a retained process and preserves explicit Ask', () => {
    const actionId = 'machines.processes.startAgain';
    const args = { actionId, spec: getActionSpec(actionId), input: { machineId: 'worker', ref: 'retained-service' },
      context: { surface: 'agent', authority: 'account_automation' } } as const;
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({
      v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
    }) }).required).toBe(true);
  });

  it.each(['agent', 'mcp', 'cli'] as const)('reads Machine Security through %s without a default person confirmation', surface => {
    const actionId = MACHINE_SECURITY_INSPECT_ACTION_ID_V1;
    const args = { actionId, spec: getActionSpec(actionId), input: { machineId: 'worker' },
      context: { surface, authority: 'account_automation' } } as const;
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(false);
    const settings = normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: [surface] } } });
    expect(resolveActionApprovalRouting({ ...args, settings }).required).toBe(true);
  });

  it('retains a verified controller UI invocation default across its external transport', () => {
    const actionId = 'machines.managed.acquire';
    const target = { kind: 'machine', machineId: 'controller' } as const;
    // Credential-backed host ingress has already produced this invocation
    // authority. Transport custody does not introduce a second approval floor.
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, runtimeAccountId: 'company',
      externalActionExecutionAuthorization: { v: 1, token: 'controller-root', binding: {
        serverIdentityId: 'home', accountId: 'member', custodianAccountId: 'company',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        actionId, requestId: 'controller-click', target, machineId: target.machineId,
        installationId: 'controller-installation', requestEnvelopeDigest: '0'.repeat(64),
      } } };
    const args = { actionId, spec: getActionSpec(actionId), context } as const;
    expect(resolveActionApprovalRouting(args).required).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, context: { ...context, authority: 'account_automation' } }).required).toBe(true);
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }) })).toMatchObject({ required: false, uiConfirmationRequired: true });
  });

  it('applies a host-proved sharing reduction directly only for a present UI user, preserving Ask and automation policy', () => {
    const actionId = 'machines.access.grant.set';
    const args = { actionId, spec: getActionSpec(actionId), defaultUiConfirmation: false,
      context: { surface: 'ui', authority: 'present_user' } } as const;
    const settings = normalizeActionsSettingsV1({ v: 1 });
    expect(resolveActionApprovalRouting({ ...args, settings }).required).toBe(false);
    expect(resolveActionApprovalRouting(args).required).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, defaultUiConfirmation: undefined, settings })).toMatchObject({ required: false, uiConfirmationRequired: true });
    for (const surface of ['agent', 'mcp', 'cli'] as const) {
      const context = { surface, authority: 'account_automation' } as const;
      expect(resolveActionApprovalRouting({ ...args, settings, context }).required).toBe(true);
      expect(resolveActionApprovalRouting({ ...args, context, settings: normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { [actionId]: [surface] } }) }).required).toBe(false);
    }
    expect(resolveActionApprovalRouting({ ...args, settings,
      context: { surface: 'ui', authority: 'account_automation' } }).required).toBe(true);
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }) })).toMatchObject({ required: false, uiConfirmationRequired: true });
  });

  it.each([
    'machines.terminal.open',
    'machines.processes.stop',
    'machines.daemon.stop', 'machines.replacement.set', 'machines.replacement.clear',
    'machines.managed.acquire', 'machines.managed.power.set', 'machines.managed.retention.update',
    'machines.managed.controller.update', 'machines.managed.setup.skip',
    'machines.presets.create', 'machines.presets.update', 'machines.presets.archive', 'machines.presets.restore',
    'machines.access.grant.remove', 'machines.access.leave',
  ] as const)('applies reversible %s directly only for the present user in the app', actionId => {
    const spec = getActionSpec(actionId);
    const context = { surface: 'ui', authority: 'present_user' } as const;
    for (const settings of [undefined, normalizeActionsSettingsV1({ v: 1 })]) {
      expect(resolveActionApprovalRouting({ actionId, spec, context, settings }).required).toBe(false);
      expect(resolveActionApprovalRouting({ actionId, spec, settings,
        context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, settings,
        context: { surface: 'ui', authority: 'account_automation' } }).required).toBe(true);
    }
    expect(resolveActionApprovalRouting({ actionId, spec, context,
      settings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }),
    })).toMatchObject({ required: false, uiConfirmationRequired: true });
  });

  it('keeps present-user terminal input under admitted custody while automation and explicit Ask still require approval', () => {
    const actionId = 'machines.terminal.write';
    const settings = normalizeActionsSettingsV1({ v: 1 });
    const spec = getActionSpec(actionId);
    expect(resolveActionApprovalRouting({ actionId, spec, settings,
      context: { surface: 'ui', authority: 'present_user' } }).required).toBe(false);
    for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
      expect(resolveActionApprovalRouting({ actionId, spec, settings,
        context: { surface, authority: 'account_automation' } }).required).toBe(true);
    }
    expect(resolveActionApprovalRouting({ actionId, spec,
      settings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }),
      context: { surface: 'ui', authority: 'present_user' } })).toMatchObject({ required: false, uiConfirmationRequired: true });
    expect(resolveActionApprovalRouting({ actionId: 'machines.terminal.open', spec: getActionSpec('machines.terminal.open'), settings,
      context: { surface: 'ui', authority: 'present_user' } }).required).toBe(false);
  });
  it('honors a surface-specific waiver on every machine and provisioner Connect Action; an explicit Ask wins', () => {
    expect(corridorActionIds.length).toBeGreaterThan(0);
    for (const actionId of corridorActionIds) {
      const spec = getActionSpec(actionId);
      for (const surface of Object.keys(spec.surfaces) as (keyof typeof spec.surfaces)[]) {
        if (!spec.surfaces[surface]) continue;
        const context = { surface, authority: 'account_automation' } as const;
        const waived = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
        expect(isApprovalRequiredByActionsSettings(actionId, waived, context), `${actionId}:${surface}`).toBe(false);
        expect(resolveActionApprovalRouting({ actionId, spec, settings: waived, context }).required, `${actionId}:${surface}`).toBe(false);
        const required = normalizeActionsSettingsV1({ ...waived, actions: { [actionId]: { approvalRequiredSurfaces: [surface] } } });
        expect(resolveActionApprovalRouting({ actionId, spec, settings: required, context }).required, `${actionId}:${surface}`).toBe(true);
      }
      if (spec.safety === 'danger') {
        expect(resolveActionApprovalRouting({ actionId, spec, settings: normalizeActionsSettingsV1({ v: 1 }),
          context: { surface: 'agent', authority: 'account_automation' } }).required, actionId).toBe(true);
      }
    }
  });

  it('keeps Defaults, creation preferences and terminal host writes user-waivable through the shared Settings Action', () => {
    for (const anchor of ['machines.defaults.local', 'machines.defaults.runningOnly', 'machines.defaults.stoppedBilled',
      'machines.defaults.unknown', 'machines.defaults.creationEnabled', 'machines.terminal.host']) {
      for (const actionId of ['settings.set', 'settings.reset'] as const) {
        for (const surface of ['agent', 'mcp', 'ui', 'cli', 'voice', 'plugin', 'api'] as const) {
          const context = { surface, authority: 'account_automation' } as const;
          const args = { actionId, spec: getActionSpec(actionId), input: { anchor }, context };
          // OWNER-RULINGS.md:22 (2026-10-29), 4bf1812ec05: non-consequential CLI settings are direct.
          expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1 }) }).required, `${anchor}:${surface}`).toBe(surface !== 'cli');
          expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1,
            actions: { [actionId]: { approvalRequiredSurfaces: [surface] } } }) }).required).toBe(true);
          const waived = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
          expect(resolveActionApprovalRouting({ ...args, settings: waived }).required, `${anchor}:${surface}`).toBe(false);
        }
        const args = { actionId, spec: getActionSpec(actionId), input: { anchor },
          context: { surface: 'ui', authority: 'present_user' } as const };
        expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1 }) }).required,
          `${anchor}:present_user`).toBe(false);
        expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1,
          actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }) })).toMatchObject({ required: false, uiConfirmationRequired: true });
      }
    }
  });

  it('defaults pool Delete to Ask-first on UI and lets the user waive or restore it', () => {
    const actionId = 'machines.pools.delete' as const;
    const context = { surface: 'ui', authority: 'present_user' } as const;
    const args = { actionId, spec: getActionSpec(actionId), context };
    expect(resolveActionApprovalRouting({ ...args, settings: normalizeActionsSettingsV1({ v: 1 }) }))
      .toMatchObject({ required: false, uiConfirmationRequired: true });
    const waived = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } });
    expect(resolveActionApprovalRouting({ ...args, settings: waived }).required).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, settings: waived }).uiConfirmationRequired ?? false).toBe(false);
    expect(resolveActionApprovalRouting({ ...args, settings: waived, context: { surface: 'agent' } }).required).toBe(true);
    const required = normalizeActionsSettingsV1({ ...waived, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
    expect(resolveActionApprovalRouting({ ...args, settings: required })).toMatchObject({ required: false, uiConfirmationRequired: true });
  });
});

it('acquire needs no requester-side guest effect for a preset without an Agent start', () => {
  const input = { selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 1 } };
  expect(getActionSpec('machines.managed.acquire').hostReviewedChildren?.(input)).toEqual([]);
});

describe('Machine Home certificate file approval', () => {
  it('requires approval by default and honors the Account settings waiver', () => {
    const actionId = ActionIdSchema.parse('machines.homeClientCertificate.set');
    const spec = getActionSpec(actionId);
    const input = {
      machineId: 'owner-machine',
      credential: { certificatePath: 'cert.pem', keyPath: 'key.pem' },
    };
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    expect(spec.inputSchema.safeParse({ ...input, credential: { certificatePath: 'cert.pem' } }).success).toBe(false);
    expect(spec.executionPlacement).toBe('machine');
    expect(spec.originalExecution?.machineAdmission).toBe('custodian_only');
    expect(PublicActionIdSchema.parse(actionId)).toBe(actionId);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(isActionDiscoverableOnToolSurface(spec, surface)).toBe(true);
    }
    expect(projectActionObservationInput(actionId, input)).toEqual({ machineId: 'owner-machine', credential: {} });
    const context = { surface: 'agent', authority: 'account_automation' } as const;
    expect(resolveActionApprovalRouting({ actionId, spec, input, context,
      settings: normalizeActionsSettingsV1({ v: 1 }),
    }).required).toBe(true);
    expect(resolveActionApprovalRouting({ actionId, spec, input, context,
      settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
    }).required).toBe(false);
    const uiContext = { surface: 'ui', authority: 'present_user' } as const;
    expect(resolveActionApprovalRouting({ actionId, spec, input, context: uiContext,
      settings: normalizeActionsSettingsV1({ v: 1 }),
    })).toMatchObject({ required: false, uiConfirmationRequired: true });
    expect(resolveActionApprovalRouting({ actionId, spec, input, context: uiContext,
      settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } }),
    }).uiConfirmationRequired ?? false).toBe(false);
  });
});
