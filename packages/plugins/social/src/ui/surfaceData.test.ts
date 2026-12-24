import { expect, it } from 'vitest';
import { automationProject, scheduleProjects, type HistoryRow } from './surfaceData.js';

const row = (project: NonNullable<HistoryRow['automation']>['project'], scheduledAt: number) =>
  ({ scheduledAt, automation: { project } }) as HistoryRow;

it('offers only projects on a computer, not one a Home starts in the cloud', () => {
  const cloud = { directory: '~', sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } } as const;
  const computer = { machineId: 'laptop', directory: '/work/site' };
  expect(automationProject(row(cloud, 2).automation)).toBeUndefined();
  expect(scheduleProjects([row(cloud, 2), row(computer, 1)])).toEqual([computer]);
});
