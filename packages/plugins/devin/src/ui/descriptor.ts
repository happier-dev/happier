import { DEVIN_CLOUD_UI } from './cloud.js';

export const DEVIN_UI_DESCRIPTOR = Object.freeze({
  kind: 'plugin.ui.v1',
  pluginId: 'devin',
  agentId: 'devin',
  version: 1,
  display: {
    nameKey: 'agentInput.agent.devin',
    subtitleKey: 'profiles.aiBackend.devinSubtitleExperimental',
    permissionModeI18nPrefix: 'agentInput.codexPermissionMode',
    availability: { experimental: true },
    connectedService: { serviceId: null, labelKey: 'agentInput.agent.devin', connectRoute: null },
    flavorAliases: ['devin', 'devin-cli'],
    permissions: { promptProtocol: 'codexDecision' },
    resume: {
      uiVendorResumeIdLabelKey: 'sessionInfo.devinSessionId',
      uiVendorResumeIdCopiedKey: 'sessionInfo.devinSessionIdCopied',
    },
    localControl: true,
    toolRendering: { hideUnknownToolsByDefault: true },
    picker: {
      iconName: 'cpu',
      iconScale: 1.1,
      cliGlyph: 'DV',
      cliGlyphScale: 1.0,
      profileCompatibilityGlyphScale: 1.0,
    },
    avatarOverlay: { circleScale: 0.35, iconScaleRatio: 0.22 },
    icon: { assetId: 'devin' },
  },
  capabilityStates: {
    mcpDelivery: 'supported',
    modelSelection: 'experimental',
    resume: 'supported',
  },
  behavior: { cloud: DEVIN_CLOUD_UI },
  components: { slots: [] },
  assets: {
    svgIcon: { path: 'assets/agent-mark.svg' },
  },
});
