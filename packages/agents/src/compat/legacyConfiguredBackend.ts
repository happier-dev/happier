// Vocabulary facade for Session/flavor lookup; the
// released customAcp codec remains the sole sentinel/legacy flavor owner.
export {
  LEGACY_CUSTOM_ACP_AGENT_ID as LEGACY_CONFIGURED_BACKEND_SENTINEL_ID,
  isLegacyCustomAcpAgentId as isLegacyConfiguredBackendSentinelId,
  readLegacyCustomAcpCompatBackendIdFromMetadata as readLegacyConfiguredBackendIdFromMetadata,
  resolveLegacyCustomAcpCompatAgentIdFromFlavor as resolveLegacyConfiguredBackendCompatAgentIdFromFlavor,
} from './customAcp.js';
