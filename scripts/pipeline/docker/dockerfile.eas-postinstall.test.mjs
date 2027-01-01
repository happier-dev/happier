import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import ts from "typescript";

import { collectWorkspacePackageJsonPaths } from "../../../apps/stack/scripts/utils/proc/workspace_package_manifests.mjs";
import { readWorkspaceBuildInputs } from "../../../apps/stack/scripts/utils/fs/workspaceBuildInputs.mjs";
import { readPluginHostInputManifests } from "../../../packages/protocol/scripts/pluginHostProtocolReferences.mjs";
import { workspaceBuildStartsDirectly } from "../../../apps/stack/scripts/utils/proc/workspace_build_start.mjs";
import { execPnpm } from "../../workspaces/execPnpmCommand.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");

function extractStageSection(dockerfile, stageMarker) {
  const start = dockerfile.indexOf(stageMarker);
  assert.ok(start >= 0, `missing stage marker: ${stageMarker}`);
  const after = dockerfile.slice(start);
  const nextFromIndex = after.indexOf("\nFROM ");
  return nextFromIndex >= 0 ? after.slice(0, nextFromIndex) : after;
}

function webappWorkspaceBuildStep(builder) {
  const step = [...builder.matchAll(/^RUN (?:.*\\\n)*[^\n]+/gm)]
    .map(([line]) => line)
    .find((line) => line.includes("--filter @happier-dev/protocol") && line.includes("run postinstall:real"));
  assert.ok(step, "the webapp builder must build Protocol before Expo export");
  return step;
}

function collectCopiedSources(...stages) {
  return stages.flatMap((stage) => [...stage.matchAll(/^COPY\s+([^\s]+)\s+[^\s]+$/gm)]
    .map(([, input]) => input.replace(/\/$/, '')));
}

function includesSource(copiedSources, source) {
  return copiedSources.some((input) => source === input || source.startsWith(`${input}/`));
}

function assertStaticSourceClosure(builderName, copiedSources, entrypoint) {
  const pendingSources = [path.join(repoRoot, entrypoint)];
  const checkedSources = new Set();
  while (pendingSources.length > 0) {
    const file = pendingSources.pop();
    if (checkedSources.has(file)) continue;
    checkedSources.add(file);
    const source = path.relative(repoRoot, file).split(path.sep).join('/');
    assert.ok(includesSource(copiedSources, source),
      `${builderName} must copy ${source}, a source dependency of ${entrypoint}`);
    const parsed = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of parsed.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      if (statement.isTypeOnly || statement.importClause?.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) continue;
      pendingSources.push(path.resolve(path.dirname(file), specifier.text));
    }
  }
}

test("Dockerfile deps stages include the pnpm setup, workspace graph and postinstall in minimal build contexts", () => {
  const dockerfilePath = path.join(repoRoot, "Dockerfile");
  const raw = fs.readFileSync(dockerfilePath, "utf8");

  for (const marker of [
    "FROM ${NODE_ALPINE_IMAGE} AS deps-alpine",
    "FROM --platform=$BUILDPLATFORM ${NODE_ALPINE_IMAGE} AS deps-alpine-build",
    "FROM ${NODE_DEBIAN_IMAGE} AS deps-debian",
  ]) {
    const section = extractStageSection(raw, marker);
    assert.match(section, /COPY scripts\/pipeline\/expo\/eas-postinstall\.mjs scripts\/pipeline\/expo\//);
    assert.match(section, /COPY scripts\/ci\/setup-pnpm\.mjs \.\/scripts\/ci\//);
    assert.match(section, /COPY package\.json pnpm-lock\.yaml pnpm-workspace\.yaml \.\//);
    assert.match(section, /COPY --parents apps\/\*\/package\.json packages\/\*\/package\.json packages\/plugins\/\*\/package\.json \.\//);
    if (marker.endsWith('AS deps-debian')) {
      const dockerIgnore = fs.readFileSync(path.join(repoRoot, '.dockerignore'), 'utf8');
      assert.match(dockerIgnore, /^!patches\/?$/m, 'root dependency patches must enter the Docker build context');
      assert.match(dockerIgnore, /^!patches\/\*\*$/m, 'root dependency patch contents must enter the Docker build context');
      const patchCopyIndex = section.search(/^\s*COPY\s+patches\/?\s+\.\/patches\/?\s*$/m);
      const installIndex = section.indexOf('pnpm install --frozen-lockfile');
      assert.ok(patchCopyIndex >= 0 && patchCopyIndex < installIndex,
        'server dependencies must consume root dependency patches during the existing install');
    }
  }
});

test("Dockerfile deps stages copy shared workspace build tooling for derived workspace postinstall builds", () => {
  const dockerfilePath = path.join(repoRoot, "Dockerfile");
  const raw = fs.readFileSync(dockerfilePath, "utf8");

  for (const marker of [
    "FROM ${NODE_ALPINE_IMAGE} AS deps-alpine",
    "FROM --platform=$BUILDPLATFORM ${NODE_ALPINE_IMAGE} AS deps-alpine-build",
    "FROM ${NODE_DEBIAN_IMAGE} AS deps-debian",
  ]) {
    const section = extractStageSection(raw, marker);
    const installIndex = section.indexOf("pnpm install --frozen-lockfile");
    const copyIndex = section.indexOf("COPY scripts/workspaces ./scripts/workspaces");

    assert.ok(installIndex >= 0, `${marker} must install dependencies`);
    assert.ok(copyIndex >= 0, `${marker} must copy scripts/workspaces`);
    assert.ok(
      copyIndex < installIndex,
      `${marker} must copy the canonical bootstrap invocation owner before installation`,
    );
  }
});

test("the webapp builder supplies the plugin sources consumed by Protocol postinstall", async () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const buildIndex = builder.indexOf(webappWorkspaceBuildStep(builder));
  const copyInputs = collectCopiedSources(builder.slice(0, buildIndex));

  const protocolRoot = path.join(repoRoot, "packages/protocol");
  const { pluginRoots } = await readPluginHostInputManifests(protocolRoot);
  assert.ok(pluginRoots.length > 0, "Protocol must discover the bundled plugins from the CLI manifest");
  for (const root of pluginRoots) {
    const source = path.relative(repoRoot, path.join(root, "src")).split(path.sep).join("/");
    assert.ok(includesSource(copyInputs, source),
      `webapp builder must copy ${source} before Protocol postinstall`);
  }
});

test("the webapp builder supplies the workspace compiler source closure before Protocol postinstall", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const deps = extractStageSection(raw, "FROM --platform=$BUILDPLATFORM ${NODE_ALPINE_IMAGE} AS deps-alpine-build");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const buildIndex = builder.indexOf(webappWorkspaceBuildStep(builder));
  assertStaticSourceClosure("webapp builder", collectCopiedSources(deps, builder.slice(0, buildIndex)),
    "scripts/workspaces/buildTypeScriptPackageDist.mjs");
});

test("the webapp image builds Protocol without waiting for a turn on a development host", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const deps = extractStageSection(raw, "FROM --platform=$BUILDPLATFORM ${NODE_ALPINE_IMAGE} AS deps-alpine-build");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const buildIndex = builder.indexOf(webappWorkspaceBuildStep(builder));
  const env = Object.fromEntries([...`${deps}\n${builder.slice(0, buildIndex)}`.matchAll(/^ENV (\w+)=(.*)$/gm)]
    .map(([, key, value]) => [key, value]));
  assert.equal(workspaceBuildStartsDirectly({ env }), true, "the image has no hstack-exec to wait with");
});

test("the webapp image selects the workspace declaration producers required by transfers", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const filters = [...webappWorkspaceBuildStep(builder).matchAll(/--filter (\S+)/g)]
    .flatMap(([, target]) => ["--filter", target]);
  const selection = JSON.parse(execPnpm([...filters, "list", "--depth", "-1", "--json"], {
    cwd: repoRoot, encoding: "utf8",
  }));
  const selectedNames = new Set(selection.map(({ name }) => name));
  const transfers = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages/transfers/package.json"), "utf8"));
  assert.ok(selectedNames.has(transfers.name), "the webapp build must include transfers");
  for (const dependency of Object.keys(transfers.dependencies)) {
    assert.ok(selectedNames.has(dependency), `the workspace build must select ${dependency} for transfers`);
  }
});

test("the webapp builder supplies the artifact viewer compiler and its bundled declarations", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const preparationIndex = builder.indexOf("RUN node apps/ui/scripts/prepareUiBrowserBundles.mjs");
  assert.ok(preparationIndex >= 0, "the webapp builder must prepare its browser bundles before Expo export");
  const copiedSources = collectCopiedSources(builder.slice(0, preparationIndex));
  assertStaticSourceClosure("webapp builder", copiedSources, "apps/ui/scripts/prepareUiBrowserBundles.mjs");
  assert.ok(includesSource(copiedSources, "apps/cli/assets/bundled-plugin-manifests"),
    "artifact viewer discovery requires the CLI's bundled plugin declarations");
});

test("the webapp builder can compile the page editor preview using copied workspace sources alone", async (t) => {
  const { buildPageEditPreviewBundle } = await import("../../../apps/ui/scripts/buildPageEditPreviewBundle.mjs");
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const preparationIndex = builder.indexOf("RUN node apps/ui/scripts/prepareUiBrowserBundles.mjs");
  assert.ok(preparationIndex >= 0);
  const copiedSources = collectCopiedSources(builder.slice(0, preparationIndex));

  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "happier-docker-page-preview-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  for (const source of [
    "apps/ui/sources/sync/domains/browser/pageEdits",
    "packages/protocol/package.json",
    "packages/protocol/src",
    "packages/visitor-script/package.json",
    "packages/visitor-script/src",
  ]) {
    assert.ok(includesSource(copiedSources, source), `webapp builder must copy ${source} before browser preparation`);
    const destination = path.join(fixture, source);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(path.join(repoRoot, source), destination, { recursive: true });
  }
  const modules = path.join(fixture, "node_modules/@happier-dev");
  fs.mkdirSync(modules, { recursive: true });
  for (const name of ["protocol", "visitor-script"]) fs.symlinkSync(path.join(fixture, "packages", name), path.join(modules, name), "junction");
  assert.equal(fs.existsSync(path.join(fixture, "packages/protocol/dist")), false);

  const uiPackageDir = path.join(fixture, "apps/ui");
  const { metafile } = await buildPageEditPreviewBundle({ uiPackageDir, metafile: true });
  const inputs = Object.keys(metafile.inputs).map(input =>
    path.relative(fixture, path.resolve(uiPackageDir, input)).split(path.sep).join("/"));
  assert.ok(inputs.includes("apps/ui/sources/sync/domains/browser/pageEdits/writeOnPage.ts"));
  assert.ok(inputs.includes("packages/visitor-script/src/pageEdits.ts"));
  assert.ok(inputs.some(input => input.startsWith("packages/protocol/src/")));
  for (const source of inputs.filter(input => input.startsWith("apps/") || input.startsWith("packages/"))) {
    assert.ok(!source.split("/").includes("dist"), `preview unexpectedly compiled ${source}`);
    assert.ok(includesSource(copiedSources, source), `webapp builder must copy preview input ${source}`);
  }
});

test("the webapp builder prepares the source plugin inventory and locale inputs before Expo export", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const exportIndex = builder.indexOf("exec expo export");
  assert.ok(exportIndex >= 0, "the webapp builder must export the app");
  const preparation = builder.slice(0, exportIndex);
  assert.match(preparation, /^    apps\/stack\/scripts\/build\/build_source_web_ui\.mjs \\$/m,
    "the isolated builder needs the source input compiler to produce Metro's inventory and locale maps");
  assert.match(preparation, /^ENV HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY=\/repo\//m);
  assert.match(preparation, /inventoryPath.*\$HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY/);
});

test("Docker supplies the CLI workspace config inherited by the UI input compiler", (t) => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const preparationIndex = builder.indexOf("apps/stack/scripts/build/build_source_web_ui.mjs");
  assert.ok(preparationIndex >= 0);
  const copiedSources = collectCopiedSources(builder.slice(0, preparationIndex));

  // Recreate the isolated CLI config tree and let the real compiler input reader follow extends.
  const cli = fs.mkdtempSync(path.join(os.tmpdir(), "happier-docker-cli-config-"));
  t.after(() => fs.rmSync(cli, { recursive: true, force: true }));
  for (const file of ["scripts/tsconfig.json", "tsconfig.json"]) {
    if (!includesSource(copiedSources, `apps/cli/${file}`)) continue;
    const destination = path.join(cli, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, "apps/cli", file), destination);
  }
  assert.deepEqual(readWorkspaceBuildInputs(cli, { sourceRoots: ["scripts"] }),
    ["scripts/tsconfig.json", "tsconfig.json"]);
});

test("Docker supplies the shared browser tab-group module before Expo export", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const builder = extractStageSection(raw, "FROM deps-alpine-build AS webapp-builder");
  const exportIndex = builder.indexOf("exec expo export");
  assert.ok(exportIndex >= 0);
  assertStaticSourceClosure("webapp builder", collectCopiedSources(builder.slice(0, exportIndex)),
    "apps/ui/sources/components/browser/tabGroups/tabGroupPresentation.ts");
});

test("server images share the production dependency closure and retain their declared runtime workspaces", async () => {
  const raw = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  const deps = extractStageSection(raw, "FROM ${NODE_DEBIAN_IMAGE} AS deps-debian");
  assert.match(deps, /COPY --parents apps\/\*\/package\.json packages\/\*\/package\.json packages\/plugins\/\*\/package\.json \.\//);
  assert.match(deps, /COPY apps\/ui\/tools\/postinstall \.\/apps\/ui\/tools\/postinstall/);

  const builder = extractStageSection(raw, "FROM deps-debian AS server-builder");
  assert.match(builder, /COPY packages \.\/packages/);
  const copiedSources = collectCopiedSources(deps, builder);
  const admissionLauncher = 'apps/stack/bin/hstack-exec';
  assert.ok(includesSource(copiedSources, admissionLauncher),
    'server builder must copy the canonical workspace compiler admission process entry point');
  // The image runs the stack source bundle; its owner must be fully present in the builder.
  assertStaticSourceClosure("server builder", copiedSources, 'apps/stack/scripts/build/build_source_runtime.mjs');
  const generateIndex = builder.indexOf("pnpm --filter @happier-dev/server run generate:providers");
  const bundleIndex = builder.indexOf("apps/stack/scripts/build/build_source_runtime.mjs");
  assert.ok(generateIndex >= 0 && generateIndex < bundleIndex,
    "the builder must generate provider clients before the source-bundle owner bundles the server");
  assert.ok(builder.includes("for flavor in full light") && builder.includes("/repo/.server-runtime/$flavor"));
  assert.match(builder, /happier-server; provider=postgres/);
  assert.match(builder, /happier-server-light; provider=sqlite/);
  assert.match(builder, /generate-embedded-feature-policies\.mjs/);
  assert.doesNotMatch(builder, /run (?:build(?=\s|$)|postinstall:real)|runTypeScriptCli|typecheck/);

  const runtime = extractStageSection(raw, "FROM server-builder AS server-runtime");
  assert.match(runtime, /RUN node <<'NODE'/);
  assert.match(runtime, /fs\.rmSync/);
  extractStageSection(raw, "FROM server-runtime AS server-stress");
  const server = extractStageSection(raw, "FROM ${NODE_DEBIAN_IMAGE} AS server");
  assert.match(server, /COPY --from=server-runtime --chown=node:node \/repo\/node_modules \/repo\/node_modules/);

  const workspaces = new Map();
  for (const file of await collectWorkspacePackageJsonPaths(repoRoot)) {
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    workspaces.set(pkg.name, { dir: path.relative(repoRoot, path.dirname(file)).split(path.sep).join("/"), pkg });
  }
  const visited = new Set();
  const checkRuntimeWorkspace = (name) => {
    if (visited.has(name) || !workspaces.has(name)) return;
    visited.add(name);
    const { dir, pkg } = workspaces.get(name);
    assert.ok(server.includes(`/repo/${dir} /repo/${dir}`), `server image must retain runtime workspace ${name}`);
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      checkRuntimeWorkspace(dep);
    }
  };
  checkRuntimeWorkspace("@happier-dev/server");

  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "happier-docker-runtime-"));
  const writePackage = (dir, pkg) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  };
  try {
    for (const name of visited) {
      const { dir, pkg } = workspaces.get(name);
      writePackage(path.join(fixtureRoot, dir), pkg);
      if (name !== "@happier-dev/server") {
        writePackage(path.join(fixtureRoot, "node_modules", ...name.split("/")), pkg);
      }
    }
    writePackage(path.join(fixtureRoot, "apps/server/node_modules/sharp"), {
      name: "sharp", version: "0.35.5", optionalDependencies: { "@img/sharp-linux-x64": "0.35.5" },
    });
    writePackage(path.join(fixtureRoot, "apps/server/node_modules/@img/sharp-linux-x64"), {
      name: "@img/sharp-linux-x64", version: "0.35.5",
    });
    const nativeAddon = path.join(fixtureRoot, "apps/server/node_modules/@img/sharp-linux-x64/runtime.node");
    // The hoisted default Prisma client loads its generated WASM compiler from .prisma.
    const queryCompiler = path.join(fixtureRoot, "node_modules/.prisma/client/query_compiler_fast_bg.wasm-base64.js");
    for (const file of [nativeAddon, queryCompiler]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "runtime-output");
    }
    writePackage(path.join(fixtureRoot, "node_modules/redis-memory-server"), {
      name: "redis-memory-server", version: "0.16.0", dependencies: { "extract-zip": "^2.0.1" },
    });
    writePackage(path.join(fixtureRoot, "node_modules/extract-zip"), { name: "extract-zip", version: "2.0.1" });
    writePackage(path.join(fixtureRoot, "node_modules/@happier-dev/cli"), {
      name: "@happier-dev/cli", dependencies: { "@huggingface/transformers": "^3.8.1" },
    });
    writePackage(path.join(fixtureRoot, "node_modules/@huggingface/transformers"), {
      name: "@huggingface/transformers", dependencies: { sharp: "^0.34.1" },
    });
    writePackage(path.join(fixtureRoot, "node_modules/@huggingface/transformers/node_modules/sharp"), {
      name: "sharp", version: "0.34.5",
    });
    const projection = runtime.match(/RUN node <<'NODE'\n([\s\S]*?)\nNODE/);
    assert.ok(projection, "the shared runtime stage must invoke its dependency projection");
    const result = spawnSync(process.execPath, ["-e", projection[1]], { cwd: fixtureRoot, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(fixtureRoot, "node_modules/@huggingface/transformers")), false);
    assert.equal(fs.existsSync(path.join(fixtureRoot, "node_modules/@happier-dev/cli")), false);
    assert.equal(fs.existsSync(path.join(fixtureRoot, "apps/server/node_modules/sharp/package.json")), true);
    for (const file of [nativeAddon, queryCompiler]) assert.equal(fs.readFileSync(file, "utf8"), "runtime-output");
    assert.equal(fs.existsSync(path.join(fixtureRoot, "node_modules/redis-memory-server/package.json")), false);
    assert.equal(fs.existsSync(path.join(fixtureRoot, "node_modules/extract-zip/package.json")), false);
    for (const name of visited) {
      if (name !== "@happier-dev/server") {
        assert.equal(fs.existsSync(path.join(fixtureRoot, "node_modules", ...name.split("/"), "package.json")), true,
          `projection must retain declared runtime workspace ${name}`);
      }
    }
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
