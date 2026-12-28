import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/plugin-sdk/connected-accounts';

/** Cloudflare v4 permission names, verified against the official API on 2026-11-03.
 * https://developers.cloudflare.com/fundamentals/api/reference/permissions/
 * https://developers.cloudflare.com/tunnel/get-started/
 * Each inner group contains equivalent permissions accepted by that API.
 */
export const workersBuildsEditPermission = 'Workers Builds Configuration (Edit)';
export const accountSettingsReadPermission = 'Account Settings Read';
export const pagesWritePermission = 'Pages Write';

const featurePermissions = {
  Workers: [['Workers Scripts Write']],
  Pages: [[pagesWritePermission]],
  Tunnel: [['Cloudflare Tunnel Write', 'Cloudflare One Connectors Write', 'Cloudflare One Connector: cloudflared Write']],
  DNS: [['DNS Write']],
} as const;

/** Readability is observed at Cloudflare; write authority is decided by the actual operation. */
export const cloudflareFeatureReadPaths = {
  Workers: '/workers/scripts', Pages: '/pages/projects', Tunnel: '/cfd_tunnel', DNS: null,
} satisfies Record<keyof typeof featurePermissions, string | null>;
export const cloudflareFeatureNames = Object.keys(cloudflareFeatureReadPaths);

/** Only builds that Cloudflare runs from a repository need this. The guides name it; connecting does not require it,
 * and Create explains Cloudflare's own refusal. */
const workersBuildsPermission = 'Workers CI Write';

const featureGuide = (token: boolean) => Object.entries(featurePermissions).map(([feature, groups]) => ({
  feature,
  items: [
    ...(token && feature === 'Workers' ? [{ key: 'bundledPlugins.deployCloudflare.text.userOwnedToken', fallback: 'User-owned token' }] : []),
    ...groups.map(([preferred]) => {
      if (feature === 'DNS') return { key: 'bundledPlugins.deployCloudflare.text.dnsWriteForTheSelectedZone', fallback: `${preferred} for the selected zone` };
      return preferred;
    }),
    ...(feature === 'Workers' ? [token ? workersBuildsEditPermission : workersBuildsPermission] : []),
  ],
}));

export const cloudflarePermissionGuide = featureGuide(true) satisfies NonNullable<NonNullable<Extract<PluginConnectedAccountAuthenticationModeV2, { kind: 'manual' }>['setup']>['permissions']>;

/** OAuth can also discover authorized Accounts after consent. */
export const cloudflareClientPermissionGuide = [
  { feature: 'Account discovery', items: [accountSettingsReadPermission] },
  ...featureGuide(false),
];

export const cloudflarePermissionNames = [...new Set(Object.values(featurePermissions).flat(2))];

export function cloudflarePermissionScope(name: string) {
  return name === 'DNS Write' ? 'com.cloudflare.api.account.zone' : 'com.cloudflare.api.account';
}

export function cloudflareEnabledFeatures(permissions: ReadonlySet<string>): string[] {
  return Object.entries(featurePermissions)
    .filter(([, groups]) => groups.every(alternatives => alternatives.some(name => permissions.has(name))))
    .map(([feature]) => feature);
}
