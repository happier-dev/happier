import type { PluginUiCommonJsModuleCompiler } from './commonJsEvaluatorRuntime';

// Native uses the evaluator's existing Function compiler; browser ESM is web-only.
export const compilePluginUiCommonJsModule: PluginUiCommonJsModuleCompiler | undefined = undefined;
