export const SESSION_ACTION_CONFIRMATION_SOURCE_V1 = 'happier_action';

/** Host confirmations keep their native request kind but always need an approval decision. */
export function isSessionActionConfirmationRequest(request: Readonly<{ source?: string }>): boolean {
  return request.source === SESSION_ACTION_CONFIRMATION_SOURCE_V1;
}
