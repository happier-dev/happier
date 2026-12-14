import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { parse } from 'yaml';

test('nightly dev schedule avoids top-of-hour GitHub Actions load', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
    on?: {
      schedule?: Array<{ cron?: string }>;
    };
  };

  const schedules = workflow.on?.schedule ?? [];
  assert.ok(schedules.length > 0, 'release.yml should define the nightly dev schedule');

  for (const schedule of schedules) {
    const cron = String(schedule.cron ?? '').trim();
    const [minute] = cron.split(/\s+/);
    assert.notEqual(minute, '0', `scheduled workflow cron should avoid minute 0: ${cron}`);
  }
});

// Every workflow shares one hosted-runner pool, so a nightly suite that starts first makes the release queue.
test('the nightly dev release starts hours before the heavy nightly suites', () => {
  const minuteOfDay = (file: string) => {
    const workflow = parse(readFileSync(`.github/workflows/${file}`, 'utf8')) as { on: { schedule: Array<{ cron: string }> } };
    const [minute, hour] = workflow.on.schedule[0].cron.split(/\s+/).map(Number);
    return hour * 60 + minute;
  };
  const release = minuteOfDay('release.yml');
  for (const file of ['tests.yml', 'nightly-v0-3-journeys.yml', 'extended-db-tests.yml', 'stress-tests.yml', 'nightly-alpha.yml']) {
    assert.ok(minuteOfDay(file) - release >= 180, `${file} must leave the release its runners`);
  }
});

test('the scheduled full UI E2E run has one owner', () => {
  const extended = parse(readFileSync('.github/workflows/extended-db-tests.yml', 'utf8')) as { jobs: Record<string, { uses?: string }> };
  assert.deepEqual(Object.values(extended.jobs).filter((job) => job.uses?.endsWith('/tests.yml')), []);
});
