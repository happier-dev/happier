import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageAgentRiver } from './UsageAgentsCharts.js';

describe('UsageAgentRiver cost contracts (W53-E)', () => {
  it('ranks and renders 24 agents x 52 weeks in linear O(W*M) share reads instead of O(M^2 log M * W) comparator scans', () => {
    const agentCount = 24;
    const weekCount = 52;
    const agents = Array.from({ length: agentCount }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      shortName: `A${i}`,
      color: `#${String((i * 17 + 16) % 256).padStart(2, '0')}6699`,
    }));

    let shareElementReads = 0;
    const weeks = Array.from({ length: weekCount }, (_, w) => {
      const rawShares = agents.map((agent, i) => ({
        agentId: agent.id,
        share: ((i + 1) / ((agentCount * (agentCount + 1)) / 2)),
      }));
      const proxiedShares = new Proxy(rawShares, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/u.test(prop)) {
            shareElementReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return {
        start: `W${w}`,
        end: `W${w}-end`,
        partial: false,
        total: 100 + w * 5,
        shares: proxiedShares,
      };
    });

    const chart = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(_datum, visual) => <>{visual}</>}>
        <UsageAgentRiver
          theme={theme}
          paint={{ accent: '#007aff', paper: '#fff', dark: false }}
          agents={agents}
          width={720}
          label="Agent mix"
          testID="river"
          model={{ width: 'amount', weeks }}
          labels={{
            week: String,
            partialWeek: String,
            inline: (name, share) => `${name} ${Math.round(share * 100)}%`,
            caption: '',
            unknownAgent: 'Unknown',
            values: {
              show: 'Values',
              hide: 'Hide',
              weekColumn: 'Week',
              totalColumn: 'Total',
              formatTotal: String,
              percent: (share) => `${Math.round(share * 100)}%`,
            },
          }}
        />
      </ChartInteractionProvider>,
    );
    try {
      // 24 agents * 52 weeks = 1,248 share entries. Linear indexing reads each share entry once (~1,248 reads),
      // whereas the O(M^2 log M * W) sort comparator scanned > 100,000 entries.
      expect(shareElementReads).toBeLessThanOrEqual(agentCount * weekCount * 3);
      expect(chart.container.querySelectorAll('svg path').length).toBeGreaterThanOrEqual(agentCount);
    } finally {
      chart.unmount();
    }
  });
});
