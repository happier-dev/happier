// @ts-check

import {
  MOBILE_RELEASE_ENVIRONMENT_CHOICES,
  MOBILE_OTA_ENVIRONMENT_CHOICES,
  MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES,
} from '../../expo/mobile-release-environments.mjs';

/**
 * @typedef {{
 *   summary: string;
 *   usage: string;
 *   options?: string[];
 *   bullets: string[];
 *   examples: string[];
 * }} CommandHelpSpec
 */

/** @type {Record<string, CommandHelpSpec>} */
export const COMMAND_HELP_EXPO = {
  'ui-mobile-release': {
    summary: 'Expo mobile release entrypoint (OTA, native build, submit).',
    usage:
      `node scripts/pipeline/run.mjs ui-mobile-release --environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}> --action <ota|native|native_submit> --platform <ios|android|all> [--profile <easProfile>]`,
    options: [
      `--environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}>  Required.`,
      '--action <ota|native|native_submit> Required. OTA also accepts production-preview.',
      '--platform <ios|android|all>        Required.',
      '--profile <name>                   Required for native/native_submit; must match the selected lane (internaldev*, internalpreview*, dev*, preview*, production*).',
      '--publish-apk-release <auto|true|false> (default: auto).',
      '--native-build-mode <cloud|local>  (default: cloud).',
      '--native-local-runtime <host|dagger> (default: host).',
      '--rehearsal                        Build iOS locally in a disposable checkout with local versioning and frozen signing credentials.',
      '--build-json <path>                (default: /tmp/eas_build.json).',
      '--out-dir <dir>                    (default: dist/ui-mobile).',
      '--interactive <auto|true|false>    (default: auto).',
      '--eas-cli-version <ver>            Optional; pins EAS CLI.',
      '--dump-view <bool>                 Optional; debug EAS build view.',
      "--fingerprint-mode <always|if-changed> (default: always). Skips cloud native builds when the EAS fingerprint matches the latest finished build for that profile/platform.",
      '--testflight-distribution-mode <inline|deferred> (default: inline). Deferred leaves Apple processing/group attachment to the canonical recovery workflow.',
      '--preflight-only                  For native_submit, validate the configured external TestFlight groups without building or submitting.',
      '--release-message <text>           Optional; passed to OTA or APK release publish.',
      '--ui-version-bump <patch|minor|major> Optional; bump apps/ui marketing version before builds.',
      '--ui-version <x.y.z>               Optional; set apps/ui marketing version before builds.',
      '--allow-dirty <true|false>         (default: false). Only affects version bump flags.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>           (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: [
      'This command composes expo-ota / expo-native-build / expo-submit for convenience.',
      'native_submit is intentionally limited to dev, preview, and production because only those lanes have store submit profiles.',
      'native_submit also runs App Store Connect external TestFlight distribution when APP_STORE_CONNECT_<ENV>_EXTERNAL_GROUPS is configured.',
      'Hosted release workflows defer that external distribution step so Apple processing does not hold the release critical path; the existing TestFlight recovery workflow reconciles the exact submitted build.',
      'TestFlight group selections are verified against the selected app before a release build starts; prefer a stable exact group name over a replaceable App Store Connect resource id.',
      'Expo OTA and submit default to interactive on a local TTY and non-interactive in CI or when output is piped.',
      'Cloud native builds use two unified paths: interactive local TTY runs schedule normally and then resolve the build via EAS list/view; CI/non-interactive runs keep the direct JSON path.',
      "For local iOS builds, use --native-build-mode local and keep --native-local-runtime host (requires Xcode).",
      'For local Android builds, you may use --native-local-runtime dagger for containerized reproducibility.',
    ],
    examples: [
      'node scripts/pipeline/run.mjs ui-mobile-release --environment internaldev --action ota --platform all',
      'node scripts/pipeline/run.mjs ui-mobile-release --environment internalpreview --action native --platform android --profile internalpreview-apk --native-build-mode local --native-local-runtime dagger',
      'node scripts/pipeline/run.mjs ui-mobile-release --environment dev --action native_submit --platform all --profile dev',
      'node scripts/pipeline/run.mjs ui-mobile-release --environment production-preview --action ota --platform all',
      'node scripts/pipeline/run.mjs ui-mobile-release --environment production --action native --platform ios --profile production --native-build-mode local --native-local-runtime host',
    ],
  },

  'expo-ota': {
    summary: 'Publish an Expo OTA update for the given environment.',
    usage: `node scripts/pipeline/run.mjs expo-ota --environment <${MOBILE_OTA_ENVIRONMENT_CHOICES}> [--message <text>] [--dry-run]`,
    options: [
      `--environment <${MOBILE_OTA_ENVIRONMENT_CHOICES}>  Required.`,
      '--message <text>                   Optional.',
      '--interactive <auto|true|false>    (default: auto).',
      '--eas-cli-version <ver>            Optional; pins EAS CLI.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>           (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: [
      'Requires Expo auth (EXPO_TOKEN or EAS local login).',
      'Local TTY runs can prompt through EAS login/setup; CI and piped runs stay non-interactive.',
      'internaldev, internalpreview, dev, and alpha publish to same-name Expo update channels. Use production-preview for the production app on the preview channel. Signed OTA publication runs locally.',
    ],
    examples: [
      'node scripts/pipeline/run.mjs expo-ota --environment internaldev --message "Internal dev OTA"',
      'node scripts/pipeline/run.mjs expo-ota --environment internalpreview --message "Internal preview OTA"',
      'node scripts/pipeline/run.mjs expo-ota --environment dev --message "Dev OTA"',
      'node scripts/pipeline/run.mjs expo-ota --environment production-preview --message "Preview OTA"',
    ],
  },

  'expo-native-build': {
    summary: 'Build a native Expo app (EAS Build) and write build metadata to a JSON file.',
    usage:
      'node scripts/pipeline/run.mjs expo-native-build --platform <ios|android> --profile <profile> --out <buildJsonPath> [--build-mode cloud|local] [--artifact-out <path>]',
    options: [
      '--platform <ios|android>          Required.',
      '--profile <name>                 Required; EAS build profile.',
      '--out <path>                     Required; build JSON output path.',
      '--build-mode <cloud|local>       Optional; overrides profile runner.',
      '--local-runtime <host|dagger>    Optional; only applies to local builds.',
      '--artifact-out <path>            Optional; writes IPA/AAB/APK to this path for local builds.',
      '--interactive <auto|true|false>  (default: auto). Local TTY cloud builds resolve metadata via EAS list/view; dagger stays non-interactive.',
      '--eas-cli-version <ver>          Optional; pins EAS CLI.',
      '--dump-view <bool>               true|false (default: true).',
      "--fingerprint-mode <always|if-changed> (default: always). If-changed is CI-oriented (requires non-interactive + EXPO_TOKEN).",
      "--wait <true|false>              Optional; overrides native-build's wait behavior (default: true).",
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: [
      'Use ui-mobile-release if you want a higher-level flow (build + submit).',
      'Cloud builds are interactive on local TTY runs, then the pipeline resolves the created build via EAS list/view and writes the same build JSON output contract.',
      'CI/non-interactive cloud builds keep the direct --json path for stronger determinism.',
    ],
    examples: [
      'node scripts/pipeline/run.mjs expo-native-build --platform ios --profile production --out /tmp/eas_build.ios.json --build-mode local --local-runtime host --artifact-out dist/ui-mobile/happier-production-ios.ipa',
    ],
  },

  'expo-download-apk': {
    summary: 'Download the Android APK from a previous EAS Build JSON output.',
    usage:
      `node scripts/pipeline/run.mjs expo-download-apk --environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}> [--build-json <path>] [--out-dir <dir>]`,
    options: [
      `--environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}>  Required.`,
      '--build-json <path>               (default: /tmp/eas_build.json).',
      '--out-dir <dir>                   (default: dist/ui-mobile).',
      '--eas-cli-version <ver>           Optional; pins EAS CLI.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>          (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Only relevant for *-apk EAS profiles.'],
    examples: ['node scripts/pipeline/run.mjs expo-download-apk --environment dev --build-json /tmp/eas_build.json'],
  },

  'expo-mobile-meta': {
    summary: 'Compute/emit mobile release metadata (used by workflows).',
    usage:
      `node scripts/pipeline/run.mjs expo-mobile-meta --environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}> [--download-ok true|false] [--out-json <path>]`,
    options: [
      `--environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}>  Required.`,
      '--download-ok <bool>              true|false (default: false).',
      '--app-version <semver>            Optional override.',
      '--out-json <path>                 Optional; write JSON metadata to a file.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>          (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Mostly used internally by release automation.'],
    examples: ['node scripts/pipeline/run.mjs expo-mobile-meta --environment dev --out-json dist/ui-mobile/meta.json'],
  },

  'expo-submit': {
    summary: 'Submit a native build to TestFlight / Play Store (EAS Submit).',
    usage:
      `node scripts/pipeline/run.mjs expo-submit --environment <${MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES}> --platform <ios|android|all> [--profile <submitProfile>] [--path <artifactPath>]`,
    options: [
      `--environment <${MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES}>  Required.`,
      '--platform <ios|android|all>       Required.',
      '--profile <name>                  Optional; EAS submit profile.',
      '--path <path>                     Optional; submit a local artifact (IPA/AAB/APK).',
      '--project-dir <dir>               Optional; use a prepared Expo submit project.',
      '--interactive <auto|true|false>   (default: auto).',
      '--eas-cli-version <ver>           Optional; pins EAS CLI.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>          (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: [
      'Use --path to submit a locally-built artifact.',
      'Submit defaults to interactive on a local TTY and non-interactive in CI or when output is piped.',
    ],
    examples: [
      'node scripts/pipeline/run.mjs expo-submit --environment dev --platform all --profile dev',
      'node scripts/pipeline/run.mjs expo-submit --environment production --platform ios --profile production --path dist/ui-mobile/happier-production-ios-v0.1.0.ipa',
    ],
  },

  'expo-testflight-distribute': {
    summary: 'Distribute an iOS TestFlight build to external groups via App Store Connect.',
    usage:
      `node scripts/pipeline/run.mjs expo-testflight-distribute --environment <${MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES}> --external-groups <group1,group2> [--profile <submitProfile>] [--build-json <path>] [--eas-build-id <id>] [--build-number <num>] [--app-version <semver>]`,
    options: [
      `--environment <${MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES}>  Required.`,
      '--profile <name>                  Optional; submit profile / App Store Connect config owner.',
      '--external-groups <csv>           Required; comma-separated external group names or ids.',
      '--build-json <path>               Optional; build JSON output from expo-native-build.',
      '--eas-build-id <id>               Optional; resolves build metadata via EAS Build view.',
      '--build-number <num>              Optional override when known already.',
      '--app-version <semver>            Optional override when known already.',
      '--submit-beta-review <auto|true|false> (default: auto).',
      '--wait-processing <true|false>    (default: true).',
      '--processing-timeout-seconds <n>  (default: 3600).',
      '--eas-cli-version <ver>           Optional; pins EAS CLI for build-id lookup.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: [
      'Requires APPLE_API_PRIVATE_KEY and the matching apps/ui/eas.json submit profile App Store Connect config.',
      'Uses the same iOS build metadata that expo-submit / expo-native-build produce.',
      'External group names are resolved from the selected App Store Connect app, and internal groups are ignored.',
      'Respects the same env-file / Keychain bundle secret loading flags as the other Expo pipeline commands.',
    ],
    examples: [
      'node scripts/pipeline/run.mjs expo-testflight-distribute --environment dev --external-groups "External Beta" --build-json /tmp/eas_build.ios.json --profile dev',
      'node scripts/pipeline/run.mjs expo-testflight-distribute --environment production --external-groups "Prod TestFlight" --eas-build-id abc123 --submit-beta-review false',
    ],
  },

  'expo-publish-apk-release': {
    summary: 'Publish an Android APK asset as a GitHub Release (used for dev/preview distribution).',
    usage:
      `node scripts/pipeline/run.mjs expo-publish-apk-release --environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}> --apk-path <path> --target-sha <sha> [--release-message <text>]`,
    options: [
      `--environment <${MOBILE_RELEASE_ENVIRONMENT_CHOICES}>  Required.`,
      '--apk-path <path>                 Required.',
      '--target-sha <sha>                Required.',
      '--version <version>               Optional; publish the exact admitted candidate version.',
      '--release-message <text>          Optional.',
      '--release-message-file <path>     Optional; read release notes from a file.',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>          (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Used by ui-mobile-release when building APK profiles.'],
    examples: [
      'node scripts/pipeline/run.mjs expo-publish-apk-release --environment dev --apk-path dist/ui-mobile/happier-dev-android.apk --target-sha $(git rev-parse HEAD)',
      'node scripts/pipeline/run.mjs expo-publish-apk-release --environment preview --apk-path dist/ui-mobile/happier-preview-android.apk --target-sha $(git rev-parse HEAD)',
    ],
  },
};
