import { describe, expect, it } from 'vitest';

import {
  ACTION_ID_FAMILIES_V1,
  ActionIdSchema,
  BROWSER_BRIDGE_ACTION_IDS,
  isBrowserBridgeActionIdV1,
} from './actionIds.js';
import { ActionSpecSchema, getActionSpec } from './actionSpecs.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { ApprovalProfileV1Schema } from './approvalProfiles.js';
import { BrowserBridgeStatusInputV1Schema, evaluateBrowserBridgeAttachTabCustody } from './browserBridgeActions.js';
import { projectExternalActionBrowserSessionIdV1 } from './executor/browser.js';
import { getActionRequiredServerFeatureId } from './actionRequiredServerFeature.js';
import { BrowserSemanticAdapterKindV1Schema } from '../browser/adapters/kinds.js';
import { BrowserDaemonViewV1Schema, BrowserOpenViewCommandV1Schema } from '../browser/control/v1.js';
import {
  BrowserTargetPermissionPolicyV1Schema,
  DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1,
  evaluateUserBrowserExtensionPolicyV1,
} from '../browser/policy/v1.js';

describe('browser.bridge.* Action specs and 6-surface parity', () => {
  it('projects Session status through the existing Browser routing operand and preserves Machine-only status', () => {
    const scoped = BrowserBridgeStatusInputV1Schema.parse({ machineId: 'machine-1', browserSessionId: 'session-1' });
    expect(projectExternalActionBrowserSessionIdV1('browser.bridge.status', scoped)).toBe('session-1');
    const machine = BrowserBridgeStatusInputV1Schema.parse({ machineId: 'machine-1' });
    expect(projectExternalActionBrowserSessionIdV1('browser.bridge.status', machine)).toBeUndefined();
  });

  it('registers userBrowserExtension adapter kind and userBrowser engineOverride additively', () => {
    expect(BrowserSemanticAdapterKindV1Schema.safeParse('userBrowserExtension').success).toBe(true);
    expect(BrowserSemanticAdapterKindV1Schema.safeParse('chromiumSidecar').success).toBe(true);
    expect(BrowserOpenViewCommandV1Schema.shape.engineOverride.safeParse('userBrowser').success).toBe(true);
    expect(BrowserOpenViewCommandV1Schema.shape.engineOverride.safeParse('managed').success).toBe(true);
    expect(BrowserDaemonViewV1Schema.shape.adapterKind.safeParse('userBrowserExtension').success).toBe(true);
  });

  it('exposes every browser.bridge.* actions across Spec, SDK, CLI, Internal MCP, External MCP, and HTTP', () => {
    expect(BROWSER_BRIDGE_ACTION_IDS).toEqual([
      'browser.bridge.status',
      'browser.bridge.installHost',
      'browser.bridge.removeHost',
      'browser.bridge.attachTab',
      'browser.bridge.detachAll',
      'browser.bridge.captureToTarget',
    ]);

    for (const id of BROWSER_BRIDGE_ACTION_IDS) {
      expect(isBrowserBridgeActionIdV1(id)).toBe(true);
      const parsedId = ActionIdSchema.safeParse(id);
      expect(parsedId.success).toBe(true);
      const spec = getActionSpec(id);
      expect(ActionSpecSchema.safeParse(spec).success).toBe(true);
      expect(spec.surfaces).toMatchObject({
        ui: true,
        agent: true,
        cli: true,
        mcp: true,
        api: true,
        rpc: false,
      });
      expect(spec.bindings?.mcpToolName).toBe(id.replaceAll('.', '_'));
    }

    expect(ACTION_ID_FAMILIES_V1.browser_control).toContain('browser.bridge.status');
    expect(ACTION_ID_FAMILIES_V1.browser_control).toContain('browser.bridge.installHost');
    expect(ACTION_ID_FAMILIES_V1.browser_control).toContain('browser.bridge.removeHost');
    expect(ACTION_ID_FAMILIES_V1.browser_control).toContain('browser.bridge.attachTab');
    expect(ACTION_ID_FAMILIES_V1.browser_control).toContain('browser.bridge.detachAll');
    expect(ACTION_ID_FAMILIES_V1.browser_context).toContain('browser.bridge.captureToTarget');
  });

  it('defaults browser.bridge.attachTab to Ask on agent/mcp and respects Allow profile override', () => {
    const spec = getActionSpec('browser.bridge.attachTab');
    expect(spec.safety).toBe('danger');
    expect(spec.approvalPolicy?.agentDefault).toBe('authority');

    const defaultAgentDecision = resolveActionApprovalRouting({
      actionId: 'browser.bridge.attachTab',
      spec,
      context: { surface: 'agent' },
    });
    expect(defaultAgentDecision.required).toBe(true);

    const defaultMcpDecision = resolveActionApprovalRouting({
      actionId: 'browser.bridge.attachTab',
      spec,
      context: { surface: 'mcp' },
    });
    expect(defaultMcpDecision.required).toBe(true);

    const allowProfile = ApprovalProfileV1Schema.parse({
      id: 'hands-free-chrome-attach',
      name: 'Hands-free Chrome Attach',
      approvalWaivedSurfaces: {
        'browser.bridge.attachTab': ['agent', 'mcp'],
      },
    });
    const overriddenAgentDecision = resolveActionApprovalRouting({
      actionId: 'browser.bridge.attachTab',
      spec,
      context: {
        surface: 'agent',
        approvalProfile: { id: allowProfile.id, profile: allowProfile, access: 'owner' },
      },
    });
    expect(overriddenAgentDecision.required).toBe(false);
  });

  it('asks before removing the native host exactly where it asks before installing it', () => {
    const install = getActionSpec('browser.bridge.installHost');
    const remove = getActionSpec('browser.bridge.removeHost');
    expect({ safety: remove.safety, sideEffectClass: remove.sideEffectClass, approvalPolicy: remove.approvalPolicy })
      .toEqual({ safety: install.safety, sideEffectClass: install.sideEffectClass, approvalPolicy: install.approvalPolicy });
    expect(remove.cli?.commands?.map(command => command.path)).toEqual([['browser', 'bridge', 'remove']]);
    for (const surface of ['agent', 'mcp', 'cli', 'api', 'ui'] as const) {
      expect(resolveActionApprovalRouting({ actionId: 'browser.bridge.removeHost', spec: remove, context: { surface } }).required, surface)
        .toBe(resolveActionApprovalRouting({ actionId: 'browser.bridge.installHost', spec: install, context: { surface } }).required);
    }
  });

  it('keeps browser.bridge.status and browser.bridge.detachAll allowed by default without prompting', () => {
    for (const id of ['browser.bridge.status', 'browser.bridge.detachAll'] as const) {
      const spec = getActionSpec(id);
      const decision = resolveActionApprovalRouting({
        actionId: id,
        spec,
        context: { surface: 'agent' },
      });
      expect(decision.required).toBe(false);
    }
  });

  it('enforces strict actorAccountId === custodianAccountId floor for browser.bridge.attachTab', () => {
    expect(
      evaluateBrowserBridgeAttachTabCustody({
        actorAccountId: 'acct-alice',
        custodianAccountId: 'acct-alice',
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateBrowserBridgeAttachTabCustody({
        actorAccountId: 'acct-bob-guest',
        custodianAccountId: 'acct-alice',
      }),
    ).toMatchObject({
      allowed: false,
      errorCode: 'permission_denied',
    });

    expect(
      evaluateBrowserBridgeAttachTabCustody({
        actorAccountId: undefined,
        custodianAccountId: 'acct-alice',
      }),
    ).toMatchObject({
      allowed: false,
      errorCode: 'permission_denied',
    });

    // Missing, null, empty, or whitespace custodianAccountId must fail closed (never allow-all)
    for (const badCustodian of [undefined, null, '', '   ']) {
      expect(
        evaluateBrowserBridgeAttachTabCustody({
          actorAccountId: 'acct-alice',
          custodianAccountId: badCustodian,
        }),
      ).toMatchObject({
        allowed: false,
        errorCode: 'permission_denied',
      });
    }
  });

  it('validates browser.bridge.captureToTarget inputs for active_session and side_chat destinations', () => {
    const spec = getActionSpec('browser.bridge.captureToTarget');
    expect(
      spec.inputSchema.safeParse({
        mode: 'element',
        destination: 'side_chat',
        url: 'https://example.com/dashboard',
        title: 'Dashboard',
        payload: { tagName: 'BUTTON', text: 'Deploy' },
      }).success,
    ).toBe(true);
    expect(
      spec.inputSchema.safeParse({
        mode: 'tab',
        destination: 'active_session',
        sessionId: 'sess-1',
        payload: { text: 'Hello' },
      }).success,
    ).toBe(true);
    expect(
      spec.inputSchema.safeParse({
        mode: 'tab',
        destination: 'invalid_destination',
        payload: {},
      }).success,
    ).toBe(false);
  });

  it('defines userBrowserExtension policy (allow | capture_only | deny) on BrowserTargetPermissionPolicyV1 and gates browser.bridge.attachTab on browser.automation', () => {
    expect(DEFAULT_BROWSER_TARGET_PERMISSION_POLICY_V1.userBrowserExtension).toBe('allow');
    expect(BrowserTargetPermissionPolicyV1Schema.parse({}).userBrowserExtension).toBe('allow');
    expect(BrowserTargetPermissionPolicyV1Schema.parse({ userBrowserExtension: 'capture_only' }).userBrowserExtension).toBe('capture_only');
    expect(BrowserTargetPermissionPolicyV1Schema.parse({ userBrowserExtension: 'deny' }).userBrowserExtension).toBe('deny');
    expect(BrowserTargetPermissionPolicyV1Schema.safeParse({ userBrowserExtension: 'invalid' }).success).toBe(false);

    expect(evaluateUserBrowserExtensionPolicyV1('allow', 'attach')).toEqual({ allowed: true });
    expect(evaluateUserBrowserExtensionPolicyV1('allow', 'capture')).toEqual({ allowed: true });
    expect(evaluateUserBrowserExtensionPolicyV1('capture_only', 'attach')).toMatchObject({ allowed: false, errorCode: 'policy_denied' });
    expect(evaluateUserBrowserExtensionPolicyV1('capture_only', 'capture')).toEqual({ allowed: true });
    expect(evaluateUserBrowserExtensionPolicyV1('capture_only', 'status')).toEqual({ allowed: true });
    expect(evaluateUserBrowserExtensionPolicyV1('capture_only', 'detach')).toEqual({ allowed: true });
    expect(evaluateUserBrowserExtensionPolicyV1('deny', 'attach')).toMatchObject({ allowed: false, errorCode: 'policy_denied' });
    expect(evaluateUserBrowserExtensionPolicyV1('deny', 'capture')).toMatchObject({ allowed: false, errorCode: 'policy_denied' });
    expect(evaluateUserBrowserExtensionPolicyV1('deny', 'status')).toEqual({ allowed: true });
    expect(evaluateUserBrowserExtensionPolicyV1('deny', 'detach')).toEqual({ allowed: true });

    expect(getActionRequiredServerFeatureId('browser.bridge.attachTab')).toBe('browser.automation');
    expect(getActionRequiredServerFeatureId('browser.bridge.status')).toBeNull();
    expect(getActionRequiredServerFeatureId('browser.bridge.detachAll')).toBeNull();
    expect(getActionRequiredServerFeatureId('browser.bridge.installHost')).toBeNull();
    expect(getActionRequiredServerFeatureId('browser.bridge.captureToTarget')).toBeNull();
  });
});
