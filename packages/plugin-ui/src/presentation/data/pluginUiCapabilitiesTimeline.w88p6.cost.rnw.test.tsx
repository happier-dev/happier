import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { countPackageArrayCalls, mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  describeHappierReach,
  type HappierWhereItsOnLabels,
  type HappierWhereItsOnNames,
  type HappierWhereItsOnProjectionRow,
} from '../capabilities/whereItsOn.js';
import {
  HappierWhereItsOnControl,
  type HappierWhereItsOnControlLabels,
  type HappierWhereItsOnHost,
  type HappierWhereItsOnPlaces,
  type HappierWhereItsOnState,
} from '../capabilities/WhereItsOnControl.js';
import { IntervalTimeline, type IntervalTimelineInterval } from './IntervalTimeline.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const LABELS: HappierWhereItsOnLabels = {
  where: {
    onEverywhere: () => 'On everywhere',
    everywhere: () => 'Everywhere',
    off: () => 'Off',
    only: ({ agent, place }) => `Only ${agent ?? place ?? ''}`,
    on: ({ agent, place }) => `on ${agent ?? place ?? ''}`,
    except: ({ agent, place }) => `except ${agent ?? place ?? ''}`,
    exceptions: (count) => `${count} exceptions`,
    more: (count) => `${count} more`,
    effect: {
      everywhereOn: () => 'On everywhere',
      everywhereOff: () => 'Off everywhere',
      agentNever: () => 'Never',
      agentEverywhereOn: () => 'Always on',
      machineOn: () => 'On machine',
      machineOff: () => 'Off machine',
      projectOn: () => 'On project',
      projectOff: () => 'Off project',
      folderOn: () => 'On folder',
      folderOff: () => 'Off folder',
      agentAtOn: ({ agent, place }) => `${agent} on ${place}`,
      agentAtOff: ({ agent, place }) => `${agent} off ${place}`,
    },
    available: ({ agents, machines }) => `Available to ${agents} on ${machines}`,
    availableNowhere: () => 'Available nowhere',
    offlineNote: (machine) => `${machine} offline`,
    offlineNoteMany: (count) => `${count} machines offline`,
    cantTake: (agent) => `${agent} cannot take`,
    cantTakeCount: (count) => `${count} agents cannot take`,
    moreMachines: (count) => `${count} more machines`,
  },
  joinList: (parts) => parts.join(', '),
};

const CONTROL_LABELS: HappierWhereItsOnControlLabels = {
  ...LABELS,
  control: {
    title: () => 'Where it is on',
    description: () => 'Reach rules',
    on: () => 'On',
    off: () => 'Off',
    turnedOnIn: () => 'Turned on in',
    except: () => 'Except',
    nowhereYet: () => 'Nowhere yet',
    addException: () => 'Add exception',
    addPlace: () => 'Add place',
    menuAgent: () => 'Agent',
    menuAgentEverywhere: () => 'Agent everywhere',
    menuMachine: () => 'Machine',
    menuProject: () => 'Project',
    menuProjectEverywhere: () => 'Project everywhere',
    offline: () => 'offline',
    unknown: () => 'unknown',
    machineCount: (count) => `${count} machines`,
    allAgents: () => 'All agents',
    agentOnly: (agent) => `${agent} only`,
    whichAgents: (place) => `Which agents on ${place}`,
    remove: (target) => `Remove ${target}`,
    staysOff: (agents) => `${agents} stay off`,
    change: () => 'Change',
    changeFailed: () => 'Failed',
    checking: () => 'Checking',
    tryAgain: () => 'Try again',
  },
};

const NAMES: HappierWhereItsOnNames = {
  agentName: (id) => `Agent ${id}`,
  agentNames: (ids) => ids.map((id) => `Agent ${id}`),
  machineName: (id) => `Machine ${id}`,
  projectName: (id) => `Project ${id}`,
  folderLabel: (m, root) => `${root} on ${m}`,
};

describe('W9 whereItsOn & WhereItsOnControl cost contracts', () => {
  it('describeHappierReach runs in linear O(R*A) without Array.includes scans or duplicate agentTakes calls', () => {
    const machineCount = 80;
    const agentCount = 40;
    const machines = Array.from({ length: machineCount }, (_, m) => ({
      machineId: `m-${m}`,
      online: m % 5 !== 0,
    }));
    const projection: HappierWhereItsOnProjectionRow[] = machines.map((machine, m) => ({
      machineId: machine.machineId,
      projectKey: `proj-${m % 10}`,
      agents: Array.from({ length: agentCount }, (_, a) => ({
        agentId: `a-${a}`,
        enabled: true,
      })),
    }));

    const agentTakes = vi.fn((agentId: string) => (agentId.endsWith('0') ? 'none' : 'full'));
    const includesSpy = vi.spyOn(Array.prototype, 'includes');
    try {
      const result = describeHappierReach(projection, machines, NAMES, agentTakes, 'skill', LABELS);
      expect(result.onlineMachineNames).toHaveLength(64);
      expect(result.availableAgentIds).toHaveLength(36);
      expect(result.notes).toHaveLength(2); // 1 offline summary + 1 count: the approved >=4 unsupported-agent rule folds their names.

      // Cost contract: 0 Array.includes scans (HEAD runs thousands) and at most 1 agentTakes call per unique agentId.
      expect(includesSpy.mock.calls.length).toBe(0);
      expect(agentTakes.mock.calls.length).toBe(agentCount);
    } finally {
      includesSpy.mockRestore();
    }
  });

  it('WhereItsOnControl avoids building closed disclosure body / addGroups and avoids O(R^2) staysOff scans when open', () => {
    const ruleCount = 120;
    const machineCount = 100;
    const projectCount = 100;
    const agentIds = Array.from({ length: 30 }, (_, i) => `a-${i}`);
    const places: HappierWhereItsOnPlaces = {
      agentIds,
      machines: Array.from({ length: machineCount }, (_, i) => ({
        machineId: `m-${i}`,
        name: `Machine ${i}`,
        online: true,
      })),
      projects: Array.from({ length: projectCount }, (_, i) => ({
        projectKey: `p-${i}`,
        name: `Project ${i}`,
        machineCount: 2,
      })),
    };
    const state: HappierWhereItsOnState = {
      everywhere: 'off',
      rules: [
        ...Array.from({ length: 10 }, (_, i) => ({
          place: { t: 'allMachines' as const },
          agentId: `a-${i}`,
          on: false,
        })),
        ...Array.from({ length: ruleCount }, (_, i) => ({
          place: { t: 'machine' as const, machineId: `m-${i % machineCount}` },
          on: true,
        })),
      ],
    };

    let disclosureOnExpandedChange: ((expanded: boolean) => void) | null = null;
    const ruleRendererSpy = vi.fn(({ testID }: Readonly<{ testID: string }>) => <div data-testid={testID} />);
    const host: HappierWhereItsOnHost = {
      Section: ({ children, testID }) => <div data-testid={testID}>{children}</div>,
      Disclosure: ({ expanded, onExpandedChange, title, children, testID }) => {
        disclosureOnExpandedChange = onExpandedChange;
        return (
          <div data-testid={testID}>
            <button data-testid={`${testID}:toggle`} onClick={() => onExpandedChange(!expanded)}>{title}</button>
            {children}
          </div>
        );
      },
      Everywhere: ({ testID }) => <div data-testid={testID} />,
      RuleList: ({ children }) => <div>{children}</div>,
      GroupLabel: ({ title }) => <div>{title}</div>,
      Rule: ruleRendererSpy as unknown as HappierWhereItsOnHost['Rule'],
      RemoveButton: ({ testID }) => <button data-testid={testID} />,
      AddMenu: ({ testID, groups }) => <div data-testid={testID} data-count={groups.reduce((s, g) => s + g.items.length, 0)} />,
      AgentSelect: ({ testID }) => <div data-testid={testID} />,
      ConsequenceRow: ({ children, testID }) => <div data-testid={testID}>{children}</div>,
      ErrorLine: ({ testID }) => <div data-testid={testID} />,
      Text: ({ children, testID }) => <span data-testid={testID}>{children}</span>,
      PlaceGlyph: () => <span />,
      AgentMark: () => <span />,
      AgentNames: ({ testID }) => <span data-testid={testID} />,
      hasAgentMark: () => false,
    };

    const someSpy = vi.spyOn(Array.prototype, 'some');
    const mount = mountThroughReactNativeWeb(
      <HappierWhereItsOnControl
        kind="skill"
        state={state}
        status="ready"
        places={places}
        onIntent={async () => ({ ok: true })}
        presentation="section"
        testID="wio"
        names={NAMES}
        labels={CONTROL_LABELS}
        host={host}
      />,
    );

    try {
      // Closed disclosure must not execute ruleRow or addGroups O((A+M+P)*R) scans.
      expect(someSpy.mock.calls.length).toBeLessThan(10);

      // Expand disclosure and verify O(R) staysOff + addGroups (HEAD runs >1,400 Array.some scans).
      someSpy.mockClear();
      expect(disclosureOnExpandedChange).not.toBeNull();
      const toggle = mount.container.querySelector('[data-testid="wio:disclosure:toggle"]') as HTMLButtonElement;
      act(() => {
        toggle.click();
      });
      expect(mount.container.querySelector('[data-testid="wio:body"]')).not.toBeNull();
      expect(someSpy.mock.calls.length).toBeLessThan(30);
    } finally {
      someSpy.mockRestore();
      mount.unmount();
    }
  });
});

describe('W10 IntervalTimeline lane packing & selection memoization cost contract', () => {
  it('packs dense overlapping intervals without O(S*T) linear tracks.find scans and does not repack lanes on selection changes', () => {
    const S = 180;
    // Construct 180 overlapping runs on one lane so packing needs many tracks.
    const intervals: IntervalTimelineInterval[] = Array.from({ length: S }, (_, i) => ({
      id: `run-${i}`,
      label: `Run ${i}`,
      lane: 'machine-dense',
      start: i * 5,
      end: i * 5 + 300,
    }));

    const origFind = Array.prototype.find;
    let timelineFindCalls = 0;
    const findSpy = vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], ...args: Parameters<typeof origFind>) {
      if (this === intervals || (this.length > 0 && typeof this[0] === 'object' && this[0] !== null && ('members' in this[0] || 'start' in this[0]))) {
        timelineFindCalls += 1;
      }
      return origFind.apply(this, args);
    });
    const sorts = countPackageArrayCalls('sort');
    const mount = mountThroughReactNativeWeb(
      <IntervalTimeline
        theme={theme}
        label="Dense Runs"
        layout="lanes"
        size="full"
        testID="dense-tl"
        geometry={{ width: 900, height: 2400 }}
        domain={{ start: 0, end: 1300 }}
        ticks={[200, 400, 600, 800, 1000]}
        intervals={intervals}
      />,
    );

    try {
      // Exact parity: lane renders packed tracks and intervals.
      expect(mount.container.querySelector('[data-testid="dense-tl-lane-0"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="dense-tl-interval-run-0"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="dense-tl-interval-run-179"]')).not.toBeNull();

      // Cost contract 1: packIntervalLanes & IntervalTimeline must NOT call Array.find on tracks/intervals (HEAD calls 181+ times).
      expect(timelineFindCalls).toBe(0);

      // Cost contract 2: selecting intervals (clicking 3 different runs) must NOT re-sort/re-pack lanes or ticks or linear-scan intervals.
      expect(sorts.count()).toBeGreaterThan(0); // Packing sorted once: the counter sees the timeline's own sorts.
      sorts.reset();
      timelineFindCalls = 0;
      for (const id of ['run-0', 'run-50', 'run-120']) {
        const btn = mount.container.querySelector(`[data-testid="dense-tl-select-${id}"]`) as HTMLElement | null;
        expect(btn).not.toBeNull();
        act(() => {
          btn!.click();
        });
      }
      expect(mount.container.querySelector('[data-testid="dense-tl-readout"]')?.textContent).toContain('Run 120');
      expect(sorts.count()).toBe(0);
      expect(timelineFindCalls).toBe(0);
    } finally {
      findSpy.mockRestore();
      sorts.restore();
      mount.unmount();
    }
  });
});
