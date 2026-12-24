export const PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV = 'HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY';
export const PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY = 'personal-home-update-record-v1';

export const RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS = Object.freeze([
    { name: '20261220000100_v03_consolidated', label: 'Qualified Connected Accounts V4' },
    { name: '20261220000200_v03_consolidated_contract', label: 'Account lifecycle status, Account Session read-state owner, Session data-key envelopes' },
    { name: '20261220000201_v03_consolidated_part', label: 'Account lifecycle status, Account Session read-state owner, Session data-key envelopes' },
] as const);
