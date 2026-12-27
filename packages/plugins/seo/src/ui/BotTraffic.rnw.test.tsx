// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { SeoSiteBots } from './BotTraffic.js';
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

type Page = Readonly<{ source: 'traces' | 'script'; rows: readonly ReturnType<typeof row>[]; hasMore: boolean }>;

/** The Home's Actions answer at the host boundary; `read` gives each page of the bot read. */
async function mountBots(read: (offset: number) => Page, openDeployment = vi.fn(async () => {})) {
  const inputs: unknown[] = [];
  mounted = await mountSeo(() => <SeoSiteBots address={address} since={SINCE} until={UNTIL} />, {
    openDeployment,
    executeAction: async ({ action, input }: { action: unknown; input?: unknown }) => {
      if (action === 'deployments.environments.get')
        return { ok: true, environment: { telemetryPlacement: 'hosted' } } as JsonValue;
      if (action !== 'deployments.environments.analytics.query') throw new PluginError({ code: 'unexpected_action' });
      const query = input as { operation: string; input: { offset: number } };
      expect(query.operation).toBe('botTraffic');
      inputs.push(query.input);
      return { ok: true, result: read(query.input.offset) } as unknown as JsonValue;
    },
  });
  return { page: mounted, inputs, openDeployment };
}

const group = (page: MountedSeo, id: string) => page.byTestId(`seo-bots-${id}`)?.textContent;

describe('Bots that visited', () => {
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
      source: 'script', hasMore: false, rows: [row(TODAY, 'googlebot', 'traditional_search', 9)],
    }));
    await vi.waitFor(() => expect(group(page, 'search')).toContain('9page views'));
    expect(group(page, 'ai')).toContain('None seen in these 28 days.');
    expect(page.byTestId('seo-bots-source')?.textContent).toContain('Most AI crawlers don\'t, so they are missing here.');
    await page.pressByName('Open Telemetry');
    expect(openDeployment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ request: { ...address, tab: 'telemetry' } }));
  });

  it.each([
    ['traces', 'No bot is in the request traces of the last 28 days.'],
    ['script', "No bot ran the page's script in the last 28 days."],
  ] as const)('says in words that no bot came when %s hold none, without an empty chart', async (source, line) => {
    const { page } = await mountBots(() => ({ source, rows: [], hasMore: false }));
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
