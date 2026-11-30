import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';

import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);

test('vendored Unistyles releases ScrollView nodes after updates and unmount', async (t) => {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
        pretendToBeVisual: true,
    });
    const names = ['window', 'document', 'screen', 'HTMLElement', 'Element', 'ShadowRoot', 'MutationObserver', '__DEV__'];
    const previousGlobals = Object.fromEntries(names.map((name) => [name, globalThis[name]]));
    const originalLoad = Module._load;
    let root;
    t.after(async () => {
        root?.unmount();
        // React's Node host schedules pending browser work with setImmediate.
        // Keep the DOM globals alive until that queued host work has run.
        await new Promise((resolve) => setImmediate(resolve));
        Module._load = originalLoad;
        for (const name of names) globalThis[name] = previousGlobals[name];
        dom.window.close();
    });
    for (const name of names) globalThis[name] = dom.window[name];
    globalThis.__DEV__ = false;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

    const reactNativeWeb = require('react-native-web');
    // The installed web implementation consumes the real browser platform adapter.
    // All Unistyles registry, ref handling and React logic remain real.
    Module._load = function loadWebPlatform(request, parent, isMain) {
        return request === 'react-native'
            ? reactNativeWeb
            : originalLoad.call(this, request, parent, isMain);
    };
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { flushSync } = require('react-dom');
    const packageDir = path.dirname(require.resolve('react-native-unistyles/package.json'));
    const { StyleSheet } = require(path.join(packageDir, 'lib/commonjs/web/index.js'));
    const { services } = require(path.join(packageDir, 'lib/commonjs/web/services.js'));
    const { createUnistylesElement } = require(path.join(packageDir, 'lib/commonjs/core/createUnistylesElement.js'));
    StyleSheet.configure({ themes: { light: { colors: { text: 'black' } } }, settings: { initialTheme: 'light' } });
    const ScrollView = createUnistylesElement(reactNativeWeb.ScrollView);
    const style = { padding: 3 };
    root = createRoot(dom.window.document.getElementById('root'));
    for (let revision = 0; revision < 3; revision += 1) {
        flushSync(() => root.render(React.createElement(ScrollView, { style }, React.createElement(reactNativeWeb.Text, null, String(revision)))));
    }
    assert.equal(dom.window.document.getElementById('root').textContent, '2');
    flushSync(() => root.unmount());
    root = undefined;
    await Promise.resolve();
    await Promise.resolve();
    const retainedNodes = [...services.registry.stylesCounter.values()].flatMap((nodes) => [...nodes]);
    assert.equal(retainedNodes.filter((node) => !node.isConnected).length, 0);
});

function setupWebLifecycle(t) {
    const { buildSync } = require('esbuild');
    const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true });
    const browserGlobals = {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        Element: window.Element,
        ShadowRoot: window.ShadowRoot,
        MutationObserver: window.MutationObserver,
        screen: window.screen,
        __DEV__: false,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const previousGlobals = Object.fromEntries(Object.keys(browserGlobals).map(name => [name, globalThis[name]]));
    Object.assign(globalThis, browserGlobals);
    let root;
    t.after(async () => {
        if (root) await React.act(() => root.unmount());
        await new Promise(resolve => setImmediate(resolve));
        Object.assign(globalThis, previousGlobals);
        window.close();
    });

    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { outputFiles } = buildSync({
        stdin: {
            contents: [
                "export { View } from './lib/module/components/native/View.js';",
                "export { Text } from './lib/module/components/native/Text.js';",
                "export { ScrollView } from './lib/module/components/native/ScrollView.js';",
                "export { Pressable } from './lib/module/components/native/Pressable.js';",
                "export { UnistylesShadowRegistry } from './lib/module/specs/index.js';",
            ].join('\n'),
            resolveDir: path.dirname(require.resolve('react-native-unistyles/package.json')),
        },
        // Match Metro web's Unistyles entry and React Native Web mapping. Keep one React instance.
        alias: { 'react-native': 'react-native-web' },
        bundle: true,
        packages: 'external',
        platform: 'node',
        format: 'cjs',
        write: false,
    });
    const built = { exports: {} };
    compileFunction(outputFiles[0].text, ['require', 'module'])(require, built);
    const { UnistylesShadowRegistry: registry } = built.exports;
    const remove = t.mock.method(registry, 'remove');
    const add = t.mock.method(registry, 'add');
    const container = window.document.querySelector('main');
    root = createRoot(container);
    return { React, root, container, remove, add, components: built.exports };
}

test('web Pressable keeps its host ref and registry connection across equal styles', async (t) => {
    const { React, root, container, remove, add, components: { Pressable } } = setupWebLifecycle(t);
    const { Text } = require('react-native-web');
    const ref = t.mock.fn();

    const render = (label) => React.act(() => {
        root.render(React.createElement(Pressable, {
            ref,
            style: ({ focused }) => ({ color: focused ? 'blue' : 'red' }),
        }, ({ focused }) => React.createElement(Text, null, focused ? label + ' focused' : label)));
    });
    await render('first');
    const node = container.firstElementChild;
    const firstClass = node.className;
    const countConnections = (method) => method.mock.calls.filter(({ arguments: [host, hash] }) => host === node && hash).length;
    const addAtMount = countConnections(add);
    assert.equal(addAtMount, 1);

    await render('updated');
    assert.equal(container.firstElementChild, node);
    assert.equal(node.textContent, 'updated');
    assert.equal(node.className, firstClass);
    assert.equal(countConnections(remove), 0, 'an equal-style commit must keep the registry connection');
    assert.equal(countConnections(add), addAtMount);
    assert.deepEqual(ref.mock.calls.map(({ arguments: [host] }) => host), [node]);

    // RNW schedules focus state inside Pressable, without a render of the Unistyles wrapper.
    await React.act(() => node.focus());
    assert.notEqual(node.className, firstClass);
    assert.equal(node.textContent, 'updated focused');
    assert.equal(countConnections(remove), 1);
    assert.equal(countConnections(add), addAtMount + 1);
    assert.deepEqual(ref.mock.calls.map(({ arguments: [host] }) => host), [node]);

    await React.act(() => root.render(null));
    assert.equal(countConnections(remove), 2);
    assert.deepEqual(ref.mock.calls.map(({ arguments: [host] }) => host), [node, null]);
});

test('web View and Text retain their refs and registrations when rerendered with equal styles', async (t) => {
    const { React, root, container, add, remove, components: { View, Text } } = setupWebLifecycle(t);
    const viewRef = t.mock.fn();
    const textRef = t.mock.fn();
    const render = (label, viewStyle, textStyle) => React.act(() => {
        root.render(React.createElement(View, { ref: viewRef, style: viewStyle },
            React.createElement(Text, { ref: textRef, style: textStyle }, label)));
    });
    await render('first', { padding: 3, margin: 2 }, { color: 'red' });
    const view = container.firstElementChild;
    const text = view.firstElementChild;
    const initialClasses = [view.className, text.className];
    const hostConnections = method => method.mock.calls.map(({ arguments: [node, hash] }) => [node, hash])
        .filter(([node, hash]) => (node === view || node === text) && hash);
    assert.equal(hostConnections(add).length, 2);

    await render('updated', { margin: 2, padding: 3 }, [{ color: 'red' }]);
    assert.equal(container.firstElementChild, view);
    assert.equal(view.firstElementChild, text);
    assert.equal(text.textContent, 'updated');
    assert.deepEqual([view.className, text.className], initialClasses);
    assert.deepEqual(hostConnections(remove), []);
    assert.equal(hostConnections(add).length, 2);
    assert.deepEqual(viewRef.mock.calls.map(({ arguments: [host] }) => host), [view]);
    assert.deepEqual(textRef.mock.calls.map(({ arguments: [host] }) => host), [text]);

    await React.act(() => root.render(null));
    assert.equal(hostConnections(remove).length, 2);
    assert.deepEqual(viewRef.mock.calls.map(({ arguments: [host] }) => host), [view, null]);
    assert.deepEqual(textRef.mock.calls.map(({ arguments: [host] }) => host), [text, null]);
});

test('web ScrollView retains unchanged registrations when an optional style slot appears or changes', async (t) => {
    const { React, root, container, add, remove, components: { ScrollView } } = setupWebLifecycle(t);
    const { Text } = require('react-native-web');
    const ref = t.mock.fn();
    const render = (label, props) => React.act(() => root.render(
        React.createElement(ScrollView, { ...props, ref, style: { padding: 3 } }, React.createElement(Text, null, label))));
    await render('first', {});
    const host = container.firstElementChild;
    const connections = method => method.mock.calls
        .filter(({ arguments: [node, hash] }) => node === host && hash)
        .map(({ arguments: [, hash] }) => hash);
    const [mainHash] = connections(add);
    assert.ok(mainHash);
    assert.deepEqual(connections(add), [mainHash]);

    await render('equal', { contentContainerStyle: undefined });
    assert.equal(host.textContent, 'equal');
    assert.equal(container.firstElementChild, host);
    assert.deepEqual(connections(remove), [], 'an undefined style slot must keep the mounted style connected');
    assert.deepEqual(connections(add), [mainHash]);

    await render('changed', { contentContainerStyle: { margin: 9 } });
    const [, contentHash] = connections(add);
    assert.ok(contentHash && contentHash !== mainHash);
    assert.deepEqual(connections(add), [mainHash, contentHash]);
    assert.deepEqual(connections(remove), []);
    assert.deepEqual(ref.mock.calls.map(({ arguments: [node] }) => node), [host]);

    await render('removed', {});
    assert.deepEqual(connections(remove), [contentHash]);
    await React.act(() => root.render(null));
    assert.deepEqual(connections(remove), [contentHash, mainHash]);
    assert.deepEqual(ref.mock.calls.map(({ arguments: [node] }) => node), [host, null]);
});
