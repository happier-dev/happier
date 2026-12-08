import { describe, expect, it } from 'vitest';

import { AGENTS_CORE } from './manifest.js';
import { AGENT_MODEL_CONFIG } from './models.js';
import { AGENT_SESSION_MODE_DESCRIPTORS } from './sessionModes.js';
import { AGENT_AUTH_PROBE_CONFIG } from './auth.js';
import { AGENT_LOCAL_CLI_CONFIG } from './localCli.js';
import { PROVIDER_CLI_RUNTIME_SPECS } from './providers/providerCliRuntime.js';
import { AGENT_IDS } from './types.js';
import { isAcpSessionListingDeclared } from './acp.js';
import { isAgentSessionCapabilitySupported } from './sessionControls/sessionCapabilities.js';

describe('agy shared agent facts (EU-3)', () => {
  it('registers agy as a canonical agent id', () => {
    expect((AGENT_IDS as readonly string[]).includes('agy')).toBe(true);
  });

  it('declares agy core resume/session facts without claiming shared ACP/CLI identity', () => {
    const core = AGENTS_CORE['agy' as keyof typeof AGENTS_CORE] as unknown as Record<string, unknown> | undefined;
    expect(core).toBeDefined();
    expect(core).toMatchObject({
      id: 'agy',
      resume: { vendorResume: 'supported', vendorResumeIdField: 'agySessionId' },
      sessionStorage: { direct: false, persisted: true },
    });
  });

  it('offers ACP session/list resume candidates and native conversation fork through the generic ACP owners', () => {
    // agy 1.5.20 hides other apps' conversations from session/list; 1.5.23 advertises sessionCapabilities.fork.
    // The live ACP handshake stays the runtime authority for both methods.
    expect(isAcpSessionListingDeclared('agy')).toBe(true);
    expect(isAgentSessionCapabilitySupported('agy', 'sessionFork.conversation')).toBe(true);
    expect(isAgentSessionCapabilitySupported('agy', 'sessionFork.fromMessage')).toBe(false);
  });

  it('keeps interactive agy CLI system-first with vendor install guidance', () => {
    const spec = PROVIDER_CLI_RUNTIME_SPECS['agy' as keyof typeof PROVIDER_CLI_RUNTIME_SPECS] as unknown as Record<string, unknown> | undefined;
    expect(spec).toMatchObject({
      id: 'agy',
      title: 'Antigravity CLI',
      binaryName: 'agy',
      sourcePreferenceDefault: 'system-first',
      managedInstall: null,
    });
  });

  it('signs in through the Happier login command from the local login terminal', () => {
    const localCli = AGENT_LOCAL_CLI_CONFIG['agy' as keyof typeof AGENT_LOCAL_CLI_CONFIG] as unknown as Record<string, unknown> | undefined;
    expect(localCli).toMatchObject({
      agentId: 'agy',
      authSupport: 'login_terminal',
      authLaunches: [{ kind: 'primary', target: 'happier_cli', args: ['agy', 'auth', 'login'] }],
    });
  });

  it('declares agy auth probe without ambient background CLI invocation', () => {
    const auth = AGENT_AUTH_PROBE_CONFIG['agy' as keyof typeof AGENT_AUTH_PROBE_CONFIG] as unknown as Record<string, unknown> | undefined;
    expect(auth).toBeDefined();
  });

  it('derives agy models/modes from negotiated ACP state (no static modes)', () => {
    const model = AGENT_MODEL_CONFIG['agy' as keyof typeof AGENT_MODEL_CONFIG] as unknown as Record<string, unknown> | undefined;
    expect(model).toMatchObject({ supportsSelection: true, dynamicProbe: 'auto' });
    const descriptor = AGENT_SESSION_MODE_DESCRIPTORS['agy' as keyof typeof AGENT_SESSION_MODE_DESCRIPTORS] as unknown as Record<string, unknown> | undefined;
    expect(descriptor).toMatchObject({ source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode' });
  });
});
