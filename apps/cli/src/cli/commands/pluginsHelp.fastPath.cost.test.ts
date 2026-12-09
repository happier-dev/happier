import { afterEach, describe, expect, it, vi } from 'vitest';

describe('pluginsHelp fast path & protocol parity', () => {
  afterEach(() => {
    vi.doUnmock('@happier-dev/protocol/actions/specs/pluginDevelopment');
    vi.resetModules();
  });

  it('renders plugins help without eagerly importing @happier-dev/protocol/actions/specs/pluginDevelopment', async () => {
    vi.resetModules();
    vi.doMock('@happier-dev/protocol/actions/specs/pluginDevelopment', () => {
      throw new Error('pluginsHelp must stay off the eager @happier-dev/protocol/actions/specs/pluginDevelopment graph');
    });

    const { renderPluginHelp } = await import('./pluginsHelp');
    const help = renderPluginHelp();

    expect(help).toContain('plugins create <name>');
    expect(help).toContain('--template session-agent|themes');
    expect(help).toContain('--ui declarative|hostedWeb|reactNative');
  });

  it('matches PluginScaffoldTemplateSchema and PluginScaffoldUiModeSchema options verbatim', async () => {
    vi.resetModules();
    const [
      { renderPluginHelp },
      { PluginScaffoldTemplateSchema, PluginScaffoldUiModeSchema },
    ] = await Promise.all([
      import('./pluginsHelp'),
      vi.importActual<typeof import('@happier-dev/protocol/actions/specs/pluginDevelopment')>(
        '@happier-dev/protocol/actions/specs/pluginDevelopment',
      ),
    ]);

    const help = renderPluginHelp();
    const expectedTemplates = PluginScaffoldTemplateSchema.options.join('|');
    const expectedUiModes = PluginScaffoldUiModeSchema.options.join('|');

    expect(help).toContain(`[--template ${expectedTemplates}]`);
    expect(help).toContain(`[--ui ${expectedUiModes}]`);
  });
});
