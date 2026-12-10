import { describe, expect, it } from "vitest";
import { slackConnectedAccountRuntime } from "./connectedAccountRuntime.js";

describe("W76 Channel-Slack connected account concurrency cost contract", () => {
  it("bot-tokens complete() overlaps Slack identity/connection probes and writes botToken + appToken concurrently", async () => {
    let httpInFlight = 0;
    let maxHttpInFlight = 0;
    let writeInFlight = 0;
    let maxWriteInFlight = 0;
    const mode = slackConnectedAccountRuntime.authentication.modes["bot-tokens"];
    if (mode?.kind !== "manual") throw new Error("expected manual mode");
    const res = await mode.complete(
      { fields: { botToken: "xoxb-test-token", appToken: "xapp-test-token" } },
      {
        signal: new AbortController().signal,
        attemptCredentials: {
          async set() {
            writeInFlight += 1;
            if (writeInFlight > maxWriteInFlight) maxWriteInFlight = writeInFlight;
            await new Promise((r) => setTimeout(r, 20));
            writeInFlight -= 1;
          },
        },
        services: {
          http: {
            async request(input: { url: string }) {
              httpInFlight += 1;
              if (httpInFlight > maxHttpInFlight) maxHttpInFlight = httpInFlight;
              await new Promise((r) => setTimeout(r, 20));
              httpInFlight -= 1;
              const data = input.url.includes("auth.test")
                ? { ok: true, team_id: "T1", user_id: "U1", bot_id: "B1" }
                : input.url.includes("bots.info")
                  ? { ok: true, bot: { id: "B1", user_id: "U1", app_id: "A1", name: "Happier" } }
                  : { ok: true, url: "wss://wss-primary.slack.com/link?ticket=secret" };
              return {
                status: 200,
                finalUrl: input.url,
                headers: { "content-type": "application/json" },
                body: new TextEncoder().encode(JSON.stringify(data)),
              };
            },
          },
        },
      } as never,
    );
    expect(res.status).toBe("connected");
    expect(maxHttpInFlight).toBe(2);
    expect(maxWriteInFlight).toBe(2);
  });
});
