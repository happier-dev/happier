import { describe, expect, it } from 'vitest';
import { PluginUiExecuteActionRequestV1Schema, PluginUiSelectActionInputRequestV1Schema, PluginUiSelectActionInputResultV1Schema } from './hostApiRequests.js';
import { isPluginUiHostMethodSupportedInVersionV1, resolvePluginUiHostApiVersionV1 } from './hostApiVersion.js';

import {
  PLUGIN_UI_HOST_API_WIRE_VERSION_V1 as BROWSER_CLIENT_HOST_API_WIRE_VERSION_V1,
  ComposerRefV1Schema as BrowserClientComposerRefV1Schema,
  PluginUiApplyComposerRequestV1Schema as BrowserClientApplyComposerRequestV1Schema,
  PluginUiDisposeHostResourceRequestV1Schema as BrowserClientDisposeHostResourceRequestV1Schema,
  pluginUiHostApiWireIdentitiesEqual as browserClientPluginUiHostApiWireIdentitiesEqual,
} from './client.js';
import {
  PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
  PluginUiHostApiWireEnvelopeV1Schema,
  pluginUiHostApiWireIdentitiesEqual,
} from './hostApiWire.js';

const identity = { instanceId: 'mount-1', mountNonce: 'nonce-1' };

it('carries a selected Machine into an Action without a Project, while keeping Session placement exclusive', () => {
  const request = { wireVersion: 1, kind: 'request', identity, requestId: 'selected-machine', method: 'executeAction',
    payload: { action: { pluginId: 'happier.design', localId: 'assets/remove-background' },
      input: {}, externalActionTarget: { kind: 'machine', machineId: 'chosen-machine' } } };
  expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse(request).success).toBe(true);
  expect(PluginUiExecuteActionRequestV1Schema.safeParse(request.payload).success).toBe(true);
  expect(PluginUiExecuteActionRequestV1Schema.safeParse({ ...request.payload,
    sessionAddress: { serverId: 'home', sessionId: 'session' },
  }).success).toBe(false);
});

describe('host Action refusal evidence', () => {
  it('accepts the exact canonical pre-dispatch marker on host errors', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'error',
      identity,
      requestId: 'action-refusal-1',
      method: 'executeAction',
      error: { name: 'PluginError', code: 'permission_denied', actionHandlerInvocation: 'notStarted' },
    }).success).toBe(true);
  });
});

const targetedOperation = {
  point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
  contributor: {
    pluginId: 'com.acme.provider',
    contributionId: 'github-connection',
    occurrenceId: 'provider-occurrence-a',
    sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
  },
  role: 'setup',
  action: { pluginId: 'com.acme.provider', localId: 'connection/prepare-v1' },
} as const;

const selectedActionInput = {
  kind: 'submitted',
  action: targetedOperation.action,
  input: { repository: 'happier-dev/happier' },
  selection: {
    target: {
      pluginId: 'com.acme.fixture',
      sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
    },
    point: targetedOperation.point,
    contributor: {
      pluginId: targetedOperation.contributor.pluginId,
      contributionId: targetedOperation.contributor.contributionId,
      sourceCustody: targetedOperation.contributor.sourceCustody,
    },
  },
  connectedAccount: {
    kind: 'selected',
    fieldPath: 'credentialRef',
    ref: {
      service: { pluginId: 'com.acme.provider', localId: 'github' },
      accountId: 'account-1',
    },
  },
  presentation: {
    connectedAccountLabel: 'Work account',
    machineDisplayName: 'Development Mac',
  },
} as const;

describe('plugin UI host API wire envelope', () => {
  it('keeps the mounted reaction method out of a negotiated 1.7 client', () => {
    expect(resolvePluginUiHostApiVersionV1('^1.7.0')).toBe('1.7.0');
    expect(isPluginUiHostMethodSupportedInVersionV1('mutateDiscussionReaction', '1.7.0')).toBe(false);
    expect(resolvePluginUiHostApiVersionV1('^1.8.0')).toBe('1.8.0');
    expect(isPluginUiHostMethodSupportedInVersionV1('mutateDiscussionReaction', '1.8.0')).toBe(true);
  });
  it('admits media browsing only at 1.9', () => {
    expect(resolvePluginUiHostApiVersionV1('^1.8.0')).toBe('1.8.0');
    expect(resolvePluginUiHostApiVersionV1('^1.9.0')).toBe('1.9.0');
    expect(isPluginUiHostMethodSupportedInVersionV1('browseMedia', '1.8.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1('browseMedia', '1.9.0')).toBe(true);
    expect(isPluginUiHostMethodSupportedInVersionV1('openPageMachinePicker', '1.8.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1('openPageMachinePicker', '1.9.0')).toBe(true);
    expect(isPluginUiHostMethodSupportedInVersionV1('pageBack', '1.8.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1('pageBack', '1.9.0')).toBe(true);
  });
  it('exposes shortcode suggestions at 1.10 while retaining the 1.9 vocabulary', () => {
    expect(resolvePluginUiHostApiVersionV1('^1.9.0')).toBe('1.9.0');
    expect(isPluginUiHostMethodSupportedInVersionV1('suggestExpressions', '1.9.0')).toBe(false);
    expect(resolvePluginUiHostApiVersionV1('^1.10.0')).toBe('1.10.0');
    expect(isPluginUiHostMethodSupportedInVersionV1('suggestExpressions', '1.10.0')).toBe(true);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1, kind: 'request', identity, requestId: 'shortcodes', method: 'suggestExpressions',
      payload: { text: ':ship', selection: { start: 5, end: 5 } },
    }).success).toBe(true);
  });
  it('rejects another physical instance and a retired nonce of the same instance', () => {
    expect(pluginUiHostApiWireIdentitiesEqual(identity, { ...identity })).toBe(true);
    const differingByOneMember = {
      instanceId: { ...identity, instanceId: 'mount-2' },
      mountNonce: { ...identity, mountNonce: 'nonce-2' },
    };
    for (const [member, other] of Object.entries(differingByOneMember)) {
      // The fixture must actually differ, or the case could not discriminate.
      expect(other).not.toEqual(identity);
      expect(pluginUiHostApiWireIdentitiesEqual(identity, other), member).toBe(false);
    }

  });

  it('exposes the one wire-identity equality operation through the browser-safe client seam', () => {
    expect(browserClientPluginUiHostApiWireIdentitiesEqual).toBe(pluginUiHostApiWireIdentitiesEqual);
  });

  it('exposes the canonical wire version through the browser-safe client seam', () => {
    expect(BROWSER_CLIENT_HOST_API_WIRE_VERSION_V1).toBe(PLUGIN_UI_HOST_API_WIRE_VERSION_V1);
  });

  it('exposes the negotiated Composer values and one generic disposer through the browser-safe client seam', () => {
    const ref = { kind: 'session', sessionId: 'session-1' } as const;
    expect(BrowserClientComposerRefV1Schema.parse(ref)).toEqual(ref);
    expect(BrowserClientApplyComposerRequestV1Schema.parse({
      ref,
      transaction: { expectedRevision: 0, operations: [{ kind: 'text.clear' }] },
    })).toMatchObject({ ref });
    expect(BrowserClientDisposeHostResourceRequestV1Schema.parse({
      subscriptionId: 'composer-watch-1',
    })).toEqual({ subscriptionId: 'composer-watch-1' });
  });

  it('carries input selection in the sole initial semantic contract', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'select-1',
      method: 'selectActionInput',
      payload: {
        operation: targetedOperation,
      },
    }).success).toBe(true);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'open-replayable-prepared-workspace',
      method: 'openNewSession',
      payload: { checkoutIntent: 'preparedReviewWorkspace' },
      targetedOperation,
      selectedActionInput,
    }).success).toBe(false);
  });

  it('carries one exact selected-operation settlement only on terminal operation consumers', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'execute-1',
      method: 'executeAction',
      payload: {
        action: targetedOperation.action,
        input: { repository: 'happier-dev/happier' },
      },
      targetedOperation,
      selectedActionInput,
      // This is a host-private terminal-dispatch fact. Absence retains the
      // selected settlement for a nonterminal relay; true consumes it before
      // the mounted host dispatches the outer Action.
      consumeSelectedActionInput: true,
    }).success).toBe(true);

    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'open-prepared-workspace',
      method: 'openNewSession',
      payload: { checkoutIntent: 'preparedReviewWorkspace' },
      targetedOperation,
      selectedActionInput,
      consumeSelectedActionInput: true,
    }).success).toBe(true);

    // A selection carrier is one atomic operation/result pair. Neither half
    // is meaningful or admissible by itself.
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'execute-without-settlement',
      method: 'executeAction',
      payload: {
        action: targetedOperation.action,
        input: { repository: 'happier-dev/happier' },
      },
      targetedOperation,
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'execute-without-operation',
      method: 'executeAction',
      payload: {
        action: targetedOperation.action,
        input: { repository: 'happier-dev/happier' },
      },
      selectedActionInput,
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'consume-without-settlement',
      method: 'executeAction',
      payload: {
        action: targetedOperation.action,
        input: { repository: 'happier-dev/happier' },
      },
      consumeSelectedActionInput: true,
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'execute-with-tampered-operation',
      method: 'executeAction',
      payload: {
        action: targetedOperation.action,
        input: { repository: 'happier-dev/happier' },
      },
      targetedOperation: {
        ...targetedOperation,
        action: { pluginId: 'com.acme.provider', localId: 'connection/test-v1' },
      },
      selectedActionInput,
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'select-2',
      method: 'selectActionInput',
      payload: { operation: targetedOperation },
      targetedOperation,
      selectedActionInput,
      consumeSelectedActionInput: true,
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'execute-with-false-consumption',
      method: 'executeAction',
      payload: {
        action: targetedOperation.action,
        input: { repository: 'happier-dev/happier' },
      },
      targetedOperation,
      selectedActionInput,
      consumeSelectedActionInput: false,
    }).success).toBe(false);
  });

  it('requires nonce-bound identity on negotiation, requests, results, subscriptions, and disconnects', () => {
    for (const envelope of [
      { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1' },
      { wireVersion: 1, kind: 'negotiated', identity, apiVersion: '1.0.0', methods: ['context'] },
      { wireVersion: 1, kind: 'request', identity, requestId: 'r1', method: 'context' },
      { wireVersion: 1, kind: 'cancel', identity, requestId: 'r1' },
      { wireVersion: 1, kind: 'result', identity, requestId: 'r1', method: 'context', result: null },
      { wireVersion: 1, kind: 'subscribe', identity, requestId: 'r2', subscriptionId: 's1', method: 'watchContext' },
      { wireVersion: 1, kind: 'subscription', identity, subscriptionId: 's1', event: null },
      { wireVersion: 1, kind: 'disposeHostResource', identity, requestId: 'r3', subscriptionId: 's1' },
      { wireVersion: 1, kind: 'disconnected', identity, reason: 'daemon_offline' },
    ]) {
      expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse(envelope).success).toBe(true);
      const withoutNonce = structuredClone(envelope) as { identity: Record<string, unknown> };
      delete withoutNonce.identity.mountNonce;
      expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse(withoutNonce).success).toBe(false);
    }
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'negotiated',
      identity,
      apiVersion: '1.0.0',
      methods: ['context'],
      surface: {},
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'negotiate',
      identity,
      apiRange: '^1',
      requiredMethods: ['context'],
    }).success).toBe(false);
  });

  it('uses one generic disposer frame instead of a subscription-specific wire alias', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'disposeHostResource',
      identity,
      requestId: 'dispose-1',
      subscriptionId: 'resource-or-composer-lease-1',
    }).success).toBe(true);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'unsubscribe',
      identity,
      requestId: 'dispose-1',
      subscriptionId: 'resource-or-composer-lease-1',
    }).success).toBe(false);
  });

  it('rejects unknown methods, executable values, and unknown fields', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'request',
      identity,
      requestId: 'r1',
      method: 'rawDaemonAccess',
      payload: null,
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'result',
      identity,
      requestId: 'r1',
      method: 'context',
      result: { callback: () => undefined },
    }).success).toBe(false);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'disconnected',
      identity,
      reason: 'daemon_offline',
      currentGenerationPointer: 'generation-2',
    }).success).toBe(false);
  });

  it('serializes canonical PluginError data instead of a UI-local error vocabulary', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'error',
      identity,
      requestId: 'r1',
      method: 'executeAction',
      error: { name: 'PluginError', code: 'policy_denied', retryable: false, details: { policy: 'external_links' } },
    }).success).toBe(true);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'error',
      identity,
      requestId: 'r1',
      method: 'executeAction',
      error: { kind: 'permission', code: 'policy_denied', message: 'denied', retryable: false },
    }).success).toBe(false);
  });

  it('strictly validates shared PluginError remediation and diagnostic shapes', () => {
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'error',
      identity,
      requestId: 'r1',
      method: 'executeAction',
      error: {
        name: 'PluginError',
        code: 'permission_denied',
        remediation: { kind: 'openSettings', path: 'plugins.permissions' },
        diagnostics: [{ code: 'permission_denied', severity: 'warning', message: 'Permission is required.' }],
      },
    }).success).toBe(true);
    expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse({
      wireVersion: 1,
      kind: 'error',
      identity,
      requestId: 'r1',
      method: 'executeAction',
      error: {
        name: 'PluginError',
        code: 'permission_denied',
        remediation: { kind: 'openSettings' },
        diagnostics: [{ code: 'permission_denied', severity: 'verbose' }],
      },
    }).success).toBe(false);
  });
});


it('round-trips the plain Machine target request and settlements over the host wire', () => {
  const payload = PluginUiSelectActionInputRequestV1Schema.parse({
    hostAction: { action: 'externalActionTarget', projection: 'machineTarget' },
  });
  const request = { wireVersion: 1, kind: 'request', identity, requestId: 'machine-selection', method: 'selectActionInput', payload };
  expect(PluginUiHostApiWireEnvelopeV1Schema.parse(JSON.parse(JSON.stringify(request)))).toEqual(request);
  for (const result of [{ kind: 'machineTarget', target: { serverId: 'home-a', machineId: 'machine-b' }, machineDisplayName: 'Build computer' }, { kind: 'cancelled' }]) {
    const response = { wireVersion: 1, kind: 'result', identity, requestId: request.requestId, method: request.method, result };
    const decoded = PluginUiHostApiWireEnvelopeV1Schema.parse(JSON.parse(JSON.stringify(response)));
    expect(decoded).toEqual(response);
    if (decoded.kind !== 'result') throw new Error('Expected result');
    expect(PluginUiSelectActionInputResultV1Schema.parse(decoded.result)).toEqual(result);
  }
});
