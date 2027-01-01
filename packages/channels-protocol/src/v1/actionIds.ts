export const CHANNELS_PLUGIN_ID = 'happier.channels';

/** Row families used by Channels ingress to select Account-local Session targets. */
export const CHANNEL_STATE_INGRESS_SELECTOR_V1 = Object.freeze({
    recordKindField: 'record-kind',
    bindingRecordKind: 'binding',
    obligationRecordKind: 'ingress-obligation',
} as const);

export const READ_CHANNEL_ANSWER_ROUTE_ACTION_ID = 'conversation/answer-route-v1';
export const READ_CHANNEL_ANSWER_ROUTE_ACTION_REF = `${CHANNELS_PLUGIN_ID}/actions/${READ_CHANNEL_ANSWER_ROUTE_ACTION_ID}` as const;

export const SEND_CHANNEL_ANSWER_ACTION_ID = 'conversation/send-answer-v1';
export const SEND_CHANNEL_ANSWER_ACTION_REF = `${CHANNELS_PLUGIN_ID}/actions/${SEND_CHANNEL_ANSWER_ACTION_ID}` as const;

export const CHANNEL_BOUND_SESSION_HOST_ACCESS_ID_V1 = 'bound-session';
export const CHANNEL_INGRESS_SUPERVISOR_ID_V1 = 'ingress-supervisor';

/** Stable Channels core Action ids for provider callers. */
export const CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1 = Object.freeze({
    observationIngest: 'provider/observation-ingest-v1',
    connectionsList: 'provider/connections-list-v1',
    connectionRead: 'provider/connection-read-v1',
    transportFactReport: 'provider/transport-fact-report-v1',
    automationResultDeliver: 'automation/result-deliver-v1',
    permissionMediationSourceCurrentness: 'permission-mediation/source-currentness-v1',
});
