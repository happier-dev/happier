import { describe, expect, it } from "vitest";

import { parseGitHubPlanReturn } from "./supporterOAuthReturn";

describe("GitHub supporter OAuth return", () => {
    it.each([
        "https://cloud.happier.dev/settings/plan",
        "https://app.happier.dev/settings/plan",
        "happier://settings/plan",
        "happier-dev://settings/plan",
        "happier-preview://settings/plan",
    ])("allows the callback to redirect to %s", (url) => {
        expect(parseGitHubPlanReturn(url, true)).toEqual({ url: new URL(url), redirect: true });
    });

    it.each([
        "https://self-hosted.example.test/settings/plan",
        "http://tenant.localhost:8081/settings/plan",
        "https://cloud.happier.dev.example.test/settings/plan",
    ])("completes a detached web claim without redirecting to %s", (url) => {
        expect(parseGitHubPlanReturn(url, true)).toEqual({ url: new URL(url), redirect: false });
    });

    it("rejects embedded credentials and unrecognized return schemes", () => {
        expect(parseGitHubPlanReturn("https://user@cloud.happier.dev/settings/plan", true)).toBeNull();
        expect(parseGitHubPlanReturn("unrelated://settings/plan", true)).toBeNull();
    });
});
