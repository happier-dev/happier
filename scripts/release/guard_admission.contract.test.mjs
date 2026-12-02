import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const directory = resolve(root, '.github/workflows');
const workflows = Object.fromEntries(readdirSync(directory).filter(file => /\.ya?ml$/.test(file))
  .map(file => [file, YAML.parse(readFileSync(resolve(directory, file), 'utf8'))]));
function needs(job) { return Array.isArray(job?.needs) ? job.needs : job?.needs ? [job.needs] : []; }
function admitted(file, id, seen = new Set()) {
  const key = `${file}/${id}`;
  if (seen.has(key)) return false;
  seen = new Set([...seen, key]);
  const job = workflows[file]?.jobs?.[id];
  if (!job) return false;
  if (job.steps?.some(step => step.uses === './.github/actions/release-actor-guard'
    && step.if === undefined && step['continue-on-error'] !== true)) return true;
  const dependencies = needs(job);
  if (/\b(?:always|cancelled|failure)\s*\(/.test(job.if ?? '')) {
    if (String(job.if).includes('||')) return false;
    return [...String(job.if).matchAll(/needs\.([\w-]+)\.result\s*==\s*'success'/g)]
      .some(([, dependency]) => dependencies.includes(dependency) && admitted(file, dependency, seen));
  }
  return dependencies.some(dependency => admitted(file, dependency, seen));
}
test('channel execution consumes root release actor admission', () => {
  const channel = workflows['release-channel.yml'];
  assert.deepEqual(Object.keys(channel.on), ['workflow_call']);
  assert.equal(channel.jobs.release_actor_guard, undefined, 'channel must not repeat root actor authorization');
  const callers = Object.entries(workflows).flatMap(([file, workflow]) => Object.entries(workflow.jobs ?? {})
    .filter(([, job]) => job.uses === './.github/workflows/release-channel.yml')
    .map(([id]) => ({ file, id })));
  assert.ok(callers.length > 0);
  for (const { file, id } of callers) {
    assert.equal(file, 'release.yml', 'only the guarded release dispatcher owns channel calls');
    assert.equal(admitted(file, id), true, `${file}/${id} must require successful actor admission`);
  }
});
test('direct release entry retains trusted-ref and actor admission', () => {
  const entry = workflows['release.yml'];
  assert.ok(entry.on.workflow_dispatch);
  assert.ok(entry.jobs.trusted_ref_guard);
  assert.equal(admitted('release.yml', 'source_validation'), true);
});
