import { expect, it } from 'vitest';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { MachineProvisionerOptionsResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';
import { PLUGIN } from './manifest.js';

/**
 * One E2B team, at its HTTP boundary (E2B OpenAPI 0.1.0, 2026-12-24): templates by name with their builds, and
 * sandboxes that take the size of the template they start from. A build runs until `finish` settles it.
 */
function team() {
  type Build = { buildID: string; status: 'waiting' | 'building' | 'ready' | 'error' };
  const templates = new Map<string, { templateID: string; name: string; builds: Build[]; size: unknown }>();
  const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
  const sandboxes: { templateID: string; managedId: string }[] = [];
  let waits = 0, onWait = () => {};
  const byId = (id: string) => [...templates.values()].find(template => template.templateID === id);
  const services = {
    connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { 'x-api-key': 'private-key' } }) },
    machineProvisioners: { waitForNativeObservation: async () => { waits++; if (waits > 20) throw new Error('waits without an end'); onWait(); } },
    http: { request: async (request: { url: string; method: string; body?: Uint8Array }) => {
      const path = new URL(request.url).pathname;
      const answer = (value: unknown, status = 200) => ({ finalUrl: request.url, status, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)) });
      const body = request.body ? JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown> : undefined;
      calls.push({ method: request.method, path, body });
      const [, buildsOf, buildId] = /^(?:\/v2)?\/templates\/([^/]+)\/builds\/([^/]+)/u.exec(path) ?? [];
      if (path === '/v3/templates') {
        const name = String(body!.name);
        const template = templates.get(name) ?? { templateID: `copy-${templates.size + 1}`, name, builds: [], size: { cpuCount: body!.cpuCount, memoryMB: body!.memoryMB } };
        templates.set(name, template);
        const build: Build = { buildID: `${template.templateID}-build-${template.builds.length + 1}`, status: 'waiting' };
        template.builds.unshift(build);
        return answer({ templateID: template.templateID, buildID: build.buildID, names: ['qa-team/' + name], public: false }, 202);
      }
      if (path.startsWith('/templates/aliases/')) {
        const template = templates.get(path.split('/').at(-1)!);
        return template ? answer({ templateID: template.templateID, public: false }) : answer({}, 404);
      }
      if (buildsOf) {
        const build = byId(buildsOf)!.builds.find(value => value.buildID === buildId)!;
        if (request.method === 'POST') { build.status = 'building'; return answer(null, 202); }
        return answer({ templateID: buildsOf, buildID: buildId, status: build.status, reason: { message: 'private-vendor-detail' } });
      }
      if (path.startsWith('/templates/')) {
        const template = byId(path.split('/').at(-1)!)!;
        return answer({ templateID: template.templateID, buildID: template.builds.find(build => build.status === 'ready')?.buildID ?? '', names: ['qa-team/' + template.name],
          public: false, builds: template.builds });
      }
      if (path === '/v2/sandboxes' && request.method === 'POST') {
        const managedId = (body!.metadata as Record<string, string>)['happier-managed-id']!;
        sandboxes.push({ templateID: String(body!.templateID), managedId });
        return answer({ sandboxID: 'sandbox-' + managedId }, 201);
      }
      throw new Error(`Unexpected E2B request ${request.method} ${path}`);
    } },
  } as unknown as PluginTestServicesFixture;
  return { calls, sandboxes, templates, services, waits: () => waits,
    /** What E2B does to the running builds while a start waits. */
    whileWaiting(run: () => void) { onWait = run; },
    settle(status: 'ready' | 'error') { for (const template of templates.values()) for (const build of template.builds) if (build.status === 'building') build.status = status; },
    reservations: () => calls.filter(call => call.path === '/v3/templates') };
}
async function open(vendor: ReturnType<typeof team>) {
  const kit = await createPluginTestkit({ manifest: PLUGIN.manifest, module: PLUGIN, services: vendor.services });
  return { acquire: (managedId: string, launch: Record<string, unknown>, resource?: unknown) => kit.invokeAction('acquire', { managedId, launch, ...(resource ? { resource } : {}) }, { surface: 'plugin' }),
    options: async (input: Record<string, unknown>) => MachineProvisionerOptionsResultV1Schema.parse(await kit.invokeAction('options', input, { surface: 'plugin' })) };
}

it('starts from a copy of the E2B base in the chosen size, made once with nothing in it and used again', async () => {
  const vendor = team(); vendor.whileWaiting(() => vendor.settle('ready'));
  const { acquire } = await open(vendor);
  // A preset saved before sizes existed gets the smallest one Happier runs on; 512 MB, E2B's own base, is not.
  expect(await acquire('one', { templateId: 'base', timeoutSeconds: 3600 })).toMatchObject({ kind: 'bound', resource: { value: { sandboxId: 'sandbox-one' } } });
  expect(vendor.reservations().map(call => call.body)).toEqual([{ name: 'happier-base-2cpu-4gb', cpuCount: 2, memoryMB: 4096 }]);
  expect(vendor.calls.find(call => call.path.startsWith('/v2/templates/'))?.body).toEqual({ fromTemplate: 'base' });
  expect(await acquire('two', { templateId: 'base', size: 'small' })).toMatchObject({ kind: 'bound' });
  expect(await acquire('three', { templateId: 'base', size: 'large' })).toMatchObject({ kind: 'bound' });
  expect(vendor.reservations().map(call => call.body?.name)).toEqual(['happier-base-2cpu-4gb', 'happier-base-8cpu-16gb']);
  expect(vendor.sandboxes.map(sandbox => sandbox.templateID)).toEqual(['copy-1', 'copy-1', 'copy-2']);
  expect(vendor.waits()).toBe(2);
});

it('ends at the same copy when two computers start at once', async () => {
  const vendor = team();
  const { acquire } = await open(vendor);
  vendor.whileWaiting(() => { if (vendor.waits() > 3) vendor.settle('ready'); });
  expect(await Promise.all([acquire('one', { templateId: 'base' }), acquire('two', { templateId: 'base' })])).toMatchObject([{ kind: 'bound' }, { kind: 'bound' }]);
  expect(new Set(vendor.sandboxes.map(sandbox => sandbox.templateID))).toEqual(new Set(['copy-1']));
  expect(vendor.templates.size).toBe(1);
});

it('waits for a build that is already running, and replaces one that was reserved but never started', async () => {
  const vendor = team();
  const { acquire } = await open(vendor);
  vendor.templates.set('happier-base-2cpu-4gb', { templateID: 'copy-1', name: 'happier-base-2cpu-4gb', size: {}, builds: [{ buildID: 'earlier', status: 'building' }] });
  vendor.whileWaiting(() => vendor.settle('ready'));
  expect(await acquire('one', { templateId: 'base' })).toMatchObject({ kind: 'bound' });
  expect(vendor.reservations()).toHaveLength(0);
  vendor.templates.get('happier-base-2cpu-4gb')!.builds = [{ buildID: 'earlier', status: 'waiting' }];
  expect(await acquire('two', { templateId: 'base' })).toMatchObject({ kind: 'bound' });
  expect(vendor.reservations()).toHaveLength(1);
});

it('says why a copy failed without making a sandbox, and the next start tries again', async () => {
  const vendor = team(); vendor.whileWaiting(() => vendor.settle('error'));
  const { acquire } = await open(vendor);
  const failed = await acquire('one', { templateId: 'base' });
  expect(failed).toEqual({ kind: 'rejected', code: 'e2b_template_build_failed' });
  expect(vendor.sandboxes).toEqual([]);
  expect(vendor.reservations()).toHaveLength(1);
  vendor.whileWaiting(() => vendor.settle('ready'));
  expect(await acquire('two', { templateId: 'base' })).toMatchObject({ kind: 'bound' });
});

it("leaves a person's own template and a kept image at the size they were built with", async () => {
  const vendor = team();
  const { acquire } = await open(vendor);
  expect(await acquire('one', { templateId: 'my-template' })).toMatchObject({ kind: 'bound' });
  expect(await acquire('two', { templateId: 'kept-image', size: 'large' })).toMatchObject({ kind: 'bound' });
  expect(vendor.sandboxes.map(sandbox => sandbox.templateID)).toEqual(['my-template', 'kept-image']);
  expect(vendor.calls.every(call => call.path === '/v2/sandboxes')).toBe(true);
});

it('offers the sizes only for the E2B base, whose copy has them', async () => {
  const { options } = await open(team());
  const chosen = await options({ templateId: 'base', size: 'large' });
  expect(chosen.base).toMatchObject({ launch: { templateId: 'base', size: 'large' } });
  expect(chosen.dimensions.size).toMatchObject([{ id: 'large', assignments: [{ path: 'size', value: 'large' }],
    nativeFacts: { size: { cpuCores: 8, memoryBytes: 16 * 1024 ** 3 } } }]);
  // A preset without a size stays complete: its launch has no value a size row could be matched with.
  const saved = await options({ templateId: 'base' });
  expect(saved).toMatchObject({ base: { launch: { templateId: 'base', size: 'small' }, nativeFacts: { size: { cpuCores: 2, memoryBytes: 4 * 1024 ** 3 } } }, dimensions: { size: [] } });
  const own = await options({ templateId: 'my-template', size: 'large' });
  expect(own.base?.launch).toEqual({ templateId: 'my-template' });
  expect(own.dimensions.size).toEqual([]);
});

it('continues an acquire whose sandbox is already known without asking E2B for anything', async () => {
  const vendor = team();
  const { acquire } = await open(vendor);
  const resource = { sandboxId: 'sandbox-one', managedId: 'one' };
  expect(await acquire('one', { templateId: 'base' }, resource)).toMatchObject({ kind: 'bound', resource: { value: resource, origin: 'created' } });
  expect(vendor.calls).toEqual([]);
});
