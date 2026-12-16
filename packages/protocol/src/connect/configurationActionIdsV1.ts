/** The existing daemon authentication vocabulary projected into this Action family. */
export const CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION = {
  beginConnect: 'connectedServices.authentication.beginConnect',
  beginReconnect: 'connectedServices.authentication.beginReconnect',
  continueConnect: 'connectedServices.authentication.continueConnect',
  submitManual: 'connectedServices.authentication.submitManual',
  completeOAuth: 'connectedServices.authentication.completeOAuth',
  pollDevice: 'connectedServices.authentication.pollDevice',
  resumeDevice: 'connectedServices.authentication.resumeDevice',
  reconcile: 'connectedServices.authentication.reconcile',
  cancel: 'connectedServices.authentication.cancel',
  read: 'connectedServices.authentication.read',
} as const;
export const CONNECTED_SUBSCRIPTION_PRICE_SET_ACTION_ID_V1 = 'connectedServices.subscription.price.set' as const;
export const CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1 = 'connectedServices.accounts.credentials.save' as const;
export const CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 = 'connectedServices.accounts.list' as const;
export const CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1 = 'connectedServices.accounts.revoke' as const;

export const CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1 = 'connectedServices.quota.get' as const;
export const CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1 = 'connectedServices.quota.refresh' as const;
export const CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 = 'connectedServices.quota.reset' as const;
export const CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1 = 'connectedServices.catalog.list' as const;

/** Closed configuration vocabulary, independent of payload and Account encryption schemas. */
export const CONNECTED_SERVICE_CONFIGURATION_ACTION_IDS_V1 = [
  ...Object.values(CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION),
  'connectedServices.authentication.pending.list',
  'connectedServices.configuration.get',
  'connectedServices.configuration.replace',
  'connectedServices.billing.open',
  CONNECTED_SUBSCRIPTION_PRICE_SET_ACTION_ID_V1,
  CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1,
  CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1,
  CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1,
  'connectedServices.accounts.testConnection',
  'connectedServices.accounts.rename',
  CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1,
  'connectedServices.accounts.default.set',
  'connectedServices.accounts.purposeDefault.set',
  'connectedServices.purposes.default.set',
  'connectedServices.pools.get',
  'connectedServices.pools.create',
  'connectedServices.pools.patch',
  'connectedServices.pools.delete',
  'connectedServices.pools.members.add',
  'connectedServices.pools.members.patch',
  'connectedServices.pools.members.remove',
  'connectedServices.pools.switchNow',
  'connectedServices.pools.reorder',
  'connectedServices.pools.default.set',
  CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1,
  CONNECTED_SERVICES_QUOTA_REFRESH_ACTION_ID_V1,
  CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1,
  'connectedServices.pools.selection.get',
  'connectedServices.identityPrivacy.set',
  'connectedServices.acknowledgements.set',
  'connectedServices.labels.set',
  'connectedServices.labels.reset',
  'connectedServices.acknowledgements.reset',
] as const;
