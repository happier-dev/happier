import { describe, expect, it } from 'vitest';

import { buildOpenCodeManagedServerSpawnSpec } from './spawnSpec.js';
import { mergeOpenCodeConfigContent, readOpenCodeConfigPart } from './opencodeConfigContent.js';
import { buildOpenCodeV2ConnectedAuthConfigPart, resolveOpenCodeRequestAuthV2PluginDir } from '../../auth/services/requestAuth/assets.js';

describe('OpenCode config composition', () => {
  it('keeps later native permission overlays last even when ambient keys were already present', () => {
    const config = JSON.parse(mergeOpenCodeConfigContent([
      { permission: { docs_delete: 'allow', 'docs_*': 'allow', unrelated: 'ask' } },
      { permission: { 'docs_*': 'ask', docs_delete: 'deny' } },
    ]));
    expect(Object.keys(config.permission)).toEqual(['unrelated', 'docs_*', 'docs_delete']);
  });
  it('preserves prepared provider settings and connected auth in the spawned child', () => {
    const rootPath = '/fixture/opencode-config';
    const authPart = buildOpenCodeV2ConnectedAuthConfigPart({
      configHome: rootPath,
      requestAuthProviders: ['anthropic'],
    });
    const spec = buildOpenCodeManagedServerSpawnSpec({
      id: 'opencode-server', dialect: 'v2', systemToolId: 'opencode2',
      configParts: [{ providers: { openai: { settings: { apiKey: 'selected-key' } } } }, authPart],
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({
        providers: { openai: { settings: { baseURL: 'https://model.example/v1' } } },
        plugins: ['provider-plugin'],
        skills: { paths: ['/user'] },
      }) },
      additionalEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ skills: { paths: ['/session'] } }) },
    });
    if (spec.mode.kind !== 'spawn') throw new Error('Expected managed spawn');
    expect(JSON.parse(spec.mode.launch.env?.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      providers: {
        anthropic: {},
        openai: { settings: { baseURL: 'https://model.example/v1', apiKey: 'selected-key' } },
      },
      plugins: ['provider-plugin', resolveOpenCodeRequestAuthV2PluginDir(rootPath, 'anthropic')],
      skills: { paths: ['/user', '/session'] },
    });
  });

  it('merges nested policy and skills lists without mutating parts', () => {
    const parts = [
      { permission: { skill: { '*': 'ask' } }, skills: { paths: ['/user'] } },
      { permission: { skill: { review: 'allow' } }, skills: { paths: ['/session'] } },
    ];
    const original = JSON.stringify(parts);
    expect(JSON.parse(mergeOpenCodeConfigContent(parts))).toEqual({
      permission: { skill: { '*': 'ask', review: 'allow' } },
      skills: { paths: ['/user', '/session'] },
    });
    expect(JSON.stringify(parts)).toBe(original);
    expect(mergeOpenCodeConfigContent([])).toBe('{}');
    expect(() => readOpenCodeConfigPart('[]')).toThrow();
  });

  it('reads inherited config as OpenCode does, with comments and trailing commas', () => {
    expect(readOpenCodeConfigPart('{ // mine\n "model": "a/b", /* more */ "share": "manual", }')).toEqual({ model: 'a/b', share: 'manual' });
    expect(() => readOpenCodeConfigPart('{ "model": ')).toThrow(/OPENCODE_CONFIG_CONTENT/);
  });
});
