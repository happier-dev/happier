// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "@/dev/testkit";
import * as serverProfiles from "@/sync/domains/server/serverProfiles";
import { useApprovalArtifact } from "./useApprovalArtifact";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe("W86 — useApprovalArtifact zero server-profile resolution work when artifactId is null", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("skips resolveServerProfileForPortableIdentity and getServerProfileById when artifactId is null", async () => {
        const portableSpy = vi.spyOn(serverProfiles, "resolveServerProfileForPortableIdentity");
        const localSpy = vi.spyOn(serverProfiles, "getServerProfileById");

        function MountedActionWriter(props: Readonly<{ serverId: string | null }>) {
            const state = useApprovalArtifact({ artifactId: null, serverId: props.serverId });
            return React.createElement("View", null, state.isLoading ? "loading" : "idle");
        }

        const screen = await renderScreen(<MountedActionWriter serverId="srv-1" />);
        await screen.update(<MountedActionWriter serverId="srv-2" />);
        await screen.update(<MountedActionWriter serverId="srv-3" />);

        // BEFORE: requestedServerTarget memo runs resolveServerProfileForPortableIdentity + getServerProfileById
        // for every mounted Action writer passing serverId even when artifactId is null (3+ calls)!
        // AFTER: guarded on hasApproval (artifactId !== null) -> 0 calls!
        expect(portableSpy).not.toHaveBeenCalled();
        expect(localSpy).not.toHaveBeenCalled();
        await screen.unmount();
    });
});
