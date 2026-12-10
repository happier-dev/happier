import { describe, expect, it } from 'vitest';
import { geminiConnectedAccountRuntime } from './runtime.js';

describe('Gemini connectedAccountRuntime W75 perf cost contract', () => {
  it('writes all 3 service-account secret keys concurrently during complete', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const mode = geminiConnectedAccountRuntime.authentication.modes['service-account']!;
    if (mode.kind !== 'manual') throw new Error('Expected manual mode');
    const creds = JSON.stringify({
      type: 'service_account',
      client_id: '1234567890',
      client_email: 'bot@project.iam.gserviceaccount.com',
      project_id: 'my-project',
      private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
    });
    const result = await mode.complete(
      { fields: { credentialsJson: creds } },
      {
        signal: new AbortController().signal,
        attemptCredentials: {
          async set() {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            await new Promise((r) => setTimeout(r, 15));
            inFlight -= 1;
          },
        },
      } as never,
    );
    expect(result.status).toBe('connected');
    expect(maxInFlight).toBe(3);
  });
});
