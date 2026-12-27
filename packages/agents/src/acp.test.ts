import { describe, expect, it } from 'vitest';

import { AGENT_PROVIDER_IDS_V1 } from '@happier-dev/protocol';

import {
  BUILT_IN_ACP_CONFIG,
  getBuiltInAcpConfig,
  hasBuiltInAcpConfig,
  isAcpSessionListingDeclared,
  resolveAcpAgentModeId,
  resolveAcpSessionMode,
} from './acp.js';
import { getProviderCliRuntimeSpec } from './providers/providerCliRuntime.js';
import { getAgentSessionCapability } from './sessionControls/sessionCapabilities.js';
import { getAgentToolsCapability } from './tools.js';
import { AGENT_IDS, type AgentId } from './types.js';

const devinAgentId = 'devin' as AgentId;

describe('built-in ACP config', () => {
  it('keeps the built-in ACP allowlist explicit and drift-free', () => {
    expect(Object.keys(BUILT_IN_ACP_CONFIG).sort()).toEqual(['agy', 'codebuddy', 'customAcp', 'devin', 'droid', 'fx', 'goose', 'kimi', 'kiro']);
  });

  it('declares goose through its probed `goose acp` contract, approval modes and ACP session listing', () => {
    expect(getBuiltInAcpConfig('goose')).toEqual({
      agentId: 'goose',
      launcher: { command: 'goose', args: ['acp'] },
      transportProfile: 'generic',
      supportsLoadSession: true,
      supportsModes: 'yes',
      supportsModels: 'yes',
      promptImageSupport: 'yes',
      mcpServers: 'pass',
      approvalPresetPresentation: { 'read-only': 'manualApproval', 'safe-yolo': 'smartApproval' },
      permissionModeMapping: {
        default: null,
        'read-only': 'approve',
        'safe-yolo': 'smart_approve',
        yolo: 'auto',
        plan: null,
      },
      agentModeIds: [],
    });
    expect(isAcpSessionListingDeclared('goose')).toBe(true);
  });

  it('treats every goose mode as an approval level reached through the permission selector', () => {
    const gooseModes = ['auto', 'approve', 'smart_approve'].map((id) => ({ id }));
    for (const mode of gooseModes) expect(resolveAcpAgentModeId('goose', mode.id)).toBeNull();
    expect(resolveAcpSessionMode({ agentId: 'goose', agentModeId: 'auto', permissionMode: 'read-only', availableModes: gooseModes }))
      .toEqual({ kind: 'mode', modeId: 'approve' });
    expect(resolveAcpSessionMode({ agentId: 'goose', agentModeId: null, permissionMode: 'default', availableModes: gooseModes }))
      .toEqual({ kind: 'provider-policy' });
  });

  it('declares CodeBuddy Code through its probed `--acp` contract and native permission modes', () => {
    expect(getBuiltInAcpConfig('codebuddy')).toEqual({
      agentId: 'codebuddy',
      launcher: { command: 'codebuddy', args: ['--acp'] },
      transportProfile: 'generic',
      supportsLoadSession: true,
      supportsModes: 'yes',
      supportsModels: 'yes',
      promptImageSupport: 'yes',
      mcpServers: 'pass',
      permissionModeMapping: {
        default: null,
        'read-only': 'dontAsk',
        'safe-yolo': 'auto',
        yolo: 'bypassPermissions',
        plan: 'plan',
      },
      agentModeIds: ['plan'],
    });
    expect(isAcpSessionListingDeclared('codebuddy')).toBe(false);
  });

  it('declares FX and Factory Droid through provider-advertised generic ACP controls', () => {
    expect(getBuiltInAcpConfig('fx')).toMatchObject({
      launcher: { command: 'fx', args: ['acp'] },
      supportsLoadSession: true,
      supportsModes: 'yes',
      supportsModels: 'yes',
      mcpServers: 'pass',
    });
    expect(getBuiltInAcpConfig('droid')).toMatchObject({
      launcher: { command: 'droid', args: ['exec', '--output-format', 'acp'] },
      supportsLoadSession: true,
      supportsModes: 'yes',
      supportsModels: 'yes',
      mcpServers: 'pass',
    });
  });

  it('declares Agy through the CLI ACP server with its advertised permission modes', () => {
    expect(getBuiltInAcpConfig('agy')).toEqual({
      agentId: 'agy',
      launcher: { command: 'agy', args: ['acp'] },
      transportProfile: 'generic',
      supportsLoadSession: true,
      supportsModes: 'auto',
      supportsModels: 'auto',
      promptImageSupport: 'auto',
      mcpServers: 'pass',
      formElicitation: true,
      approvalPresetPresentation: { 'read-only': 'manualApproval' },
      permissionModeMapping: {
        default: null,
        'read-only': 'default',
        'safe-yolo': ['auto', 'accept-edits'],
        yolo: ['auto', 'accept-edits'],
        plan: 'plan',
      },
      agentModeIds: ['plan'],
    });
  });

  it('declares current Kimi Code through standard negotiated ACP controls', () => {
    expect(getBuiltInAcpConfig('kimi')).toMatchObject({
      launcher: { command: 'kimi', args: ['acp'] },
      supportsLoadSession: true,
      supportsModes: 'yes',
      agentModeIds: ['plan'],
      supportsModels: 'yes',
      mcpServers: 'pass',
    });
  });

  it('keeps first-class Grok provider wiring out of the generic ACP catalog', () => {
    expect(hasBuiltInAcpConfig('grok')).toBe(false);
    expect(getBuiltInAcpConfig('grok')).toBeNull();
  });

  it('exposes Custom ACP as a built-in generic ACP agent family', () => {
    expect(hasBuiltInAcpConfig('customAcp')).toBe(true);
    expect(getBuiltInAcpConfig('customAcp')).toMatchObject({
      agentId: 'customAcp',
      launcher: {
        command: getProviderCliRuntimeSpec('customAcp').binaryName,
        args: [],
      },
      transportProfile: 'generic',
      supportsLoadSession: true,
      supportsModes: 'auto',
      supportsModels: 'auto',
      promptImageSupport: 'auto',
    });
  });

  it('exposes Kiro as a built-in generic ACP agent', () => {
    expect(hasBuiltInAcpConfig('kiro')).toBe(true);
    expect(getBuiltInAcpConfig('kiro')).toMatchObject({
      agentId: 'kiro',
      launcher: {
        command: getProviderCliRuntimeSpec('kiro').binaryName,
        args: ['acp'],
      },
      transportProfile: 'kiro',
      supportsLoadSession: true,
      supportsModes: 'yes',
      supportsModels: 'yes',
      promptImageSupport: 'yes',
    });
  });

  it('exposes Devin with its probed ACP contract and provider-default permission behavior', () => {
    expect(hasBuiltInAcpConfig(devinAgentId)).toBe(true);
    expect(getBuiltInAcpConfig(devinAgentId)).toMatchObject({
      agentId: 'devin',
      launcher: {
        command: getProviderCliRuntimeSpec(devinAgentId).binaryName,
        args: ['acp'],
      },
      transportProfile: 'generic',
      supportsLoadSession: true,
      supportsModes: 'yes',
      supportsModels: 'yes',
      promptImageSupport: 'yes',
      mcpServers: 'drop',
      permissionModeMapping: {
        default: null,
        'read-only': 'normal',
        'safe-yolo': 'accept-edits',
        yolo: ['bypass', 'dangerous'],
        plan: null,
      },
      agentModeIds: [],
    });
  });

  it('does not mark non-ACP shell-bridge providers as built-in ACP', () => {
    expect(hasBuiltInAcpConfig('gemini')).toBe(false);
    expect(hasBuiltInAcpConfig('pi')).toBe(false);
  });

  /**
   * The runner resolves Happier/custom MCP servers only for `native_mcp` delivery, then the
   * ACP backend decides whether those descriptors ride `session/new`/`session/load`. An agent
   * that declares ACP pass-through while declaring shell-bridge delivery therefore reaches the
   * provider with an empty MCP map — the declaration promises tools the runner never resolves.
   */
  it('never declares ACP MCP pass-through for an agent whose tools delivery is not native MCP', () => {
    const inconsistent = Object.values(BUILT_IN_ACP_CONFIG)
      .filter((config) => config !== undefined && config.mcpServers !== 'drop')
      .filter((config) => getAgentToolsCapability(config.agentId).delivery !== 'native_mcp')
      .map((config) => config.agentId);
    expect(inconsistent).toEqual([]);
  });

  it('keeps Kimi Code on native MCP delivery so its ACP pass-through carries real servers', () => {
    expect(getBuiltInAcpConfig('kimi')?.mcpServers).toBe('pass');
    expect(getAgentToolsCapability('kimi').delivery).toBe('native_mcp');
  });
});

describe('ACP session-listing declaration', () => {
  it('derives the listing declaration from the manifest capability, not a second ACP-local flag', () => {
    const declared = AGENT_IDS.filter((agentId) => isAcpSessionListingDeclared(agentId));
    expect(declared.sort()).toEqual(['agy', 'auggie', 'copilot', 'devin', 'fx', 'goose', 'kilo', 'kimi', 'qwen']);
    // Claude lists through its provider-native direct-session owner, not the generic ACP source.
    expect(getAgentSessionCapability('claude', 'sessionListing')).toBe('supported');
    expect(isAcpSessionListingDeclared('claude')).toBe(false);
    // Built-in ACP agent that does not declare listing.
    expect(isAcpSessionListingDeclared('droid')).toBe(false);
  });

  /**
   * The wire enum is transport admission for the direct-sessions RPC family. An agent that declares
   * ACP listing but is missing from it can never reach the daemon, so the surface would be dead.
   */
  it('keeps every ACP-listing agent admitted by the direct-sessions provider id contract', () => {
    const missing = AGENT_IDS
      .filter((agentId) => isAcpSessionListingDeclared(agentId))
      .filter((agentId) => !(AGENT_PROVIDER_IDS_V1 as readonly string[]).includes(agentId));
    expect(missing).toEqual([]);
  });
});

describe('ACP session mode resolution', () => {
  const agyModes = (withAuto: boolean) => [
    { id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }, ...(withAuto ? [{ id: 'auto' }] : []),
  ];

  it('keeps agy approval levels out of the agent mode: only Plan is an agent mode, the rest is Build', () => {
    expect(resolveAcpAgentModeId('agy', 'plan')).toBe('plan');
    for (const legacyApprovalOverride of ['default', 'accept-edits', 'auto', '', null]) {
      expect(resolveAcpAgentModeId('agy', legacyApprovalOverride)).toBeNull();
    }
  });

  it('derives the agy native mode from Plan, else from the permission selector', () => {
    expect(resolveAcpSessionMode({ agentId: 'agy', agentModeId: 'plan', permissionMode: 'yolo', availableModes: agyModes(true) }))
      .toEqual({ kind: 'mode', modeId: 'plan' });
    expect(resolveAcpSessionMode({ agentId: 'agy', agentModeId: null, permissionMode: 'yolo', availableModes: agyModes(true) }))
      .toEqual({ kind: 'mode', modeId: 'auto' });
    expect(resolveAcpSessionMode({ agentId: 'agy', agentModeId: null, permissionMode: 'safe-yolo', availableModes: agyModes(false) }))
      .toEqual({ kind: 'mode', modeId: 'accept-edits' });
    // A persisted raw approval override resumes under the permission selector.
    expect(resolveAcpSessionMode({ agentId: 'agy', agentModeId: 'accept-edits', permissionMode: 'read-only', availableModes: agyModes(false) }))
      .toEqual({ kind: 'mode', modeId: 'default' });
    expect(resolveAcpSessionMode({ agentId: 'agy', agentModeId: 'auto', permissionMode: 'default', availableModes: agyModes(true) }))
      .toEqual({ kind: 'provider-policy' });
    // Legacy permission-mode Plan still means agy Plan.
    expect(resolveAcpSessionMode({ agentId: 'agy', agentModeId: null, permissionMode: 'plan', availableModes: agyModes(false) }))
      .toEqual({ kind: 'mode', modeId: 'plan' });
  });

  it('splits every agent with a permission mapping: its approval levels are never agent modes', () => {
    const undeclared = Object.values(BUILT_IN_ACP_CONFIG)
      .filter((config) => config?.permissionModeMapping && config.agentModeIds === undefined)
      .map((config) => config?.agentId);
    expect(undeclared).toEqual([]);
  });

  it('keeps CodeBuddy Plan as its agent mode and resolves persisted approval presets through the permission selector', () => {
    const codebuddyModes = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].map((id) => ({ id }));
    expect(resolveAcpAgentModeId('codebuddy', 'plan')).toBe('plan');
    expect(resolveAcpSessionMode({ agentId: 'codebuddy', agentModeId: 'acceptEdits', permissionMode: 'yolo', availableModes: codebuddyModes }))
      .toEqual({ kind: 'mode', modeId: 'bypassPermissions' });
    expect(resolveAcpSessionMode({ agentId: 'codebuddy', agentModeId: 'auto', permissionMode: 'read-only', availableModes: codebuddyModes }))
      .toEqual({ kind: 'mode', modeId: 'dontAsk' });
  });

  it('keeps the own mode of Droid under Default, asks only where chosen, and keeps Spec as its agent mode', () => {
    const droidModes = ['normal', 'spec', 'auto-low', 'auto-medium', 'auto-high'].map((id) => ({ id }));
    for (const [permissionMode, modeId] of [
      ['read-only', 'normal'], ['safe-yolo', 'auto-medium'], ['yolo', 'auto-high'], ['plan', 'spec'],
    ] as const) {
      expect(resolveAcpSessionMode({ agentId: 'droid', agentModeId: null, permissionMode, availableModes: droidModes }))
        .toEqual({ kind: 'mode', modeId });
    }
    expect(resolveAcpSessionMode({ agentId: 'droid', agentModeId: 'spec', permissionMode: 'yolo', availableModes: droidModes }))
      .toEqual({ kind: 'mode', modeId: 'spec' });
    const withoutHigh = droidModes.filter(({ id }) => id !== 'auto-high');
    expect(resolveAcpSessionMode({ agentId: 'droid', agentModeId: null, permissionMode: 'yolo', availableModes: withoutHigh }))
      .toEqual({ kind: 'mode', modeId: 'auto-medium' });
    // An approval level that an older build saved as a Mode override no longer opens Droid up.
    expect(resolveAcpSessionMode({ agentId: 'droid', agentModeId: 'auto-high', permissionMode: 'read-only', availableModes: droidModes }))
      .toEqual({ kind: 'mode', modeId: 'normal' });
    expect(resolveAcpSessionMode({ agentId: 'droid', agentModeId: null, permissionMode: 'default', availableModes: droidModes }))
      .toEqual({ kind: 'provider-policy' });
  });

  it('treats every Devin and FX mode as an approval level reached through the permission selector', () => {
    for (const devinMode of ['normal', 'accept-edits', 'bypass', 'dangerous']) expect(resolveAcpAgentModeId('devin', devinMode)).toBeNull();
    for (const fxMode of ['ask', 'auto', 'code', 'full-access']) expect(resolveAcpAgentModeId('fx', fxMode)).toBeNull();
    expect(resolveAcpSessionMode({ agentId: 'devin', agentModeId: 'dangerous', permissionMode: 'read-only', availableModes: [{ id: 'normal' }] }))
      .toEqual({ kind: 'mode', modeId: 'normal' });
    // FX full access stays reachable as Happier YOLO; automatic review never falls back to it.
    const fxModes = [{ id: 'auto' }, { id: 'ask' }, { id: 'full-access' }];
    expect(resolveAcpSessionMode({ agentId: 'fx', agentModeId: 'auto', permissionMode: 'yolo', availableModes: fxModes }))
      .toEqual({ kind: 'mode', modeId: 'full-access' });
    expect(resolveAcpSessionMode({ agentId: 'fx', agentModeId: null, permissionMode: 'safe-yolo', availableModes: [{ id: 'ask' }, { id: 'full-access' }] }))
      .toEqual({ kind: 'unavailable' });
  });});
