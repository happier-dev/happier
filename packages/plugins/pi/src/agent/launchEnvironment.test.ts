import { describe, expect, it } from 'vitest';

import { GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { picksAgentSignIn, prepareAgentLaunchEnvironment, resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { resolvePiSessionRuntimePreferences } from './launchEnvironment.js';

describe('resolvePiSessionRuntimePreferences', () => {
  it('preserves the provider offline policy in the child launch environment', () => {
    expect(resolvePiSessionRuntimePreferences({ environment: { PI_OFFLINE: '1' } }))
      .toMatchObject({ environmentVariables: { PI_OFFLINE: '1' } });
    expect(resolvePiSessionRuntimePreferences({ environment: { PI_OFFLINE: undefined } }))
      .toMatchObject({ unsetEnvironmentVariables: ['PI_OFFLINE'] });
  });
  it('passes the native DeepSeek credential into the Pi launch environment', () => {
    expect(resolvePiSessionRuntimePreferences({ environment: { DEEPSEEK_API_KEY: 'deepseek-fixture' } }))
      .toMatchObject({ environmentVariables: { DEEPSEEK_API_KEY: 'deepseek-fixture' } });
  });

  it('keeps the inherited sign-in for a Vertex mode setting and isolates a picked Vertex credential', () => {
    const { cli, providerRequirements } = PLUGIN_MANIFEST.contributes.agents[0]!;
    const agents = [{ cliMetadata: cli, definition: { providerRequirements } }];
    const adc = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1;
    const processEnv = { OPENAI_API_KEY: 'inherited-stand-in' };
    const mode = { [adc.vertexEnvironmentKey]: '0' };
    const vertex = { [adc.vertexEnvironmentKey]: '1', [adc.fileEnvironmentKey]: '/stand-in/vertex.json' };

    function launch(values: Readonly<Record<string, string>>) {
      const prepared = prepareAgentLaunchEnvironment({
        processEnv, environment: values, hostSignIn: { kind: 'own' },
        pickedSignIn: picksAgentSignIn(agents, { plain: values, secretNames: [] }) ? { agents, values } : undefined,
      });
      const environment = resolveNativeAgentLaunchEnvironment({
        processEnv, environmentVariables: values, unsetEnvironmentVariables: prepared.unset,
      });
      return resolvePiSessionRuntimePreferences({ environment: environment.values }).environmentVariables;
    }

    expect(launch(mode)).toEqual({ ...mode, ...processEnv });
    expect(launch(vertex)).toEqual(vertex);
  });

  it('lets the Pi Agent setting override the shared ambient vendor key', () => {
    expect(resolvePiSessionRuntimePreferences({
      settings: { piAgentDir: '~/isolated/pi' },
      environment: {
        HOME: '/home/alice',
        PI_CODING_AGENT_DIR: '/ambient/shared',
      },
    })).toMatchObject({
      environmentVariables: { PI_CODING_AGENT_DIR: '/home/alice/isolated/pi' },
    });
  });
});
