// @happier-test-preparation source
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const expoRouterRoot = process.env.HAPPIER_EXPO_ROUTER_ROOT
  ?? dirname(require.resolve('expo-router/package.json'));

// Expo's native app configuration is outside this Node process. Keep every
// serializer, router and history reducer real beneath that native boundary.
const nativeConfigUrl = pathToFileURL(join(expoRouterRoot, '__happier_test_expo_constants__.cjs')).href;
const nativeConfigHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'expo-constants') {
      return { url: nativeConfigUrl, format: 'commonjs', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === nativeConfigUrl) {
      return {
        format: 'commonjs',
        source: 'module.exports = { expoConfig: { extra: { router: { adaptiveColors: false } } } };',
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
let historyApi;
try {
  historyApi = require(join(expoRouterRoot, 'build', 'global-state', 'browserHistory.js'));
} finally {
  nativeConfigHook.deregister();
}
const { createBrowserHistory, applyRouterHistoryAction, restoreNavigationFromBrowser, updateCurrentHistoryEntry } = historyApi;
const { StackRouter, StackActions } = require(join(expoRouterRoot, 'build', 'react-navigation', 'routers', 'StackRouter.js'));
const { isActionHandled } = require(join(expoRouterRoot, 'build', 'react-navigation', 'routers', 'utils.js'));

function historyFixture() {
  const router = StackRouter({ initialRouteName: 'index' });
  const routeNames = ['index', 'settings', 'search'];
  const config = { routeNames, routeParamList: {}, routeGetIdList: {} };
  const browserConfig = {
    browserHistoryIdPrefix: 'navigation-test',
    linking: { config: { screens: { index: '', settings: 'settings', search: 'search' } } },
  };
  const state = {
    stale: false, type: 'stack', key: 'navigator:root', routeKeySeq: 1,
    index: 0, routeNames, routes: [{ key: 'index:0', name: 'index' }],
  };
  const reduceAction = (current, action) => {
    const result = router.getStateForAction(current, action, config);
    assert.equal(isActionHandled(result), true);
    return result;
  };
  // This is the history owner's real ACTION callback contract, backed by StackRouter.
  const reduceRestore = (result, intent) => {
    assert.equal(intent.type, 'ACTION');
    return { ...result, ...reduceAction(result.state, intent.payload.action) };
  };
  return { state, browserConfig, reduceAction, reduceRestore };
}

test('SDK58 browser Back and Forward restore tracked stack snapshots', () => {
  const { state, browserConfig, reduceAction, reduceRestore } = historyFixture();
  const initial = createBrowserHistory(state, browserConfig);
  const pushed = reduceAction(state, StackActions.push('settings', { section: 'providers' }));
  const visited = applyRouterHistoryAction(initial.history, pushed.state, browserConfig, pushed.browserHistory);
  const firstEntry = visited.history.entries[0];
  const secondEntry = visited.history.entries[1];
  const back = restoreNavigationFromBrowser(visited.history, pushed, {
    id: firstEntry.id, path: firstEntry.path,
  }, browserConfig, reduceRestore);
  assert.deepEqual(back.result.state.routes, state.routes);
  assert.equal(back.history.index, 0);
  assert.deepEqual(back.events, []);
  const forward = restoreNavigationFromBrowser(back.history, back.result, {
    id: secondEntry.id, path: secondEntry.path,
  }, browserConfig, reduceRestore);
  assert.deepEqual(forward.result.state.routes, pushed.state.routes);
  assert.equal(forward.result.state.routes[1].params.section, 'providers');
  assert.equal(forward.history.index, 1);
  assert.deepEqual(forward.events, []);
});

test('SDK58 parent pops select the tracked target across nested browser entries', () => {
  const { state, browserConfig, reduceAction } = historyFixture();
  let projection = createBrowserHistory(state, browserConfig);
  const settings = reduceAction(state, StackActions.push('settings'));
  projection = applyRouterHistoryAction(projection.history, settings.state, browserConfig, settings.browserHistory);
  // A nested navigator can create more browser visits without growing its parent stack.
  const nested = {
    ...settings.state,
    routes: settings.state.routes.map((route, index) => index === 1 ? {
      ...route,
      state: {
        stale: false, key: 'navigator:1', type: 'stack', routeKeySeq: 1,
        index: 0, routeNames: ['details'],
        routes: [{ key: 'details:1-0', name: 'details' }],
      },
    } : route),
  };
  projection = applyRouterHistoryAction(projection.history, nested, browserConfig, { type: 'push' });
  const popped = reduceAction(nested, StackActions.pop());
  const result = applyRouterHistoryAction(projection.history, popped.state, browserConfig, popped.browserHistory);
  assert.equal(result.history.index, 0);
  assert.deepEqual(result.history.entries[0].state.routes, state.routes);
  assert.deepEqual(result.events, [
    { type: 'browser-history', op: 'go', delta: -2 },
    { type: 'browser-history', op: 'replace', entryId: projection.history.entries[0].id, path: '/' },
  ]);
});

test('SDK58 navigating after browser Back discards the old forward branch', () => {
  const { state, browserConfig, reduceAction, reduceRestore } = historyFixture();
  const initial = createBrowserHistory(state, browserConfig);
  const pushed = reduceAction(state, StackActions.push('settings'));
  const visited = applyRouterHistoryAction(initial.history, pushed.state, browserConfig, pushed.browserHistory);
  const firstEntry = visited.history.entries[0];
  const back = restoreNavigationFromBrowser(visited.history, pushed, {
    id: firstEntry.id, path: firstEntry.path,
  }, browserConfig, reduceRestore);
  const search = reduceAction(back.result.state, StackActions.push('search'));
  const result = applyRouterHistoryAction(back.history, search.state, browserConfig, search.browserHistory);
  assert.deepEqual(result.history.entries.map((entry) => entry.path), ['/', '/search']);
  assert.equal(result.history.entries.some((entry) => entry.id === visited.history.entries[1].id), false);
  assert.deepEqual(result.events.map((event) => event.op), ['push']);
});

test('SDK58 same-route hash updates preserve the current browser entry', () => {
  const { state, browserConfig, reduceAction } = historyFixture();
  const initial = createBrowserHistory(state, browserConfig);
  const pushed = reduceAction(state, StackActions.push('settings'));
  const visited = applyRouterHistoryAction(initial.history, pushed.state, browserConfig, pushed.browserHistory);
  const hash = reduceAction(pushed.state, { type: 'SET_PARAMS', payload: { params: { '#': 'credentials' } } });
  const result = updateCurrentHistoryEntry(visited.history, hash.state, browserConfig);
  assert.equal(result.history.entries.length, visited.history.entries.length);
  assert.equal(result.history.index, visited.history.index);
  assert.deepEqual(result.events, [{
    type: 'browser-history', op: 'replace', entryId: visited.history.entries[1].id,
    path: '/settings#credentials',
  }]);
});
