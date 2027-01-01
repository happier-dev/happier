import test from 'node:test';
import assert from 'node:assert/strict';

import { createEasLocalBuildEnv } from '../pipeline/expo/eas-local-build-env.mjs';

test('EAS local builds disable expo doctor step by default', () => {
  const env = createEasLocalBuildEnv({ baseEnv: {}, platform: 'ios' });
  assert.equal(env.EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP, '1');
  assert.equal(env.EAS_SKIP_AUTO_FINGERPRINT, '1');
  assert.equal(env.EAS_BUILD_DISABLE_BUNDLE_JAVASCRIPT_STEP, '1');
  assert.equal(env.FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT, '30');
  assert.equal(env.RCT_USE_RN_DEP, '0');
  assert.equal(env.RCT_USE_PREBUILT_RNCORE, '0');
});

test('EAS local builds do not override explicit expo doctor setting', () => {
  const env = createEasLocalBuildEnv({
    baseEnv: {
      EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP: '0',
      EAS_SKIP_AUTO_FINGERPRINT: '',
      EAS_BUILD_DISABLE_BUNDLE_JAVASCRIPT_STEP: '',
      FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT: '5',
      RCT_USE_RN_DEP: '1',
      RCT_USE_PREBUILT_RNCORE: '1',
    },
    platform: 'ios',
  });
  assert.equal(env.EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP, '0');
  assert.equal(env.EAS_SKIP_AUTO_FINGERPRINT, '');
  assert.equal(env.EAS_BUILD_DISABLE_BUNDLE_JAVASCRIPT_STEP, '');
  assert.equal(env.FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT, '5');
  assert.equal(env.RCT_USE_RN_DEP, '1');
  assert.equal(env.RCT_USE_PREBUILT_RNCORE, '1');
});

test('EAS local builds do not set fastlane xcode settings timeout for android', () => {
  const env = createEasLocalBuildEnv({ baseEnv: {}, platform: 'android' });
  assert.equal(env.EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP, '1');
  assert.equal(env.EAS_SKIP_AUTO_FINGERPRINT, '1');
  assert.equal(env.EAS_BUILD_DISABLE_BUNDLE_JAVASCRIPT_STEP, '1');
  assert.ok(!('FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT' in env));
});

test('EAS local Android builds prefer IPv4 JVM networking by default (Docker/Dagger reliability)', () => {
  const env = createEasLocalBuildEnv({ baseEnv: {}, platform: 'android' });
  assert.match(env.JAVA_TOOL_OPTIONS, /-Djava\.net\.preferIPv4Stack=true/);
  assert.match(env.JAVA_TOOL_OPTIONS, /-Djava\.net\.preferIPv4Addresses=true/);
});

test('EAS local Android builds do not force IPv4 preference when disabled', () => {
  const env = createEasLocalBuildEnv({
    baseEnv: { HAPPIER_EAS_ANDROID_PREFER_IPV4: '0' },
    platform: 'android',
  });
  assert.doesNotMatch(env.JAVA_TOOL_OPTIONS, /-Xmx/i);
  assert.doesNotMatch(env.JAVA_TOOL_OPTIONS, /preferIPv4/);
});

test('EAS local Android builds append IPv4 preferences to existing JAVA_TOOL_OPTIONS', () => {
  const env = createEasLocalBuildEnv({
    baseEnv: { JAVA_TOOL_OPTIONS: '-Xmx2g' },
    platform: 'android',
  });
  assert.match(env.JAVA_TOOL_OPTIONS, /-Xmx2g/);
  assert.match(env.JAVA_TOOL_OPTIONS, /-Djava\.net\.preferIPv4Stack=true/);
  assert.match(env.JAVA_TOOL_OPTIONS, /-Djava\.net\.preferIPv4Addresses=true/);
});

test('EAS local Android builds set default Gradle heap tuning for dex-heavy local release builds', () => {
  const env = createEasLocalBuildEnv({ baseEnv: {}, platform: 'android' });
  assert.doesNotMatch(env.JAVA_TOOL_OPTIONS, /-Xmx/i);
  assert.match(env.GRADLE_OPTS, /-Xmx4096m/);
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.daemon=false/);
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.parallel=true/);
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.caching=true/);
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.workers\.max=2/);
  assert.match(env.GRADLE_OPTS, /-Dkotlin\.daemon\.jvm\.options=-Xmx2048m/);
  assert.equal(env['ORG_GRADLE_PROJECT_org.gradle.jvmargs'], '-Xmx4096m -Dfile.encoding=UTF-8');
  assert.equal(env['ORG_GRADLE_PROJECT_kotlin.daemon.jvmargs'], '-Xmx2048m');
  assert.equal(env.HAPPIER_ANDROID_GRADLE_JVMARGS, '-Xmx4096m -Dfile.encoding=UTF-8');
});

test('EAS local Android builds honor explicit heap tuning overrides', () => {
  const env = createEasLocalBuildEnv({
    baseEnv: {
      HAPPIER_EAS_ANDROID_GRADLE_HEAP_MB: '7168',
      HAPPIER_EAS_ANDROID_KOTLIN_DAEMON_HEAP_MB: '3072',
    },
    platform: 'android',
  });
  assert.doesNotMatch(env.JAVA_TOOL_OPTIONS, /-Xmx/i);
  assert.match(env.GRADLE_OPTS, /-Xmx7168m/);
  assert.match(env.GRADLE_OPTS, /-Dkotlin\.daemon\.jvm\.options=-Xmx3072m/);
  assert.equal(env['ORG_GRADLE_PROJECT_org.gradle.jvmargs'], '-Xmx7168m -Dfile.encoding=UTF-8');
  assert.equal(env['ORG_GRADLE_PROJECT_kotlin.daemon.jvmargs'], '-Xmx3072m');
  assert.equal(env.HAPPIER_ANDROID_GRADLE_JVMARGS, '-Xmx7168m -Dfile.encoding=UTF-8');
});

test('EAS local iOS builds reorder PATH so /usr/bin precedes /opt/homebrew/bin (rsync compatibility)', () => {
  const baseEnv = {
    PATH: '/Users/leeroy/.nvm/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  };
  const env = createEasLocalBuildEnv({ baseEnv, platform: 'ios' });
  assert.equal(
    env.PATH,
    '/Users/leeroy/.nvm/bin:/usr/bin:/opt/homebrew/bin:/bin:/usr/sbin:/sbin',
  );
});

test('EAS local iOS builds do not reorder PATH when /usr/bin already precedes /opt/homebrew/bin', () => {
  const baseEnv = {
    PATH: '/Users/leeroy/.nvm/bin:/usr/bin:/opt/homebrew/bin:/bin',
  };
  const env = createEasLocalBuildEnv({ baseEnv, platform: 'ios' });
  assert.equal(env.PATH, baseEnv.PATH);
});

test('EAS local builds disable Sentry auto upload when SENTRY_AUTH_TOKEN is missing (external contributors)', () => {
  const env = createEasLocalBuildEnv({ baseEnv: {}, platform: 'android' });
  assert.equal(env.SENTRY_DISABLE_AUTO_UPLOAD, 'true');
});

test('EAS local builds do not disable Sentry auto upload when SENTRY_AUTH_TOKEN is present', () => {
  const env = createEasLocalBuildEnv({ baseEnv: { SENTRY_AUTH_TOKEN: 'token' }, platform: 'android' });
  assert.ok(!('SENTRY_DISABLE_AUTO_UPLOAD' in env));
});

test('EAS local builds do not override explicit SENTRY_DISABLE_AUTO_UPLOAD setting', () => {
  const env = createEasLocalBuildEnv({
    baseEnv: { SENTRY_DISABLE_AUTO_UPLOAD: 'false' },
    platform: 'android',
  });
  assert.equal(env.SENTRY_DISABLE_AUTO_UPLOAD, 'false');
});

// Operator controls remain available on other runner sizes.
test('EAS local Android builds preserve explicit worker, parallel and cache settings', () => {
  const env = createEasLocalBuildEnv({
    baseEnv: {
      HAPPIER_EAS_ANDROID_GRADLE_WORKERS_MAX: '3',
      GRADLE_OPTS: '-Dorg.gradle.parallel=false -Dorg.gradle.caching=false',
    },
    platform: 'android',
  });
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.workers\.max=3/);
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.parallel=false/);
  assert.match(env.GRADLE_OPTS, /-Dorg\.gradle\.caching=false/);
  assert.doesNotMatch(env.GRADLE_OPTS, /-Dorg\.gradle\.(?:parallel|caching)=true/);
});

for (const platform of ['android', 'ios']) {
  test(`local ${platform} builds raise the Node heap floor without dropping inherited options`, () => {
    const buildEnv = (baseEnv) => createEasLocalBuildEnv({ baseEnv, platform });
    const defaultOptions = buildEnv({}).NODE_OPTIONS;
    assert.equal(defaultOptions, '--max-old-space-size=9216');
    assert.equal(buildEnv({ NODE_OPTIONS: '--trace-warnings' }).NODE_OPTIONS,
      `--trace-warnings ${defaultOptions}`);
    assert.equal(buildEnv({ NODE_OPTIONS: '--trace-warnings --max-old-space-size 4096' }).NODE_OPTIONS,
      `--trace-warnings ${defaultOptions}`);
    const larger = '--trace-warnings --max-old-space-size=12288';
    assert.equal(buildEnv({ NODE_OPTIONS: larger }).NODE_OPTIONS, larger);
  });
}
