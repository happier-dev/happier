export { EMAIL_CHANNEL_PLUGIN_ID, EMAIL_RESEND_WEBHOOK_ID } from './constants.js';
export { isResendApiKey, RESEND_API_KEY_FIELD } from './transports/resend/credentials.js';
export { readSignedResendReceipt, verifyResendReceivedEmail } from './transports/resend/receipt.js';
export { normalizeEmailAddress } from './email/address.js';
export { IMAP_SMTP_CONNECTED_ACCOUNT_ID } from '@happier-dev/channels-protocol/v1';
