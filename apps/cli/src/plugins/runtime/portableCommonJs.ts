import { readFile } from 'node:fs/promises';
import { createRequire, Module } from 'node:module';
import { dirname } from 'node:path';
import { compileFunction } from 'node:vm';

import * as Sdk from '@happier-dev/plugin-sdk';
import * as AccessProviders from '@happier-dev/plugin-sdk/access-providers';
import * as Actions from '@happier-dev/plugin-sdk/actions';
import * as ExternalActionLimits from '@happier-dev/plugin-sdk/actions/external-action-limits';
import * as Agents from '@happier-dev/plugin-sdk/agents';
import * as Async from '@happier-dev/plugin-sdk/async';
import * as Automations from '@happier-dev/plugin-sdk/automations';
import * as Collections from '@happier-dev/plugin-sdk/collections';
import * as ConnectedAccounts from '@happier-dev/plugin-sdk/connected-accounts';
import * as Contributions from '@happier-dev/plugin-sdk/contributions';
import * as Database from '@happier-dev/plugin-sdk/database';
import * as DeploymentTargets from '@happier-dev/plugin-sdk/deployment-targets';
import * as Errors from '@happier-dev/plugin-sdk/errors';
import * as Events from '@happier-dev/plugin-sdk/events';
import * as Manifest from '@happier-dev/plugin-sdk/manifest';
import * as MachineProvisioners from '@happier-dev/plugin-sdk/machine-provisioners';
import * as Protocol from '@happier-dev/plugin-sdk/protocol';
import * as Resources from '@happier-dev/plugin-sdk/resources';
import * as Reviews from '@happier-dev/plugin-sdk/reviews';
import * as Scm from '@happier-dev/plugin-sdk/scm';
import * as ScmHosting from '@happier-dev/plugin-sdk/scm/hosting';
import * as Sessions from '@happier-dev/plugin-sdk/sessions';
import * as Storage from '@happier-dev/plugin-sdk/storage';
import * as Ui from '@happier-dev/plugin-sdk/ui';
import * as UiClient from '@happier-dev/plugin-sdk/ui/client';
import * as Webhooks from '@happier-dev/plugin-sdk/webhooks';
import * as Zod from 'zod';
import * as ZodMini from 'zod/mini';
import * as ZodCore from 'zod/v4/core';
import * as EnglishLocale from 'zod/v4/locales/en.js';
import { PLUGIN_UI_HOST_PROVIDED_PROTOCOL_MODULE_IMPORTERS } from '@happier-dev/protocol/plugins/ui/hostProvidedProtocolModules.generated';
import type { PluginUiHostRuntimeExternalSpecifierV1 } from '@happier-dev/protocol/plugins/ui';

import type { PluginModuleNamespace } from './loadPluginModule';

type PortableHostSpecifier = Extract<PluginUiHostRuntimeExternalSpecifierV1,
    '@happier-dev/plugin-sdk' | `@happier-dev/plugin-sdk/${string}` | 'zod' | `zod/${string}`>;

// Static namespaces keep these bindings visible to native payload bundlers.
// This module is imported only when a portable executable is actually loaded.
const hostNamespaces = {
    '@happier-dev/plugin-sdk': Sdk,
    '@happier-dev/plugin-sdk/access-providers': AccessProviders,
    '@happier-dev/plugin-sdk/actions': Actions,
    '@happier-dev/plugin-sdk/actions/external-action-limits': ExternalActionLimits,
    '@happier-dev/plugin-sdk/agents': Agents,
    '@happier-dev/plugin-sdk/async': Async,
    '@happier-dev/plugin-sdk/automations': Automations,
    '@happier-dev/plugin-sdk/collections': Collections,
    '@happier-dev/plugin-sdk/connected-accounts': ConnectedAccounts,
    '@happier-dev/plugin-sdk/contributions': Contributions,
    '@happier-dev/plugin-sdk/database': Database,
    '@happier-dev/plugin-sdk/deployment-targets': DeploymentTargets,
    '@happier-dev/plugin-sdk/errors': Errors,
    '@happier-dev/plugin-sdk/events': Events,
    '@happier-dev/plugin-sdk/manifest': Manifest,
    '@happier-dev/plugin-sdk/machine-provisioners': MachineProvisioners,
    '@happier-dev/plugin-sdk/protocol': Protocol,
    '@happier-dev/plugin-sdk/resources': Resources,
    '@happier-dev/plugin-sdk/reviews': Reviews,
    '@happier-dev/plugin-sdk/scm': Scm,
    '@happier-dev/plugin-sdk/scm/hosting': ScmHosting,
    '@happier-dev/plugin-sdk/sessions': Sessions,
    '@happier-dev/plugin-sdk/storage': Storage,
    '@happier-dev/plugin-sdk/ui': Ui,
    '@happier-dev/plugin-sdk/ui/client': UiClient,
    '@happier-dev/plugin-sdk/webhooks': Webhooks,
    zod: Zod,
    'zod/mini': ZodMini,
    'zod/v4/core': ZodCore,
    'zod/v4/locales/en.js': EnglishLocale,
} satisfies Record<PortableHostSpecifier, unknown>;

// CommonJS interop exposes the same host exports to every portable artifact.
const sharedHostModules = new Map<string, object>();
const protocolHostModules = new Map<string, object>();

/** Copies the exports without reading them: in a bundle each is a function that is compiled on its first call, 25,000 of them in Protocol's root. */
function commonJsExports(namespace: object): object {
    return Object.defineProperties({ __esModule: true }, Object.getOwnPropertyDescriptors(namespace));
}

function unknownHostModule(specifier: string): Error {
    return Object.assign(new Error(`Plugin artifact requires host module "${specifier}", which this host does not provide`),
        { code: 'unknown_host_module', specifier });
}

function isProtocolSpecifier(specifier: string): boolean {
    return specifier === '@happier-dev/protocol' || specifier.startsWith('@happier-dev/protocol/');
}

async function resolveProtocolHostModule(specifier: string): Promise<object> {
    const importer = Object.hasOwn(PLUGIN_UI_HOST_PROVIDED_PROTOCOL_MODULE_IMPORTERS, specifier)
        ? PLUGIN_UI_HOST_PROVIDED_PROTOCOL_MODULE_IMPORTERS[specifier]
        : undefined;
    if (!importer) throw unknownHostModule(specifier);
    const held = protocolHostModules.get(specifier);
    if (held) return held;
    const namespace = await importer();
    const shared = protocolHostModules.get(specifier) ?? commonJsExports(namespace as object);
    protocolHostModules.set(specifier, shared);
    return shared;
}

export async function loadPortableCommonJsModule(entryPath: string, hostModules?: readonly string[]): Promise<PluginModuleNamespace> {
    // CommonJS callbacks may require a host module long after evaluation.
    // Preload only the admitted descriptor's dependencies before installing
    // synchronous require. Older artifacts still receive the full ABI.
    const protocolSpecifiers = hostModules === undefined ? Object.keys(PLUGIN_UI_HOST_PROVIDED_PROTOCOL_MODULE_IMPORTERS)
        : hostModules.filter(isProtocolSpecifier);
    const selectedProtocolModules = new Map(await Promise.all(protocolSpecifiers.map(async specifier => (
        [specifier, await resolveProtocolHostModule(specifier)] as const
    ))));
    const nativeRequire = createRequire(entryPath);
    const pluginModule = new Module(entryPath);
    pluginModule.filename = entryPath;
    pluginModule.paths = nativeRequire.resolve.paths('@happier-dev/plugin-sdk') ?? [];
    const pluginRequire = Object.assign((specifier: string): unknown => {
        if (Object.hasOwn(hostNamespaces, specifier)) {
            const held = sharedHostModules.get(specifier);
            if (held) return held;
            const shared = commonJsExports(hostNamespaces[specifier as keyof typeof hostNamespaces]);
            sharedHostModules.set(specifier, shared);
            return shared;
        }
        const protocolModule = selectedProtocolModules.get(specifier);
        if (protocolModule) return protocolModule;
        // Never fall through to another Protocol copy beside the artifact.
        if (isProtocolSpecifier(specifier)) {
            throw unknownHostModule(specifier);
        }
        return nativeRequire(specifier);
    }, nativeRequire);
    pluginModule.require = pluginRequire;
    nativeRequire.cache[entryPath] = pluginModule;
    try {
        // Pass require explicitly: Bun's Module._compile does not use an
        // overridden module.require. Both hosts retain their native Module,
        // cache and artifact-relative dependency resolver around this wrapper.
        const execute = compileFunction(await readFile(entryPath, 'utf8'),
            ['exports', 'require', 'module', '__filename', '__dirname'], { filename: entryPath });
        execute.call(pluginModule.exports, pluginModule.exports, pluginRequire,
            pluginModule, entryPath, dirname(entryPath));
        pluginModule.loaded = true;
        return pluginModule.exports as PluginModuleNamespace;
    } catch (error) {
        delete nativeRequire.cache[entryPath];
        throw error;
    }
}
