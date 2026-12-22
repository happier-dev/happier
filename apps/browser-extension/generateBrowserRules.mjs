import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const fieldRule = new URL('../../packages/protocol/src/browser/context/sensitiveFieldRule.ts', import.meta.url);
const textMasking = new URL('../../packages/protocol/src/browser/context/textMasking.ts', import.meta.url);
const cdpPolicy = new URL('../../packages/protocol/src/browser/policy/extensionCdpPolicy.ts', import.meta.url);
const background = new URL('./background.js', import.meta.url);
const capture = new URL('./capture.js', import.meta.url);
const nativeProbe = new URL('../../packages/protocol/src/browser/context/sensitiveFieldsExpression.json', import.meta.url);
const check = process.argv.includes('--check');

const compile = async source => stripTypeScriptTypes(
    (await readFile(source, 'utf8')).replace(/^export /gm, ''),
).split('\n').map(line => line.trimEnd()).join('\n').trim();
const [compiledFieldRule, compiledTextMasking, compiledCdpPolicy] = await Promise.all([
    compile(fieldRule), compile(textMasking), compile(cdpPolicy),
]);
const indent = text => text.split('\n').map(line => line ? `  ${line}` : '').join('\n');
const captureSource = await readFile(capture, 'utf8');
const region = /(  \/\/ BEGIN GENERATED browser capture masking\n)[\s\S]*?(  \/\/ END GENERATED browser capture masking)/;
if (!region.test(captureSource)) throw new Error('Missing browser capture masking region.');
const backgroundSource = await readFile(background, 'utf8');
const cdpRegion = /(\/\/ BEGIN GENERATED browser CDP policy\n)[\s\S]*?(\/\/ END GENERATED browser CDP policy)/;
if (!cdpRegion.test(backgroundSource)) throw new Error('Missing browser CDP policy region.');

const expression = `(() => {
${indent(compiledFieldRule)}
  for (const [element] of browserCaptureElements(document)) {
    if (isSensitiveElement(element)) return true;
  }
  return false;
})()`;
const elementPredicate = `(() => {\n${indent(compiledFieldRule)}\n  return isSensitiveElement;\n})()`;

const outputs = [
    [background, backgroundSource, backgroundSource.replace(cdpRegion, (_region, start, end) => `${start}${compiledCdpPolicy}\n${end}`)],
    [capture, captureSource, captureSource.replace(region, (_region, start, end) => `${start}${indent(compiledFieldRule)}\n\n${indent(compiledTextMasking)}\n${end}`)],
    [nativeProbe, await readFile(nativeProbe, 'utf8'), `${JSON.stringify({ expression, elementPredicate }, null, 2)}\n`],
];
for (const [file, current, expected] of outputs) {
    if (current === expected) continue;
    if (check) {
        console.error(`Regenerate ${file.pathname} with node apps/browser-extension/generateBrowserRules.mjs.`);
        process.exitCode = 1;
    } else {
        await writeFile(file, expected);
    }
}
