/** Canonical Channels plugin identity for its own qualified contribution refs. */
export const CONVERSATION_CORE_PLUGIN_ID_V1 = 'happier.channels';
export const CHANNEL_DELIVERIES_COLLECTION_ID = 'channel-deliveries';
export const CHANNEL_STATE_COLLECTION_ID = 'channel-state';

/** Stable present-user/core management Action ids. */
export const CONVERSATION_MANAGEMENT_ACTION_IDS_V1 = Object.freeze({
    connectionList: 'connection/list-v1',
    bindingList: 'binding/list-v1',
    ingressAttention: 'ingress/attention-v1',
    deliveryAttention: 'delivery/attention-v1',
    deliveryRead: 'delivery/read-v1',
    conversationStart: 'conversation/start-v1',
    connectionCreate: 'connection/create-v1',
    connectionTransfer: 'connection/transfer-v1',
    connectionUpdate: 'connection/update-v1',
    connectionDelete: 'connection/delete-v1',
    connectionPrepare: 'connection/prepare-v1',
    connectionSetupRemediate: 'connection/setup-remediate-v1',
    connectionRetest: 'connection/retest-v1',
    connectionPairingCreate: 'connection/pairing-create-v1',
    connectionPairingRead: 'connection/pairing-read-v1',
    connectionPairingFinalize: 'connection/pairing-finalize-v1',
    connectionPairingCancel: 'connection/pairing-cancel-v1',
    bindingRead: 'binding/read-v1',
    bindingResolve: 'binding/resolve-v1',
    bindingAutomationTargetsList: 'binding/automation-targets-list-v1',
    bindingCreate: 'binding/create-v1',
    bindingUpdate: 'binding/update-v1',
    bindingSetEnabled: 'binding/set-enabled-v1',
    bindingDelete: 'binding/delete-v1',
    sessionProjectionNoticeDismiss: 'binding/session-projection-notice-dismiss-v1',
    streamNoticeDismiss: 'stream/notice-dismiss-v1',
    deliveryResolve: 'delivery/resolve-v1',
    ingressRetry: 'ingress/retry-v1',
    connectionPollRetry: 'connection/poll-retry-v1',
});
