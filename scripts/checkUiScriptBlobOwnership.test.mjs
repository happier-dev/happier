import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkUiScriptBlobOwnership, findUiScriptBlobOwnershipViolations } from './checkUiScriptBlobOwnership.mjs';

test('only the installed executable loader may create script Blob URLs', async () => {
    const script = 'const blob = new Blob([source], { type: "text/javascript" }); URL.createObjectURL(blob);';
    assert.deepEqual(findUiScriptBlobOwnershipViolations(new Map([
        ['apps/ui/sources/components/plugins/reactNative/commonJsLoaderBackend.ts', script],
        ['apps/ui/sources/components/ui/media/pdf/pdfWebViewEntry.ts', script],
        ['apps/ui/sources/voice/runtime/input/WebPcmCapture.web.ts', script],
        ['apps/ui/sources/other.ts', script],
        ['apps/ui/sources/data.ts', 'URL.createObjectURL(new Blob([data], {type: "application/json"}));'],
    ])), ['apps/ui/sources/other.ts']);
    assert.deepEqual(findUiScriptBlobOwnershipViolations(new Map([
        ['apps/ui/sources/other.ts', 'URL.createObjectURL(new Blob([source], {type: "application/javascript; charset=utf-8"}));'],
    ])), ['apps/ui/sources/other.ts']);
    await checkUiScriptBlobOwnership();
});
