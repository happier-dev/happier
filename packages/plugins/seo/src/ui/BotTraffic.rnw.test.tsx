// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
  TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1,
  TELEMETRY_EVENTS_REFERRAL_CHANNELS_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { SeoSiteBots } from './BotTraffic.js';
import { SeoSiteReferrals } from './ReferralsSurface.js';
import { FATHOM } from './fixtures.testSupport.js';
import {
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { mountSeo, type MountedSeo } from './mount.test-support.js';

const DAY = 86_400_000;
const UNTIL = Date.UTC(2026, 11, 28);
const SINCE = UNTIL - 28 * DAY;
const address = { serverId: 'server-main', environmentId: 'env-production' };
const TODAY = UNTIL - DAY;
const row = (at: number, family: string, purpose: string, count: number) => ({ at, family, purpose, count });

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

type Page = Readonly<{ requestTracesEnabled?: boolean; source: 'traces' | 'script'; rows: readonly ReturnType<typeof row>[]; hasMore: boolean }>;

const collectorAction = parseQualifiedPluginActionId(TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1)!;
const referralChannelsAction = parseQualifiedPluginActionId(TELEMETRY_EVENTS_REFERRAL_CHANNELS_ACTION_ID_V1)!;

/** Home and Collector Actions answer at the host boundary. */
async function mountBots(read: (offset: number) => Page, source: Page['source'] = 'traces') {
  const openDeployment = vi.fn(async () => {});
  const inputs: unknown[] = [];
  mounted = await mountSeo(() => <SeoSiteBots address={address} since={SINCE} until={UNTIL} />, {
    openDeployment,
    executeAction: async ({ action, input }: { action: unknown; input?: unknown }) => {
      if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) return {
        ok: true, environment: source === 'script' ? { telemetryPlacement: 'hosted' } : { telemetryMachineId: 'collector' },
      };
      if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
        const query = input as { operation: string; input: { offset: number } };
        expect(query.operation).toBe('botTraffic');
        inputs.push(query.input);
        return { ok: true, result: read(query.input.offset) } as unknown as JsonValue;
      }
      expect(action).toEqual(collectorAction);
      const query = input as { offset: number };
      inputs.push(query);
      return read(query.offset) as unknown as JsonValue;
    },
  });
  return { page: mounted, inputs, openDeployment };
}

const group = (page: MountedSeo, id: string) => page.byTestId(`seo-bots-${id}`)?.textContent;

describe('Bots that visited', () => {
  it('offers Telemetry when the linked App has no recorder or referral analytics', async () => {
    const openDeployment = vi.fn(async () => {});
    const site = { ...FATHOM, ...address };
    const page = mounted = await mountSeo(() => <SeoSiteReferrals site={site} now={TODAY} report={null}
      bingRead={{ kind: 'loading' }} onAgent={() => {}} onChooseGoal={() => {}} />, {
      openDeployment,
      executeAction: async ({ action }) => {
        if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1)
          return { ok: true, environment: { telemetryMachineId: null } };
        throw new PluginError({ code: 'unexpected_action' });
      },
    });
    await vi.waitFor(() => expect(page.text()).toContain('Request traces are off'));
    expect(page.text()).not.toContain('No bot is in the request traces');
    await page.pressByName('Open Telemetry');
    expect(openDeployment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ request: { ...address, tab: 'telemetry' } }));
  });

  it('shows Collector traces when product events are turned off', async () => {
    const site = { ...FATHOM, ...address };
    const page = mounted = await mountSeo(() => <SeoSiteReferrals site={site} now={TODAY} report={null}
      bingRead={{ kind: 'loading' }} onAgent={() => {}} onChooseGoal={() => {}} />, {
      executeAction: async ({ action }) => {
        if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1)
          return { ok: true, environment: { telemetryMachineId: 'collector' } };
        if ((action as { localId?: string }).localId === referralChannelsAction.localId)
          throw new PluginError({ code: 'events_disabled' });
        expect(action).toEqual(collectorAction);
        return { source: 'traces', requestTracesEnabled: true, rows: [row(TODAY - DAY, 'gptbot', 'training', 1)], hasMore: false };
      },
    });
    await vi.waitFor(() => expect(group(page, 'ai')).toContain('GPTBot'));
    expect(page.text()).toContain("Happier Analytics isn't on this site");
  });

  it('keeps the bots on the page while product events cannot be read and after Retry', async () => {
    let failing = true;
    const site = { ...FATHOM, ...address };
    const page = mounted = await mountSeo(() => <SeoSiteReferrals site={site} now={TODAY} report={null}
      bingRead={{ kind: 'loading' }} onAgent={() => {}} onChooseGoal={() => {}} />, {
      executeAction: async ({ action }) => {
        if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1)
          return { ok: true, environment: { telemetryMachineId: 'collector' } };
        if ((action as { localId?: string }).localId === referralChannelsAction.localId) {
          if (failing) throw new PluginError({ code: 'analytics_store_unavailable', message: 'The event store is stopped' });
          return { rows: [{ channel: 'ai_referrals', entries: 17 }] } as unknown as JsonValue;
        }
        expect(action).toEqual(collectorAction);
        return { source: 'traces', requestTracesEnabled: true, rows: [row(TODAY - DAY, 'gptbot', 'training', 1)], hasMore: false };
      },
    });
    await vi.waitFor(() => {
      expect(page.text()).toContain('The event store is stopped');
      expect(group(page, 'ai')).toContain('GPTBot');
    });
    failing = false;
    await page.pressByName('Retry');
    await vi.waitFor(() => expect(page.byTestId('seo-referrals-ai')?.textContent).toContain('17'));
    expect(group(page, 'ai')).toContain('GPTBot');
  });

  it.each([true, false])('shows one saved GPTBot visit when request traces enabled is %s', async requestTracesEnabled => {
    const { page } = await mountBots(() => ({
      source: 'traces', requestTracesEnabled, hasMore: false, rows: [row(TODAY, 'gptbot', 'training', 1)],
    }));
    await vi.waitFor(() => expect(group(page, 'ai')).toContain('GPTBot'));
    expect(group(page, 'ai')).toMatch(/1request(?!s)/u);
    expect(page.text()).not.toContain('Request traces are off');
  });

  it('groups request traces by AI and search, most frequent bot first, across every page of the read', async () => {
    const { page, inputs } = await mountBots(offset => offset === 0 ? {
      source: 'traces', hasMore: true, rows: [
        row(TODAY - DAY, 'claudebot', 'training', 20),
        row(TODAY - DAY, 'googlebot', 'traditional_search', 1200),
      ],
    } : {
      source: 'traces', hasMore: false, rows: [
        row(TODAY, 'chatgpt-user', 'user_retrieval', 45),
        row(TODAY, 'claudebot', 'training', 10),
        row(TODAY, 'duckduckbot', 'traditional_search', 34),
        row(TODAY, 'unknown', 'unknown', 7),
      ],
    });
    await vi.waitFor(() => expect(group(page, 'ai')).toContain('75requests'));
    expect(inputs).toEqual([
      { ...address, since: SINCE, until: UNTIL, offset: 0 },
      { ...address, since: SINCE, until: UNTIL, offset: 2 },
    ]);
    const ai = group(page, 'ai')!;
    expect(ai).toContain('OpenAI · User-directed retrieval');
    expect(ai).toContain('Anthropic · Model training');
    expect(ai.indexOf('ChatGPT-User')).toBeLessThan(ai.indexOf('ClaudeBot'));
    expect(group(page, 'search')).toContain('1,234requests');
    expect(group(page, 'search')).toContain('Googlebot');
    expect(group(page, 'search')).toContain('DuckDuckBot');
    expect(group(page, 'other')).toContain('7requests');
    expect(group(page, 'other')).not.toContain('unknown');
    expect(page.byTestId('seo-bots-chart')).not.toBeNull();
    expect(page.byTestId('seo-bots-source')?.textContent).toContain("Counted from the app's request traces, as far back as the computer keeps them.");
    expect(await page.queryByRole('button', { name: 'Open Telemetry' })).toBeUndefined();
  });

  it('says that most AI crawlers are missing when only the page script counts, and opens Telemetry to see them', async () => {
    const { page, openDeployment } = await mountBots(() => ({
      source: 'script', hasMore: false, rows: [row(TODAY, 'googlebot', 'traditional_search', 1)],
    }), 'script');
    await vi.waitFor(() => expect(group(page, 'search')).toMatch(/1page view(?!s)/u));
    expect(group(page, 'ai')).toContain('None seen in these 28 days.');
    expect(page.byTestId('seo-bots-source')?.textContent).toContain('Most AI crawlers don\'t, so they are missing here.');
    await page.pressByName('Open Telemetry');
    expect(openDeployment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ request: { ...address, tab: 'telemetry' } }));
  });

  it.each([
    ['traces', true, 'No bot is in the request traces of the last 28 days.'],
    ['traces', undefined, 'No bot is in the request traces of the last 28 days.'],
    ['script', undefined, "No bot ran the page's script in the last 28 days."],
  ] as const)('explains an empty %s result with recording set to %s', async (source, requestTracesEnabled, line) => {
    const { page } = await mountBots(() => ({
      source, rows: [], hasMore: false, ...(requestTracesEnabled === undefined ? {} : { requestTracesEnabled }),
    }), source);
    await vi.waitFor(() => expect(page.text()).toContain(line));
    expect(page.byTestId('seo-bots-chart')).toBeNull();
    expect(page.byTestId('seo-bots-source')).not.toBeNull();
  });

  it('keeps a failed read apart from an empty one and retries it', async () => {
    let failing = true;
    const { page } = await mountBots(() => {
      if (failing) throw new PluginError({ code: 'analytics_store_unavailable', message: 'Analytics history read failed' });
      return { source: 'traces', hasMore: false, rows: [row(TODAY, 'gptbot', 'training', 3)] };
    });
    await vi.waitFor(() => expect(page.text()).toContain('Bot visits could not be read'));
    expect(page.text()).toContain('Analytics history read failed');
    failing = false;
    await page.pressByName('Retry');
    await vi.waitFor(() => expect(group(page, 'ai')).toContain('GPTBot'));
  });

  it('refuses a page that promises more bots and brings none', async () => {
    const { page, inputs } = await mountBots(() => ({ source: 'traces', rows: [], hasMore: true }));
    await vi.waitFor(() => expect(page.text()).toContain('Bot visits could not be read'));
    expect(inputs).toHaveLength(1);
  });

  it('reads again when the computer comes back', async () => {
    let online = false;
    const { page } = await mountBots(() => {
      if (!online) throw new PluginError({ code: 'machine_unavailable', message: 'The computer is offline' });
      return { source: 'traces', hasMore: false, rows: [row(TODAY, 'gptbot', 'training', 3)] };
    });
    await act(async () => page.kit.updateSurface(createSurfaceContextFixture({ colorScheme: 'light', machineExecutionReady: false })));
    await vi.waitFor(() => expect(page.text()).toContain('The computer is offline'));
    online = true;
    await act(async () => page.kit.updateSurface(createSurfaceContextFixture({ colorScheme: 'light', machineExecutionReady: true })));
    await vi.waitFor(() => expect(group(page, 'ai')).toContain('GPTBot'));
  });
});
