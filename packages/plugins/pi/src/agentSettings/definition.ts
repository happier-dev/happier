import type { PluginSettingsContribution } from '@happier-dev/plugin-sdk/settings';

export const PI_NATIVE_TERMINAL_SETTING = 'piNativeTerminalEnabled';

export const PI_AGENT_SETTINGS_CONTRIBUTION = {
  id: 'agent-settings',
  version: 1,
  title: { key: 'settingsAgents.plugins.pi.title', fallback: 'Pi' },
  target: { kind: 'agent', agent: 'pi' },
  scope: 'account',
  fields: [{
    id: 'piAgentDir',
    title: { key: 'settingsAgents.plugins.pi.fields.piAgentDir.title', fallback: 'Agent directory' },
    description: {
      key: 'settingsAgents.plugins.pi.fields.piAgentDir.subtitle',
      fallback: 'Optional Pi data root. Leave empty to use ~/.pi/agent.',
    },
    schema: { type: 'string', maxLength: 10_000 },
    default: '',
    presentation: { control: 'text' },
  }, {
    id: PI_NATIVE_TERMINAL_SETTING,
    title: { key: 'settingsAgents.plugins.pi.fields.piNativeTerminalEnabled.title', fallback: "Use Pi's native terminal" },
    description: {
      key: 'settingsAgents.plugins.pi.fields.piNativeTerminalEnabled.subtitle',
      fallback: "Open Pi's own interface when starting a session in a terminal.",
    },
    schema: { type: 'boolean' },
    default: false,
    presentation: { control: 'switch' },
  }],
  presentation: {
    icon: { ionName: 'code', color: { kind: 'theme', token: 'green' } },
    subagentSections: [],
    sections: [{
      id: 'pi-storage',
      title: { key: 'settingsAgents.plugins.pi.sections.storage.title', fallback: 'Storage' },
      description: {
        key: 'settingsAgents.plugins.pi.sections.storage.footer',
        fallback: 'This directory is used only for Pi sessions started or discovered by Happier.',
      },
      fields: ['piAgentDir'],
    }, {
      id: 'pi-terminal',
      title: { key: 'settingsAgents.plugins.pi.sections.terminal.title', fallback: 'Terminal' },
      fields: [PI_NATIVE_TERMINAL_SETTING],
    }],
  },
} satisfies PluginSettingsContribution;
