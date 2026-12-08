import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { compilePluginUiCommonJsBundle, instantiatePluginUiCommonJsProgram } from './commonJsEvaluator.web';
import type { PluginUiCommonJsModuleCompiler } from './commonJsEvaluatorRuntime';

const identity = { pluginId: 'example.csp', artifactId: 'surface', digest: 'sha256:surface' };

describe('web CommonJS evaluator', () => {
    it('awaits browser module compilation and instantiates against the real same-realm React host', async () => {
        // Browser module import is the platform boundary; the Chromium suite runs the real Blob import.
        const compiler: PluginUiCommonJsModuleCompiler = async () => (module, _exports, require) => {
            const host = require('react') as typeof React;
            module.exports = { renderSurface: () => host.createElement('span', null, 'ready') };
        };
        const program = await compilePluginUiCommonJsBundle({ bytes: new TextEncoder().encode('exports.renderSurface = () => require("react").createElement("span", null, "ready");'),
            identity, requestedExport: 'renderSurface' }, compiler);
        const rendered = instantiatePluginUiCommonJsProgram(program, { requestedExport: 'renderSurface' }).readExport('renderSurface')();
        expect(React.isValidElement(rendered)).toBe(true);
    });

    it('refuses invalid UTF-8 before creating a browser executable module', async () => {
        const compiler = vi.fn<PluginUiCommonJsModuleCompiler>();
        await expect(compilePluginUiCommonJsBundle({ bytes: new Uint8Array([0xff]), identity,
            requestedExport: 'renderSurface' }, compiler)).rejects.toMatchObject({ code: 'module_instantiation_failed', phase: 'decode' });
        expect(compiler).not.toHaveBeenCalled();
    });
});
