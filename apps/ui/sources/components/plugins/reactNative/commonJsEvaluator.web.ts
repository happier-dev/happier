export * from './commonJsEvaluatorRuntime';
import {
    failPluginUiCommonJsInstantiation,
    type PluginUiCommonJsEvaluationInput,
    type PluginUiCommonJsModuleCompiler,
    type PluginUiCommonJsProgram,
} from './commonJsEvaluatorRuntime';

export async function compilePluginUiCommonJsBundle(
    input: Pick<PluginUiCommonJsEvaluationInput, 'bytes' | 'identity' | 'requestedExport'>,
    compileModule: PluginUiCommonJsModuleCompiler,
): Promise<PluginUiCommonJsProgram> {
    const { identity, requestedExport } = input;
    let source: string;
    try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
    } catch (error) {
        failPluginUiCommonJsInstantiation(identity, requestedExport, 'decode', error);
    }
    try {
        const moduleFunction = await compileModule(source, identity);
        return Object.freeze({ identity, moduleFunction });
    } catch (error) {
        failPluginUiCommonJsInstantiation(identity, requestedExport, 'compile', error);
    }
}
