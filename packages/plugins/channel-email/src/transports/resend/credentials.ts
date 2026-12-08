export const RESEND_API_KEY_FIELD = 'resendApiKey';
export const RESEND_API_KEY_ENVIRONMENT_KEY = 'HAPPIER_EMAIL_RESEND_API_KEY';
export const RESEND_API_KEY_PATTERN = '^re_\\S+$';
const resendApiKeyPattern = new RegExp(RESEND_API_KEY_PATTERN);

export function isResendApiKey(value: unknown): value is string {
  return typeof value === 'string' && resendApiKeyPattern.test(value);
}
