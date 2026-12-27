import { describe, expect, it } from "vitest";

import type { ProviderPresentation } from "@/app/auth/providers/identityProviderCatalog";
import { buildUserProfile, toSocialIdentities, type IdentityPresentationMap } from "./type";

describe("social identity visibility", () => {
    it("projects a current account name into the released social name fields without splitting it", () => {
        const account = {
            id: "account-1",
            name: "  Ana María de la Cruz  ",
            firstName: "Old",
            lastName: "Identity",
            username: "ana",
            avatar: null,
            publicKey: null,
            contentPublicKey: null,
            contentPublicKeySig: null,
        };
        const profile = buildUserProfile(account, "none", [], new Map());
        expect(profile).toMatchObject({ firstName: "Ana María de la Cruz", lastName: null });
        expect(buildUserProfile({ ...account, name: null }, "none", [], new Map()))
            .toMatchObject({ name: null, firstName: "", lastName: null });
    });

    it("keeps the GitHub name, bio and badge private when the person hides GitHub on their profile", () => {
        const account = { id: "account-1", name: null, firstName: null, lastName: null, username: null,
            avatar: null, publicKey: null, contentPublicKey: null, contentPublicKeySig: null };
        const presentation: IdentityPresentationMap = new Map([["github", {
            id: "github",
            extractSocialProfile: () => ({ bio: "Builds things", suggestedUsername: "octocat" }),
            extractProfileBadge: () => ({ label: "@octocat", url: "https://github.com/octocat" }),
        } as unknown as ProviderPresentation]]);
        const profile = (showOnProfile: boolean) => buildUserProfile(account, "none",
            [{ provider: "github", providerLogin: "octocat", profile: {}, showOnProfile }], presentation);
        expect(profile(true)).toMatchObject({ username: "octocat", bio: "Builds things", badges: [{ id: "github" }] });
        const hidden = profile(false);
        expect(hidden).toMatchObject({ username: "", bio: null });
        expect(JSON.stringify(hidden)).not.toContain("octocat");
    });

    it("omits the native email locator without hiding other native identities", () => {
        expect(toSocialIdentities([
            {
                provider: "email",
                providerLogin: "owner@example.test",
                profile: {},
                showOnProfile: false,
            },
            {
                provider: "mtls",
                providerLogin: null,
                profile: {},
                showOnProfile: false,
            },
            {
                provider: "github",
                providerLogin: "octocat",
                profile: {},
                showOnProfile: true,
            },
        ])).toEqual([
            {
                provider: "mtls",
                providerLogin: null,
                profile: {},
                showOnProfile: false,
            },
            {
                provider: "github",
                providerLogin: "octocat",
                profile: {},
                showOnProfile: true,
            },
        ]);
    });
});
