import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const fieldRule = new URL('../../packages/protocol/src/browser/context/sensitiveFieldRule.ts', import.meta.url);
const textMasking = new URL('../../packages/protocol/src/browser/context/textMasking.ts', import.meta.url);
const capture = new URL('./capture.js', import.meta.url);
const nativeProbe = new URL('../../packages/protocol/src/browser/context/sensitiveFieldsExpression.json', import.meta.url);
const check = process.argv.includes('--check');

const compile = async source => stripTypeScriptTypes(
    (await readFile(source, 'utf8')).replace(/^export /gm, ''),
    { mode: 'transform' },
).trim();
const [compiledFieldRule, compiledTextMasking] = await Promise.all([compile(fieldRule), compile(textMasking)]);
const indent = text => text.split('\n').map(line => line ? `  ${line}` : '').join('\n');
const captureSource = await readFile(capture, 'utf8');
const region = /(  \/\/ BEGIN GENERATED browser capture masking\n)[\s\S]*?(  \/\/ END GENERATED browser capture masking)/;
if (!region.test(captureSource)) throw new Error('Missing browser capture masking region.');

const expression = `(() => {
${indent(compiledFieldRule)}
  for (const [element] of browserCaptureElements(document)) {
    if (isSensitiveElement(element)) return true;
  }
  return false;
})()`;
const elementPredicate = `(() => {\n${indent(compiledFieldRule)}\n  return isSensitiveElement;\n})()`;

const outputs = [
    [capture, captureSource, captureSource.replace(region, (_region, start, end) => `${start}${indent(compiledFieldRule)}\n\n${indent(compiledTextMasking)}\n${end}`)],
    [nativeProbe, await readFile(nativeProbe, 'utf8'), `${JSON.stringify({ expression, elementPredicate }, null, 2)}\n`],
];
for (const [file, current, expected] of outputs) {
    if (current === expected) continue;
    if (check) {
        console.error(`Regenerate ${file.pathname} with node apps/browser-extension/generateSensitiveFieldRule.mjs.`);
        process.exitCode = 1;
    } else {
        await writeFile(file, expected);
    }
}
