import { describe, expect, it } from 'vitest';

import { AGENT_IDS } from './types.js';
import type { AgentId } from './types.js';
import { getAgentLocalCliConfig, AGENT_LOCAL_CLI_CONFIG } from './localCli.js';

const cursorAgentId = 'cursor' as AgentId;

describe('AGENT_LOCAL_CLI_CONFIG', () => {
  it('covers every built-in agent', () => {
    expect(Object.keys(AGENT_LOCAL_CLI_CONFIG).sort()).toEqual([...AGENT_IDS].sort());
  });

  it('keeps binary, detect, and machine login metadata for Kiro centralized', () => {
    const config = getAgentLocalCliConfig('kiro');

    expect(config).toMatchObject({
      agentId: 'kiro',
      detectKey: 'kiro-cli',
      machineLoginKey: 'kiro-cli',
      authSupport: 'login_terminal',
      authLaunches: [{
        kind: 'primary',
        command: 'kiro-cli',
        args: ['login'],
      }],
    });
    expect(config).not.toHaveProperty('binaryNames');
    expect(config).not.toHaveProperty('loginLaunch');
  });

  it('marks Custom ACP as a catalog-management backend without local CLI login', () => {
    expect(getAgentLocalCliConfig('customAcp')).toMatchObject({
      agentId: 'customAcp',
      detectKey: 'custom-acp',
      machineLoginKey: 'custom-acp',
      authSupport: 'unsupported',
      authLaunches: [],
    });
  });

  it('uses Devin auth login as its terminal authentication flow', () => {
    expect(getAgentLocalCliConfig('devin')).toMatchObject({
      agentId: 'devin',
      detectKey: 'devin',
      machineLoginKey: 'devin',
      authSupport: 'login_terminal',
      authLaunches: [{ kind: 'primary', command: 'devin', args: ['auth', 'login'] }],
    });
  });

  it('offers device-code sign-in for providers whose login supports it', () => {
    expect(getAgentLocalCliConfig('codex').authLaunches).toEqual([
      { kind: 'primary', target: 'provider_cli', command: 'codex', args: ['login'] },
      { kind: 'device_code', target: 'provider_cli', command: 'codex', args: ['login', '--device-auth'] },
    ]);
    expect(getAgentLocalCliConfig('copilot').authLaunches).toEqual([
      { kind: 'primary', target: 'provider_cli', command: 'copilot', args: ['login'] },
      { kind: 'device_code', target: 'provider_cli', command: 'copilot', args: ['login', '--device-code'] },
    ]);
  });

  it('uses the current Kimi Code login command', () => {
    expect(getAgentLocalCliConfig('kimi')).toMatchObject({
      authLaunches: [{ kind: 'primary', command: 'kimi', args: ['login'] }],
    });
  });

  it('keeps FX and Droid interactive terminal authentication separate from their ACP launch commands', () => {
    expect(getAgentLocalCliConfig('fx')).toMatchObject({ authLaunches: [{ command: 'fx', args: ['login'] }] });
    expect(getAgentLocalCliConfig('droid')).toMatchObject({ authLaunches: [{ command: 'droid', args: [] }] });
  });

  it('configures goose through its interactive provider setup', () => {
    expect(getAgentLocalCliConfig('goose')).toMatchObject({
      machineLoginKey: 'goose',
      authSupport: 'login_terminal',
      authLaunches: [{ kind: 'primary', command: 'goose', args: ['configure'] }],
    });
  });

  it('signs CodeBuddy Code in through its interactive /login command', () => {
    expect(getAgentLocalCliConfig('codebuddy')).toMatchObject({
      machineLoginKey: 'codebuddy',
      authSupport: 'login_terminal',
      authLaunches: [{ kind: 'primary', command: 'codebuddy', args: [], initialInput: '/login\r' }],
    });
  });

  it('keeps Claude login launch metadata centralized', () => {
    expect(getAgentLocalCliConfig('claude')).toMatchObject({
      detectKey: 'claude',
      machineLoginKey: 'claude-code',
      authSupport: 'login_terminal',
    });
  });

  it('exposes ordered browser and device-code Grok authentication launches', () => {
    const config = getAgentLocalCliConfig('grok');
    expect(config).toMatchObject({
      agentId: 'grok',
      authSupport: 'login_terminal',
      authLaunches: [
        {
          kind: 'primary',
          command: 'grok',
          args: ['login'],
        },
        {
          kind: 'device_code',
          command: 'grok',
          args: ['login', '--device-auth'],
        },
      ],
    });
    expect(config).not.toHaveProperty('loginLaunch');
  });

  it('uses Cursor CLI login as a terminal-auth flow while keeping cursor-agent as the launch command', () => {
    expect(getAgentLocalCliConfig(cursorAgentId)).toMatchObject({
      agentId: 'cursor',
      detectKey: 'cursor-agent',
      machineLoginKey: 'cursor-agent',
      authSupport: 'login_terminal',
      authLaunches: [{
        kind: 'primary',
        command: 'cursor-agent',
        args: ['login'],
      }],
    });
  });

  it('leads every terminal-login provider with one primary action and at most one device-code action', () => {
    for (const agentId of AGENT_IDS) {
      const config = getAgentLocalCliConfig(agentId);
      if (config.authSupport !== 'login_terminal') continue;
      expect(config.authLaunches[0]?.kind).toBe('primary');
      expect(config.authLaunches.filter((launch) => launch.kind === 'primary')).toHaveLength(1);
      expect(config.authLaunches.filter((launch) => launch.kind === 'device_code').length).toBeLessThanOrEqual(1);
    }
  });
});
