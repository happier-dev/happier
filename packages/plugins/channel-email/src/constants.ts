// Email's browser pages must stay free of the protocol package's Node code, so only its types are imported;
// the types keep both values equal to the ones Channels uses.
export const EMAIL_CHANNEL_PLUGIN_ID: typeof import('@happier-dev/channels-protocol/v1').EMAIL_CHANNEL_PLUGIN_ID = 'happier.channel.email';
export const EMAIL_RESEND_WEBHOOK_ID: typeof import('@happier-dev/channels-protocol/v1').EMAIL_RESEND_WEBHOOK_ID = 'resend-inbound';
export const EMAIL_TRANSPORT_POINT_ID = 'transports';
export const EMAIL_CHANNEL_ACTION_IDS = {
  notificationSetup: 'notifications/setup',
  setup: 'channel/setup-v1', connectionTest: 'channel/connection-test-v1',
  endpointResolve: 'channel/endpoint-resolve-v1', principalResolve: 'channel/principal-resolve-v1',
  observationsPoll: 'channel/observations-poll-v1', messageDeliver: 'channel/message-deliver-v1',
  deliveryReconcile: 'channel/delivery-reconcile-v1', attachmentFetch: 'channel/attachment-fetch-v1',
  resendWebhook: 'channel/receive-resend-v1',
  resendReceiptRead: 'channel/read-resend-receipt-v1',
} as const;
