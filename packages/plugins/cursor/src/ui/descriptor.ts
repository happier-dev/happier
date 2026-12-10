import { CURSOR_CLOUD_UI } from './cloud.js';

export const CURSOR_UI_DESCRIPTOR = Object.freeze({
  kind: 'plugin.ui.v1',
  pluginId: 'cursor',
  agentId: 'cursor',
  version: 1,
  display: {
    nameKey: 'agentInput.agent.cursor',
    subtitleKey: 'profiles.aiBackend.cursorSubtitleExperimental',
    permissionModeI18nPrefix: 'agentInput.codexPermissionMode',
    availability: { experimental: true },
    connectedService: { serviceId: null, labelKey: 'agentInput.agent.cursor', connectRoute: null },
    flavorAliases: ['cursor', 'cursor-agent'],
    permissions: {
      promptProtocol: 'codexDecision',
    },
    resume: {
      uiVendorResumeIdLabelKey: 'sessionInfo.cursorSessionId',
      uiVendorResumeIdCopiedKey: 'sessionInfo.cursorSessionIdCopied',
    },
    localControl: true,
    toolRendering: {
      hideUnknownToolsByDefault: true,
    },
    picker: {
      iconName: 'code',
      cliGlyph: 'CU',
      cliGlyphScale: 1.0,
      profileCompatibilityGlyphScale: 1.0,
    },
    avatarOverlay: {
      circleScale: 0.35,
      iconScaleRatio: 0.22,
    },
    icon: { assetId: 'cursor' },
  },
  capabilityStates: {
    mcpDelivery: 'experimental',
    modelSelection: 'experimental',
    resume: 'experimental',
  },
  behavior: {
    cloud: CURSOR_CLOUD_UI,
    externalSessions: {
      browse: {
        sourceOptions: [
          { key: 'cursor:cli', labelKey: 'externalSessions.browseSourceCursorCli', source: { kind: 'cursorHome' } },
          { key: 'cursor:app', labelKey: 'externalSessions.browseSourceCursorApp', source: { kind: 'cursorApp' } },
        ],
      },
    },
  },
  components: { slots: [] },
  assets: {
    svgIcon: { path: 'assets/agent-mark.svg' },
  },
});
