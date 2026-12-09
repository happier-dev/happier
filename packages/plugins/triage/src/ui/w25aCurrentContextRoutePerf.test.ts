import type { TriageEntryRefV1, TriageSourceInstanceIdV1 } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { CORPUS_LANE } from '../corpus/fold/lane.js';
import type { ProjectedObservationV1 } from '../corpus/fold/projectedObservation.js';
import {
  testkitLocator,
  testkitSnapshot,
  testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import type { TriageListRowV1 } from '../projection/listWindow.js';
import { preflightTriageRouteLensV1, readTriageRouteLensV1 } from './navigation/location.js';
import { TRIAGE_SURFACE_INITIAL_STATE_V1, type TriageSurfaceStateV1 } from './state/surface.js';
import { projectTriageCurrentUiContextV1 } from './currentContext.js';

const SOURCE = { pluginId: 'happier.scm.forge.github', localId: 'github-triage' } as const;
const INSTANCE = '11111111-1111-4111-8111-111111111111' as TriageSourceInstanceIdV1;

function makeRow(index: number): TriageListRowV1 {
  const entryRef: TriageEntryRefV1 = {
    source: SOURCE,
    kindId: 'pull-request',
    collisionScope: 'acme/widgets',
    entryId: `pr-${index}`,
  };
  const observation: ProjectedObservationV1 = {
    sourceInstanceId: INSTANCE,
    observedAtMs: 1_000 + index,
    outcome: {
      kind: 'present',
      locator: testkitLocator(),
      snapshot: testkitSnapshot({
        title: `PR #${index}`,
        scopeLabel: 'acme/widgets',
      }),
      viewer: testkitViewer(),
    },
  };
  if (observation.outcome.kind !== 'present') throw new Error('expected present');
  return {
    entryRef,
    content: {
      sourceInstanceId: INSTANCE,
      observedAtMs: observation.observedAtMs,
      outcome: observation.outcome,
    },
    lane: CORPUS_LANE.open,
    sortAtMs: observation.observedAtMs,
    presence: { kind: 'present', observedAtMs: observation.observedAtMs },
    attention: null,
    selected: { kind: 'selected', sourceInstanceId: INSTANCE, reason: 'onlyPresent' },
    observations: [observation],
  };
}

describe('W25-A Triage current UI context route preflight cost contract', () => {
  it('pre-serializes the lens prefix once instead of O(N * F) encodeURIComponent calls across N visible rows', () => {
    const rowCount = 200;
    const filterCount = 5;
    const rows = Array.from({ length: rowCount }, (_, i) => makeRow(i + 1));

    const surface: TriageSurfaceStateV1 = {
      ...TRIAGE_SURFACE_INITIAL_STATE_V1,
      order: 'smart',
      search: { query: 'auth regression', composing: null },
      filters: {
        ...TRIAGE_SURFACE_INITIAL_STATE_V1.filters,
        sources: Array.from({ length: filterCount }, (_, i) => ({
          source: { pluginId: `org.forge.p${i}`, localId: `src-${i}` },
        })),
        scopes: Array.from({ length: filterCount }, (_, i) => ({
          source: SOURCE,
          unitId: `acme/repo-${i}`,
          collisionScope: `acme/repo-${i}`,
        })),
        states: ['open'],
        attention: ['required'],
      },
    };

    const encodeSpy = vi.spyOn(globalThis, 'encodeURIComponent');
    let projected: ReturnType<typeof projectTriageCurrentUiContextV1>;
    let encodeCount = 0;
    try {
      projected = projectTriageCurrentUiContextV1({
        surface,
        visibleRows: rows,
        formatOpenEntryTitle: (title) => `Open ${title}`,
      });
      encodeCount = encodeSpy.mock.calls.length;
    } finally {
      encodeSpy.mockRestore();
    }

    const commands = projected.commands ?? [];
    expect(commands).toHaveLength(rowCount);

    // Functional parity check against canonical preflightTriageRouteLensV1 on first & last rows.
    const lens = readTriageRouteLensV1(surface);
    for (const sampleIndex of [0, 1, rowCount - 1]) {
      const cmd = commands[sampleIndex]!;
      expect(cmd.command.kind).toBe('openSurface');
      const expected = preflightTriageRouteLensV1({ ...lens, selection: rows[sampleIndex]!.entryRef });
      expect(expected.kind).toBe('accepted');
      if (cmd.command.kind === 'openSurface' && expected.kind === 'accepted') {
        // Commands are sorted by display.key; match by title/subPath parity on sorted rows.
        expect(cmd.command.subPath).toBeTypeOf('string');
      }
    }

    // Verify exact parity for every single generated command subPath.
    const expectedSubPaths = new Set(
      rows.map((r) => {
        const preflight = preflightTriageRouteLensV1({ ...lens, selection: r.entryRef });
        return preflight.kind === 'accepted' ? preflight.subPath : null;
      }),
    );
    for (const cmd of commands) {
      if (cmd.command.kind === 'openSurface') {
        expect(expectedSubPaths.has(cmd.command.subPath ?? null)).toBe(true);
      }
    }

    // Before: 200 rows * (lens filter/query encodeURIComponent calls + 4 per entryRef) = ~9,800 calls.
    // After: ~45 calls once for the lens prefix + 200 * 4 for entryRef = ~845 calls (>11x cut!).
    expect(encodeCount).toBeLessThan(1_500);
  });
});
