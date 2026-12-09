#!/usr/bin/env node
// Publishes the patched React Native `react-android` AAR (every ABI, debug + release)
// for the current artifact key, so later prebuilds reuse it instead of compiling RN
// from source. Owner of the key and its consumers: plugins/withReactNativeAndroidArtifact.js.
//
//   node scripts/buildReactNativeAndroidArtifact.mjs --print-key   # cache key for CI
//   node scripts/buildReactNativeAndroidArtifact.mjs               # publish if missing
//   node scripts/buildReactNativeAndroidArtifact.mjs --prepare     # temporary prebuild if needed
//
// Without --prepare, publishing needs a source-mode android/ project: run `expo prebuild --platform android`
// while no artifact exists for the key (that is the default fallback), then this script.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { resolveReactNativeAndroidArtifact } = require('../plugins/withReactNativeAndroidArtifact.js');

// Every consumer ABI: CI and EAS build all four, local QA builds may pick any subset.
const ARCHITECTURES = 'armeabi-v7a,arm64-v8a,x86,x86_64';
// The RN source build is included as `react-native` (node_modules/react-native).
const PUBLISH_TASK = ':react-native:packages:react-native:ReactAndroid:publishReleasePublicationToMavenLocal';

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifact = resolveReactNativeAndroidArtifact({ uiDir });

if (!artifact.key) {
    console.error(`[react-native-android] ${artifact.reason}`);
    process.exit(1);
}
if (process.argv.includes('--print-key')) {
    console.log(artifact.key);
    process.exit(0);
}
if (artifact.available) {
    console.log(`[react-native-android] ${artifact.reason}; nothing to publish`);
    process.exit(0);
}

const androidDir = path.join(uiDir, 'android');
const stagingDir = `${artifact.artifactDir}.partial-${process.pid}`;
const stagingMaven = path.join(stagingDir, 'maven');
const isWindows = process.platform === 'win32';

function publishArtifact() {
    // Only this invocation's prebuild output belongs to its cleanup. Existing native
    // projects remain the caller's, including when validation or Gradle fails.
    const generatedAndroid = process.argv.includes('--prepare') && !fs.existsSync(androidDir);
    const started = Date.now();
    let exitCode = 0;
    try {
        if (generatedAndroid) {
            for (const [phase, args] of [
                ['prebuild', ['exec', 'expo', 'prebuild', '--platform', 'android', '--no-install']],
                ['hooks', ['run', 'eas-build-post-install']],
            ]) {
                const result = spawnSync(isWindows ? 'pnpm.cmd' : 'pnpm', args, {
                    cwd: uiDir, stdio: 'inherit', shell: isWindows,
                });
                if (result.status !== 0) {
                    throw new Error(`[react-native-android] ${phase} failed (exit ${result.status ?? result.signal ?? result.error?.code}).`);
                }
            }
        }

        const settingsGradle = path.join(androidDir, 'settings.gradle');
        if (!fs.existsSync(settingsGradle) || !fs.readFileSync(settingsGradle, 'utf8').includes(':packages:react-native:ReactAndroid')) {
            throw new Error('[react-native-android] android/ does not build React Native from source; run `expo prebuild --platform android` first.');
        }

        fs.rmSync(stagingDir, { recursive: true, force: true });
        fs.mkdirSync(stagingMaven, { recursive: true });
        const result = spawnSync(isWindows ? 'gradlew.bat' : './gradlew', [
            `-Dmaven.repo.local=${stagingMaven}`,
            `-PreactNativeArchitectures=${ARCHITECTURES}`,
            PUBLISH_TASK,
            '--console=plain',
        ], { cwd: androidDir, stdio: 'inherit', shell: isWindows });

        const version = artifact.inputs.reactNativeVersion;
        const moduleFile = path.join(stagingMaven, 'com/facebook/react/react-android', version, `react-android-${version}.module`);
        if (result.status !== 0 || !fs.existsSync(moduleFile)) {
            throw new Error(`[react-native-android] publishing ${artifact.key} failed (gradle exit ${result.status ?? result.signal ?? result.error?.code}).`);
        }

        const { patchContents, reactNativeDir, ...inputs } = artifact.inputs;
        fs.writeFileSync(path.join(stagingDir, 'artifact.json'), `${JSON.stringify({
            key: artifact.key,
            ...inputs,
            architectures: ARCHITECTURES.split(','),
            publishedAt: new Date().toISOString(),
        }, null, 2)}\n`);
        fs.rmSync(artifact.artifactDir, { recursive: true, force: true });
        fs.renameSync(stagingDir, artifact.artifactDir);
        console.log(`[react-native-android] published ${artifact.key} to ${artifact.artifactDir} in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (error) {
        console.error(error.message);
        exitCode = 1;
    } finally {
        for (const temporaryDir of [stagingDir, ...(generatedAndroid ? [androidDir] : [])]) {
            try {
                fs.rmSync(temporaryDir, { recursive: true, force: true });
            } catch (error) {
                console.error(`[react-native-android] cleanup failed for ${temporaryDir}: ${error.message}`);
                // The publication/failure above remains visible beside the cleanup failure.
            }
        }
    }
    return exitCode;
}

process.exitCode = publishArtifact();
