import { describe, expect, it } from "vitest";

import { resolveConnectedServicesFeature } from "./connectedServicesFeature";
import { resolveFeaturesFromEnv } from "./registry";
import { FeaturesResponseSchema } from "@happier-dev/protocol/features/payload/featuresResponseSchema";
import { validateHomeSettingsWrite } from "@happier-dev/protocol/serverConfig/homeSettingsWrite";
import { SERVER_CONFIG_REGISTRY_BASE } from "@happier-dev/protocol/serverConfig/registry";

describe("resolveConnectedServicesFeature core contract", () => {
    it('advertises only the Google web client ID and read-only GSC scope', () => {
        const feature = resolveConnectedServicesFeature({ HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify({
            clientId: 'home-google-web', clientSecret: 'home-only-secret',
        }) });
        expect(feature.capabilities?.connectedServices?.publicOAuthClients).toEqual([{ service: {
            pluginId: 'happier.seo', localId: 'gsc' }, clientId: 'home-google-web',
            scopesByMode: { oauth: ['https://www.googleapis.com/auth/webmasters.readonly'] } }]);
        expect(JSON.stringify(feature)).not.toContain('home-only-secret');
    });
    it('does not advertise a GSC client without the Home confidential client', () => {
        const feature = resolveConnectedServicesFeature({ HAPPIER_CONNECTED_SERVICES_PUBLIC_OAUTH_CLIENTS: JSON.stringify([{
            service: { pluginId: 'happier.seo', localId: 'gsc' }, clientId: 'public-only',
            scopesByMode: { oauth: ['https://www.googleapis.com/auth/webmasters.readonly'] },
        }]) });
        expect(feature.capabilities?.connectedServices?.publicOAuthClients).toBeUndefined();
    });
    it("advertises operator-configured qualified OAuth clients for any plugin and drops malformed rows", () => {
        const external = {
            service: { pluginId: "example.connected.accounts", localId: "cloud" },
            clientId: "external-public",
            scopesByMode: { "sign-in": null },
        };
        const cloudflare = {
            service: { pluginId: "happier.deploy.cloudflare", localId: "cloudflare" },
            clientId: "cloudflare-public",
            scopesByMode: { oauth: ["account.read", "workers.write"] },
        };
        const values = { HAPPIER_CONNECTED_SERVICES_PUBLIC_OAUTH_CLIENTS: [external, cloudflare] };
        expect(validateHomeSettingsWrite(SERVER_CONFIG_REGISTRY_BASE, { values })).toMatchObject({ ok: true, values });
        const read = (clients: unknown) => {
            const feature = resolveConnectedServicesFeature({
                HAPPIER_CONNECTED_SERVICES_PUBLIC_OAUTH_CLIENTS: JSON.stringify(clients),
            });
            return FeaturesResponseSchema.parse({
                features: feature.features, capabilities: feature.capabilities,
            }).capabilities.connectedServices.publicOAuthClients;
        };
        expect(read([external, cloudflare])).toEqual([external, cloudflare]);
        expect(read([external, { ...cloudflare, scopesByMode: { oauth: ["not a scope token"] } }])).toEqual([external]);
        expect(read([{ ...external, clientId: "bad\nclient" }, cloudflare])).toEqual([cloudflare]);
        expect(read([])).toBeUndefined();
        expect(read({})).toBeUndefined();
        expect(read(undefined)).toBeUndefined();
    });

    it("keeps the Vercel client in the Home response when the Google client ID is malformed", () => {
        const vercel = {
            service: { pluginId: "happier.machine.vercel", localId: "vercel-account" },
            clientId: "vercel-public",
            scopesByMode: { oauth: null },
        };
        const read = (clientId: string) => FeaturesResponseSchema.parse(resolveFeaturesFromEnv({
            HAPPIER_CONNECTED_SERVICES_PUBLIC_OAUTH_CLIENTS: JSON.stringify([vercel]),
            HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify({ clientId, clientSecret: "home-only-secret" }),
        })).capabilities.connectedServices.publicOAuthClients;

        expect(read("google-public")).toEqual([vercel, expect.objectContaining({ clientId: "google-public" })]);
        expect(read("google\npublic")).toEqual([vercel]);
    });

    it("defaults to connected services enabled (including quotas)", () => {
        const feature = resolveConnectedServicesFeature({} as NodeJS.ProcessEnv);

        expect(feature.features?.connectedServices).toEqual({
            enabled: true,
            quotas: { enabled: true },
            subscription: { enabled: true },
            accountGroups: { enabled: true },
            accountFallback: { enabled: true },
            autoQuotaReset: { enabled: true },
            autoDisablePlanInvalid: { enabled: true },
            poolQuotaLimitSelection: { enabled: true },
        });
        expect(feature.capabilities?.connectedServices).toEqual({
            credentialDelete: { revisionGuard: true },
            qualifiedAccounts: { protocolVersion: 4 },
            credentialRemovalReview: { protocolVersion: 1 },
        });
    });

    it("ignores the retired master env while preserving the compatibility wire bit", () => {
        const feature = resolveConnectedServicesFeature({
            HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: "0",
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "1",
        } as NodeJS.ProcessEnv);

        expect(feature.features?.connectedServices).toEqual({
            enabled: true,
            quotas: { enabled: true },
            subscription: { enabled: true },
            accountGroups: { enabled: true },
            accountFallback: { enabled: true },
            autoQuotaReset: { enabled: true },
            autoDisablePlanInvalid: { enabled: true },
            poolQuotaLimitSelection: { enabled: true },
        });
    });

    it("reads quota enablement independently", () => {
        const feature = resolveConnectedServicesFeature({
            HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: "0",
        } as NodeJS.ProcessEnv);

        expect(feature.features?.connectedServices).toEqual({
            enabled: true,
            quotas: { enabled: false },
            subscription: { enabled: true },
            accountGroups: { enabled: true },
            accountFallback: { enabled: true },
            autoQuotaReset: { enabled: true },
            autoDisablePlanInvalid: { enabled: true },
            poolQuotaLimitSelection: { enabled: true },
        });
    });

    it("reads account group and fallback enablement independently", () => {
        const feature = resolveConnectedServicesFeature({
            HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: "0",
            HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: "0",
        } as NodeJS.ProcessEnv);

        expect(feature.features?.connectedServices).toEqual({
            enabled: true,
            quotas: { enabled: true },
            subscription: { enabled: true },
            accountGroups: { enabled: false },
            accountFallback: { enabled: false },
            autoQuotaReset: { enabled: true },
            autoDisablePlanInvalid: { enabled: true },
            poolQuotaLimitSelection: { enabled: true },
        });
    });
});
