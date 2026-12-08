// @vitest-environment jsdom
import * as React from 'react';
import { act, cloneElement, type ReactElement } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import type { AccountKvService } from '@happier-dev/plugin-sdk/storage';
import { Button, defineUiSurface, Text } from '@happier-dev/plugin-ui';
import type { PluginUiAccountCollectionForDefinition, PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { expect, it } from 'vitest';

import { createDeferred } from '../../../../../apps/ui/sources/dev/testkit/hooks/createDeferred.js';
import { TRIAGE_ACCOUNT_ACTIONS } from '../accountDefinition.js';
import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from '../actions/actionsCatalogProtocol.js';
import { TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1 } from '../actions/savedViewsProtocol.js';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../settings/actions.js';
import { TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1 } from '../settings/savedViews.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import { useTriageActions } from './actions/useTriageActions.js';
import { useTriageSavedViews } from './views/useTriageSavedViews.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const catalogSurface = defineUiSurface(() => {
  const views = useTriageSavedViews();
  const actions = useTriageActions();
  return (
    <>
      <Text value={`Saved views: ${views.revision ?? 'pending'}`} />
      <Text value={`Actions: ${actions.revision ?? 'pending'}`} />
      <Button title="Retry saved views" onPress={views.retry} />
      <Button title="Retry actions" onPress={actions.retry} />
    </>
  );
});

it.each(['direct KV', 'Account Action'] as const)(
  'renders retried catalogs over %s while the initial reads are still pending',
  async transport => {
    const initialValues = {
      [TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1]: { v: 1, views: [] },
      [TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]: { v: 1, actions: [] },
    };
    const initialAccount = createTestkitAccountKv(initialValues);
    const currentAccount = createTestkitAccountKv(initialValues);
    const initial = createDeferred<void>();
    const reads: { key: string; fresh: boolean }[] = [];
    const accountKv: AccountKvService = {
      ...currentAccount.kv,
      async get<TValue extends JsonValue>(key: string, options?: Parameters<AccountKvService['get']>[1]) {
        reads.push({ key, fresh: options?.fresh === true });
        // Model the host's pending Account KV read. Ordinary reads share the
        // held response for their key while fresh reads can see the newer row.
        if (!options?.fresh) {
          await initial.promise;
          return initialAccount.kv.get<TValue>(key);
        }
        return currentAccount.kv.get<TValue>(key);
      },
    };
    const savedViewsWatch = createDeferred<() => void>();
    const dataClient: PluginUiDataClient = {
      accountKv,
      collection<TDefinition extends Parameters<PluginUiDataClient['collection']>[0]>(definition: TDefinition) {
        // The fixture binds declared Collections without narrowing their stored value type.
        return createInMemoryAccountCollection({ definition, pluginId: 'happier.triage' }).collection as
          PluginUiAccountCollectionForDefinition<TDefinition>;
      },
      async openCollectionQuery() { throw new Error('The catalog probe opens no Collection queries.'); },
      async watchAccountData(selection, listener) {
        if (selection.kind === 'kv' && selection.key === TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1) {
          savedViewsWatch.resolve(listener);
        }
        return { dispose() {} };
      },
    };
    const adapter = createPluginUiRnwSemanticSurfaceAdapter();
    const mount = () => createPluginUiTestkit({
      identity: { instanceId: 'catalog-retry', mountNonce: 'catalog-retry' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: catalogSurface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: transport === 'Account Action' ? adapter : { async mount(input) {
        return adapter.mount({ ...input, surface: context => cloneElement(
          input.surface(context) as ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient },
        ) });
      } },
      handlers: { async executeAction({ action, input, signal }) {
        if (transport === 'direct KV') throw new Error('The direct catalog probe needs no Account Action.');
        // The test host supplies storage and contributions. The registered
        // Actions validate the request and own the actual projection.
        const context = { signal, services: {
          storage: { account: { kv: accountKv } },
          targetedContributions: { observeForSelf: () => ({
            readCurrent: async () => ({ contributions: [] }), dispose() {},
          }) },
        } } as unknown as PluginAccountActionContext;
        const localId = typeof action === 'string' ? action : action.localId;
        switch (localId) {
          case TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1: {
            const read = TRIAGE_ACCOUNT_ACTIONS[TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1];
            return read.run(read.inputSchema.parse(input), context);
          }
          case TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1: {
            const read = TRIAGE_ACCOUNT_ACTIONS[TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1];
            return read.run(read.inputSchema.parse(input), context);
          }
          default: throw new Error(`Unexpected Action: ${localId}`);
        }
      } },
    });
    let page!: Awaited<ReturnType<typeof mount>>;
    await act(async () => { page = await mount(); });
    try {
      expect(reads).toEqual(expect.arrayContaining([
        { key: TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, fresh: false },
        { key: TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, fresh: false },
      ]));
      expect(reads).toHaveLength(2);
      await page.getByText('Saved views: pending');
      await page.getByText('Actions: pending');

      currentAccount.seed(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, initialValues[TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1]);
      currentAccount.seed(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, initialValues[TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1]);
      if (transport === 'direct KV') {
        const invalidate = await savedViewsWatch.promise;
        await act(async () => { invalidate(); });
        expect(reads.slice(2)).toEqual([{ key: TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, fresh: false }]);
      }

      const readsBeforeRetry = reads.length;
      await act(async () => {
        await page.press(await page.getByRole('button', { name: 'Retry saved views' }));
        await page.press(await page.getByRole('button', { name: 'Retry actions' }));
      });
      expect(reads.slice(readsBeforeRetry)).toEqual([
        { key: TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, fresh: true },
        { key: TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, fresh: true },
      ]);
      await page.getByText('Saved views: 1');
      await page.getByText('Actions: 1');

      await act(async () => { initial.resolve(); });
      await page.getByText('Saved views: 1');
      await page.getByText('Actions: 1');
    } finally {
      await act(async () => { initial.resolve(); await page.dispose(); });
    }
  },
);
