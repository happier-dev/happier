import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

afterEach(standardCleanup);

const { MachineScheduledList } = await import('./MachineScheduledList');
const { t } = await import('@/text');

describe('Machine → Scheduled (lab mSched; MACH-SCHEDULED-READ-1112)', () => {
  it.each(['read', 'observation'] as const)('keeps scheduled jobs visible and qualifies their retained %s failure', async (failure) => {
    const screen = await renderScreen(<MachineScheduledList machineName="machine" onRefresh={() => {}} onMore={() => {}}
      state={{ status: failure === 'read' ? 'error' : 'ready', snapshot: {
        kind: 'snapshot', revision: 3, nextOffset: null, sources: [{ source: 'cron:user', kind: 'available', totalJobs: 1,
          jobs: [{ id: 'daily', name: 'Backup', schedule: 'daily' }],
          ...(failure === 'observation' ? { observation: { kind: 'unavailable' as const, reason: 'watch_native_EACCES' } } : {}),
        }],
      } }} />);
    expect(screen.findByTestId('machine-scheduled.job.daily')).not.toBeNull();
    expect(screen.findByTestId(failure === 'read' ? 'machine-scheduled.stale' : 'machine-scheduled.source.cron:user.unavailable')).not.toBeNull();
    expect(screen.findByTestId('machine-scheduled.empty')).toBeNull();
    expect(screen.findByTestId('machine-scheduled.source.cron:user.none')).toBeNull();
  });

  it('draws one sheet of jobs with their source, leaves empty sources out, says an unreadable source once, and pages', async () => {
    const onMore = vi.fn();
    const screen = await renderScreen(
      <MachineScheduledList
        machineName="hetzner-fsn1"
        onRefresh={() => {}}
        onMore={onMore}
        state={{
          status: 'ready',
          snapshot: {
            kind: 'snapshot',
            revision: 3,
            nextOffset: 4,
            sources: [
              {
                source: 'cron:/etc/crontab',
                kind: 'available',
                totalJobs: 1,
                jobs: [
                  {
                    id: 'cron:/etc/crontab:12',
                    name: 'root',
                    schedule: '17 * * * *',
                  },
                ],
              },
              {
                source: 'cron:user',
                kind: 'available',
                totalJobs: 0,
                jobs: [],
              },
              {
                source: 'systemd:timers',
                kind: 'available',
                totalJobs: 17,
                jobs: [
                  {
                    id: 'systemd:apt-daily.timer',
                    name: 'apt-daily.timer',
                    schedule: 'daily',
                  },
                ],
              },
              {
                source: 'launchd',
                kind: 'unavailable',
                reason: 'not_supported',
              },
            ],
          },
        }}
      />,
    );
    expect(
      screen.findByTestId('machine-scheduled.job.cron:/etc/crontab:12'),
    ).not.toBeNull();
    // A cron line reads as its sentence; a systemd spec stays as written.
    expect(screen.getTextContent()).not.toContain('17 * * * *');
    expect(screen.getTextContent()).toContain('daily');
    // An empty source adds nothing; an unreadable one says so on its own row and the others still show.
    expect(screen.getTextContent()).not.toContain(t('machineScheduled.userCrontab'));
    expect(
      screen.findByTestId('machine-scheduled.source.launchd.unavailable'),
    ).not.toBeNull();
    // A source with more jobs than shown offers the next page.
    await screen.pressByTestIdAsync('machine-scheduled.more');
    expect(onMore).toHaveBeenCalledOnce();
    expect(screen.getTextContent()).toContain(t('machineScheduled.sheetDescription', { machine: 'hetzner-fsn1' }));
  });

  it('leads each job with when it runs, then whose it is and where it was read', async () => {
    const { Item } = await import('@/components/ui/lists/Item');
    const { formatCronSentence } = await import('@/components/workflows/triggers/formatTriggerSummary');
    const screen = await renderScreen(<MachineScheduledList machineName="machine" onRefresh={() => {}} onMore={() => {}}
      state={{ status: 'ready', snapshot: { kind: 'snapshot', revision: 1, nextOffset: null, sources: [
        { source: 'cron:/etc/crontab', kind: 'available', totalJobs: 2, jobs: [
          { id: 'nightly', name: 'root', schedule: '30 3 * * *' },
          { id: 'paused', name: 'root', schedule: '17 * * * *', enabled: false },
        ] },
      ] } }} />);
    const row = (id: string) => screen.findAllByType(Item).find((node) => node.props.testID === `machine-scheduled.job.${id}`)!;
    expect(row('nightly').props.title).toBe(formatCronSentence('30 3 * * *'));
    expect(row('nightly').props.subtitle).toBe(`root · ${t('machineScheduled.systemCrontab')}`);
    expect(row('paused').props.title).toBe(`${formatCronSentence('17 * * * *')} · ${t('machineScheduled.off')}`);
  });

  it('says first what it could not read, however many jobs it did read', async () => {
    const jobs = Array.from({ length: 8 }, (_, hour) => ({ id: `job-${hour}`, name: 'root', schedule: `0 ${hour} * * *` }));
    const screen = await renderScreen(<MachineScheduledList machineName="machine" onRefresh={() => {}} onMore={() => {}}
      state={{ status: 'ready', snapshot: { kind: 'snapshot', revision: 1, nextOffset: null, sources: [
        { source: 'cron:/etc/crontab', kind: 'available', totalJobs: 8, jobs },
        { source: 'cron:user', kind: 'available', totalJobs: 0, jobs: [], observation: { kind: 'unavailable' as const, reason: 'watch_native_EACCES' } },
      ] } }} />);
    const text = screen.getTextContent();
    expect(text).toContain(t('machineScheduled.userCrontab'));
    expect(text.indexOf(t('machineScheduled.userCrontab'))).toBeLessThan(text.indexOf(t('machineScheduled.systemCrontab')));
  });

  it('says an unreadable source with no jobs once, never also as none', async () => {
    const screen = await renderScreen(
      <MachineScheduledList machineName="m" onRefresh={() => {}} onMore={() => {}} state={{ status: 'ready', snapshot: {
        kind: 'snapshot', revision: 1, nextOffset: null, sources: [{ source: 'cron:user', kind: 'available', totalJobs: 0, jobs: [],
          observation: { kind: 'unavailable' as const, reason: 'watch_native_EACCES' } }] } }} />,
    );
    const text = screen.getTextContent();
    expect(text.split(t('machineScheduled.sourceUnavailable')).length - 1).toBe(1);
    expect(screen.findByTestId('machine-scheduled.empty')).toBeNull();
    expect(screen.findByTestId('machine-scheduled.source.cron:user.none')).toBeNull();
  });

  it('says why nothing could be read and offers to read again', async () => {
    const onRefresh = vi.fn();
    const screen = await renderScreen(
      <MachineScheduledList
        machineName="hetzner-fsn1"
        onRefresh={onRefresh}
        onMore={() => {}}
        state={{
          status: 'error',
          snapshot: null,
          errorCode: 'machine_unreachable',
        }}
      />,
    );
    await screen.pressByTestIdAsync('machine-scheduled.error.retry');
    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
