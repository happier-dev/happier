import type { ConnectedAccountPurposeDeclaration, PluginConnectedAccountAccessOnlyExportV1, PluginConnectedAccountDescriptorContributionV2 } from '@happier-dev/plugin-sdk/connected-accounts';
import { MUSE_ACCOUNT_SERVICE, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

/** What a Muse sign-in lends: the account token, its expiry and the login facts the Muse CLI reads. Never the inference key or the person's name or email. */
const MUSE_ACCESS_ONLY_EXPORT: PluginConnectedAccountAccessOnlyExportV1 = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
  accessTokenKey: 'accountToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['credentialMode', 'nativeApiBaseUrl', 'nativeObtainedVia', 'nativeMechanism', 'nativeExpiresAt', 'nativeSubsActive'] };

export {
  MUSE_ACCOUNT_SERVICE,
  MUSE_CODE_CREDENTIAL_ENV_KEY,
  META_API_KEY_ENV_KEY,
} from '@happier-dev/plugin-sdk/connected-accounts';

export const MUSE_ACCOUNT_SERVICE_ID = MUSE_ACCOUNT_SERVICE.localId;
export const MUSE_NATIVE_PURPOSE = 'muse-native';
export const META_INFERENCE_PURPOSE = 'meta-inference';
export const META_UPSTREAM_PURPOSE = 'meta-upstream';
export const MUSE_NATIVE_AUTH_FILE_ID = 'muse/auth.json';
export const META_INFERENCE_HEADERS = { 'x-api-version': '1.0.0' } as const;
/** Keeps Muse on the sign-in file of its own home, away from the keychain of the computer's user. */
export const MUSE_FILE_CREDENTIALS = { TBH_CREDENTIAL_BACKEND: 'file' } as const;
export const MUSE_NATIVE_HOME = {
  environmentKey: 'XDG_CONFIG_HOME', defaultRelativePath: '.config',
  materializedRootOverlay: { privateEntries: ['muse'] },
} as const;

/** The account token and inference key Muse stores; a Session transcript masks both. */
const MUSE_SECRET_CREDENTIAL_KEYS = ['accountToken', 'inferenceKey'] as const;

export const museAccountDescriptor = {
  title: 'Muse',
  capabilities: ['usage'],
  usageIdentity: { providerId: 'meta' },
  authentication: {
    account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
    defaultModeId: 'device',
    modes: [
      // Meta's device endpoint rejects the browser preflight; native apps keep Account execution.
      { id: 'device', kind: 'oauthDeviceCode', title: { key: 'plugins.muse.text.signInWithMeta', fallback: 'Sign in with Meta' }, scopes: [], outcomeReconciliation: 'none', browserReachability: 'unreachable',
        accessOnlyExport: MUSE_ACCESS_ONLY_EXPORT,
        secretCredentialKeys: [...MUSE_SECRET_CREDENTIAL_KEYS] },
      { id: 'api-key', kind: 'manual', apiKey: true, title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, outcomeReconciliation: 'none',
        directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        // Meta documents dashboard keys at dev.meta.ai: shown once, prefixed LLM_ (research/MUSE-AUTH-REFERENCES-1112 §F).
        setup: { url: 'https://dev.meta.ai/', checklist: [{ key: 'plugins.muse.text.signInAtDevMetaAiAnd', fallback: 'Sign in at [dev.meta.ai] and create an API key.' }, { key: 'plugins.muse.text.copyItNowMetaShowsItOnly', fallback: 'Copy it now, Meta shows it only once, and paste it here.' }] },
        credentialFieldKeys: { apiKey: 'inferenceKey' },
        fields: [{ id: 'apiKey', title: { key: 'plugins.muse.text.metaApiKey', fallback: 'Meta API key' }, schema: { type: 'string', minLength: 1 }, secret: true,
          presentation: { placeholder: 'LLM_…' } }] },
      { id: 'native-import', kind: 'manual', title: { key: 'bundledPlugins.shared.importNativeLogin', fallback: 'Import native login' }, credentialOrigin: 'native_import', outcomeReconciliation: 'none',
        accessOnlyExport: MUSE_ACCESS_ONLY_EXPORT,
        secretCredentialKeys: [...MUSE_SECRET_CREDENTIAL_KEYS],
        fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' }, schema: { type: 'string', enum: ['native'] }, secret: false, default: 'native',
          presentation: { control: 'select', options: [{ value: 'native', title: { key: 'plugins.muse.text.museLogin', fallback: 'Muse login' } }] } }] },
    ],
  },
} as const satisfies Omit<PluginConnectedAccountDescriptorContributionV2, 'id'>;

export const museNativeConnectedAccountPurpose = {
  purpose: MUSE_NATIVE_PURPOSE, service: MUSE_ACCOUNT_SERVICE_ID,
  materializationKinds: ['files', 'environment'], credentialKinds: ['oauth', 'token'],
} as const satisfies ConnectedAccountPurposeDeclaration;
