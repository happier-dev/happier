import { describe, expect, it } from 'vitest';
import { createAgentDisplayColors, getNeutralAgentIdentityColor } from '@happier-dev/agents/presentation';
import { readPublicProfileAgentPopulation, type PublicProfileSnapshotV1 } from '@happier-dev/protocol/account/publicProfile';
import type { PublicProfileContextV1 } from '@happier-dev/protocol/account/publicProfilePublication';

import { compileWidgetAreaPublicProfileLayoutV1, WidgetAreaLayoutV1Schema } from '@happier-dev/protocol/widgets';
import { createPublicProfileWidgetAreaPresetsV1 } from '@happier-dev/protocol/widgets/publicProfileWidgetPresetsV1';

import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';
import { formatUsageCalendarPeriod } from '@/sync/domains/usage/usageCalendarPresentation';
import { createPublicProfileAgentColor, publicProfilePageLabels } from './publicProfilePresentation';

const context: PublicProfileContextV1 = {
  handle: 'ada',
  identity: { name: 'Ada' },
  service: null,
  urls: null,
};
const snapshot = {
  v: 1,
  computedAtMs: Date.UTC(2026, 9, 30),
  coverage: { status: 'complete_for_supplied_facts', method: 'runtime' },
  period: {
    startMs: Date.UTC(2026, 8, 30),
    endMs: Date.UTC(2026, 9, 30),
    timeZoneOffsetMinutes: 0,
  },
  fieldCoverage: {},
  facts: {},
} as const satisfies PublicProfileSnapshotV1;

describe('publicProfilePageLabels', () => {
  it('leaves the handle in the title alone when no display name is shared', () => {
    expect(publicProfilePageLabels({ ...context, identity: {} }, snapshot, null, '90days').identityLine).toBe('');
    expect(publicProfilePageLabels(context, snapshot, null, '90days').identityLine).toBe('@ada');
  });
  it('pairs the supporter badge with current recurring tenure from the profile', () => {
    const supporter = { sinceYear: 2024, recurring: { sinceMonthMs: Date.UTC(2026, 8, 1), months: 1 } };
    const labels = publicProfilePageLabels({ ...context, identity: { ...context.identity, supporter } }, snapshot, null, '90days');
    expect(labels.supporter).toEqual({ label: 'Supporter', tenure: 'Supporting for 1 month · since September 2026' });
    expect(publicProfilePageLabels(context, snapshot, null, '90days').supporter).toBeUndefined();
  });
  it('names the period the owner chose, not a fixed one', () => {
    expect(
      publicProfilePageLabels(context, snapshot, null, '30days').periodTitle,
    ).toBe(formatUsageCalendarPeriod({ relative: '30days' }));
    expect(
      publicProfilePageLabels(context, snapshot, null, 'year').periodTitle,
    ).toBe(formatUsageCalendarPeriod({ relative: 'year' }));
  });

  it('names the page’s blocks in the reader’s language, whichever language they were placed in, and keeps a person’s own name', async () => {
    const language = getPreferredLanguage();
    try {
      await preloadTranslationsForSettings('de');
      setPreferredLanguageFromSettings('de');
      const items = [...createPublicProfileWidgetAreaPresetsV1()[0]!.items,
        ...[undefined, 'Crew notes'].map((displayName, index) => ({ kind: 'widget' as const, instance: { v: 1 as const, id: `added-${index}`,
          definition: { kind: 'builtin' as const, id: 'usage_daily' }, bindings: {}, ...(displayName ? { displayName } : {}) } }))];
      const layout = await compileWidgetAreaPublicProfileLayoutV1(WidgetAreaLayoutV1Schema.parse({ v: 1, items, surface: { serverId: 'home', accountId: 'owner',
        owner: { kind: 'corePage', pageId: 'public-profile', area: 'main' } } }), { resolveDefinition: () => null, resolveInstalledView: () => null });
      const { blockTitle } = publicProfilePageLabels(context, snapshot, null, '90days');
      expect(layout.items.map(item => item.kind === 'widget' ? blockTitle?.(item) : null)).toEqual([t('publicIdentity.blocks.totals'),
        t('publicIdentity.blocks.sky'), t('publicIdentity.blocks.crew'), t('publicIdentity.blocks.planet'), t('usage.widgets.usage_daily'), 'Crew notes']);
      expect(t('usage.widgets.usage_daily')).toBe('Nutzung im Zeitverlauf');
    } finally {
      setPreferredLanguageFromSettings(language);
    }
  });

  it('says on the period line that the page is still being prepared until its snapshot exists', () => {
    expect(publicProfilePageLabels(context, null, null, '90days', 'Preparing your page…').periodDetail).toBe('Preparing your page…');
    expect(publicProfilePageLabels(context, snapshot, null, '90days', 'Preparing your page…').periodDetail)
      .not.toContain('Preparing');
  });
});

// USAGE-ACCEPT 1121 #2 across the owner preview and the visitor page: the server ranks the same published facts.
describe('createPublicProfileAgentColor', () => {
  const coverage = { status: 'partial', method: 'runtime' } as const;
  const facts = { agentMix: [
    { agentId: 'muse', share: 0.5, coverage }, { agentId: 'acme-one', share: 0.3, coverage }, { agentId: 'acme-three', share: 0.2, coverage },
  ] } satisfies PublicProfileSnapshotV1['facts'];
  for (const theme of [
    { dark: false, colors: { text: { link: '#2BACCC', primary: '#18171C', secondary: '#6c6c70' }, surface: { base: '#FFFFFF' } } },
    { dark: true, colors: { text: { link: '#9EB9FF', primary: '#EFEFEF', secondary: '#8A817C' }, surface: { base: '#1B1919' } } },
  ] as const) {
    it(`draws the published Agents in the visitor page's ranked colours (${theme.dark ? 'dark' : 'light'})`, () => {
      const preview = createPublicProfileAgentColor(theme, facts);
      const visitor = createAgentDisplayColors({ dark: theme.dark, population: readPublicProfileAgentPopulation(facts), overflow: () => 'ramp' });
      const ids = facts.agentMix.map(row => row.agentId);
      expect(ids.map(preview)).toEqual(ids.map(visitor));
      expect(new Set([...ids.map(preview), getNeutralAgentIdentityColor(theme)]).size).toBe(4);
    });

    it(`keeps both overflow Agents distinguishable in the preview (${theme.dark ? 'dark' : 'light'})`, () => {
      const ids = ['codex', ...Array.from({ length: 7 }, (_, index) => `company-assistant-${index}`)];
      const agentMix = ids.map((agentId, index) => ({ agentId, share: (ids.length - index) / 36, coverage }));
      const color = createPublicProfileAgentColor(theme, { agentMix });
      expect(color(ids[6]!)).not.toBe(color(ids[7]!));
    });
  }
});
