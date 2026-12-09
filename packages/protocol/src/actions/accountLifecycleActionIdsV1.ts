
/** Action identity leaf: schema modules and the registry share these constants. */
export const ACCOUNT_SIGN_OUT_ACTION_ID_V1 = 'account.signOut' as const;
export const ACCOUNT_DELETE_ACTION_ID_V1 = 'account.delete' as const;
export const ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 = 'account.recoveryKey.rotate' as const;
export const HOME_ACCOUNTS_DELETE_ACTION_ID_V1 = 'home.accounts.delete' as const;
export const ACCOUNT_LIFECYCLE_ACTION_IDS = [
  ACCOUNT_SIGN_OUT_ACTION_ID_V1, 'account.credentials.forgetAll', ACCOUNT_DELETE_ACTION_ID_V1, ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1,
] as const;
