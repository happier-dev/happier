import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import type { ActionId } from '@happier-dev/protocol';
import {
  proposeWidgetInputDefaultBindingsV1, readBuiltinWidgetDescriptorV1,
  WidgetInstanceActionOutputSchemasV1, WidgetSurfaceReadV1Schema,
} from '@happier-dev/protocol/widgets';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'usage-widget-layout' });

it.each([
  { dbProvider: 'sqlite', mode: 'plain' },
  { dbProvider: 'sqlite', mode: 'e2ee' },
  { dbProvider: 'postgres', mode: 'plain' },
  { dbProvider: 'postgres', mode: 'e2ee' },
] as const)('restores a moved Usage widget across a cold $mode client on $dbProvider', async ({ dbProvider, mode }) => {
  const postgres = dbProvider === 'postgres' ? await startDatabaseWorkbenchPostgres({ preloadStatistics: false }) : undefined;
  if (postgres) onTestFinished(() => postgres.stop());
  const fixture = await startProjectDaemonFixture({
    testDir: run.testDir(`${dbProvider}-${mode}`), dbProvider, ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    personActionSurface: 'coreAction',
    serverEnv: {
      ...(postgres ? { DATABASE_URL: postgres.homeDatabaseUrl } : {}),
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode,
    },
  });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('layout-owner', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const accountId = readAccountIdFromToken(account.credentials.token);
  if (!accountId) throw new Error('No Account identity for the Usage surface');
  const area = { serverId: fixture.serverId, accountId,
    owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main' } };
  const presets = await account.execute('widgets.area.layout.list', { surface: area });
  if (!presets.ok) throw new Error(`Usage layout discovery refused (${presets.errorCode})`);
  const overview = WidgetInstanceActionOutputSchemasV1['widgets.area.layout.list'].parse(presets.result).layouts.find(
    row => row.surface.owner.kind === 'corePage' && row.surface.owner.layoutId === 'overview',
  );
  if (!overview) throw new Error('The host did not publish its Usage Overview layout');
  const { surface } = overview;
  const read = async (execute: typeof account.execute) => {
    const result = await execute('widgets.item.list', { surface });
    if (!result.ok) throw new Error(`Usage layout read refused (${result.errorCode})`);
    return WidgetSurfaceReadV1Schema.parse(result.result);
  };
  const mutate = async (action: ActionId, input: unknown) => {
    const result = await account.executeReviewed(action, input);
    if (!result.ok) throw new Error(`Usage layout Action ${action} refused (${result.errorCode})`);
    return result.result;
  };
  const order = (layout: Awaited<ReturnType<typeof read>>) => layout.instances.map(entry => entry.instance.id);
  const preset = await read(account.execute);
  // Use the stock widget's standalone defaults for a placement outside its preset group.
  const definition = preset.instances[0]?.instance.definition;
  if (!definition) throw new Error('The Usage Overview has no widget to place');
  const descriptor = readBuiltinWidgetDescriptorV1(definition);
  if (!descriptor) throw new Error('The Usage Overview widget has no built-in declaration');
  const instanceId = randomUUID();
  const bindings = proposeWidgetInputDefaultBindingsV1(descriptor);
  await mutate('widgets.item.add', { surface, instance: { v: 1, id: instanceId, definition, bindings }, toIndex: 0 });
  expect(order(await read(account.execute))).toEqual([instanceId, ...order(preset)]);
  await mutate('widgets.item.move', { ref: { surface, instanceId }, toIndex: preset.items?.length ?? preset.instances.length });
  const moved = await read(account.execute);
  expect(order(moved)).toEqual([...order(preset), instanceId]);
  if (!moved.revision) throw new Error('The moved Usage layout was not persisted');

  // Reset is the real producer of the Undo capture, including its revision.
  const reset = WidgetInstanceActionOutputSchemasV1['widgets.area.layout.reset'].parse(
    await mutate('widgets.area.layout.reset', { surface, expectedRevision: moved.revision }),
  );
  expect(order(await read(account.execute))).toEqual(order(preset));
  if (!reset.undo) throw new Error('Usage layout Reset omitted its Undo capture');
  await mutate('widgets.area.layout.undo', { capture: reset.undo });

  // New signed terminal and Action settings lifetime, with no widget state from the writer.
  const machine = await fixture.enrollDaemon(account);
  const cold = await account.actionsFromEnrolledCli(machine);
  const restored = await read(cold.execute);
  expect(restored).toMatchObject({ state: 'present', preset: { isEdited: true }, items: moved.items });
  expect(order(restored)).toEqual([...order(preset), instanceId]);
});
