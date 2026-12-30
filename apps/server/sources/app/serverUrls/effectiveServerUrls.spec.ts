import { HAPPIER_CLOUD_ORIGIN } from "@happier-dev/cli-common/happierCloud";
import { describe, expect, it } from "vitest";

import {
    isHappierCloudDeployment,
    resolveConfiguredCanonicalServerUrl,
    resolveConfiguredPublicServerUrl,
    resolveDerivedLocalUiWebappUrl,
    resolveWebappBaseUrlForHome,
} from "./effectiveServerUrls";
import { buildHomeConfigEnv } from "@/app/home/settings/homeConfigOverlay";
import { FIXED_HOME_SIGN_IN_ADDRESS_KEY } from "@/app/home/settings/homeConfigProvenance";

describe("effective server URL ownership", () => {
    it("keeps canonical identity separate from configured public ingress", () => {
        const env = {
            HAPPIER_CANONICAL_SERVER_URL: "http://127.0.0.1:43123/",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test/",
        } as NodeJS.ProcessEnv;

        expect(resolveConfiguredCanonicalServerUrl(env)).toBe("http://127.0.0.1:43123");
        expect(resolveConfiguredPublicServerUrl(env)).toBe("https://home.example.test");
    });

    it("uses only an explicitly configured historical public URL as the bounded canonical fallback", () => {
        expect(resolveConfiguredCanonicalServerUrl({
            HAPPIER_PUBLIC_SERVER_URL: "https://legacy.example.test/",
        } as NodeJS.ProcessEnv)).toBe("https://legacy.example.test");

    });

    it("keeps mutable Home-stored and inferred ingress out of the sign-in audience (I1)", () => {
        const deployment = { HAPPIER_SERVER_UI_DIR: "/tmp/ui" } as NodeJS.ProcessEnv;
        const stored = buildHomeConfigEnv(deployment, { HAPPIER_PUBLIC_SERVER_URL: "https://stored.example.test" });
        expect(resolveConfiguredPublicServerUrl(stored)).toBe("https://stored.example.test");
        expect(resolveConfiguredCanonicalServerUrl(stored)).toBeUndefined();

        const inferred = buildHomeConfigEnv(deployment, {}, undefined, {}, {
            HAPPIER_PUBLIC_SERVER_URL: "https://inferred.example.test",
        });
        expect(resolveConfiguredPublicServerUrl(inferred)).toBe("https://inferred.example.test");
        expect(resolveConfiguredCanonicalServerUrl(inferred)).toBeUndefined();
        // A copy of the overlay keeps the provenance, so a spread cannot launder a stored value.
        expect(resolveConfiguredCanonicalServerUrl({ ...stored, UNRELATED: "1" })).toBeUndefined();
        // An operator value written over a copied overlay is the deployment's again.
        expect(resolveConfiguredCanonicalServerUrl({ ...stored, HAPPIER_PUBLIC_SERVER_URL: "https://ops.example.test" }))
            .toBe("https://ops.example.test");
    });

    it("uses the saved sign-in address without classifying the Home as Cloud", () => {
        const deployment = { HAPPIER_SERVER_UI_DIR: "/tmp/ui" };
        const env = buildHomeConfigEnv(deployment, {
            [FIXED_HOME_SIGN_IN_ADDRESS_KEY]: HAPPIER_CLOUD_ORIGIN,
            HAPPIER_PUBLIC_SERVER_URL: "https://new-ingress.example.test",
        });

        expect(resolveConfiguredCanonicalServerUrl({ ...env })).toBe(HAPPIER_CLOUD_ORIGIN);
        expect(resolveConfiguredPublicServerUrl(env)).toBe("https://new-ingress.example.test");
        expect(isHappierCloudDeployment(env)).toBe(false);

        const explicit = { ...env, HAPPIER_PUBLIC_SERVER_URL: "https://operator.example.test" };
        expect(resolveConfiguredCanonicalServerUrl(explicit)).toBe("https://operator.example.test");
        expect(isHappierCloudDeployment({ ...env, HAPPIER_CANONICAL_SERVER_URL: HAPPIER_CLOUD_ORIGIN })).toBe(true);
    });

    it("derives a served UI URL from public ingress rather than canonical loopback identity", () => {
        const base = {
            HAPPIER_CANONICAL_SERVER_URL: "http://127.0.0.1:43123",
            HAPPIER_SERVER_UI_DIR: "/tmp/ui",
            HAPPIER_SERVER_UI_PREFIX: "/ui",
        } as NodeJS.ProcessEnv;

        expect(resolveDerivedLocalUiWebappUrl(base)).toBeUndefined();
        expect(resolveDerivedLocalUiWebappUrl({
            ...base,
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test/base",
        })).toBe("https://home.example.test/base/ui");
    });

    it("names this Home in a link other people open in the web app", () => {
        expect(resolveWebappBaseUrlForHome({
            HAPPIER_WEBAPP_URL: "https://app.example.test/happier",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
        } as NodeJS.ProcessEnv)).toBe("https://app.example.test/happier?server=https%3A%2F%2Fhome.example.test");
        // Without an address of its own a Home has nothing to name.
        expect(resolveWebappBaseUrlForHome({ HAPPIER_WEBAPP_URL: "https://app.example.test" } as NodeJS.ProcessEnv))
            .toBe("https://app.example.test");
    });
});
