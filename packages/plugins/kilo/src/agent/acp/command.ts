export const KILO_ACP_COMMAND = Object.freeze({ toolId: 'kilo-cli', args: Object.freeze(['acp']) });

// Native transcript import uses KILO_DB. The Kilo fork process also reads the other store selectors.
export const KILO_NATIVE_STORE_ENV_KEYS = Object.freeze([
  'HOME', 'USERPROFILE', 'XDG_DATA_HOME', 'KILO_DB', 'KILO_DISABLE_CHANNEL_DB', 'KILO_SKIP_MIGRATIONS',
]);

export const KILO_SERVER_USERNAME_ENV = 'KILO_SERVER_USERNAME';
export const KILO_SERVER_PASSWORD_ENV = 'KILO_SERVER_PASSWORD';
