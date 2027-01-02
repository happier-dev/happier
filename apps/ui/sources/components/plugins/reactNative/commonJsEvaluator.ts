import { getRandomValues } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';

export * from './commonJsEvaluatorRuntime';
import {
    failPluginUiCommonJsInstantiation,
    instantiatePluginUiCommonJsProgram,
    type PluginUiCommonJsArtifactIdentity,
    type PluginUiCommonJsEvaluationInput,
    type PluginUiCommonJsModuleFunction,
    type PluginUiCommonJsModuleCompiler,
    type PluginUiCommonJsProgram,
    type PluginUiCommonJsModule,
} from './commonJsEvaluatorRuntime';

function installNativePluginCrypto(): void {
    const crypto = globalThis.crypto;
    if (crypto == null) {
        Object.defineProperty(globalThis, 'crypto', {
            configurable: true, writable: true, value: { getRandomValues, randomUUID },
        });
        return;
    }
    if (typeof crypto.getRandomValues !== 'function') {
        Object.defineProperty(crypto, 'getRandomValues', { configurable: true, writable: true, value: getRandomValues });
    }
    if (typeof crypto.randomUUID !== 'function') {
        Object.defineProperty(crypto, 'randomUUID', { configurable: true, writable: true, value: randomUUID });
    }
}

function boundedSourceUrl(identity: PluginUiCommonJsArtifactIdentity): string {
    const safe = `${identity.pluginId}-${identity.artifactId}`
        .replace(/[^a-zA-Z0-9._-]/gu, '-')
        .slice(0, 160);
    return `\n//# sourceURL=happier-plugin-ui-${safe}.cjs`;
}

export function compilePluginUiCommonJsBundle(
    input: Pick<PluginUiCommonJsEvaluationInput, 'bytes' | 'identity' | 'requestedExport'>,
    _webCompiler?: PluginUiCommonJsModuleCompiler,
): PluginUiCommonJsProgram {
    // The program outlives this call: close over identity facts, not the input or its bytes.
    const { identity, requestedExport } = input;
    let source: string;
    try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
    } catch (error) {
        failPluginUiCommonJsInstantiation(identity, requestedExport, 'decode', error);
    }
    try {
        const executeModule = new Function(
            'module',
            'exports',
            'require',
            `"use strict";\n${source}${boundedSourceUrl(identity)}`,
        ) as PluginUiCommonJsModuleFunction;
        const moduleFunction: PluginUiCommonJsModuleFunction = function (this: unknown, module, exports, require) {
            installNativePluginCrypto();
            executeModule.call(this, module, exports, require);
        };
        return Object.freeze({ identity, moduleFunction });
    } catch (error) {
        failPluginUiCommonJsInstantiation(identity, requestedExport, 'compile', error);
    }
}

/** Instantiate bytes separately from selecting an export or activating a scope. */
export function instantiatePluginUiCommonJsBundle(input: PluginUiCommonJsEvaluationInput): PluginUiCommonJsModule {
    return instantiatePluginUiCommonJsProgram(compilePluginUiCommonJsBundle(input), input);
}

export function evaluatePluginUiCommonJsBundle(input: PluginUiCommonJsEvaluationInput): (...args: never[]) => unknown {
    return instantiatePluginUiCommonJsBundle(input).readExport(input.requestedExport);
}
