import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE } from "@happier-dev/protocol/plugins/availability/v1";
import { PluginAvailabilityActionHttpPathsV1 } from "@happier-dev/protocol/plugins/availability/actions";
import { readAccountPluginSkills } from "@/prompts/skills/library/readAccountPluginSkills";
import { listCurrentAccountAdministrationMachines } from "./resolveCurrentAccountMachineTarget";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("CLI compact Plugin Availability census negotiation", () => {
    it("sends compact census Accept header from readAccountPluginSkills", async () => {
        const postSpy = vi.spyOn(axios, "post").mockResolvedValue({
            data: {
                availabilityCursor: 1,
                inventoryComplete: true,
                releases: [],
                snapshots: [],
            },
        });

        const skills = await readAccountPluginSkills({
            credentials: { token: "tok", encryption: null },
            serverHttpBaseUrl: "https://home.example.test",
        });
        expect(skills).toEqual([]);
        expect(postSpy).toHaveBeenCalledWith(
            `https://home.example.test${PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.read"]}`,
            {},
            expect.objectContaining({
                headers: expect.objectContaining({
                    Accept: PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
                }),
            }),
        );
    });

    it("sends compact census Accept header from listCurrentAccountAdministrationMachines", async () => {
        vi.spyOn(axios, "get").mockResolvedValue({ data: [] });
        const postSpy = vi.spyOn(axios, "post").mockResolvedValue({
            data: {
                availabilityCursor: 1,
                inventoryComplete: true,
                releases: [],
                snapshots: [],
            },
        });

        const machines = await listCurrentAccountAdministrationMachines({
            token: "tok",
            serverHttpBaseUrl: "https://home.example.test",
            requiredPluginId: "example.widgets",
        });
        expect(machines).toEqual([]);
        expect(postSpy).toHaveBeenCalledWith(
            `https://home.example.test${PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.read"]}`,
            { pluginIds: ["example.widgets"] },
            expect.objectContaining({
                headers: expect.objectContaining({
                    Accept: PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
                }),
            }),
        );
    });
});
