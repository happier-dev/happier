import { describe, expect, it } from 'vitest';
import { evaluateNativeForkEligibility } from '@happier-dev/agents';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/agents/definitions/agent-capabilities';

import { AGENT_DEFINITION } from './definition.js';
import { PLUGIN_MANIFEST } from '../manifest.js';

describe('Antigravity agent definition', () => {
  it('derives inactive check-now recovery from its definition', () => {
    const capabilities = projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
      sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
    });
    expect(capabilities.sessions?.usageLimitRecovery?.inactive).toEqual(['checkNow']);
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.capabilities?.sessions?.usageLimitRecovery)
      .toEqual(capabilities.sessions?.usageLimitRecovery);
  });
  it('admits negotiated ACP modes without inventing static choices', () => {
    expect(AGENT_DEFINITION).toMatchObject({
      sessionModeDescriptor: { source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode', agentModeIds: ['plan'], planModeId: 'plan' },
      sessionModesKind: 'acpAgentModes',
    });
    expect(AGENT_DEFINITION.core).not.toHaveProperty('sessionModes');
  });
  it('keeps provider identity and backend ownership as definition data', () => {
    expect(JSON.parse(JSON.stringify(AGENT_DEFINITION))).toEqual(AGENT_DEFINITION);
    expect(AGENT_DEFINITION).toMatchObject({
      id: 'antigravity',
      core: {
        id: 'antigravity',
        backendDefinition: false,
        cliSubcommand: 'antigravity',
        detectKey: 'agy',
        flavorAliases: ['agy'],
        connectedServices: null,
        sessionStorage: { direct: false, persisted: true },
        resume: { vendorResume: 'supported', vendorResumeIdField: 'antigravitySessionId' },
        handoff: { vendorStateTransfer: 'unsupported' },
        localControl: {
          supported: true,
          topology: 'exclusive',
          attachStrategy: 'terminal_host',
        },
        // agy acp steers a running turn when a second session/prompt arrives.
        runtimeInput: { inFlightSteerSupported: true, terminalPromptInjectionSupported: false },
        tools: { delivery: 'native_mcp', support: 'experimental' },
      },
      settingsBackendId: 'antigravity',
      ownedBackendIds: ['antigravity'],
      // Released settings persisted the Agents toggle under the concrete
      // backend ids Antigravity used to own. The declarative ACP runtime
      // replaced those runtimes, but the persisted disabled/enabled state must
      // still project through the one compatibility reader.
      enablementCompatibilityBackendIds: ['antigravity-localharness', 'antigravity-terminal'],
    });
    expect(AGENT_DEFINITION).not.toHaveProperty('runtimeContributions');
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.connectedAccounts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        service: 'antigravity-account',
        credentialKinds: ['oauth'],
      }),
    ]));
    expect(AGENT_DEFINITION).not.toHaveProperty('agentCliRuntime');
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.cli).toMatchObject({
      executable: { binaryName: 'agy', sourcePreference: 'system-first' },
      install: { manual: { kind: 'vendor_recipe' } },
      auth: {
        support: 'login_terminal',
        machineLoginKey: 'antigravity-cli',
        loginLaunches: [{ kind: 'primary', target: 'provider_cli', args: ['acp', '--login'] }],
      },
    });
  });

  it('opens native conversation forks that the live agy handshake decides', () => {
    // agy 1.5.23 advertises ACP sessionCapabilities.fork; the opened runtime publishes it per Session.
    const sessions = PLUGIN_MANIFEST.contributes.agents[0]?.capabilities?.sessions ?? null;
    const published = (conversation: 'supported' | 'unsupported') => ({
      agentRuntimeCapabilitiesV1: {
        sessionCapabilities: { sessionFork: { conversation, fromMessage: 'unsupported', protocol: 'acp' } },
      },
    });
    const evaluate = (metadata: unknown, forkPoint: { type: 'latest' } | { type: 'seq'; upToSeqInclusive: number }) =>
      evaluateNativeForkEligibility({
        agentId: 'antigravity', metadata, forkPoint, sessionCapabilities: sessions,
      });
    expect(evaluate(published('supported'), { type: 'latest' })).toEqual({ strategy: 'native', route: 'open', fallback: null });
    expect(evaluate(published('unsupported'), { type: 'latest' }).strategy).toBe('replay');
    expect(evaluate(published('supported'), { type: 'seq', upToSeqInclusive: 3 }).strategy).toBe('replay');
  });

  it('keeps model authority with the negotiated ACP session, carrying no CLI-derived fallback', () => {
    // Models come from the live `agy acp` handshake; the declaration carries no
    // static fallback catalog.
    expect(AGENT_DEFINITION).not.toHaveProperty('modelConfig');
    expect(JSON.stringify(PLUGIN_MANIFEST)).not.toContain('Gemini 3.5');

    const agent = PLUGIN_MANIFEST.contributes.agents[0];
    expect(agent?.runtime).toMatchObject({
      kind: 'custom',
    });
    expect(agent?.runtime).not.toHaveProperty('definition.models');
    expect(agent?.runtime).not.toHaveProperty('definition.defaultModel');
  });
});
