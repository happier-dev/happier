import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { hostname } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sourcePluginUiBuildOptions } from '../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { getStacksStorageRoot } from '../../stack/scripts/utils/paths/paths.mjs';
import { withJsonOwnerFileLock } from '../../stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
import { isPidAlive, observePidLiveness } from '../../stack/scripts/utils/proc/pids.mjs';
import { SOURCE_UI_ASSET_OUTPUT_PATHS, SOURCE_UI_ASSET_RECORD_FILENAME } from './sourceUiAssetPaths.mjs';
import localeAssetPaths from './localeAssetPaths.cjs';
import englishBootCopy from './englishBootCopy.cjs';
const { localeStorePath, isLocaleBundleName } = localeAssetPaths;
const requireHere = createRequire(import.meta.url);
const ts = requireHere('typescript');

async function writeChanged(path, contents) {
    if (await readFile(path, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; }) === contents) return;
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, contents);
    await rename(temporary, path);
}

// Retention (owner ruling 2026-11-15, growth fixes) keeps every bundle that the
// published map, a source asset record (published or staged) or a live
// preparation or Metro reader names.
// Owner decision 2026-11-29: dev Metro readers keep current + previous; older tabs reload.
// Concurrent publishers previously
// deleted bundles the other had written but not yet published. A preparation
// therefore names each bundle under the store lock before writing it, and
// retirement reads every reference under the same lock. Metro's block list skips
// `.tmp.` entries, so this bookkeeping never reaches a graph.
//
// The store is shared by every process using this checkout, whatever its HOME,
// Stack storage root or execution host (P03-LOCALE-FIX, 2026-11-17: a
// preparation under another storage root retired the bundles repo-dev's record
// named). Records therefore register their names in the store itself, and only
// the host that wrote a reference judges whether its record or process is gone.
const OWNERS = '.tmp.locale-preparations';
const REFERENCES = '.tmp.locale-references';
const HOST = hostname();
const withLocaleStore = (directory, action) =>
    withJsonOwnerFileLock(action, { lockPath: join(directory, '.tmp.locale-retention.lock'), errorLabel: 'locale bundle store' });

async function entries(path) {
    return readdir(path, { withFileTypes: true }).catch(error => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        return [];
    });
}

async function readJsonFile(path) {
    const contents = await readFile(path, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
    });
    return contents ? JSON.parse(contents) : null;
}

const ownerMarkerPath = directory => join(directory, OWNERS, `${process.pid}-${randomUUID()}.json`);

/** A dev Metro reader retains the current and immediately previous locale map. */
export async function openLocaleMapReader(uiPackageDir) {
    const directory = localeStorePath(uiPackageDir);
    const marker = ownerMarkerPath(directory);
    await withLocaleStore(directory, () =>
        writeChanged(marker, JSON.stringify({ host: HOST, pid: process.pid, paths: [], readsMap: true })));
    return { close: () => withLocaleStore(directory, () => rm(marker, { force: true })) };
}

/** A preparation's bundles stay retained until its map or record names them. */
export async function openLocalePreparation(directory) {
    const marker = ownerMarkerPath(directory);
    const paths = new Set();
    const remember = async assetPaths => {
        for (const path of assetPaths) paths.add(path);
        await writeChanged(marker, JSON.stringify({ host: HOST, pid: process.pid, paths: [...paths] }));
    };
    return {
        retain: (assetPath, contents) => withLocaleStore(directory, async () => {
            await remember([assetPath]);
            await writeChanged(assetPath, contents);
        }),
        retainReusedMap: (mapPath, contents, expectedPaths) => {
            const assets = mapAssetPaths(mapPath, contents);
            if (assets.length !== expectedPaths.length || assets.some((path, i) => path !== expectedPaths[i])) return false;
            return withLocaleStore(directory, async () => {
                try {
                    await Promise.all(assets.map(path => access(path)));
                } catch (error) {
                    if (error.code === 'ENOENT') return false;
                    throw error;
                }
                await remember(assets);
                return true;
            });
        },
        close: () => rm(marker, { force: true }),
    };
}

const referencePath = (directory, recordPath) =>
    join(directory, REFERENCES, `${createHash('sha256').update(recordPath).digest('hex').slice(0, 32)}.json`);

const namesIn = (directory, assetPaths) => (assetPaths ?? [])
    .filter(assetPath => dirname(resolve(assetPath)) === resolve(directory) && isLocaleBundleName(basename(assetPath)))
    .map(assetPath => basename(assetPath));

async function writeReference(directory, recordPath, names) {
    const path = referencePath(directory, recordPath);
    if (names.length === 0) await rm(path, { force: true });
    else await writeChanged(path, JSON.stringify({ host: HOST, recordPath, names: [...new Set(names)].sort() }));
}

/** Register a source asset record's locale bundles in each store it names, so a
 * preparation under any storage root or HOME keeps them while the record exists.
 * Like retirement, a failure is reported and never fails the record's writer. */
export async function registerLocaleReferences(recordPath, assetPaths) {
    const stores = new Set(assetPaths.filter(path => isLocaleBundleName(basename(path))).map(path => dirname(resolve(path))));
    for (const directory of stores) {
        await withLocaleStore(directory, () => writeReference(directory, resolve(recordPath), namesIn(directory, assetPaths)))
            .catch(error => console.error(`[source-ui] phase=locale-reference status=failed reason=${error.code ?? error.message}`));
    }
}

// Source asset records sit beside Plugin UI inventories: the UI-owned ones under
// .expo/hstack, each Stack's Expo inventory, their in-flight compiler stages and
// explicit inventories. Content-addressed names make a basename match exact.
// They are the records this process can see; the store's reference index adds
// every record written or seen under any other storage root or HOME.
// A compiler stage is scratch of the process its name carries. Once that process
// is gone its record serves nothing, so it retains nothing (nl4, 2026-12-23: a
// killed preparation's stage pinned a 330 MB generation for hours).
const exitedStage = recordPath => {
    const pid = /[\\/]\.happier-plugin-ui-stage-(\d+)-[^\\/]*[\\/]/u.exec(recordPath)?.[1];
    // Same liveness rule as the Plugin UI stage reaper: only a dead owner releases.
    return pid !== undefined && observePidLiveness(pid).status === 'dead';
};

async function visibleRecords(uiPackageDir) {
    const records = new Map();
    const read = async path => {
        if (exitedStage(path)) return;
        const record = await readJsonFile(path);
        if (record) records.set(resolve(path), record.assetPaths);
    };
    const inventoryParent = async parent => {
        await read(join(parent, SOURCE_UI_ASSET_RECORD_FILENAME));
        for (const entry of await entries(parent)) {
            if (entry.isDirectory() && entry.name.startsWith('.happier-plugin-ui-stage-')) {
                await read(join(parent, entry.name, 'inputs', SOURCE_UI_ASSET_RECORD_FILENAME));
            }
        }
    };
    const visit = async directory => {
        for (const entry of await entries(directory)) {
            const path = join(directory, entry.name);
            if (entry.isDirectory() && entry.name !== 'locales' && entry.name !== 'artifacts') await visit(path);
            else if (entry.name === SOURCE_UI_ASSET_RECORD_FILENAME) await read(path);
        }
    };
    await visit(resolve(uiPackageDir, '.expo/hstack'));
    await read(resolve(uiPackageDir, 'sources/sync/domains/plugins/availability', SOURCE_UI_ASSET_RECORD_FILENAME));
    const inventory = process.env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY;
    if (inventory) await inventoryParent(dirname(inventory));
    const storage = getStacksStorageRoot();
    for (const stack of await entries(storage)) {
        if (!stack.isDirectory()) continue;
        for (const instance of await entries(join(storage, stack.name, 'expo-dev'))) {
            if (instance.isDirectory()) await inventoryParent(join(storage, stack.name, 'expo-dev', instance.name, 'plugin-ui'));
        }
    }
    return records;
}

/** Index every visible record, then read the whole index. A host drops only its
 * own references whose record is gone; another host's record path may simply
 * not exist here. */
async function referencedBundleNames(uiPackageDir, directory) {
    for (const [recordPath, assetPaths] of await visibleRecords(uiPackageDir)) {
        const names = namesIn(directory, assetPaths);
        if (names.length > 0) await writeReference(directory, recordPath, names);
    }
    const names = new Set();
    for (const entry of await entries(join(directory, REFERENCES))) {
        const path = join(directory, REFERENCES, entry.name);
        const reference = await readJsonFile(path).catch(() => null);
        let referenced = reference?.names ?? [];
        // Only an absent record (ENOENT) releases its names; an unreadable one keeps them.
        const record = reference?.host !== HOST ? undefined
            : exitedStage(reference.recordPath) ? null : await readJsonFile(reference.recordPath).catch(() => undefined);
        if (record !== undefined) {
            referenced = record ? namesIn(directory, record.assetPaths) : [];
            await writeReference(directory, reference.recordPath, referenced);
        }
        for (const name of referenced) names.add(name);
    }
    return names;
}

async function liveLocaleOwners(directory) {
    const owners = [];
    for (const entry of await entries(join(directory, OWNERS))) {
        const marker = join(directory, OWNERS, entry.name);
        const owner = await readJsonFile(marker).catch(() => null);
        if (owner && ((owner.host ?? HOST) !== HOST || isPidAlive(owner.pid))) {
            owners.push({ marker, owner });
        } else {
            await rm(marker, { force: true });
        }
    }
    return owners;
}

const mapAssetPaths = (mapPath, map) =>
    [...map.matchAll(/require\(("(?:[^"\\]|\\.)*\.locale\.bundle")\)/gu)]
        .map(match => resolve(dirname(mapPath), JSON.parse(match[1])));

/** Publish the map and retire bundles under the same lock readers join. */
export async function publishLocaleMap({ uiPackageDir, directory = localeStorePath(uiPackageDir), outputPath, contents,
    maps = [{ outputPath, contents }] }) {
    await withLocaleStore(directory, async () => {
        const previous = await Promise.all(maps.map(async ({ outputPath }) => ({ outputPath,
            contents: await readFile(outputPath, 'utf8').catch(error => {
                if (error.code !== 'ENOENT') throw error;
                return '';
            }),
        })));
        const owners = await liveLocaleOwners(directory);
        if (previous.some((map, i) => map.contents !== maps[i].contents)) {
            const outgoing = previous.flatMap(map => mapAssetPaths(map.outputPath, map.contents));
            const incoming = maps.flatMap(map => mapAssetPaths(map.outputPath, map.contents));
            if (outgoing.length > 0) {
                for (const { marker, owner } of owners) {
                    if (!owner.readsMap) continue;
                    owner.paths = [...new Set([...outgoing, ...incoming])];
                    await writeChanged(marker, JSON.stringify(owner));
                }
            }
            for (const { outputPath, contents } of maps) await writeChanged(outputPath, contents);
        }
        try {
            const retained = await referencedBundleNames(uiPackageDir, directory);
            for (const { outputPath, contents } of maps) {
                for (const name of namesIn(directory, mapAssetPaths(outputPath, contents))) retained.add(name);
            }
            for (const { owner } of owners) {
                for (const path of owner.paths) retained.add(basename(path));
            }
            for (const entry of await entries(directory)) {
                if (!entry.isFile() || !isLocaleBundleName(entry.name) || retained.has(entry.name)) continue;
                await unlink(join(directory, entry.name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
            }
        } catch (error) {
            // Failure to retire is observable but does not fail publication.
            console.error(`[source-ui] phase=locale-retention status=failed reason=${error.code ?? error.message}`);
        }
    });
}

/** Compile copy at the existing UI preparation boundary; Metro only registers its asset IDs. */
export async function prepareLocaleAssets(options = {}) {
    if (options.preparation) return await compileLocaleAssets(options);
    const preparation = await openLocalePreparation(options.outputDirectory ?? localeStorePath(options.uiPackageDir));
    try { return await compileLocaleAssets({ ...options, preparation }); }
    finally { await preparation.close(); }
}

/**
 * Prunes sibling-locale branches from multi-locale translation maps using the
 * same canonical rule as `englishBootCopy.cjs`, keeping `defaultLanguage` (for
 * English fallback) plus the requested locale(s) (`zh-Hant` also retains `zh-Hans`).
 * Each shared source file is parsed once and sliced per target locale.
 */
function createLocaleSourcePruner({ supportedCodes, defaultLanguage }) {
    const spellingToCode = new Map();
    for (const code of supportedCodes) {
        for (const spelling of englishBootCopy.localeKeySpellings(code)) {
            spellingToCode.set(spelling, code);
        }
    }
    const excludedBasenames = new Set([...supportedCodes, 'zh-HantOverrides']);
    const analysisCache = new Map();

    const keyOfProperty = property => {
        if (ts.isPropertyAssignment(property)) {
            if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) return property.name.text;
        } else if (ts.isShorthandPropertyAssignment(property)) {
            return property.name.text;
        }
        return null;
    };
    const isPlainTextNode = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
    const collapseSpans = spans => {
        const sorted = [...spans].sort((a, b) => (a.start - b.start) || (b.end - a.end));
        const out = [];
        let maxEnd = -1;
        for (const span of sorted) {
            if (span.start >= maxEnd) {
                out.push(span);
                maxEnd = span.end;
            }
        }
        return out;
    };
    const analyzeSource = (filePath, src) => {
        const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
        const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, src);
        const propSpans = [];
        const visit = node => {
            if (ts.isObjectLiteralExpression(node)) {
                const props = node.properties;
                const english = props.find(prop => keyOfProperty(prop) === defaultLanguage);
                if (english && !(ts.isPropertyAssignment(english) && isPlainTextNode(english.initializer))) {
                    const found = [];
                    for (const prop of props) {
                        const key = keyOfProperty(prop);
                        const code = key ? spellingToCode.get(key) : undefined;
                        if (code && code !== defaultLanguage) {
                            scanner.setTextPos(prop.end);
                            const end = scanner.scan() === ts.SyntaxKind.CommaToken ? scanner.getTextPos() : prop.end;
                            found.push({
                                code,
                                start: prop.getStart(sf),
                                end,
                            });
                        }
                    }
                    if (found.length > 0) propSpans.push(...found);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
        // Index unexported top-level single-declarator `const X = ...;` and `function X(...)`
        // statements plus their exact AST identifier references so declarations only referenced
        // by stripped sibling-locale properties (or by other pruned declarations) can be removed
        // cleanly without regex false positives on comments, strings, types, or property names.
        const unexportedDecls = new Map();
        const stmtRefs = [];
        if (propSpans.length > 0) {
            const isInsideSpan = (start, end, spans) => spans.some(s => start >= s.start && end <= s.end);
            const collectRefs = (node, out, skipSpans) => {
                if (!node) return;
                if (skipSpans && isInsideSpan(node.getStart(sf), node.end, skipSpans)) return;
                if (ts.isTypeNode(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return;
                if (ts.isIdentifier(node)) {
                    out.add(node.text);
                    return;
                }
                if (ts.isPropertyAccessExpression(node)) {
                    collectRefs(node.expression, out, skipSpans);
                    return;
                }
                if (ts.isPropertyAssignment(node)) {
                    if (ts.isComputedPropertyName(node.name)) collectRefs(node.name.expression, out, skipSpans);
                    collectRefs(node.initializer, out, skipSpans);
                    return;
                }
                if (ts.isShorthandPropertyAssignment(node)) {
                    out.add(node.name.text);
                    if (node.objectAssignmentInitializer) collectRefs(node.objectAssignmentInitializer, out, skipSpans);
                    return;
                }
                if (ts.isBindingElement(node)) {
                    if (node.propertyName && ts.isComputedPropertyName(node.propertyName)) {
                        collectRefs(node.propertyName.expression, out, skipSpans);
                    }
                    if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
                        collectRefs(node.name, out, skipSpans);
                    }
                    collectRefs(node.initializer, out, skipSpans);
                    return;
                }
                if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
                    if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
                        collectRefs(node.name, out, skipSpans);
                    }
                    collectRefs(node.initializer, out, skipSpans);
                    return;
                }
                if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
                    for (const param of node.parameters) collectRefs(param, out, skipSpans);
                    collectRefs(node.body, out, skipSpans);
                    return;
                }
                if (ts.isImportDeclaration(node)) return;
                ts.forEachChild(node, child => collectRefs(child, out, skipSpans));
            };
            for (const stmt of sf.statements) {
                const start = stmt.getStart(sf);
                const end = stmt.end;
                let declName = null;
                const isExported = stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
                if (!isExported && ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1) {
                    const decl = stmt.declarationList.declarations[0];
                    if (ts.isIdentifier(decl.name)) declName = decl.name.text;
                } else if (!isExported && ts.isFunctionDeclaration(stmt) && stmt.name) {
                    declName = stmt.name.text;
                }
                const entry = { name: declName, start, end, stmt };
                if (declName) unexportedDecls.set(declName, entry);
                stmtRefs.push(entry);
            }
            return { src, sf, propSpans, unexportedDecls, stmtRefs, collectRefs };
        }
        return { src, sf, propSpans, unexportedDecls, stmtRefs, collectRefs: null };
    };

    const getAnalysis = filePath => {
        let pending = analysisCache.get(filePath);
        if (!pending) {
            pending = readFile(filePath, 'utf8').then(src => analyzeSource(filePath, src));
            analysisCache.set(filePath, pending);
        }
        return pending;
    };

    return {
        appliesTo(filePath) {
            if (!englishBootCopy.appliesTo(filePath)) return false;
            return !excludedBasenames.has(basename(filePath, '.ts'));
        },
        async transform(filePath, keepCodes) {
            const { src, propSpans, unexportedDecls, stmtRefs, collectRefs } = await getAnalysis(filePath);
            if (propSpans.length === 0) return src;
            const keepSet = new Set(keepCodes);
            const rawDropSpans = [];
            for (const span of propSpans) {
                if (!keepSet.has(span.code)) rawDropSpans.push(span);
            }
            if (rawDropSpans.length === 0) return src;
            const dropSpans = collapseSpans(rawDropSpans);
            const sliceWithout = spans => {
                let out = '';
                let pos = 0;
                for (const span of spans) {
                    out += src.slice(pos, span.start);
                    pos = span.end;
                }
                return out + src.slice(pos);
            };
            const prunedDeclNames = new Set();
            if (unexportedDecls.size > 0 && collectRefs) {
                // Only prune declarations that were referenced BEFORE stripping (so initially-unreferenced
                // declarations match englishBootCopy.cjs behavior and stay untouched).
                const initialRefs = new Set();
                for (const entry of stmtRefs) collectRefs(entry.stmt, initialRefs, null);
                const eligible = new Set([...unexportedDecls.keys()].filter(name => initialRefs.has(name)));
                for (;;) {
                    const liveRefs = new Set();
                    for (const entry of stmtRefs) {
                        if (entry.name && prunedDeclNames.has(entry.name)) continue;
                        collectRefs(entry.stmt, liveRefs, dropSpans);
                    }
                    let changed = false;
                    for (const name of eligible) {
                        if (prunedDeclNames.has(name)) continue;
                        if (!liveRefs.has(name)) {
                            prunedDeclNames.add(name);
                            changed = true;
                        }
                    }
                    if (!changed) break;
                }
            }
            const extraSpans = [...prunedDeclNames].map(name => unexportedDecls.get(name));
            if (extraSpans.length === 0) return sliceWithout(dropSpans);
            return sliceWithout(collapseSpans([...dropSpans, ...extraSpans]));
        },
    };
}

async function compileLocaleAssets({ uiPackageDir,
    outputDirectory = localeStorePath(uiPackageDir),
    outputPath = resolve(uiPackageDir, SOURCE_UI_ASSET_OUTPUT_PATHS.locales),
    publicationPath = outputPath,
    preparation,
    projection,
}) {
    const { build } = await import('esbuild');
    const repoRoot = resolve(uiPackageDir, '../..');
    const languagePath = resolve(uiPackageDir, 'sources/text/_all.ts');
    const { SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE = 'en' } = await import(pathToFileURL(languagePath).href);
    const sourceOptions = await sourcePluginUiBuildOptions({ repoRoot });
    const pruner = createLocaleSourcePruner({ supportedCodes: SUPPORTED_LANGUAGE_CODES, defaultLanguage: DEFAULT_LANGUAGE });
    const inputPaths = new Set([fileURLToPath(import.meta.url), fileURLToPath(new URL('./sourceUiAssetPaths.mjs', import.meta.url)),
        fileURLToPath(new URL('./localeAssetPaths.cjs', import.meta.url)),
        fileURLToPath(new URL('./englishBootCopy.cjs', import.meta.url)), languagePath]);
    const assets = { native: [], web: [] };
    const assetPaths = [];
    const languages = SUPPORTED_LANGUAGE_CODES.filter(language => language !== DEFAULT_LANGUAGE);
    const platforms = projection ? [projection] : ['native', 'web'];
    const decoder = new TextDecoder();
    for (const platform of platforms) {
        // Share parsing across languages while keeping each bundle independently loadable
        // and pruned to its own language plus English fallback.
        // Web configures its own Zod copy before any translation imports validate schemas.
        const bootstrap = platform === 'web'
            ? `import ${JSON.stringify(fileURLToPath(new URL('../sources/boot/configureZodLocale.ts', import.meta.url)))};\n` : '';
        const built = await Promise.all(languages.map(async language => {
            const keepCodes = language === 'zh-Hant' ? [DEFAULT_LANGUAGE, 'zh-Hant', 'zh-Hans'] : [DEFAULT_LANGUAGE, language];
            const result = await build({
                entryPoints: [{ in: 'locale:' + language, out: language }],
                outdir: outputDirectory, absWorkingDir: uiPackageDir, bundle: true, platform: 'browser',
                format: platform === 'web' ? 'esm' : 'cjs',
                target: ['es2020'], minify: true, charset: 'utf8', write: false, metafile: true,
                plugins: [{ name: 'authored-workspace-source', setup(builder) {
                    builder.onResolve({ filter: /^locale:/ }, args => ({ namespace: 'locale', path: args.path.slice('locale:'.length) }));
                    builder.onLoad({ filter: /.*/, namespace: 'locale' }, ({ path: lang }) => {
                        const host = lang === 'zh-Hans' ? 'zhHans' : lang === 'zh-Hant' ? 'zhHant' : lang;
                        return {
                            contents: `${bootstrap}import { ${host} } from './translations/${lang}';\nimport * as pluginTranslations from './bundledPluginTranslations/${lang}.generated';\nexport const bundle = { host: ${host}, plugins: pluginTranslations.BUNDLED_PLUGIN_TRANSLATIONS, ...(pluginTranslations.BUNDLED_PLUGIN_TRANSLATION_KEY_RANGES_BY_PLUGIN_ID ? { pluginKeyRangesByPluginId: pluginTranslations.BUNDLED_PLUGIN_TRANSLATION_KEY_RANGES_BY_PLUGIN_ID } : {}) };`,
                            loader: 'ts', resolveDir: resolve(uiPackageDir, 'sources/text'),
                        };
                    });
                    builder.onLoad({ filter: /[\\/]sources[\\/]text[\\/]translations[\\/][^\\/]+\.ts$/ }, async args => {
                        if (!pruner.appliesTo(args.path)) return null;
                        return {
                            contents: await pruner.transform(args.path, keepCodes),
                            loader: 'ts',
                            resolveDir: dirname(args.path),
                        };
                    });
                    builder.onResolve({ filter: /^@happier-dev\// }, args => {
                        const path = sourceOptions.resolveSourceImport(args.path);
                        return path ? { path } : undefined;
                    });
                } }],
            });
            return { language, result };
        }));
        const outputs = new Map();
        for (const { language, result } of built) {
            for (const input of Object.keys(result.metafile.inputs)) {
                if (!input.startsWith('locale:')) inputPaths.add(resolve(uiPackageDir, input));
            }
            outputs.set(language, result.outputFiles[0].contents);
        }
        // Decode one bundle at a time instead of retaining all decoded translations alongside UTF-8 bytes.
        for (const language of languages) {
            const source = outputs.get(language);
            const digest = createHash('sha256').update(source).digest('hex');
            const assetPath = join(outputDirectory, `${digest}${platform === 'web' ? '.web' : ''}.locale.bundle`);
            await preparation.retain(assetPath, decoder.decode(source));
            assetPaths.push(assetPath);
            let specifier = relative(dirname(publicationPath), assetPath).replaceAll('\\', '/');
            if (!specifier.startsWith('.')) specifier = `./${specifier}`;
            assets[platform].push(`    ${JSON.stringify(language)}: require(${JSON.stringify(specifier)}),`);
        }
    }
    // Platform siblings keep development and production graphs on their own
    // projection without relying on production-only dead code elimination.
    const webOutputPath = projection === 'web' ? outputPath : outputPath.replace(/\.js$/u, '.web.js');
    const maps = platforms.map(platform => ({
        outputPath: platform === 'web' ? webOutputPath : outputPath,
        contents: `// Generated by prepareLocaleAssets.mjs.\nexport const LOCALE_ASSETS = {\n${assets[platform].join('\n')}\n};\n`,
    }));
    if (outputPath === publicationPath) {
        await publishLocaleMap({ uiPackageDir, directory: outputDirectory, ...maps[0], maps });
    } else {
        for (const { outputPath: path, contents } of maps) await writeChanged(path, contents);
    }
    return { outputPath, webOutputPath, assetPaths, inputPaths: [...inputPaths] };
}
