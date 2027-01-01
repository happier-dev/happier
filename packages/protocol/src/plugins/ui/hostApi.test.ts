import { describe, expect, it } from 'vitest';

import { PluginUiRendererV2Schema } from '../contributions/ui/v2.js';
import {
  PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1,
} from '../contributions/ui/surfaceRegistry.js';
import {
  PLUGIN_HOSTED_WEB_BRIDGE_LIFECYCLE_KINDS_V1,
  PLUGIN_HOSTED_WEB_BRIDGE_OPERATION_KINDS_V1,
  PluginHostedWebBridgeMessageKindV1Schema,
} from '../contributions/ui/hostedWeb.js';
import {
  PLUGIN_UI_HOST_API_DIAGNOSTIC_MAX_UTF8_BYTES_V1,
  PluginUiHostApiDiagnosticV1Schema,
  PluginUiSelectActionInputRequestV1Schema,
  PluginUiSelectActionInputResultV1Schema,
  PluginUiHostApiOpenExternalLinkRequestV1Schema,
  PluginUiHostApiRequestEnvelopeV1Schema,
  PluginUiHostApiWriteClipboardImageRequestV1Schema,
  PluginUiHostApiWriteClipboardRequestV1Schema,
} from './hostApiRequests.js';
import { PluginUiHostApiWireEnvelopeV1Schema } from './hostApiWire.js';
import {
  PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1,
  PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHOD_NEEDS_V1,
  resolvePluginUiCallerHostedHtmlMountMethodsV1,
  PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1,
  PLUGIN_UI_HOST_API_VERSION_V1,
  PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1,
  PLUGIN_UI_HOST_METHODS_V1,
  PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
  PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1,
  PluginUiCallerHostedHtmlHostMethodV1Schema,
  PluginUiHostMethodV1Schema,
  isPluginUiHostApiVersionCompatibleV1,
  isPluginUiHostApiVersionCompatibleWithVersionV1,
  resolvePluginUiHostApiVersionV1,
  isPluginUiHostMethodSupportedInVersionV1,
} from './hostApi.js';

const NOT_A_HOST_METHOD = '__not_a_host_method__';

const surface = {
  pluginId: 'acme.preview',
  contributionId: 'preview-web',
  surfaceId: 'sessionSurface:acme.preview:preview-pane',
  sessionId: 'session-1',
  placement: 'sessionPane',
  platform: 'web',
  channel: 'internal',
} as const;

const wireIdentity = {
  instanceId: 'mount-1',
  mountNonce: 'nonce-1',
} as const;

function parseRendererWithRequiredMethods(method: string): boolean {
  return PluginUiRendererV2Schema.safeParse({
    id: 'preview',
    kind: 'reactNative',
    artifact: 'preview-bundle',
    requiredHostMethods: [method],
  }).success;
}

function parseRequestEnvelopeMethod(method: string): boolean {
  return PluginUiHostApiRequestEnvelopeV1Schema.safeParse({
    version: 1,
    requestId: 'req-1',
    surface,
    method,
  }).success;
}

function parseWireRequestMethod(method: string): boolean {
  return PluginUiHostApiWireEnvelopeV1Schema.safeParse({
    wireVersion: 1,
    identity: wireIdentity,
    requestId: 'req-1',
    kind: 'request',
    method,
  }).success;
}

function parseWireResultMethod(method: string): boolean {
  return PluginUiHostApiWireEnvelopeV1Schema.safeParse({
    wireVersion: 1,
    identity: wireIdentity,
    requestId: 'req-1',
    kind: 'result',
    method,
  }).success;
}

function parseHostMethod(method: string): boolean {
  return PluginUiHostMethodV1Schema.safeParse(method).success;
}

/**
 * SDK-EU-28 direct-cut closure. The canonical tuple is the only place a
 * host-method name is written down. Its complete produced vocabulary is the
 * vocabulary derives from explicit introduction-version facts; supported
 * installed readers receive only the methods in their semantic generation.
 */
describe('plugin UI initial host-method vocabulary closure', () => {
  it('publishes Composer document operations and one generalized disposer', () => {
    const composerMethods = [
      'activeComposer',
      'readComposer',
      'watchComposer',
      'applyComposer',
      'focusComposer',
      'setComposerDecorations',
      'acquireComposerInputLock',
      'pickComposerMedia',
      'inspectComposerContent',
      'releaseComposerContent',
    ];

    for (const method of composerMethods) {
      expect(PLUGIN_UI_HOST_METHODS_V1).toContain(method);
      expect(parseRendererWithRequiredMethods(method)).toBe(true);
      expect(parseHostMethod(method)).toBe(true);
      expect(parseRequestEnvelopeMethod(method)).toBe(true);
      expect(parseWireRequestMethod(method)).toBe(true);
      expect(parseWireResultMethod(method)).toBe(true);
    }
    expect(PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1).toEqual(expect.arrayContaining([
      'watchComposer',
      'acquireComposerInputLock',
    ]));
    expect(PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1).toEqual(['disposeHostResource']);
  });

  it('publishes same-page location replacement as a declarable host method', () => {
    // A page's own location is not a destination selection. `openSurface`
    // pushes; this is the one declarable capability that does not, so a page
    // can keep its filters/selection shareable without burying the user's
    // previous screen. It must be declarable, requirable and wire-carried like
    // every other method, or a renderer could not negotiate it.
    expect(PLUGIN_UI_HOST_METHODS_V1).toContain('replacePageLocation');
    expect(parseRendererWithRequiredMethods('replacePageLocation')).toBe(true);
    expect(parseHostMethod('replacePageLocation')).toBe(true);
    expect(parseRequestEnvelopeMethod('replacePageLocation')).toBe(true);
    expect(parseWireRequestMethod('replacePageLocation')).toBe(true);
    expect(parseWireResultMethod('replacePageLocation')).toBe(true);
    // It answers one request; it is not a subscription and never pushes.
    expect(PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1).not.toContain('replacePageLocation');
  });

  it('makes selectActionInput part of the sole initial 1.0 declaration contract', () => {
    expect(PLUGIN_UI_HOST_METHODS_V1).toContain('selectActionInput');
    expect(PluginUiHostMethodV1Schema.options).toEqual([...PLUGIN_UI_HOST_METHODS_V1]);

    // This would pass if selection remained transport-only or a 1.2-only
    // capability. It must instead be declarable by the one final initial API.
    expect(parseRendererWithRequiredMethods('selectActionInput')).toBe(true);
    expect(parseHostMethod('selectActionInput')).toBe(true);
    expect(parseRequestEnvelopeMethod('selectActionInput')).toBe(true);
    expect(parseWireRequestMethod('selectActionInput')).toBe(true);
    expect(parseWireResultMethod('selectActionInput')).toBe(true);
  });

  it('owns the one compatible Host API range rather than comparing a draft literal', () => {
    expect(PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1).toBe(`^${PLUGIN_UI_HOST_API_VERSION_V1}`);
    for (const range of ['^1', '^1.0.0', '>=1.0.0 <2.0.0']) {
      expect(isPluginUiHostApiVersionCompatibleV1(range)).toBe(true);
    }
    for (const range of ['^2.0.0', '<1.0.0', 'not-a-semver-range']) {
      expect(isPluginUiHostApiVersionCompatibleV1(range)).toBe(false);
    }
  });

  it('uses ordinary semver prerelease exclusion for an explicitly supplied host version', () => {
    expect(isPluginUiHostApiVersionCompatibleWithVersionV1('1.1.0-beta.1', '>=1.0.0 <2.0.0')).toBe(false);
    expect(isPluginUiHostApiVersionCompatibleWithVersionV1('1.1.0-beta.1', '>=1.1.0-beta.0 <2.0.0')).toBe(true);
  });

  it('selects the oldest admitted semantic generation and projects its supported methods', () => {
    for (const range of ['^1', '^1.0.0', '>=1.0.0 <2.0.0']) {
      expect(resolvePluginUiHostApiVersionV1(range)).toBe('1.0.0');
    }
    expect(resolvePluginUiHostApiVersionV1('^1.1.0')).toBe('1.1.0');
    expect(resolvePluginUiHostApiVersionV1('^1.2.0')).toBe('1.2.0');
    expect(resolvePluginUiHostApiVersionV1('not-a-range')).toBeNull();
    expect(isPluginUiHostMethodSupportedInVersionV1('actionControl', '1.0.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1('openManagedMachineConfiguration', '1.0.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1('selectActionInput', '1.0.0')).toBe(true);
    expect(isPluginUiHostMethodSupportedInVersionV1('actionControl', '1.1.0')).toBe(true);
    expect(isPluginUiHostMethodSupportedInVersionV1('openResource', '1.0.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1('openResource', '1.1.0')).toBe(true);
    expect(isPluginUiHostMethodSupportedInVersionV1('context', 'unknown')).toBe(false);
  });

  it('negotiates the checkout file picker only with Host API clients that know it', () => {
    expect(resolvePluginUiHostApiVersionV1('^1.3.0')).toBe('1.3.0');
    expect(parseRendererWithRequiredMethods('pickWorkspaceFile')).toBe(true);
    expect(parseWireRequestMethod('pickWorkspaceFile')).toBe(true);
    expect(parseWireResultMethod('pickWorkspaceFile')).toBe(true);
    const picker = PluginUiHostMethodV1Schema.parse('pickWorkspaceFile');
    expect(isPluginUiHostMethodSupportedInVersionV1(picker, '1.2.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1(picker, '1.3.0')).toBe(true);
  });

  it('keeps file head methods on the opted-in generation and leaves the prior generation readable', () => {
    expect(resolvePluginUiHostApiVersionV1('^1.13.0')).toBe('1.13.0');
    expect(resolvePluginUiHostApiVersionV1('1.14.0 || 1.13.0')).toBe('1.14.0');
    for (const name of ['setHead', 'onHeadPress']) {
      const method = PluginUiHostMethodV1Schema.parse(name);
      expect(isPluginUiHostMethodSupportedInVersionV1(method, '1.13.0')).toBe(false);
      expect(isPluginUiHostMethodSupportedInVersionV1(method, '1.14.0')).toBe(true);
    }
  });

  it('gives a file page the picture clipboard on its own generation, with the file head', () => {
    expect(resolvePluginUiHostApiVersionV1(PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1)).toBe('1.18.0');
    expect(resolvePluginUiHostApiVersionV1('^1.14.0')).toBe('1.14.0');
    const method = PluginUiHostMethodV1Schema.parse('writeClipboardImage');
    expect(isPluginUiHostMethodSupportedInVersionV1(method, '1.15.0')).toBe(false);
    expect(isPluginUiHostMethodSupportedInVersionV1(method, '1.18.0')).toBe(true);
    expect(isPluginUiHostMethodSupportedInVersionV1('setHead', '1.18.0')).toBe(true);
  });

  it('owns strict diagnostic and utility-effect request grammars at the Host API boundary', () => {
    expect(PluginUiHostApiDiagnosticV1Schema.safeParse({
      code: 'plugin.ui.ready',
      severity: 'info',
      remediation: { kind: 'openUrl', url: 'https://example.test/help' },
    }).success).toBe(true);
    expect(PluginUiHostApiDiagnosticV1Schema.safeParse({
      code: 'plugin.ui.ready', severity: 'info', unexpected: true,
    }).success).toBe(false);
    expect(PluginUiHostApiDiagnosticV1Schema.safeParse({
      code: 'plugin.ui.ready',
      severity: 'info',
      message: 'x'.repeat(PLUGIN_UI_HOST_API_DIAGNOSTIC_MAX_UTF8_BYTES_V1),
    }).success).toBe(false);
    expect(PluginUiHostApiWriteClipboardRequestV1Schema.safeParse({ value: 'review link' }).success).toBe(true);
    expect(PluginUiHostApiWriteClipboardRequestV1Schema.safeParse({ value: 'review link', extra: true }).success).toBe(false);
    expect(PluginUiHostApiWriteClipboardImageRequestV1Schema.safeParse({ pngBase64: 'iVBORw0KGgo=' }).success).toBe(true);
    for (const pngBase64 of ['/9j/4AAQ', 'data:image/png;base64,iVBORw0KGgo=', '']) {
      expect(PluginUiHostApiWriteClipboardImageRequestV1Schema.safeParse({ pngBase64 }).success).toBe(false);
    }
    expect(PluginUiHostApiOpenExternalLinkRequestV1Schema.safeParse({ url: 'https://example.test/review' }).success).toBe(true);
    expect(PluginUiHostApiOpenExternalLinkRequestV1Schema.safeParse({ url: 3 }).success).toBe(false);
  });

  it.each([...PLUGIN_UI_HOST_METHODS_V1])(
    'accepts %s through every derived declaration and transport boundary',
    (method) => {
      expect(parseRendererWithRequiredMethods(method)).toBe(true);
      expect(parseHostMethod(method)).toBe(true);
      expect(parseRequestEnvelopeMethod(method)).toBe(true);
      expect(parseWireRequestMethod(method)).toBe(true);
      expect(parseWireResultMethod(method)).toBe(true);
    },
  );

  it('keeps every destination slot and subscription subset within their canonical owners', () => {
    expect(PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1.length).toBeGreaterThan(0);
    for (const method of PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1) {
      expect(PLUGIN_UI_HOST_METHODS_V1).toContain(method);
    }
  });

  it('admits host API calls only through the hostApi outer wrapper', () => {
    expect([...PluginHostedWebBridgeMessageKindV1Schema.options].sort()).toEqual([
      ...PLUGIN_HOSTED_WEB_BRIDGE_LIFECYCLE_KINDS_V1,
      ...PLUGIN_HOSTED_WEB_BRIDGE_OPERATION_KINDS_V1,
    ].sort());
    expect(PluginHostedWebBridgeMessageKindV1Schema.safeParse('hostApi').success).toBe(true);
    for (const method of PLUGIN_UI_HOST_METHODS_V1) {
      expect(PluginHostedWebBridgeMessageKindV1Schema.safeParse(method).success).toBe(false);
    }
    expect(PluginHostedWebBridgeMessageKindV1Schema.safeParse('requestHostAction').success).toBe(false);
    expect(PluginHostedWebBridgeMessageKindV1Schema.safeParse('requestSessionResource').success).toBe(false);
    expect(PluginHostedWebBridgeMessageKindV1Schema.safeParse('copy').success).toBe(false);
    expect(PluginHostedWebBridgeMessageKindV1Schema.safeParse('openExternal').success).toBe(true);
  });

  it('rejects a method the canonical producer does not declare everywhere', () => {
    expect(PluginUiHostMethodV1Schema.safeParse(NOT_A_HOST_METHOD).success).toBe(false);
    expect(parseRendererWithRequiredMethods(NOT_A_HOST_METHOD)).toBe(false);
    expect(parseHostMethod(NOT_A_HOST_METHOD)).toBe(false);
    expect(parseRequestEnvelopeMethod(NOT_A_HOST_METHOD)).toBe(false);
    expect(parseWireRequestMethod(NOT_A_HOST_METHOD)).toBe(false);
    expect(parseWireResultMethod(NOT_A_HOST_METHOD)).toBe(false);
  });
});

/**
 * Caller-authored hosted HTML is not installed code. It has no manifest,
 * generation, or grant, so its declarable authority is a closed ceiling owned
 * here beside the one method vocabulary rather than by any renderer, Session,
 * or Board consumer (Lane 08.01 §5.1).
 */
describe('caller-authored hosted HTML host-method ceiling', () => {
  it('publishes exactly the approved read/act/notify ceiling', () => {
    expect([...PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1]).toEqual([
      'context',
      'watchContext',
      'readResource',
      'watchResource',
      'executeAction',
      'notify',
    ]);
    expect(PluginUiCallerHostedHtmlHostMethodV1Schema.options)
      .toEqual([...PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1]);
  });

  it('classifies every ceiling method once, and mounts exactly the methods its host can serve', () => {
    // A method added to the ceiling without a classification (or a stale extra one) fails here and at compile time.
    expect(Object.keys(PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHOD_NEEDS_V1).sort())
      .toEqual([...PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1].sort());
    // Resources need a current plugin target; everything else is always served. Ceiling order is kept.
    expect(resolvePluginUiCallerHostedHtmlMountMethodsV1({ pluginTargetAvailable: false }))
      .toEqual(['context', 'watchContext', 'executeAction', 'notify']);
    expect(resolvePluginUiCallerHostedHtmlMountMethodsV1({ pluginTargetAvailable: true }))
      .toEqual([...PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1]);
  });

  it('is a strict subset of the sole produced vocabulary, so it renames nothing', () => {
    for (const method of PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1) {
      expect(PLUGIN_UI_HOST_METHODS_V1).toContain(method);
    }
    expect(PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1.length)
      .toBeLessThan(PLUGIN_UI_HOST_METHODS_V1.length);
  });

  it('withholds clipboard, Composer, navigation, current-UI publication, and open-content authority', () => {
    for (const method of [
      'readClipboard',
      'writeClipboard',
      'openSurface',
      'openExternalLink',
      'openNewSession',
      'replacePageLocation',
      'publishCurrentUiContext',
      'statOpenableContent',
      'readOpenableContent',
      'applyComposer',
      'focusComposer',
      'acquireComposerInputLock',
      'confirm',
    ] as const) {
      expect(PLUGIN_UI_HOST_METHODS_V1).toContain(method);
      expect(PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1).not.toContain(method);
    }
  });

  it('does not invent a transport operation as a caller capability', () => {
    for (const operation of PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1) {
      expect(PLUGIN_UI_CALLER_HOSTED_HTML_HOST_METHODS_V1).not.toContain(operation);
    }
  });
});


describe('plain Machine target selection', () => {
  const request = { hostAction: { action: 'externalActionTarget', projection: 'machineTarget' } };
  it('accepts a no-invoke Machine choice without a workflow or checkout', () => {
    expect(PluginUiSelectActionInputRequestV1Schema.parse(request)).toEqual(request);
    for (const machineDisplayName of ['Build computer', null]) {
      const result = { kind: 'machineTarget', target: { serverId: 'home-a', machineId: 'machine-b' }, machineDisplayName };
      expect(PluginUiSelectActionInputResultV1Schema.parse(result)).toEqual(result);
    }
    expect(PluginUiSelectActionInputResultV1Schema.parse({ kind: 'cancelled' })).toEqual({ kind: 'cancelled' });
  });
  it('keeps target requests and routing results closed', () => {
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({ ...request, projectQuery: { kind: 'saved' } }).success).toBe(false);
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({ hostAction: { ...request.hostAction, action: 'workflow.run.start' } }).success).toBe(false);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({ kind: 'machineTarget',
      target: { serverId: 'home-a', machineId: 'machine-b', directory: '/checkout' }, machineDisplayName: null }).success).toBe(false);
  });
});

describe('saved Project checkout selection', () => {
  const request = { hostAction: { action: 'externalActionTarget', projection: 'projectCheckout' }, projectQuery: { kind: 'saved' } };
  const checkout = { serverId: 'home-a', workspaceId: 'accepted-checkout-b', machineId: 'machine-b', rootPath: '/repo' };
  it('carries the canonical qualified checkout address without invoking an Action', () => {
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse(request)).toEqual({ success: true, data: request });
    const result = { kind: 'projectCheckout', checkout };
    expect(PluginUiSelectActionInputResultV1Schema.safeParse(result)).toEqual({ success: true, data: result });
    expect(PluginUiSelectActionInputResultV1Schema.parse({ kind: 'cancelled' })).toEqual({ kind: 'cancelled' });
  });
  it('keeps the selection request and checkout identity closed', () => {
    expect(PluginUiSelectActionInputRequestV1Schema.safeParse({ ...request, machineId: 'substitute' }).success).toBe(false);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({ kind: 'projectCheckout', checkout: { ...checkout, accountId: 'foreign' } }).success).toBe(false);
    expect(PluginUiSelectActionInputResultV1Schema.safeParse({ kind: 'projectCheckout', checkout: { ...checkout, workspaceId: undefined } }).success).toBe(false);
  });
});

it('negotiates openable file observation starting with host API 1.12', () => {
  expect(parseRequestEnvelopeMethod('watchOpenableContent')).toBe(true);
  expect(isPluginUiHostMethodSupportedInVersionV1('watchOpenableContent', '1.11.0')).toBe(false);
  expect(isPluginUiHostMethodSupportedInVersionV1('watchOpenableContent', '1.12.0')).toBe(true);
});

it('negotiates the openable save method only on host generation 1.12', () => {
  expect(parseRequestEnvelopeMethod('saveOpenableContent')).toBe(true);
  expect(parseWireRequestMethod('saveOpenableContent')).toBe(true);
  expect(isPluginUiHostMethodSupportedInVersionV1('saveOpenableContent', '1.11.0')).toBe(false);
  expect(isPluginUiHostMethodSupportedInVersionV1('saveOpenableContent', '1.12.0')).toBe(true);
});
