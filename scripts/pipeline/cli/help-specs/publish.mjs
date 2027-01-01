// @ts-check

import { formatPublicReleaseChannelChoices } from '../../release/lib/public-release-rings.mjs';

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
const publicReleaseChannelChoices = formatPublicReleaseChannelChoices();

export const COMMAND_HELP_PUBLISH = {
  'publish-cli-binaries': {
    summary: 'Build + publish CLI binaries to GitHub Releases (rolling + version tags).',
    usage:
      `node scripts/pipeline/run.mjs publish-cli-binaries --channel <${publicReleaseChannelChoices}> [--release-message <text>] [--dry-run]`,
    options: [
      `--channel <${publicReleaseChannelChoices}>        Required.`,
      '--allow-stable <bool>            true|false (default: false).',
      '--release-message <text>         Optional.',
      '--run-contracts <auto|true|false> (default: auto).',
      '--check-installers <bool>        true|false (default: true).',
      '--prepared-artifacts             Publish the complete native matrix already staged in the CLI artifacts directory.',
      '--resolve-version-only           Resolve the exact rolling version without building or publishing.',
      '--github-output <path>            Write the resolved version for a GitHub Actions matrix handoff.',
      '--allow-dirty <bool>             true|false (default: false).',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: [
      'Requires MINISIGN_SECRET_KEY and MINISIGN2_SECRET_KEY (+ MINISIGN_PASSPHRASE and MINISIGN2_PASSPHRASE if encrypted).',
      'Publishes a rolling tag (cli-stable/cli-preview/cli-dev) and a versioned tag (cli-vX.Y.Z...).',
    ],
    examples: ['node scripts/pipeline/run.mjs publish-cli-binaries --channel preview --release-message "CLI preview"'],
  },

  'publish-hstack-binaries': {
    summary: 'Build + publish hstack binaries to GitHub Releases (rolling + version tags).',
    usage:
      `node scripts/pipeline/run.mjs publish-hstack-binaries --channel <${publicReleaseChannelChoices}> [--release-message <text>] [--dry-run]`,
    options: [
      `--channel <${publicReleaseChannelChoices}>        Required.`,
      '--allow-stable <bool>            true|false (default: false).',
      '--release-message <text>         Optional.',
      '--run-contracts <auto|true|false> (default: auto).',
      '--check-installers <bool>        true|false (default: true).',
      '--allow-dirty <bool>             true|false (default: false).',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Requires MINISIGN_SECRET_KEY and MINISIGN2_SECRET_KEY (+ MINISIGN_PASSPHRASE and MINISIGN2_PASSPHRASE if encrypted).'],
    examples: ['node scripts/pipeline/run.mjs publish-hstack-binaries --channel preview --release-message "Stack preview"'],
  },

  'publish-runner-binaries': {
    summary: 'Build + publish signed Happier Runner binaries to GitHub Releases.',
    usage:
      `node scripts/pipeline/run.mjs publish-runner-binaries --channel <${publicReleaseChannelChoices}> [--release-message <text>] [--dry-run]`,
    options: [
      `--channel <${publicReleaseChannelChoices}>        Required.`,
      '--allow-stable <bool>            true|false (default: false).',
      '--release-message <text>         Optional.',
      '--run-contracts <auto|true|false> (default: auto).',
      '--check-installers <bool>        true|false (default: true).',
      '--allow-dirty <bool>             true|false (default: false).',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Publishes only targets admitted by the Runner product registry and requires the canonical Minisign release key.'],
    examples: ['node scripts/pipeline/run.mjs publish-runner-binaries --channel preview'],
  },

  'publish-server-runtime': {
    summary: 'Build + publish relay-server (server runner) runtime binaries to GitHub Releases.',
    usage:
      `node scripts/pipeline/run.mjs publish-server-runtime --channel <${publicReleaseChannelChoices}> [--release-message <text>] [--dry-run]`,
    options: [
      `--channel <${publicReleaseChannelChoices}>        Required.`,
      '--allow-stable <bool>            true|false (default: false).',
      '--release-message <text>         Optional.',
      '--run-contracts <auto|true|false> (default: auto).',
      '--check-installers <bool>        true|false (default: true).',
      '--allow-dirty <bool>             true|false (default: false).',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Requires MINISIGN_SECRET_KEY and MINISIGN2_SECRET_KEY (+ MINISIGN_PASSPHRASE and MINISIGN2_PASSPHRASE if encrypted).'],
    examples: ['node scripts/pipeline/run.mjs publish-server-runtime --channel preview --release-message "Relay server preview"'],
  },

  'publish-ui-web': {
    summary: 'Build + publish the UI web bundle as GitHub release assets.',
    usage:
      `node scripts/pipeline/run.mjs publish-ui-web --channel <${publicReleaseChannelChoices}> [--release-message <text>] [--dry-run]`,
    options: [
      `--channel <${publicReleaseChannelChoices}>        Required.`,
      '--allow-stable <bool>            true|false (default: false).',
      '--release-message <text>         Optional.',
      '--run-contracts <auto|true|false> (default: auto).',
      '--check-installers <bool>        true|false (default: true).',
      '--allow-dirty <bool>             true|false (default: false).',
      '--dry-run',
      '--secrets-source <auto|env|keychain>',
      '--keychain-service <name>         (default: happier/pipeline).',
      '--keychain-account <name>',
    ],
    bullets: ['Publishes a rolling tag and a versioned tag for the UI web bundle assets.'],
    examples: ['node scripts/pipeline/run.mjs publish-ui-web --channel preview --release-message "UI web preview"'],
  },
};
