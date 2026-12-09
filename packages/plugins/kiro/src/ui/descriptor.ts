import { KIRO_LEGACY_CHAT_SOURCE_KIND, KIRO_LOCAL_ACP_SOURCE_KIND } from '../agent/externalSessions/sourceKinds.js';

export const KIRO_UI_DESCRIPTOR = Object.freeze({
  kind: 'plugin.ui.v1',
  pluginId: 'kiro',
  agentId: 'kiro',
  version: 1,
  display: {
    nameKey: 'agentInput.agent.kiro',
    subtitleKey: 'profiles.aiBackend.kiroSubtitleExperimental',
    permissionModeI18nPrefix: 'agentInput.codexPermissionMode',
    availability: { experimental: true },
    connectedService: { serviceId: null, labelKey: 'agentInput.agent.kiro', connectRoute: null },
    flavorAliases: ['kiro', 'kiro-cli'],
    permissions: {
      promptProtocol: 'codexDecision',
    },
    resume: {
      uiVendorResumeIdLabelKey: 'sessionInfo.kiroSessionId',
      uiVendorResumeIdCopiedKey: 'sessionInfo.kiroSessionIdCopied',
    },
    localControl: true,
    toolRendering: {
      hideUnknownToolsByDefault: false,
    },
    picker: {
      iconName: 'lightning',
      cliGlyph: 'KR',
      cliGlyphScale: 1.0,
      profileCompatibilityGlyphScale: 1.0,
      iconScale: 1.25,
    },
    avatarOverlay: {
      circleScale: 0.35,
      iconScaleRatio: 0.22,
    },
    icon: { assetId: 'kiro' },
  },
  capabilityStates: {
    mcpDelivery: 'supported',
    modelSelection: 'experimental',
    resume: 'experimental',
  },
  behavior: {
    externalSessions: {
      browse: {
        sourceOptions: [
          { key: 'kiro:cli-v3', labelKey: 'externalSessions.browseSourceKiroCliV3', source: { kind: KIRO_LOCAL_ACP_SOURCE_KIND } },
          { key: 'kiro:cli-v1', labelKey: 'externalSessions.browseSourceKiroCliV1', source: { kind: KIRO_LEGACY_CHAT_SOURCE_KIND } },
        ],
      },
    },
  },
  components: { slots: [] },
  assets: {
    svgIcon: { path: 'assets/agent-mark.svg' },
  },
});
