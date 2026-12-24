import { describe, expect, it } from "vitest";

import {
    acceptsAutomationEventDurablePushWebhookContributionV1,
    type CurrentAutomationEventContributionV1,
} from "./automationEventCurrentness";

const pluginId = "com.acme.github";
const webhook = (id: string, routing: "accountEndpoint" | "providerInstallation", handler: string) => ({
    id, title: id, verifier: { kind: "github_hmac_sha256_v1", routing }, handlerAction: { localId: handler },
} as const);
const event = {
    id: "push", kind: "event", title: "Push", payloadSchema: { type: "object" },
    automation: { v: 1, eligible: true, source: {
        sourceContractVersion: 1, supportedObservationTransports: ["checkpointedPull", "durablePush"],
        sourceConfigSchema: { type: "object" }, webhookContributionRef: { pluginId, localId: "repository-events" },
        setupActionRef: { pluginId, localId: "setup" },
    } },
    webhooks: [
        webhook("repository-events", "accountEndpoint", "receive"),
        webhook("app-events", "providerInstallation", "receive"),
        webhook("other-app-events", "providerInstallation", "receive-other"),
        webhook("second-events", "accountEndpoint", "receive"),
    ],
} as const satisfies CurrentAutomationEventContributionV1;

describe("Automation Event durable-push webhook currentness", () => {
    it("accepts the declared webhook and the Home app's webhook that ends in the same handler, nothing else", () => {
        const accepts = (localId: string, from: string = pluginId) =>
            acceptsAutomationEventDurablePushWebhookContributionV1(event, { pluginId: from, localId });
        expect(accepts("repository-events")).toBe(true);
        expect(accepts("app-events")).toBe(true);
        expect(accepts("other-app-events")).toBe(false);
        expect(accepts("second-events")).toBe(false);
        expect(accepts("repository-events", "com.acme.gitlab")).toBe(false);
        expect(accepts("app-events", "com.acme.gitlab")).toBe(false);
    });
});
