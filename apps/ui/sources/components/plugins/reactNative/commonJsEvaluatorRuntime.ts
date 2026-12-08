import { logPluginSurfaceDiagnostic, readPluginSurfaceDiagnosticError } from '../shared/pluginSurfaceDiagnosticLog';
import { PLUGIN_UI_COMMON_JS_HOST_MODULES } from './hostModules';

export type PluginUiCommonJsHostModules = Readonly<Record<string, unknown>>;

export type PluginUiCommonJsArtifactIdentity = Readonly<{
    pluginId: string;
    artifactId: string;
    digest: string;
}>;

export type PluginUiCommonJsEvaluationErrorCode =
    | 'module_instantiation_failed'
    | 'unknown_host_module'
    | 'invalid_executable_export';

type PluginUiCommonJsInstantiationPhase = 'decode' | 'compile' | 'evaluate';

export class PluginUiCommonJsEvaluationError extends Error {
    readonly code: PluginUiCommonJsEvaluationErrorCode;
    readonly identity: PluginUiCommonJsArtifactIdentity;
    readonly requestedExport: string;
    readonly phase?: PluginUiCommonJsInstantiationPhase;
    /** The module an `unknown_host_module` artifact required that this host does not provide. */
    readonly specifier?: string;

    constructor(input: Readonly<{
        code: PluginUiCommonJsEvaluationErrorCode;
        identity: PluginUiCommonJsArtifactIdentity;
        requestedExport: string;
        phase?: PluginUiCommonJsInstantiationPhase;
        specifier?: string;
    }>) {
        super(`${input.code}:${input.identity.pluginId}:${input.identity.artifactId}${input.specifier ? `:${input.specifier}` : ''}`);
        this.name = 'PluginUiCommonJsEvaluationError';
        this.code = input.code;
        this.identity = input.identity;
        this.requestedExport = input.requestedExport;
        if (input.phase) this.phase = input.phase;
        if (input.specifier) this.specifier = input.specifier;
    }
}

function fail(input: ConstructorParameters<typeof PluginUiCommonJsEvaluationError>[0]): never {
    throw new PluginUiCommonJsEvaluationError(input);
}

export function failPluginUiCommonJsInstantiation(
    identity: PluginUiCommonJsArtifactIdentity,
    requestedExport: string,
    phase: PluginUiCommonJsInstantiationPhase,
    error: unknown,
): never {
    const code = 'module_instantiation_failed';
    logPluginSurfaceDiagnostic({ pluginId: identity.pluginId, contributionId: null, surfaceId: null }, {
        code,
        phase,
        artifactId: identity.artifactId,
        requestedExport,
        error: readPluginSurfaceDiagnosticError(error),
    });
    fail({ code, identity, requestedExport, phase });
}

export type PluginUiCommonJsEvaluationInput = Readonly<{
    bytes: Uint8Array;
    identity: PluginUiCommonJsArtifactIdentity;
    requestedExport: string;
    hostModules?: PluginUiCommonJsHostModules;
}>;

export type PluginUiCommonJsModule = Readonly<{
    readExport: (requestedExport: string) => (...args: never[]) => unknown;
}>;

export type PluginUiCommonJsModuleFunction = (
    module: { exports: unknown },
    exports: unknown,
    require: (specifier: string) => unknown,
) => void;

export type PluginUiCommonJsModuleCompiler = (
    source: string,
    identity: PluginUiCommonJsArtifactIdentity,
) => Promise<PluginUiCommonJsModuleFunction>;

/**
 * An Artifact's compiled module function depends only on the bytes, so the byte
 * owner may keep it beside them.
 * Running it is instantiation, which always gets a fresh namespace.
 */
export type PluginUiCommonJsProgram = Readonly<{
    identity: PluginUiCommonJsArtifactIdentity;
    moduleFunction: PluginUiCommonJsModuleFunction;
}>;

/** Run a compiled program in a fresh namespace, separately from selecting an export or activating a scope. */
export function instantiatePluginUiCommonJsProgram(
    program: PluginUiCommonJsProgram,
    input: Pick<PluginUiCommonJsEvaluationInput, 'requestedExport' | 'hostModules'>,
): PluginUiCommonJsModule {
    const module = { exports: {} as unknown };
    const exports = module.exports;
    const hostModules = input.hostModules ?? PLUGIN_UI_COMMON_JS_HOST_MODULES;
    // The module keeps `require` for its lifetime: it must close over these facts, not the artifact bytes.
    const { identity } = program;
    const { requestedExport } = input;
    const requireHostModule = (specifier: string): unknown => {
        if (!Object.prototype.hasOwnProperty.call(hostModules, specifier)) {
            fail({ code: 'unknown_host_module', identity, requestedExport, specifier });
        }
        return (hostModules as Readonly<Record<string, unknown>>)[specifier];
    };

    try {
        program.moduleFunction(module, exports, requireHostModule);
    } catch (error) {
        if (error instanceof PluginUiCommonJsEvaluationError) throw error;
        failPluginUiCommonJsInstantiation(identity, requestedExport, 'evaluate', error);
    }

    const namespace = module.exports;
    return Object.freeze({
        readExport: (exportName) => {
            const exported = namespace && (typeof namespace === 'object' || typeof namespace === 'function')
                ? Reflect.get(namespace, exportName)
                : undefined;
            if (typeof exported !== 'function') {
                fail({ code: 'invalid_executable_export', identity, requestedExport: exportName });
            }
            return exported as (...args: never[]) => unknown;
        },
    });
}
