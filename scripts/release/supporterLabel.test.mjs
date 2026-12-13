import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import YAML from 'yaml';

const workflowUrl = new URL('../../.github/workflows/supporter-label.yml', import.meta.url);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function replay({ eventName, feed, number = 42 }) {
  const workflow = YAML.parse(await readFile(workflowUrl, 'utf8'));
  const script = workflow.jobs.label.steps[0].with.script;
  const mutations = [];
  const fetches = [];
  const context = {
    repo: { owner: 'happier-dev', repo: 'happier' },
    issue: { number },
    eventName,
    payload: {
      action: 'opened',
      sender: { login: 'Opted-In-Author' },
      issue: { body: 'Pretend login: some-other-author' },
      pull_request: { title: 'Pretend login: some-other-author' },
    },
  };
  const github = { rest: { issues: { addLabels: async (target) => mutations.push(target) } } };
  const fetch = async (url) => {
    fetches.push(url);
    return feed();
  };
  const result = await new AsyncFunction('github', 'context', 'fetch', script)(github, context, fetch)
    .then(() => null, (error) => error);
  return { workflow, mutations, fetches, result };
}

test('opening an issue or fork PR adds only the supporter label using the opted-in sender', async () => {
  for (const eventName of ['issues', 'pull_request_target']) {
    const observed = await replay({
      eventName,
      feed: () => Response.json({ schemaVersion: 1, githubLabels: ['opted-in-author'] }),
    });
    assert.equal(observed.result, null);
    assert.deepEqual(observed.workflow.on, { issues: { types: ['opened'] }, pull_request_target: { types: ['opened'] } });
    assert.equal(observed.workflow.jobs.label.if, "github.repository == 'happier-dev/happier'");
    assert.deepEqual(observed.fetches, ['https://stats.happier.dev/supporters.json']);
    assert.deepEqual(observed.mutations, [{ owner: 'happier-dev', repo: 'happier', issue_number: 42, labels: ['supporter'] }]);
  }
});

test('the public wall and issue body do not substitute for GitHub consent', async () => {
  const observed = await replay({
    eventName: 'issues',
    feed: () => Response.json({
      schemaVersion: 1,
      entries: [{ name: 'Opted-In-Author' }],
      githubLabels: ['some-other-author', 'opted-in-author-other'],
    }),
  });
  assert.equal(observed.result, null);
  assert.deepEqual(observed.mutations, []);
});

test('unavailable or malformed consent data produces no label mutation', async () => {
  for (const feed of [
    () => new Response(null, { status: 503 }),
    () => new Response('invalid json'),
    () => Response.json({ schemaVersion: 2, githubLabels: ['opted-in-author'] }),
    () => Response.json({ schemaVersion: 1, githubLabels: ['opted-in-author', {}] }),
  ]) {
    const observed = await replay({ eventName: 'pull_request_target', feed });
    assert(observed.result instanceof Error);
    assert.deepEqual(observed.mutations, []);
  }
});
