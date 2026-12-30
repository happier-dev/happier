import { FEATURE_CATALOG, readServerConfig } from '@happier-dev/protocol';
import * as certificateSettings from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { validateHomeSettingsWrite } from '@happier-dev/protocol/serverConfig/homeSettingsWrite';
import { projectHomeSettings } from '@/app/home/settings/homeConfigOverlay';
import { describe, expect, it } from 'vitest';

import { FEATURE_ENV_KEYS } from './featureEnvSchema';
import { FEATURE_CONFIG, FEATURE_SERVER_CONFIG } from './featureServerConfig';

describe('FEATURE_SERVER_CONFIG', () => {
  it('declares every FEATURE_ENV_KEYS key exactly once', () => {
    expect(FEATURE_SERVER_CONFIG.map((entry) => entry.key).sort()).toEqual(Object.values(FEATURE_ENV_KEYS).sort());
  });

  it('omits the retired live-stream direct switch from Home settings even when stored', () => {
    const key = 'HAPPIER_FEATURE_MACHINES_LIVE_STREAM_DIRECT_PEER__ENABLED';
    const projection = projectHomeSettings({ env: {}, persisted: { [key]: true }, persistedSecretKeys: [] });
    expect(projection.some((entry) => entry.key === key)).toBe(false);
    expect(projection.find((entry) => entry.key === FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedEnabled))
      .toMatchObject({ editable: 'home', value: true });
  });

  it('admits whole-certificate format values through the settings registry', () => {
    const key = 'HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT';
    const projection = projectHomeSettings({ env: {}, persisted: {}, persistedSecretKeys: [] });
    expect(projection.find((entry) => entry.key === key)).toMatchObject({
      editable: 'home',
      source: 'default',
      value: 'legacy_headers',
      declaration: { bounds: { values: ['legacy_headers', 'nginx_escaped_pem', 'rfc9440_client_cert'] } },
    });
    const choices = certificateSettings.HOME_CERTIFICATE_IDENTITY_SOURCES_BY_FORWARDED_FORMAT;
    expect(choices.legacy_headers).not.toContain('ad_sid');
    expect(choices.nginx_escaped_pem).toContain('ad_sid');
    expect(choices.rfc9440_client_cert).toContain('ad_sid');
    const registry = Object.fromEntries(FEATURE_SERVER_CONFIG.map((entry) => [entry.key, entry]));
    expect(validateHomeSettingsWrite(registry, { values: { [key]: 'nginx_escaped_pem' } }))
      .toMatchObject({ ok: true, values: { [key]: 'nginx_escaped_pem' } });
  });

  it('links a catalog switch to its feature, family and catalog description', () => {
    expect(FEATURE_CONFIG.sessionsDraftsEnabled).toMatchObject({
      key: 'HAPPIER_FEATURE_SESSIONS_DRAFTS__ENABLED',
      featureId: 'sessions.drafts',
      family: 'sessions',
      section: 'features',
      description: FEATURE_CATALOG['sessions.drafts'].description,
      editable: 'home',
      apply: 'live',
    });
    expect(FEATURE_CONFIG.encryptionStoragePolicy).toMatchObject({ section: 'policies', editable: 'home' });
    expect(FEATURE_SERVER_CONFIG.some((entry) => entry.key === 'HAPPIER_FEATURE_SESSIONS_FOLDERS__ENABLED')).toBe(false);
  });

  it('marks keys captured when the server starts as restart-to-apply, and key material as secret', () => {
    expect(FEATURE_CONFIG.machinesTunnelServerRoutedEnabled.apply).toBe('restart');
    expect(FEATURE_CONFIG.petsSyncMaxManifestBytes.apply).toBe('restart');
    expect(FEATURE_CONFIG.peerMediationRouteGrantSigningPrivateKey.sensitivity).toBe('secret');
  });

  it('reads a legacy alias when the key itself is unset', () => {
    expect(readServerConfig({ AUTH_RECOVERY_PROVIDER_RESET_ENABLED: 'false' }, FEATURE_CONFIG.authRecoveryProviderResetEnabled)).toBe(false);
  });
});
