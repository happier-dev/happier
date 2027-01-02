/* eslint-disable @typescript-eslint/naming-convention */
/**
 * GENERATED FILE CONTRACT (WS1.T3)
 *
 * Data-only locator and provenance records.
 * Contribution declarations are ingested from generator-normalized manifest
 * data by the same canonical path used for installed plugins.
 */

import type { PluginSourceSpecV1 } from '@happier-dev/protocol/plugins/source-spec';

export type BundledFirstPartyPluginMetadata = Readonly<{
  agentId?: string;
  pluginId: string;
  pluginPackageId: string;
  packageName: string;
  packageVersion: string;
  manifestPath: string;
}>;

export type BundledFirstPartyPluginLocator = Readonly<{
  pluginId: string;
  manifestRelativePath: string;
  manifestPath: string;
  daemonEntryPath: string | null;
  devDaemonEntryPath?: string | null;
  sourceSpec: PluginSourceSpecV1;
}>;

export const BUNDLED_FIRST_PARTY_PLUGIN_PACKAGE_NAMES: readonly string[] = Object.freeze([
  "@happier-dev/plugins-analytics-views",
  "@happier-dev/plugins-antigravity",
  "@happier-dev/plugins-app-context",
  "@happier-dev/plugins-asciinema",
  "@happier-dev/plugins-auggie",
  "@happier-dev/plugins-backup-destinations",
  "@happier-dev/plugins-bot-templates",
  "@happier-dev/plugins-channel-discord",
  "@happier-dev/plugins-channel-email",
  "@happier-dev/plugins-channel-slack",
  "@happier-dev/plugins-channel-telegram",
  "@happier-dev/plugins-channels",
  "@happier-dev/plugins-claude",
  "@happier-dev/plugins-cliproxyapi",
  "@happier-dev/plugins-cloudflare-ai-gateway",
  "@happier-dev/plugins-codebuddy",
  "@happier-dev/plugins-codex",
  "@happier-dev/plugins-copilot",
  "@happier-dev/plugins-cursor",
  "@happier-dev/plugins-custom-acp",
  "@happier-dev/plugins-database-bigquery",
  "@happier-dev/plugins-database-clickhouse",
  "@happier-dev/plugins-database-workbench",
  "@happier-dev/plugins-deepseek",
  "@happier-dev/plugins-deploy-cloudflare",
  "@happier-dev/plugins-deploy-railway",
  "@happier-dev/plugins-deploy-vercel",
  "@happier-dev/plugins-deployment-neon",
  "@happier-dev/plugins-deployment-railway",
  "@happier-dev/plugins-deployment-supabase",
  "@happier-dev/plugins-deployment-templates",
  "@happier-dev/plugins-design",
  "@happier-dev/plugins-devcontainer",
  "@happier-dev/plugins-devin",
  "@happier-dev/plugins-dns-route53",
  "@happier-dev/plugins-document-previews",
  "@happier-dev/plugins-droid",
  "@happier-dev/plugins-elevenlabs",
  "@happier-dev/plugins-fx",
  "@happier-dev/plugins-gemini",
  "@happier-dev/plugins-google",
  "@happier-dev/plugins-grok",
  "@happier-dev/plugins-infisical",
  "@happier-dev/plugins-inspector",
  "@happier-dev/plugins-jira",
  "@happier-dev/plugins-kilo",
  "@happier-dev/plugins-kimi",
  "@happier-dev/plugins-kiro",
  "@happier-dev/plugins-klipy",
  "@happier-dev/plugins-lang-markdown",
  "@happier-dev/plugins-lang-typescript",
  "@happier-dev/plugins-lang-web",
  "@happier-dev/plugins-linear",
  "@happier-dev/plugins-lmstudio",
  "@happier-dev/plugins-machine-agent37",
  "@happier-dev/plugins-machine-boat",
  "@happier-dev/plugins-machine-coder",
  "@happier-dev/plugins-machine-crabbox",
  "@happier-dev/plugins-machine-cua",
  "@happier-dev/plugins-machine-daytona",
  "@happier-dev/plugins-machine-digitalocean",
  "@happier-dev/plugins-machine-docker-sandboxes",
  "@happier-dev/plugins-machine-e2b",
  "@happier-dev/plugins-machine-fly",
  "@happier-dev/plugins-machine-freestyle",
  "@happier-dev/plugins-machine-hetzner",
  "@happier-dev/plugins-machine-lima",
  "@happier-dev/plugins-machine-lume",
  "@happier-dev/plugins-machine-maritime",
  "@happier-dev/plugins-machine-modal",
  "@happier-dev/plugins-machine-railway",
  "@happier-dev/plugins-machine-recipes",
  "@happier-dev/plugins-machine-services",
  "@happier-dev/plugins-machine-ssh",
  "@happier-dev/plugins-machine-superserve",
  "@happier-dev/plugins-machine-upstash-box",
  "@happier-dev/plugins-machine-vercel",
  "@happier-dev/plugins-minimax",
  "@happier-dev/plugins-muse",
  "@happier-dev/plugins-office-editor",
  "@happier-dev/plugins-ohmypi",
  "@happier-dev/plugins-ollama",
  "@happier-dev/plugins-onepassword",
  "@happier-dev/plugins-openai",
  "@happier-dev/plugins-openai-compat",
  "@happier-dev/plugins-openai-models",
  "@happier-dev/plugins-opencode",
  "@happier-dev/plugins-openrouter",
  "@happier-dev/plugins-outbound-notify",
  "@happier-dev/plugins-pi",
  "@happier-dev/plugins-posthog",
  "@happier-dev/plugins-qwen",
  "@happier-dev/plugins-review-coderabbit",
  "@happier-dev/plugins-review-deepsec",
  "@happier-dev/plugins-review-panels",
  "@happier-dev/plugins-review-slices",
  "@happier-dev/plugins-scm-azure-devops",
  "@happier-dev/plugins-scm-bitbucket",
  "@happier-dev/plugins-scm-git",
  "@happier-dev/plugins-scm-github",
  "@happier-dev/plugins-scm-gitlab",
  "@happier-dev/plugins-scm-sapling",
  "@happier-dev/plugins-sentry",
  "@happier-dev/plugins-seo",
  "@happier-dev/plugins-seo-dataforseo",
  "@happier-dev/plugins-social",
  "@happier-dev/plugins-telemetry",
  "@happier-dev/plugins-triage",
  "@happier-dev/plugins-vault",
  "@happier-dev/plugins-vercel-ai-gateway",
  "@happier-dev/plugins-xai",
  "@happier-dev/plugins-zai",
]);

export const BUNDLED_FIRST_PARTY_PLUGIN_METADATA: readonly BundledFirstPartyPluginMetadata[] = Object.freeze(
[
  {
    "manifestPath": "bundled:happier.analytics-views",
    "packageName": "@happier-dev/plugins-analytics-views",
    "packageVersion": "0.0.0",
    "pluginId": "happier.analytics-views",
    "pluginPackageId": "analytics-views"
  },
  {
    "agentId": "antigravity",
    "manifestPath": "bundled:happier.agent.antigravity",
    "packageName": "@happier-dev/plugins-antigravity",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.antigravity",
    "pluginPackageId": "antigravity"
  },
  {
    "manifestPath": "bundled:happier.app-context",
    "packageName": "@happier-dev/plugins-app-context",
    "packageVersion": "0.0.0",
    "pluginId": "happier.app-context",
    "pluginPackageId": "app-context"
  },
  {
    "manifestPath": "bundled:happier.asciinema",
    "packageName": "@happier-dev/plugins-asciinema",
    "packageVersion": "0.0.0",
    "pluginId": "happier.asciinema",
    "pluginPackageId": "asciinema"
  },
  {
    "agentId": "auggie",
    "manifestPath": "bundled:happier.agent.auggie",
    "packageName": "@happier-dev/plugins-auggie",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.auggie",
    "pluginPackageId": "auggie"
  },
  {
    "manifestPath": "bundled:happier.backup.destinations",
    "packageName": "@happier-dev/plugins-backup-destinations",
    "packageVersion": "0.0.0",
    "pluginId": "happier.backup.destinations",
    "pluginPackageId": "backup-destinations"
  },
  {
    "manifestPath": "bundled:happier.bot.templates",
    "packageName": "@happier-dev/plugins-bot-templates",
    "packageVersion": "0.0.0",
    "pluginId": "happier.bot.templates",
    "pluginPackageId": "bot-templates"
  },
  {
    "manifestPath": "bundled:happier.channel.discord",
    "packageName": "@happier-dev/plugins-channel-discord",
    "packageVersion": "0.0.0",
    "pluginId": "happier.channel.discord",
    "pluginPackageId": "channel-discord"
  },
  {
    "manifestPath": "bundled:happier.channel.email",
    "packageName": "@happier-dev/plugins-channel-email",
    "packageVersion": "0.0.0",
    "pluginId": "happier.channel.email",
    "pluginPackageId": "channel-email"
  },
  {
    "manifestPath": "bundled:happier.channel.slack",
    "packageName": "@happier-dev/plugins-channel-slack",
    "packageVersion": "0.0.0",
    "pluginId": "happier.channel.slack",
    "pluginPackageId": "channel-slack"
  },
  {
    "manifestPath": "bundled:happier.channel.telegram",
    "packageName": "@happier-dev/plugins-channel-telegram",
    "packageVersion": "0.0.0",
    "pluginId": "happier.channel.telegram",
    "pluginPackageId": "channel-telegram"
  },
  {
    "manifestPath": "bundled:happier.channels",
    "packageName": "@happier-dev/plugins-channels",
    "packageVersion": "0.0.0",
    "pluginId": "happier.channels",
    "pluginPackageId": "channels"
  },
  {
    "agentId": "claude",
    "manifestPath": "bundled:happier.agent.claude",
    "packageName": "@happier-dev/plugins-claude",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.claude",
    "pluginPackageId": "claude"
  },
  {
    "manifestPath": "bundled:happier.provider.cliproxyapi",
    "packageName": "@happier-dev/plugins-cliproxyapi",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.cliproxyapi",
    "pluginPackageId": "cliproxyapi"
  },
  {
    "manifestPath": "bundled:happier.provider.cloudflare-ai-gateway",
    "packageName": "@happier-dev/plugins-cloudflare-ai-gateway",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.cloudflare-ai-gateway",
    "pluginPackageId": "cloudflare-ai-gateway"
  },
  {
    "agentId": "codebuddy",
    "manifestPath": "bundled:happier.agent.codebuddy",
    "packageName": "@happier-dev/plugins-codebuddy",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.codebuddy",
    "pluginPackageId": "codebuddy"
  },
  {
    "agentId": "codex",
    "manifestPath": "bundled:happier.agent.codex",
    "packageName": "@happier-dev/plugins-codex",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.codex",
    "pluginPackageId": "codex"
  },
  {
    "agentId": "copilot",
    "manifestPath": "bundled:happier.agent.copilot",
    "packageName": "@happier-dev/plugins-copilot",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.copilot",
    "pluginPackageId": "copilot"
  },
  {
    "agentId": "cursor",
    "manifestPath": "bundled:happier.agent.cursor",
    "packageName": "@happier-dev/plugins-cursor",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.cursor",
    "pluginPackageId": "cursor"
  },
  {
    "agentId": "custom-acp",
    "manifestPath": "bundled:happier.agent.custom-acp",
    "packageName": "@happier-dev/plugins-custom-acp",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.custom-acp",
    "pluginPackageId": "custom-acp"
  },
  {
    "manifestPath": "bundled:happier.database.bigquery",
    "packageName": "@happier-dev/plugins-database-bigquery",
    "packageVersion": "0.0.0",
    "pluginId": "happier.database.bigquery",
    "pluginPackageId": "database-bigquery"
  },
  {
    "manifestPath": "bundled:happier.database.clickhouse",
    "packageName": "@happier-dev/plugins-database-clickhouse",
    "packageVersion": "0.0.0",
    "pluginId": "happier.database.clickhouse",
    "pluginPackageId": "database-clickhouse"
  },
  {
    "manifestPath": "bundled:happier.database",
    "packageName": "@happier-dev/plugins-database-workbench",
    "packageVersion": "0.0.0",
    "pluginId": "happier.database",
    "pluginPackageId": "database-workbench"
  },
  {
    "manifestPath": "bundled:happier.provider.deepseek",
    "packageName": "@happier-dev/plugins-deepseek",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.deepseek",
    "pluginPackageId": "deepseek"
  },
  {
    "manifestPath": "bundled:happier.deploy.cloudflare",
    "packageName": "@happier-dev/plugins-deploy-cloudflare",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deploy.cloudflare",
    "pluginPackageId": "deploy-cloudflare"
  },
  {
    "manifestPath": "bundled:happier.deploy.railway",
    "packageName": "@happier-dev/plugins-deploy-railway",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deploy.railway",
    "pluginPackageId": "deploy-railway"
  },
  {
    "manifestPath": "bundled:happier.deploy.vercel",
    "packageName": "@happier-dev/plugins-deploy-vercel",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deploy.vercel",
    "pluginPackageId": "deploy-vercel"
  },
  {
    "manifestPath": "bundled:happier.deploy.neon",
    "packageName": "@happier-dev/plugins-deployment-neon",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deploy.neon",
    "pluginPackageId": "deployment-neon"
  },
  {
    "manifestPath": "bundled:happier.deploy.railway-data",
    "packageName": "@happier-dev/plugins-deployment-railway",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deploy.railway-data",
    "pluginPackageId": "deployment-railway"
  },
  {
    "manifestPath": "bundled:happier.deploy.supabase",
    "packageName": "@happier-dev/plugins-deployment-supabase",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deploy.supabase",
    "pluginPackageId": "deployment-supabase"
  },
  {
    "manifestPath": "bundled:happier.deployment.templates",
    "packageName": "@happier-dev/plugins-deployment-templates",
    "packageVersion": "0.0.0",
    "pluginId": "happier.deployment.templates",
    "pluginPackageId": "deployment-templates"
  },
  {
    "manifestPath": "bundled:happier.design",
    "packageName": "@happier-dev/plugins-design",
    "packageVersion": "0.0.0",
    "pluginId": "happier.design",
    "pluginPackageId": "design"
  },
  {
    "manifestPath": "bundled:happier.devcontainer",
    "packageName": "@happier-dev/plugins-devcontainer",
    "packageVersion": "0.0.0",
    "pluginId": "happier.devcontainer",
    "pluginPackageId": "devcontainer"
  },
  {
    "agentId": "devin",
    "manifestPath": "bundled:happier.agent.devin",
    "packageName": "@happier-dev/plugins-devin",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.devin",
    "pluginPackageId": "devin"
  },
  {
    "manifestPath": "bundled:happier.dns.route53",
    "packageName": "@happier-dev/plugins-dns-route53",
    "packageVersion": "0.0.0",
    "pluginId": "happier.dns.route53",
    "pluginPackageId": "dns-route53"
  },
  {
    "manifestPath": "bundled:happier.document-previews",
    "packageName": "@happier-dev/plugins-document-previews",
    "packageVersion": "0.0.0",
    "pluginId": "happier.document-previews",
    "pluginPackageId": "document-previews"
  },
  {
    "agentId": "droid",
    "manifestPath": "bundled:happier.agent.droid",
    "packageName": "@happier-dev/plugins-droid",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.droid",
    "pluginPackageId": "droid"
  },
  {
    "manifestPath": "bundled:happier.voice.elevenlabs",
    "packageName": "@happier-dev/plugins-elevenlabs",
    "packageVersion": "0.0.0",
    "pluginId": "happier.voice.elevenlabs",
    "pluginPackageId": "elevenlabs"
  },
  {
    "agentId": "fx",
    "manifestPath": "bundled:happier.agent.fx",
    "packageName": "@happier-dev/plugins-fx",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.fx",
    "pluginPackageId": "fx"
  },
  {
    "agentId": "gemini",
    "manifestPath": "bundled:happier.agent.gemini",
    "packageName": "@happier-dev/plugins-gemini",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.gemini",
    "pluginPackageId": "gemini"
  },
  {
    "manifestPath": "bundled:happier.voice.google",
    "packageName": "@happier-dev/plugins-google",
    "packageVersion": "0.0.0",
    "pluginId": "happier.voice.google",
    "pluginPackageId": "google"
  },
  {
    "agentId": "grok",
    "manifestPath": "bundled:happier.agent.grok",
    "packageName": "@happier-dev/plugins-grok",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.grok",
    "pluginPackageId": "grok"
  },
  {
    "manifestPath": "bundled:happier.secret-source.infisical",
    "packageName": "@happier-dev/plugins-infisical",
    "packageVersion": "0.0.0",
    "pluginId": "happier.secret-source.infisical",
    "pluginPackageId": "infisical"
  },
  {
    "manifestPath": "bundled:happier.inspector",
    "packageName": "@happier-dev/plugins-inspector",
    "packageVersion": "0.0.0",
    "pluginId": "happier.inspector",
    "pluginPackageId": "inspector"
  },
  {
    "manifestPath": "bundled:happier.jira",
    "packageName": "@happier-dev/plugins-jira",
    "packageVersion": "0.0.0",
    "pluginId": "happier.jira",
    "pluginPackageId": "jira"
  },
  {
    "agentId": "kilo",
    "manifestPath": "bundled:happier.agent.kilo",
    "packageName": "@happier-dev/plugins-kilo",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.kilo",
    "pluginPackageId": "kilo"
  },
  {
    "agentId": "kimi",
    "manifestPath": "bundled:happier.agent.kimi",
    "packageName": "@happier-dev/plugins-kimi",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.kimi",
    "pluginPackageId": "kimi"
  },
  {
    "agentId": "kiro",
    "manifestPath": "bundled:happier.agent.kiro",
    "packageName": "@happier-dev/plugins-kiro",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.kiro",
    "pluginPackageId": "kiro"
  },
  {
    "manifestPath": "bundled:happier.klipy",
    "packageName": "@happier-dev/plugins-klipy",
    "packageVersion": "0.0.0",
    "pluginId": "happier.klipy",
    "pluginPackageId": "klipy"
  },
  {
    "manifestPath": "bundled:happier.language.markdown",
    "packageName": "@happier-dev/plugins-lang-markdown",
    "packageVersion": "0.0.0",
    "pluginId": "happier.language.markdown",
    "pluginPackageId": "lang-markdown"
  },
  {
    "manifestPath": "bundled:happier.language.typescript",
    "packageName": "@happier-dev/plugins-lang-typescript",
    "packageVersion": "0.0.0",
    "pluginId": "happier.language.typescript",
    "pluginPackageId": "lang-typescript"
  },
  {
    "manifestPath": "bundled:happier.language.web",
    "packageName": "@happier-dev/plugins-lang-web",
    "packageVersion": "0.0.0",
    "pluginId": "happier.language.web",
    "pluginPackageId": "lang-web"
  },
  {
    "manifestPath": "bundled:happier.linear",
    "packageName": "@happier-dev/plugins-linear",
    "packageVersion": "0.0.0",
    "pluginId": "happier.linear",
    "pluginPackageId": "linear"
  },
  {
    "manifestPath": "bundled:happier.provider.lmstudio",
    "packageName": "@happier-dev/plugins-lmstudio",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.lmstudio",
    "pluginPackageId": "lmstudio"
  },
  {
    "manifestPath": "bundled:happier.machine.agent37",
    "packageName": "@happier-dev/plugins-machine-agent37",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.agent37",
    "pluginPackageId": "machine-agent37"
  },
  {
    "manifestPath": "bundled:happier.machine.boat",
    "packageName": "@happier-dev/plugins-machine-boat",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.boat",
    "pluginPackageId": "machine-boat"
  },
  {
    "manifestPath": "bundled:happier.machine.coder",
    "packageName": "@happier-dev/plugins-machine-coder",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.coder",
    "pluginPackageId": "machine-coder"
  },
  {
    "manifestPath": "bundled:happier.machine.crabbox",
    "packageName": "@happier-dev/plugins-machine-crabbox",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.crabbox",
    "pluginPackageId": "machine-crabbox"
  },
  {
    "manifestPath": "bundled:happier.machine.cua",
    "packageName": "@happier-dev/plugins-machine-cua",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.cua",
    "pluginPackageId": "machine-cua"
  },
  {
    "manifestPath": "bundled:happier.machine.daytona",
    "packageName": "@happier-dev/plugins-machine-daytona",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.daytona",
    "pluginPackageId": "machine-daytona"
  },
  {
    "manifestPath": "bundled:happier.machine.digitalocean",
    "packageName": "@happier-dev/plugins-machine-digitalocean",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.digitalocean",
    "pluginPackageId": "machine-digitalocean"
  },
  {
    "manifestPath": "bundled:happier.machine.docker-sandboxes",
    "packageName": "@happier-dev/plugins-machine-docker-sandboxes",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.docker-sandboxes",
    "pluginPackageId": "machine-docker-sandboxes"
  },
  {
    "manifestPath": "bundled:happier.machine.e2b",
    "packageName": "@happier-dev/plugins-machine-e2b",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.e2b",
    "pluginPackageId": "machine-e2b"
  },
  {
    "manifestPath": "bundled:happier.machine.fly",
    "packageName": "@happier-dev/plugins-machine-fly",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.fly",
    "pluginPackageId": "machine-fly"
  },
  {
    "manifestPath": "bundled:happier.machine.freestyle",
    "packageName": "@happier-dev/plugins-machine-freestyle",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.freestyle",
    "pluginPackageId": "machine-freestyle"
  },
  {
    "manifestPath": "bundled:happier.machine.hetzner",
    "packageName": "@happier-dev/plugins-machine-hetzner",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.hetzner",
    "pluginPackageId": "machine-hetzner"
  },
  {
    "manifestPath": "bundled:happier.machine.lima",
    "packageName": "@happier-dev/plugins-machine-lima",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.lima",
    "pluginPackageId": "machine-lima"
  },
  {
    "manifestPath": "bundled:happier.machine.lume",
    "packageName": "@happier-dev/plugins-machine-lume",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.lume",
    "pluginPackageId": "machine-lume"
  },
  {
    "manifestPath": "bundled:happier.machine.maritime",
    "packageName": "@happier-dev/plugins-machine-maritime",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.maritime",
    "pluginPackageId": "machine-maritime"
  },
  {
    "manifestPath": "bundled:happier.machine.modal",
    "packageName": "@happier-dev/plugins-machine-modal",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.modal",
    "pluginPackageId": "machine-modal"
  },
  {
    "manifestPath": "bundled:happier.machine.railway",
    "packageName": "@happier-dev/plugins-machine-railway",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.railway",
    "pluginPackageId": "machine-railway"
  },
  {
    "manifestPath": "bundled:happier.machine.recipes",
    "packageName": "@happier-dev/plugins-machine-recipes",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.recipes",
    "pluginPackageId": "machine-recipes"
  },
  {
    "manifestPath": "bundled:happier.machine.services",
    "packageName": "@happier-dev/plugins-machine-services",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.services",
    "pluginPackageId": "machine-services"
  },
  {
    "manifestPath": "bundled:happier.machine.ssh",
    "packageName": "@happier-dev/plugins-machine-ssh",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.ssh",
    "pluginPackageId": "machine-ssh"
  },
  {
    "manifestPath": "bundled:happier.machine.superserve",
    "packageName": "@happier-dev/plugins-machine-superserve",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.superserve",
    "pluginPackageId": "machine-superserve"
  },
  {
    "manifestPath": "bundled:happier.machine.upstash-box",
    "packageName": "@happier-dev/plugins-machine-upstash-box",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.upstash-box",
    "pluginPackageId": "machine-upstash-box"
  },
  {
    "manifestPath": "bundled:happier.machine.vercel",
    "packageName": "@happier-dev/plugins-machine-vercel",
    "packageVersion": "0.0.0",
    "pluginId": "happier.machine.vercel",
    "pluginPackageId": "machine-vercel"
  },
  {
    "manifestPath": "bundled:happier.provider.minimax",
    "packageName": "@happier-dev/plugins-minimax",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.minimax",
    "pluginPackageId": "minimax"
  },
  {
    "agentId": "muse",
    "manifestPath": "bundled:happier.agent.muse",
    "packageName": "@happier-dev/plugins-muse",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.muse",
    "pluginPackageId": "muse"
  },
  {
    "manifestPath": "bundled:happier.office-editor",
    "packageName": "@happier-dev/plugins-office-editor",
    "packageVersion": "0.0.0",
    "pluginId": "happier.office-editor",
    "pluginPackageId": "office-editor"
  },
  {
    "agentId": "ohmypi",
    "manifestPath": "bundled:happier.agent.ohmypi",
    "packageName": "@happier-dev/plugins-ohmypi",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.ohmypi",
    "pluginPackageId": "ohmypi"
  },
  {
    "manifestPath": "bundled:happier.provider.ollama",
    "packageName": "@happier-dev/plugins-ollama",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.ollama",
    "pluginPackageId": "ollama"
  },
  {
    "manifestPath": "bundled:happier.secret-source.onepassword",
    "packageName": "@happier-dev/plugins-onepassword",
    "packageVersion": "0.0.0",
    "pluginId": "happier.secret-source.onepassword",
    "pluginPackageId": "onepassword"
  },
  {
    "manifestPath": "bundled:happier.voice.openai",
    "packageName": "@happier-dev/plugins-openai",
    "packageVersion": "0.0.0",
    "pluginId": "happier.voice.openai",
    "pluginPackageId": "openai"
  },
  {
    "manifestPath": "bundled:happier.voice.openai-compat",
    "packageName": "@happier-dev/plugins-openai-compat",
    "packageVersion": "0.0.0",
    "pluginId": "happier.voice.openai-compat",
    "pluginPackageId": "openai-compat"
  },
  {
    "manifestPath": "bundled:happier.provider.openai",
    "packageName": "@happier-dev/plugins-openai-models",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.openai",
    "pluginPackageId": "openai-models"
  },
  {
    "agentId": "opencode",
    "manifestPath": "bundled:happier.agent.opencode",
    "packageName": "@happier-dev/plugins-opencode",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.opencode",
    "pluginPackageId": "opencode"
  },
  {
    "manifestPath": "bundled:happier.provider.openrouter",
    "packageName": "@happier-dev/plugins-openrouter",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.openrouter",
    "pluginPackageId": "openrouter"
  },
  {
    "manifestPath": "bundled:happier.outbound-notify",
    "packageName": "@happier-dev/plugins-outbound-notify",
    "packageVersion": "0.0.0",
    "pluginId": "happier.outbound-notify",
    "pluginPackageId": "outbound-notify"
  },
  {
    "agentId": "pi",
    "manifestPath": "bundled:happier.agent.pi",
    "packageName": "@happier-dev/plugins-pi",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.pi",
    "pluginPackageId": "pi"
  },
  {
    "manifestPath": "bundled:happier.posthog",
    "packageName": "@happier-dev/plugins-posthog",
    "packageVersion": "0.0.0",
    "pluginId": "happier.posthog",
    "pluginPackageId": "posthog"
  },
  {
    "agentId": "qwen",
    "manifestPath": "bundled:happier.agent.qwen",
    "packageName": "@happier-dev/plugins-qwen",
    "packageVersion": "0.0.0",
    "pluginId": "happier.agent.qwen",
    "pluginPackageId": "qwen"
  },
  {
    "agentId": "coderabbit",
    "manifestPath": "bundled:happier.review.coderabbit",
    "packageName": "@happier-dev/plugins-review-coderabbit",
    "packageVersion": "0.0.0",
    "pluginId": "happier.review.coderabbit",
    "pluginPackageId": "review-coderabbit"
  },
  {
    "agentId": "deepsec",
    "manifestPath": "bundled:happier.review.deepsec",
    "packageName": "@happier-dev/plugins-review-deepsec",
    "packageVersion": "0.0.0",
    "pluginId": "happier.review.deepsec",
    "pluginPackageId": "review-deepsec"
  },
  {
    "agentId": "roborev",
    "manifestPath": "bundled:happier.review.roborev",
    "packageName": "@happier-dev/plugins-review-panels",
    "packageVersion": "0.0.0",
    "pluginId": "happier.review.roborev",
    "pluginPackageId": "review-panels"
  },
  {
    "agentId": "clawpatch",
    "manifestPath": "bundled:happier.review.clawpatch",
    "packageName": "@happier-dev/plugins-review-slices",
    "packageVersion": "0.0.0",
    "pluginId": "happier.review.clawpatch",
    "pluginPackageId": "review-slices"
  },
  {
    "manifestPath": "bundled:happier.scm.forge.azure-devops",
    "packageName": "@happier-dev/plugins-scm-azure-devops",
    "packageVersion": "0.0.0",
    "pluginId": "happier.scm.forge.azure-devops",
    "pluginPackageId": "scm-azure-devops"
  },
  {
    "manifestPath": "bundled:happier.scm.forge.bitbucket",
    "packageName": "@happier-dev/plugins-scm-bitbucket",
    "packageVersion": "0.0.0",
    "pluginId": "happier.scm.forge.bitbucket",
    "pluginPackageId": "scm-bitbucket"
  },
  {
    "manifestPath": "bundled:happier.scm.backend.git",
    "packageName": "@happier-dev/plugins-scm-git",
    "packageVersion": "0.0.0",
    "pluginId": "happier.scm.backend.git",
    "pluginPackageId": "scm-git"
  },
  {
    "manifestPath": "bundled:happier.scm.forge.github",
    "packageName": "@happier-dev/plugins-scm-github",
    "packageVersion": "0.0.0",
    "pluginId": "happier.scm.forge.github",
    "pluginPackageId": "scm-github"
  },
  {
    "manifestPath": "bundled:happier.scm.forge.gitlab",
    "packageName": "@happier-dev/plugins-scm-gitlab",
    "packageVersion": "0.0.0",
    "pluginId": "happier.scm.forge.gitlab",
    "pluginPackageId": "scm-gitlab"
  },
  {
    "manifestPath": "bundled:happier.scm.backend.sapling",
    "packageName": "@happier-dev/plugins-scm-sapling",
    "packageVersion": "0.0.0",
    "pluginId": "happier.scm.backend.sapling",
    "pluginPackageId": "scm-sapling"
  },
  {
    "manifestPath": "bundled:happier.sentry",
    "packageName": "@happier-dev/plugins-sentry",
    "packageVersion": "0.0.0",
    "pluginId": "happier.sentry",
    "pluginPackageId": "sentry"
  },
  {
    "manifestPath": "bundled:happier.seo",
    "packageName": "@happier-dev/plugins-seo",
    "packageVersion": "0.0.0",
    "pluginId": "happier.seo",
    "pluginPackageId": "seo"
  },
  {
    "manifestPath": "bundled:happier.seo.dataforseo",
    "packageName": "@happier-dev/plugins-seo-dataforseo",
    "packageVersion": "0.0.0",
    "pluginId": "happier.seo.dataforseo",
    "pluginPackageId": "seo-dataforseo"
  },
  {
    "manifestPath": "bundled:happier.social",
    "packageName": "@happier-dev/plugins-social",
    "packageVersion": "0.0.0",
    "pluginId": "happier.social",
    "pluginPackageId": "social"
  },
  {
    "manifestPath": "bundled:happier.telemetry",
    "packageName": "@happier-dev/plugins-telemetry",
    "packageVersion": "0.0.0",
    "pluginId": "happier.telemetry",
    "pluginPackageId": "telemetry"
  },
  {
    "manifestPath": "bundled:happier.triage",
    "packageName": "@happier-dev/plugins-triage",
    "packageVersion": "0.0.0",
    "pluginId": "happier.triage",
    "pluginPackageId": "triage"
  },
  {
    "manifestPath": "bundled:happier.secret-source.vault",
    "packageName": "@happier-dev/plugins-vault",
    "packageVersion": "0.0.0",
    "pluginId": "happier.secret-source.vault",
    "pluginPackageId": "vault"
  },
  {
    "manifestPath": "bundled:happier.provider.vercel-ai-gateway",
    "packageName": "@happier-dev/plugins-vercel-ai-gateway",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.vercel-ai-gateway",
    "pluginPackageId": "vercel-ai-gateway"
  },
  {
    "manifestPath": "bundled:happier.voice.xai",
    "packageName": "@happier-dev/plugins-xai",
    "packageVersion": "0.0.0",
    "pluginId": "happier.voice.xai",
    "pluginPackageId": "xai"
  },
  {
    "manifestPath": "bundled:happier.provider.zai",
    "packageName": "@happier-dev/plugins-zai",
    "packageVersion": "0.0.0",
    "pluginId": "happier.provider.zai",
    "pluginPackageId": "zai"
  }
]);

export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS: readonly BundledFirstPartyPluginLocator[] = Object.freeze([
  Object.freeze({
    pluginId: "happier.analytics-views",
    manifestRelativePath: "assets/bundled-plugin-manifests/analytics-views.json",
    manifestPath: "bundled:happier.analytics-views",
    daemonEntryPath: "@happier-dev/plugins-analytics-views",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-analytics-views",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.antigravity",
    manifestRelativePath: "assets/bundled-plugin-manifests/antigravity.json",
    manifestPath: "bundled:happier.agent.antigravity",
    daemonEntryPath: "@happier-dev/plugins-antigravity",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-antigravity",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.app-context",
    manifestRelativePath: "assets/bundled-plugin-manifests/app-context.json",
    manifestPath: "bundled:happier.app-context",
    daemonEntryPath: "@happier-dev/plugins-app-context",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-app-context",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.asciinema",
    manifestRelativePath: "assets/bundled-plugin-manifests/asciinema.json",
    manifestPath: "bundled:happier.asciinema",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-asciinema",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.auggie",
    manifestRelativePath: "assets/bundled-plugin-manifests/auggie.json",
    manifestPath: "bundled:happier.agent.auggie",
    daemonEntryPath: "@happier-dev/plugins-auggie",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-auggie",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.backup.destinations",
    manifestRelativePath: "assets/bundled-plugin-manifests/backup-destinations.json",
    manifestPath: "bundled:happier.backup.destinations",
    daemonEntryPath: "@happier-dev/plugins-backup-destinations",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-backup-destinations",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.bot.templates",
    manifestRelativePath: "assets/bundled-plugin-manifests/bot-templates.json",
    manifestPath: "bundled:happier.bot.templates",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-bot-templates",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.channel.discord",
    manifestRelativePath: "assets/bundled-plugin-manifests/channel-discord.json",
    manifestPath: "bundled:happier.channel.discord",
    daemonEntryPath: "@happier-dev/plugins-channel-discord",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-channel-discord",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.channel.email",
    manifestRelativePath: "assets/bundled-plugin-manifests/channel-email.json",
    manifestPath: "bundled:happier.channel.email",
    daemonEntryPath: "@happier-dev/plugins-channel-email",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-channel-email",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.channel.slack",
    manifestRelativePath: "assets/bundled-plugin-manifests/channel-slack.json",
    manifestPath: "bundled:happier.channel.slack",
    daemonEntryPath: "@happier-dev/plugins-channel-slack",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-channel-slack",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.channel.telegram",
    manifestRelativePath: "assets/bundled-plugin-manifests/channel-telegram.json",
    manifestPath: "bundled:happier.channel.telegram",
    daemonEntryPath: "@happier-dev/plugins-channel-telegram",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-channel-telegram",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.channels",
    manifestRelativePath: "assets/bundled-plugin-manifests/channels.json",
    manifestPath: "bundled:happier.channels",
    daemonEntryPath: "@happier-dev/plugins-channels",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-channels",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.claude",
    manifestRelativePath: "assets/bundled-plugin-manifests/claude.json",
    manifestPath: "bundled:happier.agent.claude",
    daemonEntryPath: "@happier-dev/plugins-claude",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-claude",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.cliproxyapi",
    manifestRelativePath: "assets/bundled-plugin-manifests/cliproxyapi.json",
    manifestPath: "bundled:happier.provider.cliproxyapi",
    daemonEntryPath: "@happier-dev/plugins-cliproxyapi",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-cliproxyapi",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.cloudflare-ai-gateway",
    manifestRelativePath: "assets/bundled-plugin-manifests/cloudflare-ai-gateway.json",
    manifestPath: "bundled:happier.provider.cloudflare-ai-gateway",
    daemonEntryPath: "@happier-dev/plugins-cloudflare-ai-gateway",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-cloudflare-ai-gateway",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.codebuddy",
    manifestRelativePath: "assets/bundled-plugin-manifests/codebuddy.json",
    manifestPath: "bundled:happier.agent.codebuddy",
    daemonEntryPath: "@happier-dev/plugins-codebuddy",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-codebuddy",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.codex",
    manifestRelativePath: "assets/bundled-plugin-manifests/codex.json",
    manifestPath: "bundled:happier.agent.codex",
    daemonEntryPath: "@happier-dev/plugins-codex",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-codex",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.copilot",
    manifestRelativePath: "assets/bundled-plugin-manifests/copilot.json",
    manifestPath: "bundled:happier.agent.copilot",
    daemonEntryPath: "@happier-dev/plugins-copilot",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-copilot",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.cursor",
    manifestRelativePath: "assets/bundled-plugin-manifests/cursor.json",
    manifestPath: "bundled:happier.agent.cursor",
    daemonEntryPath: "@happier-dev/plugins-cursor",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-cursor",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.custom-acp",
    manifestRelativePath: "assets/bundled-plugin-manifests/custom-acp.json",
    manifestPath: "bundled:happier.agent.custom-acp",
    daemonEntryPath: "@happier-dev/plugins-custom-acp",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-custom-acp",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.database.bigquery",
    manifestRelativePath: "assets/bundled-plugin-manifests/database-bigquery.json",
    manifestPath: "bundled:happier.database.bigquery",
    daemonEntryPath: "@happier-dev/plugins-database-bigquery",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-database-bigquery",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.database.clickhouse",
    manifestRelativePath: "assets/bundled-plugin-manifests/database-clickhouse.json",
    manifestPath: "bundled:happier.database.clickhouse",
    daemonEntryPath: "@happier-dev/plugins-database-clickhouse",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-database-clickhouse",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.database",
    manifestRelativePath: "assets/bundled-plugin-manifests/database-workbench.json",
    manifestPath: "bundled:happier.database",
    daemonEntryPath: "@happier-dev/plugins-database-workbench",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-database-workbench",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.deepseek",
    manifestRelativePath: "assets/bundled-plugin-manifests/deepseek.json",
    manifestPath: "bundled:happier.provider.deepseek",
    daemonEntryPath: "@happier-dev/plugins-deepseek",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deepseek",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deploy.cloudflare",
    manifestRelativePath: "assets/bundled-plugin-manifests/deploy-cloudflare.json",
    manifestPath: "bundled:happier.deploy.cloudflare",
    daemonEntryPath: "@happier-dev/plugins-deploy-cloudflare",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deploy-cloudflare",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deploy.railway",
    manifestRelativePath: "assets/bundled-plugin-manifests/deploy-railway.json",
    manifestPath: "bundled:happier.deploy.railway",
    daemonEntryPath: "@happier-dev/plugins-deploy-railway",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deploy-railway",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deploy.vercel",
    manifestRelativePath: "assets/bundled-plugin-manifests/deploy-vercel.json",
    manifestPath: "bundled:happier.deploy.vercel",
    daemonEntryPath: "@happier-dev/plugins-deploy-vercel",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deploy-vercel",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deploy.neon",
    manifestRelativePath: "assets/bundled-plugin-manifests/deployment-neon.json",
    manifestPath: "bundled:happier.deploy.neon",
    daemonEntryPath: "@happier-dev/plugins-deployment-neon",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deployment-neon",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deploy.railway-data",
    manifestRelativePath: "assets/bundled-plugin-manifests/deployment-railway.json",
    manifestPath: "bundled:happier.deploy.railway-data",
    daemonEntryPath: "@happier-dev/plugins-deployment-railway",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deployment-railway",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deploy.supabase",
    manifestRelativePath: "assets/bundled-plugin-manifests/deployment-supabase.json",
    manifestPath: "bundled:happier.deploy.supabase",
    daemonEntryPath: "@happier-dev/plugins-deployment-supabase",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deployment-supabase",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.deployment.templates",
    manifestRelativePath: "assets/bundled-plugin-manifests/deployment-templates.json",
    manifestPath: "bundled:happier.deployment.templates",
    daemonEntryPath: "@happier-dev/plugins-deployment-templates",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-deployment-templates",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.design",
    manifestRelativePath: "assets/bundled-plugin-manifests/design.json",
    manifestPath: "bundled:happier.design",
    daemonEntryPath: "@happier-dev/plugins-design",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-design",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.devcontainer",
    manifestRelativePath: "assets/bundled-plugin-manifests/devcontainer.json",
    manifestPath: "bundled:happier.devcontainer",
    daemonEntryPath: "@happier-dev/plugins-devcontainer",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-devcontainer",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.devin",
    manifestRelativePath: "assets/bundled-plugin-manifests/devin.json",
    manifestPath: "bundled:happier.agent.devin",
    daemonEntryPath: "@happier-dev/plugins-devin",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-devin",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.dns.route53",
    manifestRelativePath: "assets/bundled-plugin-manifests/dns-route53.json",
    manifestPath: "bundled:happier.dns.route53",
    daemonEntryPath: "@happier-dev/plugins-dns-route53",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-dns-route53",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.document-previews",
    manifestRelativePath: "assets/bundled-plugin-manifests/document-previews.json",
    manifestPath: "bundled:happier.document-previews",
    daemonEntryPath: "@happier-dev/plugins-document-previews",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-document-previews",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.droid",
    manifestRelativePath: "assets/bundled-plugin-manifests/droid.json",
    manifestPath: "bundled:happier.agent.droid",
    daemonEntryPath: "@happier-dev/plugins-droid",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-droid",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.voice.elevenlabs",
    manifestRelativePath: "assets/bundled-plugin-manifests/elevenlabs.json",
    manifestPath: "bundled:happier.voice.elevenlabs",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-elevenlabs",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.fx",
    manifestRelativePath: "assets/bundled-plugin-manifests/fx.json",
    manifestPath: "bundled:happier.agent.fx",
    daemonEntryPath: "@happier-dev/plugins-fx",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-fx",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.gemini",
    manifestRelativePath: "assets/bundled-plugin-manifests/gemini.json",
    manifestPath: "bundled:happier.agent.gemini",
    daemonEntryPath: "@happier-dev/plugins-gemini",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-gemini",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.voice.google",
    manifestRelativePath: "assets/bundled-plugin-manifests/google.json",
    manifestPath: "bundled:happier.voice.google",
    daemonEntryPath: "@happier-dev/plugins-google",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-google",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.grok",
    manifestRelativePath: "assets/bundled-plugin-manifests/grok.json",
    manifestPath: "bundled:happier.agent.grok",
    daemonEntryPath: "@happier-dev/plugins-grok",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-grok",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.secret-source.infisical",
    manifestRelativePath: "assets/bundled-plugin-manifests/infisical.json",
    manifestPath: "bundled:happier.secret-source.infisical",
    daemonEntryPath: "@happier-dev/plugins-infisical",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-infisical",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.inspector",
    manifestRelativePath: "assets/bundled-plugin-manifests/inspector.json",
    manifestPath: "bundled:happier.inspector",
    daemonEntryPath: "@happier-dev/plugins-inspector",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-inspector",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.jira",
    manifestRelativePath: "assets/bundled-plugin-manifests/jira.json",
    manifestPath: "bundled:happier.jira",
    daemonEntryPath: "@happier-dev/plugins-jira",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-jira",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.kilo",
    manifestRelativePath: "assets/bundled-plugin-manifests/kilo.json",
    manifestPath: "bundled:happier.agent.kilo",
    daemonEntryPath: "@happier-dev/plugins-kilo",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-kilo",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.kimi",
    manifestRelativePath: "assets/bundled-plugin-manifests/kimi.json",
    manifestPath: "bundled:happier.agent.kimi",
    daemonEntryPath: "@happier-dev/plugins-kimi",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-kimi",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.kiro",
    manifestRelativePath: "assets/bundled-plugin-manifests/kiro.json",
    manifestPath: "bundled:happier.agent.kiro",
    daemonEntryPath: "@happier-dev/plugins-kiro",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-kiro",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.klipy",
    manifestRelativePath: "assets/bundled-plugin-manifests/klipy.json",
    manifestPath: "bundled:happier.klipy",
    daemonEntryPath: "@happier-dev/plugins-klipy",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-klipy",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.language.markdown",
    manifestRelativePath: "assets/bundled-plugin-manifests/lang-markdown.json",
    manifestPath: "bundled:happier.language.markdown",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-lang-markdown",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.language.typescript",
    manifestRelativePath: "assets/bundled-plugin-manifests/lang-typescript.json",
    manifestPath: "bundled:happier.language.typescript",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-lang-typescript",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.language.web",
    manifestRelativePath: "assets/bundled-plugin-manifests/lang-web.json",
    manifestPath: "bundled:happier.language.web",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-lang-web",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.linear",
    manifestRelativePath: "assets/bundled-plugin-manifests/linear.json",
    manifestPath: "bundled:happier.linear",
    daemonEntryPath: "@happier-dev/plugins-linear",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-linear",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.lmstudio",
    manifestRelativePath: "assets/bundled-plugin-manifests/lmstudio.json",
    manifestPath: "bundled:happier.provider.lmstudio",
    daemonEntryPath: "@happier-dev/plugins-lmstudio",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-lmstudio",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.agent37",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-agent37.json",
    manifestPath: "bundled:happier.machine.agent37",
    daemonEntryPath: "@happier-dev/plugins-machine-agent37",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-agent37",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.boat",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-boat.json",
    manifestPath: "bundled:happier.machine.boat",
    daemonEntryPath: "@happier-dev/plugins-machine-boat",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-boat",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.coder",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-coder.json",
    manifestPath: "bundled:happier.machine.coder",
    daemonEntryPath: "@happier-dev/plugins-machine-coder",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-coder",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.crabbox",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-crabbox.json",
    manifestPath: "bundled:happier.machine.crabbox",
    daemonEntryPath: "@happier-dev/plugins-machine-crabbox",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-crabbox",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.cua",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-cua.json",
    manifestPath: "bundled:happier.machine.cua",
    daemonEntryPath: "@happier-dev/plugins-machine-cua",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-cua",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.daytona",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-daytona.json",
    manifestPath: "bundled:happier.machine.daytona",
    daemonEntryPath: "@happier-dev/plugins-machine-daytona",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-daytona",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.digitalocean",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-digitalocean.json",
    manifestPath: "bundled:happier.machine.digitalocean",
    daemonEntryPath: "@happier-dev/plugins-machine-digitalocean",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-digitalocean",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.docker-sandboxes",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-docker-sandboxes.json",
    manifestPath: "bundled:happier.machine.docker-sandboxes",
    daemonEntryPath: "@happier-dev/plugins-machine-docker-sandboxes",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-docker-sandboxes",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.e2b",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-e2b.json",
    manifestPath: "bundled:happier.machine.e2b",
    daemonEntryPath: "@happier-dev/plugins-machine-e2b",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-e2b",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.fly",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-fly.json",
    manifestPath: "bundled:happier.machine.fly",
    daemonEntryPath: "@happier-dev/plugins-machine-fly",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-fly",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.freestyle",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-freestyle.json",
    manifestPath: "bundled:happier.machine.freestyle",
    daemonEntryPath: "@happier-dev/plugins-machine-freestyle",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-freestyle",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.hetzner",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-hetzner.json",
    manifestPath: "bundled:happier.machine.hetzner",
    daemonEntryPath: "@happier-dev/plugins-machine-hetzner",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-hetzner",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.lima",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-lima.json",
    manifestPath: "bundled:happier.machine.lima",
    daemonEntryPath: "@happier-dev/plugins-machine-lima",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-lima",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.lume",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-lume.json",
    manifestPath: "bundled:happier.machine.lume",
    daemonEntryPath: "@happier-dev/plugins-machine-lume",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-lume",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.maritime",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-maritime.json",
    manifestPath: "bundled:happier.machine.maritime",
    daemonEntryPath: "@happier-dev/plugins-machine-maritime",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-maritime",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.modal",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-modal.json",
    manifestPath: "bundled:happier.machine.modal",
    daemonEntryPath: "@happier-dev/plugins-machine-modal",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-modal",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.railway",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-railway.json",
    manifestPath: "bundled:happier.machine.railway",
    daemonEntryPath: "@happier-dev/plugins-machine-railway",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-railway",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.recipes",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-recipes.json",
    manifestPath: "bundled:happier.machine.recipes",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-recipes",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.services",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-services.json",
    manifestPath: "bundled:happier.machine.services",
    daemonEntryPath: "@happier-dev/plugins-machine-services",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-services",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.ssh",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-ssh.json",
    manifestPath: "bundled:happier.machine.ssh",
    daemonEntryPath: "@happier-dev/plugins-machine-ssh",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-ssh",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.superserve",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-superserve.json",
    manifestPath: "bundled:happier.machine.superserve",
    daemonEntryPath: "@happier-dev/plugins-machine-superserve",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-superserve",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.upstash-box",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-upstash-box.json",
    manifestPath: "bundled:happier.machine.upstash-box",
    daemonEntryPath: "@happier-dev/plugins-machine-upstash-box",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-upstash-box",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.machine.vercel",
    manifestRelativePath: "assets/bundled-plugin-manifests/machine-vercel.json",
    manifestPath: "bundled:happier.machine.vercel",
    daemonEntryPath: "@happier-dev/plugins-machine-vercel",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-machine-vercel",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.minimax",
    manifestRelativePath: "assets/bundled-plugin-manifests/minimax.json",
    manifestPath: "bundled:happier.provider.minimax",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-minimax",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.muse",
    manifestRelativePath: "assets/bundled-plugin-manifests/muse.json",
    manifestPath: "bundled:happier.agent.muse",
    daemonEntryPath: "@happier-dev/plugins-muse",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-muse",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.office-editor",
    manifestRelativePath: "assets/bundled-plugin-manifests/office-editor.json",
    manifestPath: "bundled:happier.office-editor",
    daemonEntryPath: "@happier-dev/plugins-office-editor",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-office-editor",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.ohmypi",
    manifestRelativePath: "assets/bundled-plugin-manifests/ohmypi.json",
    manifestPath: "bundled:happier.agent.ohmypi",
    daemonEntryPath: "@happier-dev/plugins-ohmypi",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-ohmypi",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.ollama",
    manifestRelativePath: "assets/bundled-plugin-manifests/ollama.json",
    manifestPath: "bundled:happier.provider.ollama",
    daemonEntryPath: "@happier-dev/plugins-ollama",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-ollama",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.secret-source.onepassword",
    manifestRelativePath: "assets/bundled-plugin-manifests/onepassword.json",
    manifestPath: "bundled:happier.secret-source.onepassword",
    daemonEntryPath: "@happier-dev/plugins-onepassword",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-onepassword",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.voice.openai",
    manifestRelativePath: "assets/bundled-plugin-manifests/openai.json",
    manifestPath: "bundled:happier.voice.openai",
    daemonEntryPath: "@happier-dev/plugins-openai",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-openai",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.voice.openai-compat",
    manifestRelativePath: "assets/bundled-plugin-manifests/openai-compat.json",
    manifestPath: "bundled:happier.voice.openai-compat",
    daemonEntryPath: "@happier-dev/plugins-openai-compat",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-openai-compat",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.openai",
    manifestRelativePath: "assets/bundled-plugin-manifests/openai-models.json",
    manifestPath: "bundled:happier.provider.openai",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-openai-models",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.opencode",
    manifestRelativePath: "assets/bundled-plugin-manifests/opencode.json",
    manifestPath: "bundled:happier.agent.opencode",
    daemonEntryPath: "@happier-dev/plugins-opencode",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-opencode",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.openrouter",
    manifestRelativePath: "assets/bundled-plugin-manifests/openrouter.json",
    manifestPath: "bundled:happier.provider.openrouter",
    daemonEntryPath: "@happier-dev/plugins-openrouter",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-openrouter",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.outbound-notify",
    manifestRelativePath: "assets/bundled-plugin-manifests/outbound-notify.json",
    manifestPath: "bundled:happier.outbound-notify",
    daemonEntryPath: "@happier-dev/plugins-outbound-notify",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-outbound-notify",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.pi",
    manifestRelativePath: "assets/bundled-plugin-manifests/pi.json",
    manifestPath: "bundled:happier.agent.pi",
    daemonEntryPath: "@happier-dev/plugins-pi",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-pi",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.posthog",
    manifestRelativePath: "assets/bundled-plugin-manifests/posthog.json",
    manifestPath: "bundled:happier.posthog",
    daemonEntryPath: "@happier-dev/plugins-posthog",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-posthog",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.agent.qwen",
    manifestRelativePath: "assets/bundled-plugin-manifests/qwen.json",
    manifestPath: "bundled:happier.agent.qwen",
    daemonEntryPath: "@happier-dev/plugins-qwen",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-qwen",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.review.coderabbit",
    manifestRelativePath: "assets/bundled-plugin-manifests/review-coderabbit.json",
    manifestPath: "bundled:happier.review.coderabbit",
    daemonEntryPath: "@happier-dev/plugins-review-coderabbit",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-review-coderabbit",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.review.deepsec",
    manifestRelativePath: "assets/bundled-plugin-manifests/review-deepsec.json",
    manifestPath: "bundled:happier.review.deepsec",
    daemonEntryPath: "@happier-dev/plugins-review-deepsec",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-review-deepsec",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.review.roborev",
    manifestRelativePath: "assets/bundled-plugin-manifests/review-panels.json",
    manifestPath: "bundled:happier.review.roborev",
    daemonEntryPath: "@happier-dev/plugins-review-panels",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-review-panels",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.review.clawpatch",
    manifestRelativePath: "assets/bundled-plugin-manifests/review-slices.json",
    manifestPath: "bundled:happier.review.clawpatch",
    daemonEntryPath: "@happier-dev/plugins-review-slices",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-review-slices",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.scm.forge.azure-devops",
    manifestRelativePath: "assets/bundled-plugin-manifests/scm-azure-devops.json",
    manifestPath: "bundled:happier.scm.forge.azure-devops",
    daemonEntryPath: "@happier-dev/plugins-scm-azure-devops",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-scm-azure-devops",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.scm.forge.bitbucket",
    manifestRelativePath: "assets/bundled-plugin-manifests/scm-bitbucket.json",
    manifestPath: "bundled:happier.scm.forge.bitbucket",
    daemonEntryPath: "@happier-dev/plugins-scm-bitbucket",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-scm-bitbucket",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.scm.backend.git",
    manifestRelativePath: "assets/bundled-plugin-manifests/scm-git.json",
    manifestPath: "bundled:happier.scm.backend.git",
    daemonEntryPath: "@happier-dev/plugins-scm-git",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-scm-git",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.scm.forge.github",
    manifestRelativePath: "assets/bundled-plugin-manifests/scm-github.json",
    manifestPath: "bundled:happier.scm.forge.github",
    daemonEntryPath: "@happier-dev/plugins-scm-github",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-scm-github",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.scm.forge.gitlab",
    manifestRelativePath: "assets/bundled-plugin-manifests/scm-gitlab.json",
    manifestPath: "bundled:happier.scm.forge.gitlab",
    daemonEntryPath: "@happier-dev/plugins-scm-gitlab",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-scm-gitlab",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.scm.backend.sapling",
    manifestRelativePath: "assets/bundled-plugin-manifests/scm-sapling.json",
    manifestPath: "bundled:happier.scm.backend.sapling",
    daemonEntryPath: "@happier-dev/plugins-scm-sapling",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-scm-sapling",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.sentry",
    manifestRelativePath: "assets/bundled-plugin-manifests/sentry.json",
    manifestPath: "bundled:happier.sentry",
    daemonEntryPath: "@happier-dev/plugins-sentry",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-sentry",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.seo",
    manifestRelativePath: "assets/bundled-plugin-manifests/seo.json",
    manifestPath: "bundled:happier.seo",
    daemonEntryPath: "@happier-dev/plugins-seo",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-seo",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.seo.dataforseo",
    manifestRelativePath: "assets/bundled-plugin-manifests/seo-dataforseo.json",
    manifestPath: "bundled:happier.seo.dataforseo",
    daemonEntryPath: "@happier-dev/plugins-seo-dataforseo",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-seo-dataforseo",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.social",
    manifestRelativePath: "assets/bundled-plugin-manifests/social.json",
    manifestPath: "bundled:happier.social",
    daemonEntryPath: "@happier-dev/plugins-social",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-social",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.telemetry",
    manifestRelativePath: "assets/bundled-plugin-manifests/telemetry.json",
    manifestPath: "bundled:happier.telemetry",
    daemonEntryPath: "@happier-dev/plugins-telemetry",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-telemetry",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.triage",
    manifestRelativePath: "assets/bundled-plugin-manifests/triage.json",
    manifestPath: "bundled:happier.triage",
    daemonEntryPath: "@happier-dev/plugins-triage",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-triage",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.secret-source.vault",
    manifestRelativePath: "assets/bundled-plugin-manifests/vault.json",
    manifestPath: "bundled:happier.secret-source.vault",
    daemonEntryPath: "@happier-dev/plugins-vault",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-vault",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.vercel-ai-gateway",
    manifestRelativePath: "assets/bundled-plugin-manifests/vercel-ai-gateway.json",
    manifestPath: "bundled:happier.provider.vercel-ai-gateway",
    daemonEntryPath: "@happier-dev/plugins-vercel-ai-gateway",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-vercel-ai-gateway",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.voice.xai",
    manifestRelativePath: "assets/bundled-plugin-manifests/xai.json",
    manifestPath: "bundled:happier.voice.xai",
    daemonEntryPath: null,
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-xai",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
  Object.freeze({
    pluginId: "happier.provider.zai",
    manifestRelativePath: "assets/bundled-plugin-manifests/zai.json",
    manifestPath: "bundled:happier.provider.zai",
    daemonEntryPath: "@happier-dev/plugins-zai",
    sourceSpec: Object.freeze({
      kind: 'bundled',
      locator: "@happier-dev/plugins-zai",
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
      resolvedVersion: "0.0.0",
    }),
  }),
]);


export const BUNDLED_FIRST_PARTY_PROVIDER_PLUGIN_IDS: readonly string[] = Object.freeze([
  "happier.agent.claude",
  "happier.provider.cliproxyapi",
  "happier.provider.cloudflare-ai-gateway",
  "happier.provider.deepseek",
  "happier.agent.kilo",
  "happier.provider.lmstudio",
  "happier.provider.minimax",
  "happier.provider.ollama",
  "happier.provider.openai",
  "happier.provider.openrouter",
  "happier.provider.vercel-ai-gateway",
  "happier.provider.zai",
]);

export const BUNDLED_FIRST_PARTY_SYSTEM_TOOL_LAUNCH_PLUGIN_IDS: readonly string[] = Object.freeze([
  "happier.scm.forge.github",
]);

/** Narrow build-time projection; executable and schema graphs remain demand-loaded. */
import type { BundledPluginCommandMetadata } from '../../../../cli/commandDescriptors';
export const BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA: readonly BundledPluginCommandMetadata[] = Object.freeze(
[{"pluginId":"happier.analytics-views","agents":[],"actions":[]},{"pluginId":"happier.agent.antigravity","agents":[{"id":"antigravity","cliSubcommand":"antigravity","title":"Antigravity CLI"}],"actions":[]},{"pluginId":"happier.app-context","agents":[],"actions":[]},{"pluginId":"happier.asciinema","agents":[],"actions":[]},{"pluginId":"happier.agent.auggie","agents":[{"id":"auggie","cliSubcommand":"auggie","title":"Auggie CLI"}],"actions":[]},{"pluginId":"happier.backup.destinations","agents":[],"actions":[]},{"pluginId":"happier.bot.templates","agents":[],"actions":[]},{"pluginId":"happier.channel.discord","agents":[],"actions":[]},{"pluginId":"happier.channel.email","agents":[],"actions":[]},{"pluginId":"happier.channel.slack","agents":[],"actions":[]},{"pluginId":"happier.channel.telegram","agents":[],"actions":[]},{"pluginId":"happier.channels","agents":[],"actions":[]},{"pluginId":"happier.agent.claude","agents":[{"id":"claude","cliSubcommand":"claude","title":"Claude Code CLI"}],"actions":[]},{"pluginId":"happier.provider.cliproxyapi","agents":[],"actions":[]},{"pluginId":"happier.provider.cloudflare-ai-gateway","agents":[],"actions":[]},{"pluginId":"happier.agent.codebuddy","agents":[{"id":"codebuddy","cliSubcommand":"codebuddy","title":"CodeBuddy Code CLI"}],"actions":[]},{"pluginId":"happier.agent.codex","agents":[{"id":"codex","cliSubcommand":"codex","title":"OpenAI Codex CLI"}],"actions":[]},{"pluginId":"happier.agent.copilot","agents":[{"id":"copilot","cliSubcommand":"copilot","title":"GitHub Copilot CLI"}],"actions":[]},{"pluginId":"happier.agent.cursor","agents":[{"id":"cursor","cliSubcommand":"cursor","title":"Cursor Agent CLI"}],"actions":[]},{"pluginId":"happier.agent.custom-acp","agents":[{"id":"custom-acp","cliSubcommand":"custom-acp","title":"custom-acp"}],"actions":[]},{"pluginId":"happier.database.bigquery","agents":[],"actions":[]},{"pluginId":"happier.database.clickhouse","agents":[],"actions":[]},{"pluginId":"happier.database","agents":[],"actions":[]},{"pluginId":"happier.provider.deepseek","agents":[],"actions":[]},{"pluginId":"happier.deploy.cloudflare","agents":[],"actions":[]},{"pluginId":"happier.deploy.railway","agents":[],"actions":[]},{"pluginId":"happier.deploy.vercel","agents":[],"actions":[]},{"pluginId":"happier.deploy.neon","agents":[],"actions":[]},{"pluginId":"happier.deploy.railway-data","agents":[],"actions":[]},{"pluginId":"happier.deploy.supabase","agents":[],"actions":[]},{"pluginId":"happier.deployment.templates","agents":[],"actions":[]},{"pluginId":"happier.design","agents":[],"actions":[{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/list"},"admittedTarget":{"declaration":{"id":"work/list","title":{"key":"plugins.design.actions.work.list","fallback":"List Design work"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"system/list"},"admittedTarget":{"declaration":{"id":"system/list","title":{"key":"plugins.design.actions.system.list","fallback":"List Design systems"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","system","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/create"},"admittedTarget":{"declaration":{"id":"work/create","title":{"key":"plugins.design.actions.work.create","fallback":"Create Design work"},"description":"Create a Design on your Home. The request to create this design may wait for approval. Approving it saves the design, so do not send it again.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","create"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"store/adopt"},"admittedTarget":{"declaration":{"id":"store/adopt","title":{"key":"plugins.design.actions.store.adopt","fallback":"Use published Design"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","store","adopt"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/list-repo"},"admittedTarget":{"declaration":{"id":"work/list-repo","title":{"key":"plugins.design.actions.work.list-repo","fallback":"List repository Designs"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","list-repo"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/copy-to-repo"},"admittedTarget":{"declaration":{"id":"work/copy-to-repo","title":{"key":"plugins.design.actions.work.copy-to-repo","fallback":"Save Design copy to repository"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","copy-to-repo"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"built/prepare-repo"},"admittedTarget":{"declaration":{"id":"built/prepare-repo","title":"Save a design to compare with what is built","description":"Call before building a repository Design. Saves the design as it is now, so built/save can keep the pictures beside it. First call work/read with includeAssets: \"scene\", then pass the ref and repoSaveBasis it returns.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","built","prepare-repo"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/copy-to-account"},"admittedTarget":{"declaration":{"id":"work/copy-to-account","title":{"key":"plugins.design.actions.work.copy-to-account","fallback":"Save Design copy to Happier Home"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","copy-to-account"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/read"},"admittedTarget":{"declaration":{"id":"work/read","title":{"key":"plugins.design.actions.work.read","fallback":"Read Design work"},"description":"Start here to look at or change a Design. Pass ref { kind: \"artifact\", serverId, artifactId }. For an exact repository read, pass the repository ref and repoSaveBasis from the selected revision. Returns the revision and, in work.frames, each frame’s id, frameRevision and layers.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/update"},"admittedTarget":{"declaration":{"id":"work/update","title":{"key":"plugins.design.actions.work.update","fallback":"Update Design work"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","update"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"template/apply"},"admittedTarget":{"declaration":{"id":"template/apply","title":{"key":"plugins.design.actions.template.apply","fallback":"Apply Design template"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","template","apply"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/duplicate"},"admittedTarget":{"declaration":{"id":"work/duplicate","title":{"key":"plugins.design.actions.work.duplicate","fallback":"Duplicate Design work"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","duplicate"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"pages/update"},"admittedTarget":{"declaration":{"id":"pages/update","title":{"key":"plugins.design.actions.pages.update","fallback":"Update Design pages"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","pages","update"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"frame/put"},"admittedTarget":{"declaration":{"id":"frame/put","title":{"key":"plugins.design.actions.frame.put","fallback":"Put Design frame"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","frame","put"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"layout/update"},"admittedTarget":{"declaration":{"id":"layout/update","title":{"key":"plugins.design.actions.layout.update","fallback":"Update frame layout"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","layout","update"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"viewports/update"},"admittedTarget":{"declaration":{"id":"viewports/update","title":{"key":"plugins.design.actions.viewports.update","fallback":"Update Design viewports"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","viewports","update"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"modes/update"},"admittedTarget":{"declaration":{"id":"modes/update","title":{"key":"plugins.design.actions.modes.update","fallback":"Update Design modes"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","modes","update"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"layers/read"},"admittedTarget":{"declaration":{"id":"layers/read","title":{"key":"plugins.design.actions.layers.read","fallback":"Read frame layers"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","layers","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"layers/find"},"admittedTarget":{"declaration":{"id":"layers/find","title":{"key":"plugins.design.actions.layers.find","fallback":"Find frame layers"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","layers","find"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"layers/edit"},"admittedTarget":{"declaration":{"id":"layers/edit","title":{"key":"plugins.design.actions.layers.edit","fallback":"Edit frame layers"},"description":"Add to or change what a frame shows. Read the Design work first for its revision and frame ids. To add elements: { ref, expectedRevision, mutationId, edits: [{ frameId, operations: [{ op: \"insert_html\", parentId: null, html: \"<h1 style=\\\"font-size: 48px\\\">Title</h1>\" }] }] }. A null parentId is the top level of the frame, and mutationId is any new id. To change an element that is already there, use its layer id instead of adding another: { op: \"set_text\", nodeId, text } on its text node, { op: \"set_styles\", nodeId, styles: { color: \"#8b0000\" } } or { op: \"delete\", nodeId }. Before changing a picture binding in a repository Work, get its repoSaveBasis with work/read and includeAssets: \"scene\". To undo a saved edit, use turn/restore with the bodyVersion from before it.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","layers","edit"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"selection/read"},"admittedTarget":{"declaration":{"id":"selection/read","title":{"key":"plugins.design.actions.selection.read","fallback":"Read selected layers"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","selection","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"tokens/read"},"admittedTarget":{"declaration":{"id":"tokens/read","title":{"key":"plugins.design.actions.tokens.read","fallback":"Read Design tokens"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","tokens","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"tokens/set"},"admittedTarget":{"declaration":{"id":"tokens/set","title":{"key":"plugins.design.actions.tokens.set","fallback":"Set Design tokens"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","tokens","set"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"code/read"},"admittedTarget":{"declaration":{"id":"code/read","title":{"key":"plugins.design.actions.code.read","fallback":"Read Design code"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","code","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"settings/read"},"admittedTarget":{"declaration":{"id":"settings/read","title":{"key":"plugins.design.actions.settings.read","fallback":"Read Design preferences"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","settings","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"settings/update"},"admittedTarget":{"declaration":{"id":"settings/update","title":{"key":"plugins.design.actions.settings.update","fallback":"Save Design preferences"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","settings","update"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"turn/restore"},"admittedTarget":{"declaration":{"id":"turn/restore","title":{"key":"plugins.design.actions.turn.restore","fallback":"Restore Design version"},"description":"Undo: puts a Design back exactly as it was in an earlier version. Pass { ref, expectedRevision, bodyVersion }: expectedRevision is the current revision, bodyVersion the version to go back to. An edit made on bodyVersion 9 is undone with bodyVersion 9.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","turn","restore"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"assets/add"},"admittedTarget":{"declaration":{"id":"assets/add","title":{"key":"plugins.design.actions.assets.add","fallback":"Add Design image"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","assets","add"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"assets/import"},"admittedTarget":{"declaration":{"id":"assets/import","title":{"key":"plugins.design.actions.assets.import","fallback":"Import Design assets"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","assets","import"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"fonts/add"},"admittedTarget":{"declaration":{"id":"fonts/add","title":{"key":"plugins.design.actions.fonts.add","fallback":"Add font to Design"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","fonts","add"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"assets/remove-background"},"admittedTarget":{"declaration":{"id":"assets/remove-background","title":{"key":"plugins.design.actions.assets.remove-background","fallback":"Remove image background"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","assets","remove-background"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"export/code"},"admittedTarget":{"declaration":{"id":"export/code","title":{"key":"plugins.design.actions.export.code","fallback":"Export Design code"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","export","code"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"export/tokens"},"admittedTarget":{"declaration":{"id":"export/tokens","title":{"key":"plugins.design.actions.export.tokens","fallback":"Export Design tokens"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","export","tokens"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"import/figma"},"admittedTarget":{"declaration":{"id":"import/figma","title":{"key":"plugins.design.actions.import.figma","fallback":"Import from Figma"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","import","figma"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"comments/list"},"admittedTarget":{"declaration":{"id":"comments/list","title":{"key":"plugins.design.actions.comments.list","fallback":"List Design comments"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","comments","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"comments/reply"},"admittedTarget":{"declaration":{"id":"comments/reply","title":{"key":"plugins.design.actions.comments.reply","fallback":"Post a Design comment"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","comments","reply"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"comments/ask-agent"},"admittedTarget":{"declaration":{"id":"comments/ask-agent","title":{"key":"plugins.design.actions.comments.ask-agent","fallback":"Ask an agent about this Design"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","comments","ask-agent"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"proposals/decide"},"admittedTarget":{"declaration":{"id":"proposals/decide","title":{"key":"plugins.design.actions.proposals.decide","fallback":"Decide a Design proposal"},"surfaces":["ui","plugin","cli"],"cli":{"path":["design","proposals","decide"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"proposals/create"},"admittedTarget":{"declaration":{"id":"proposals/create","title":{"key":"plugins.design.actions.proposals.create","fallback":"Propose a Design edit"},"description":"Propose a change to a Design for a person to accept or decline. Read the Design work first for its revision, frame and layer ids. The words of a heading or button are their own text layer inside it: set_text needs that layer’s id, set_styles the id of the box around it and CSS names like font-size.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","proposals","create"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"preview/list"},"admittedTarget":{"declaration":{"id":"preview/list","title":{"key":"plugins.design.actions.preview.list","fallback":"List Design previews"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","preview","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"preview/publish"},"admittedTarget":{"declaration":{"id":"preview/publish","title":{"key":"plugins.design.actions.preview.publish","fallback":"Publish Design preview"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","preview","publish"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"sources/extract"},"admittedTarget":{"declaration":{"id":"sources/extract","title":{"key":"plugins.design.actions.sources.extract","fallback":"Extract Design evidence"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","sources","extract"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"system/blend"},"admittedTarget":{"declaration":{"id":"system/blend","title":{"key":"plugins.design.actions.system.blend","fallback":"Propose a Design blend"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","system","blend"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"system/attach"},"admittedTarget":{"declaration":{"id":"system/attach","title":{"key":"plugins.design.actions.system.attach","fallback":"Attach Design System"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","system","attach"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"panel/save-variant"},"admittedTarget":{"declaration":{"id":"panel/save-variant","title":{"key":"plugins.design.actions.panel.save-variant","fallback":"Save a design"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","panel","save-variant"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"panel/judge-candidates"},"admittedTarget":{"declaration":{"id":"panel/judge-candidates","title":{"key":"plugins.design.actions.panel.judge-candidates","fallback":"Read available Design panel candidates"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","panel","judge-candidates"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"panel/summary"},"admittedTarget":{"declaration":{"id":"panel/summary","title":{"key":"plugins.design.actions.panel.summary","fallback":"Summarize the Design panel"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","panel","summary"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"mix/apply"},"admittedTarget":{"declaration":{"id":"mix/apply","title":{"key":"plugins.design.actions.mix.apply","fallback":"Apply Design mix"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","mix","apply"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"mix/handoff"},"admittedTarget":{"declaration":{"id":"mix/handoff","title":{"key":"plugins.design.actions.mix.handoff","fallback":"Send Design mix to agent"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","mix","handoff"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"screenshot"},"admittedTarget":{"declaration":{"id":"screenshot","title":{"key":"plugins.design.actions.screenshot","fallback":"Capture a Design frame"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","screenshot"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"styles/read"},"admittedTarget":{"declaration":{"id":"styles/read","title":{"key":"plugins.design.actions.styles.read","fallback":"Read computed Design styles"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","styles","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"lint"},"admittedTarget":{"declaration":{"id":"lint","title":{"key":"plugins.design.actions.lint","fallback":"Check a rendered Design frame"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","lint"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"system/blocks/list"},"admittedTarget":{"declaration":{"id":"system/blocks/list","title":{"key":"plugins.design.actions.system.blocks.list","fallback":"List reusable Design blocks"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","system","blocks","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"system/blocks/put"},"admittedTarget":{"declaration":{"id":"system/blocks/put","title":{"key":"plugins.design.actions.system.blocks.put","fallback":"Save reusable Design block"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","system","blocks","put"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"system/blocks/delete"},"admittedTarget":{"declaration":{"id":"system/blocks/delete","title":{"key":"plugins.design.actions.system.blocks.delete","fallback":"Delete reusable Design block"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","system","blocks","delete"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/insert-block"},"admittedTarget":{"declaration":{"id":"work/insert-block","title":{"key":"plugins.design.actions.work.insert-block","fallback":"Insert reusable Design block"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","insert-block"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/insert-image"},"admittedTarget":{"declaration":{"id":"work/insert-image","title":{"key":"plugins.design.actions.work.insert-image","fallback":"Insert an image from a Design System"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","insert-image"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"work/refresh-block"},"admittedTarget":{"declaration":{"id":"work/refresh-block","title":{"key":"plugins.design.actions.work.refresh-block","fallback":"Refresh reusable Design block"},"surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","work","refresh-block"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"built/save"},"admittedTarget":{"declaration":{"id":"built/save","title":"Save Build","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","built","save"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"built/list"},"admittedTarget":{"declaration":{"id":"built/list","title":"List Builds","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","built","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"built/read"},"admittedTarget":{"declaration":{"id":"built/read","title":"Open Build","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","built","read"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"built/accept"},"admittedTarget":{"declaration":{"id":"built/accept","title":"Save this answer about what was built","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","built","accept"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"built/delete"},"admittedTarget":{"declaration":{"id":"built/delete","title":"Delete Build","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","built","delete"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"panel/start"},"admittedTarget":{"declaration":{"id":"panel/start","title":{"key":"plugins.design.actions.panel.start","fallback":"Start a Design panel"},"description":"Draw several designs from one brief, side by side on the Session’s Board. Use this when someone asks for design directions, options or variants. For something new, the target is a title with the width and height of the screen; otherwise it is a frame in a saved Design work. The designs appear in this Session, and its own model draws them. Before starting a panel, use the Session’s Ask the user Action to ask one decision question and wait if the audience, desired feeling, or trade-off is still open and would change the design. Start directly for a clear request, including Styles of the same approach, or for a sent Explore badge.","surfaces":["ui","cli","mcp","agent","plugin"],"cli":{"path":["design","panel","start"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.design","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"guide"},"admittedTarget":{"declaration":{"id":"guide","title":{"key":"plugins.design.actions.guide","fallback":"Read the Design guide"},"description":"Ask one Needs You decision question before designing if an open choice about the audience, desired feeling, or trade-off would change the design. Read the guide before you create Design work, for a starter to save, and for branded social or Open Graph presets and capture.","surfaces":["cli","mcp","agent","plugin"],"cli":{"path":["design","guide"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}}]},{"pluginId":"happier.devcontainer","agents":[],"actions":[]},{"pluginId":"happier.agent.devin","agents":[{"id":"devin","cliSubcommand":"devin","title":"Devin CLI"}],"actions":[]},{"pluginId":"happier.dns.route53","agents":[],"actions":[]},{"pluginId":"happier.document-previews","agents":[],"actions":[{"pluginId":"happier.document-previews","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"office/inspect"},"admittedTarget":{"declaration":{"id":"office/inspect","title":{"key":"plugins.documentPreviews.office.inspect","fallback":"Read Office file"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["office","inspect"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.document-previews","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"office/edit"},"admittedTarget":{"declaration":{"id":"office/edit","title":{"key":"plugins.documentPreviews.office.edit","fallback":"Change Office file"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["office","edit"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}}]},{"pluginId":"happier.agent.droid","agents":[{"id":"droid","cliSubcommand":"droid","title":"Factory Droid CLI"}],"actions":[]},{"pluginId":"happier.voice.elevenlabs","agents":[],"actions":[]},{"pluginId":"happier.agent.fx","agents":[{"id":"fx","cliSubcommand":"fx","title":"FX CLI"}],"actions":[]},{"pluginId":"happier.agent.gemini","agents":[{"id":"gemini","cliSubcommand":"gemini","title":"Google Gemini CLI"}],"actions":[]},{"pluginId":"happier.voice.google","agents":[],"actions":[]},{"pluginId":"happier.agent.grok","agents":[{"id":"grok","cliSubcommand":"grok","title":"Grok"}],"actions":[]},{"pluginId":"happier.secret-source.infisical","agents":[],"actions":[]},{"pluginId":"happier.inspector","agents":[],"actions":[]},{"pluginId":"happier.jira","agents":[],"actions":[]},{"pluginId":"happier.agent.kilo","agents":[{"id":"kilo","cliSubcommand":"kilo","title":"Kilo CLI"}],"actions":[]},{"pluginId":"happier.agent.kimi","agents":[{"id":"kimi","cliSubcommand":"kimi","title":"Kimi Code CLI"}],"actions":[]},{"pluginId":"happier.agent.kiro","agents":[{"id":"kiro","cliSubcommand":"kiro","title":"Kiro CLI"}],"actions":[]},{"pluginId":"happier.klipy","agents":[],"actions":[]},{"pluginId":"happier.language.markdown","agents":[],"actions":[]},{"pluginId":"happier.language.typescript","agents":[],"actions":[]},{"pluginId":"happier.language.web","agents":[],"actions":[]},{"pluginId":"happier.linear","agents":[],"actions":[]},{"pluginId":"happier.provider.lmstudio","agents":[],"actions":[]},{"pluginId":"happier.machine.agent37","agents":[],"actions":[]},{"pluginId":"happier.machine.boat","agents":[],"actions":[]},{"pluginId":"happier.machine.coder","agents":[],"actions":[]},{"pluginId":"happier.machine.crabbox","agents":[],"actions":[]},{"pluginId":"happier.machine.cua","agents":[],"actions":[]},{"pluginId":"happier.machine.daytona","agents":[],"actions":[]},{"pluginId":"happier.machine.digitalocean","agents":[],"actions":[]},{"pluginId":"happier.machine.docker-sandboxes","agents":[],"actions":[]},{"pluginId":"happier.machine.e2b","agents":[],"actions":[]},{"pluginId":"happier.machine.fly","agents":[],"actions":[]},{"pluginId":"happier.machine.freestyle","agents":[],"actions":[]},{"pluginId":"happier.machine.hetzner","agents":[],"actions":[]},{"pluginId":"happier.machine.lima","agents":[],"actions":[]},{"pluginId":"happier.machine.lume","agents":[],"actions":[]},{"pluginId":"happier.machine.maritime","agents":[],"actions":[]},{"pluginId":"happier.machine.modal","agents":[],"actions":[]},{"pluginId":"happier.machine.railway","agents":[],"actions":[]},{"pluginId":"happier.machine.recipes","agents":[],"actions":[]},{"pluginId":"happier.machine.services","agents":[],"actions":[]},{"pluginId":"happier.machine.ssh","agents":[],"actions":[]},{"pluginId":"happier.machine.superserve","agents":[],"actions":[]},{"pluginId":"happier.machine.upstash-box","agents":[],"actions":[]},{"pluginId":"happier.machine.vercel","agents":[],"actions":[]},{"pluginId":"happier.provider.minimax","agents":[],"actions":[]},{"pluginId":"happier.agent.muse","agents":[{"id":"muse","cliSubcommand":"muse","title":"Muse CLI"}],"actions":[]},{"pluginId":"happier.office-editor","agents":[],"actions":[]},{"pluginId":"happier.agent.ohmypi","agents":[{"id":"ohmypi","cliSubcommand":"ohmypi","title":"oh-my-pi CLI"}],"actions":[]},{"pluginId":"happier.provider.ollama","agents":[],"actions":[]},{"pluginId":"happier.secret-source.onepassword","agents":[],"actions":[]},{"pluginId":"happier.voice.openai","agents":[],"actions":[]},{"pluginId":"happier.voice.openai-compat","agents":[],"actions":[]},{"pluginId":"happier.provider.openai","agents":[],"actions":[]},{"pluginId":"happier.agent.opencode","agents":[{"id":"opencode","cliSubcommand":"opencode","title":"OpenCode CLI"}],"actions":[]},{"pluginId":"happier.provider.openrouter","agents":[],"actions":[]},{"pluginId":"happier.outbound-notify","agents":[],"actions":[]},{"pluginId":"happier.agent.pi","agents":[{"id":"pi","cliSubcommand":"pi","title":"Pi Coding Agent CLI"}],"actions":[]},{"pluginId":"happier.posthog","agents":[],"actions":[]},{"pluginId":"happier.agent.qwen","agents":[{"id":"qwen","cliSubcommand":"qwen","title":"Qwen CLI"}],"actions":[]},{"pluginId":"happier.review.coderabbit","agents":[],"actions":[]},{"pluginId":"happier.review.deepsec","agents":[],"actions":[]},{"pluginId":"happier.review.roborev","agents":[],"actions":[]},{"pluginId":"happier.review.clawpatch","agents":[],"actions":[]},{"pluginId":"happier.scm.forge.azure-devops","agents":[],"actions":[]},{"pluginId":"happier.scm.forge.bitbucket","agents":[],"actions":[]},{"pluginId":"happier.scm.backend.git","agents":[],"actions":[]},{"pluginId":"happier.scm.forge.github","agents":[],"actions":[]},{"pluginId":"happier.scm.forge.gitlab","agents":[],"actions":[]},{"pluginId":"happier.scm.backend.sapling","agents":[],"actions":[]},{"pluginId":"happier.sentry","agents":[],"actions":[]},{"pluginId":"happier.seo","agents":[],"actions":[{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"cwv/sync"},"admittedTarget":{"declaration":{"id":"cwv/sync","title":{"key":"bundledPlugins.seo.text.syncCoreWebVitalsFieldHistory","fallback":"Sync Core Web Vitals field history"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","cwv","sync"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"indexnow/submit"},"admittedTarget":{"declaration":{"id":"indexnow/submit","title":{"key":"bundledPlugins.seo.text.submitPublicUrlsToIndexnow","fallback":"Submit public URLs to IndexNow"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","indexnow","submit"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"indexnow/receipts"},"admittedTarget":{"declaration":{"id":"indexnow/receipts","title":{"key":"bundledPlugins.seo.text.readIndexnowSubmissionReceipts","fallback":"Read IndexNow submission receipts"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","indexnow","receipts"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"keywords/list"},"admittedTarget":{"declaration":{"id":"keywords/list","title":{"key":"bundledPlugins.seo.text.listReusableKeywords","fallback":"List reusable keywords"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","keywords","list"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"keywords/save"},"admittedTarget":{"declaration":{"id":"keywords/save","title":{"key":"bundledPlugins.seo.text.saveAKeywordList","fallback":"Save a keyword list"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","keywords","save"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"keywords/remove"},"admittedTarget":{"declaration":{"id":"keywords/remove","title":{"key":"bundledPlugins.seo.text.removeAKeywordList","fallback":"Remove a keyword list"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","keywords","remove"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}},{"pluginId":"happier.seo","provenance":"first_party","source":{"kind":"bundled"},"definition":{"id":"sites/move"},"admittedTarget":{"declaration":{"id":"sites/move","title":{"key":"bundledPlugins.seo.text.moveAnSeoSite","fallback":"Move an SEO site"},"surfaces":["ui","agent","mcp","cli","plugin"],"cli":{"path":["seo","site","move"]}}},"availability":{"outcome":"visible","code":"plugin_contribution_available"}}]},{"pluginId":"happier.seo.dataforseo","agents":[],"actions":[]},{"pluginId":"happier.social","agents":[],"actions":[]},{"pluginId":"happier.telemetry","agents":[],"actions":[]},{"pluginId":"happier.triage","agents":[],"actions":[]},{"pluginId":"happier.secret-source.vault","agents":[],"actions":[]},{"pluginId":"happier.provider.vercel-ai-gateway","agents":[],"actions":[]},{"pluginId":"happier.voice.xai","agents":[],"actions":[]},{"pluginId":"happier.provider.zai","agents":[],"actions":[]}]);

export const BUNDLED_ACTION_CLI_COMMAND_ROOTS: Readonly<Record<string, Readonly<{ hasRootCommand: boolean; secondWords: readonly string[] | null }>>> = Object.freeze(
{
  "account": {
    "hasRootCommand": false,
    "secondWords": [
      "machine-drive-reach",
      "profile",
      "name",
      "avatar",
      "username",
      "public-profile"
    ]
  },
  "action": {
    "hasRootCommand": false,
    "secondWords": [
      "operations"
    ]
  },
  "actions": {
    "hasRootCommand": false,
    "secondWords": [
      "policy",
      "search",
      "get"
    ]
  },
  "agents": {
    "hasRootCommand": false,
    "secondWords": [
      "updates",
      "browse",
      "show",
      "backends",
      "install",
      "update",
      "remove",
      "acp",
      "add",
      "delete"
    ]
  },
  "app": {
    "hasRootCommand": false,
    "secondWords": [
      "icon"
    ]
  },
  "artifact": {
    "hasRootCommand": false,
    "secondWords": [
      "access",
      "create",
      "get",
      "export",
      "list",
      "update",
      "delete",
      "publish-from-file",
      "revisions",
      "public-link",
      "folders",
      "folder"
    ]
  },
  "automation": {
    "hasRootCommand": false,
    "secondWords": [
      "run"
    ]
  },
  "billing": {
    "hasRootCommand": false,
    "secondWords": [
      "always-on",
      "checkout",
      "plan",
      "manage",
      "restore",
      "refresh"
    ]
  },
  "boards": {
    "hasRootCommand": false,
    "secondWords": [
      "list",
      "apply"
    ]
  },
  "browser": {
    "hasRootCommand": false,
    "secondWords": [
      "bridge"
    ]
  },
  "clipboard": {
    "hasRootCommand": false,
    "secondWords": [
      "write"
    ]
  },
  "collection": {
    "hasRootCommand": false,
    "secondWords": [
      "space"
    ]
  },
  "composer": {
    "hasRootCommand": false,
    "secondWords": [
      "transaction",
      "attachments"
    ]
  },
  "credentials": {
    "hasRootCommand": false,
    "secondWords": [
      "list",
      "sources",
      "request-policy-support",
      "source-resources",
      "get",
      "entitled",
      "create",
      "update",
      "audience",
      "delete",
      "test",
      "preparation",
      "activity",
      "limits",
      "usage",
      "external-keys"
    ]
  },
  "crews": {
    "hasRootCommand": false,
    "secondWords": [
      "list",
      "get",
      "create",
      "update",
      "delete"
    ]
  },
  "data-views": {
    "hasRootCommand": false,
    "secondWords": [
      "hosted"
    ]
  },
  "deployments": {
    "hasRootCommand": false,
    "secondWords": [
      "health",
      "versions",
      "environments",
      "domains",
      "data",
      "publish",
      "templates",
      "prepare",
      "drift",
      "logs",
      "targets",
      "deploy",
      "rollback",
      "services",
      "restart",
      "backups",
      "cancel",
      "promote",
      "teardown",
      "receipts",
      "observation",
      "bindings",
      "suggestions"
    ]
  },
  "desktop": {
    "hasRootCommand": false,
    "secondWords": [
      "windows"
    ]
  },
  "diagnostics": {
    "hasRootCommand": false,
    "secondWords": [
      "diagnosis",
      "daemons",
      "status"
    ]
  },
  "discussion": {
    "hasRootCommand": false,
    "secondWords": [
      "list"
    ]
  },
  "discussions": {
    "hasRootCommand": false,
    "secondWords": [
      "pass",
      "second-opinion",
      "list",
      "show",
      "read",
      "attachments",
      "create",
      "post",
      "rename",
      "archive",
      "restore",
      "read-state",
      "reply",
      "participants",
      "candidates",
      "settings",
      "invite",
      "leave",
      "owner",
      "access"
    ]
  },
  "doc": {
    "hasRootCommand": false,
    "secondWords": [
      "read",
      "comment",
      "edit"
    ]
  },
  "file": {
    "hasRootCommand": false,
    "secondWords": [
      "view"
    ]
  },
  "files": {
    "hasRootCommand": false,
    "secondWords": [
      "save"
    ]
  },
  "follow": {
    "hasRootCommand": false,
    "secondWords": [
      "get",
      "set",
      "remove",
      "preferences",
      "list",
      "preview"
    ]
  },
  "friends": {
    "hasRootCommand": false,
    "secondWords": [
      "add",
      "remove"
    ]
  },
  "home": {
    "hasRootCommand": false,
    "secondWords": [
      "public-profiles",
      "search",
      "governance",
      "emptiness",
      "accounts",
      "billing",
      "economics",
      "plans",
      "compute",
      "policy",
      "settings",
      "mail-delivery",
      "mtls",
      "audit",
      "reachability",
      "retention",
      "identity",
      "runtime"
    ]
  },
  "identity": {
    "hasRootCommand": false,
    "secondWords": [
      "providers",
      "github-apps"
    ]
  },
  "inbox": {
    "hasRootCommand": false,
    "secondWords": [
      "notice",
      "get",
      "mark-all-read"
    ]
  },
  "install": {
    "hasRootCommand": false,
    "secondWords": [
      "provider"
    ]
  },
  "launch_profiles": {
    "hasRootCommand": false,
    "secondWords": [
      "publish",
      "read",
      "search",
      "select",
      "create",
      "save",
      "duplicate",
      "enabled",
      "favorite",
      "delete",
      "secrets",
      "legacy"
    ]
  },
  "links": {
    "hasRootCommand": false,
    "secondWords": [
      "open-external"
    ]
  },
  "list": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "ls": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "machines": {
    "hasRootCommand": false,
    "secondWords": [
      "always-on",
      "repair",
      "maintenance",
      "drive-reach",
      "security",
      "doctor",
      "activity",
      "capabilities",
      "runs",
      "metadata",
      "daemon",
      "remove",
      "cli",
      "replacement",
      "terminal",
      "vitals",
      "processes",
      "storage",
      "local-history",
      "resources",
      "roles",
      "isolation",
      "services",
      "scheduled",
      "reboot",
      "agent-isolation",
      "setup",
      "reachability",
      "guard",
      "presets",
      "provisioners",
      "managed",
      "worker",
      "pools",
      "detail",
      "list",
      "agents"
    ]
  },
  "mcp": {
    "hasRootCommand": false,
    "secondWords": [
      "servers",
      "found",
      "rules",
      "on",
      "off",
      "inherit"
    ]
  },
  "media": {
    "hasRootCommand": false,
    "secondWords": [
      "annotation",
      "pexels",
      "pixabay",
      "unsplash"
    ]
  },
  "memory": {
    "hasRootCommand": false,
    "secondWords": [
      "decision",
      "remember",
      "update",
      "forget",
      "read",
      "list"
    ]
  },
  "models": {
    "hasRootCommand": false,
    "secondWords": [
      "favorite"
    ]
  },
  "notifications": {
    "hasRootCommand": false,
    "secondWords": [
      "test",
      "webhooks",
      "expo-push",
      "sounds",
      "push",
      "desktop"
    ]
  },
  "notify": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "operator": {
    "hasRootCommand": false,
    "secondWords": [
      "community-index"
    ]
  },
  "plans": {
    "hasRootCommand": false,
    "secondWords": [
      "get",
      "reset",
      "referral"
    ]
  },
  "plugins": {
    "hasRootCommand": false,
    "secondWords": [
      "install",
      "update",
      "marketplace",
      "uninstall",
      "enable",
      "disable",
      "rollback",
      "trust",
      "update-policy",
      "collections",
      "webhooks",
      "execution-origin",
      "session-hooks"
    ]
  },
  "policy": {
    "hasRootCommand": false,
    "secondWords": [
      "show",
      "check",
      "templates"
    ]
  },
  "project": {
    "hasRootCommand": false,
    "secondWords": [
      "test-inbox",
      "pages",
      "trust",
      "prepare",
      "script",
      "compute",
      "worktree",
      "inspect",
      "manifest"
    ]
  },
  "projects": {
    "hasRootCommand": false,
    "secondWords": [
      "organization",
      "starters",
      "deployment-defaults",
      "sources",
      "service",
      "readiness",
      "worker",
      "execution",
      "setup",
      "session-defaults",
      "context",
      "visibility",
      "workspace",
      "services",
      "list",
      "open"
    ]
  },
  "prompts": {
    "hasRootCommand": false,
    "secondWords": [
      "stack"
    ]
  },
  "providers": {
    "hasRootCommand": false,
    "secondWords": [
      "batch",
      "gateways",
      "connections",
      "models",
      "usage",
      "binding",
      "defaults"
    ]
  },
  "registries": {
    "hasRootCommand": false,
    "secondWords": [
      "updates",
      "sources",
      "list",
      "detect",
      "add",
      "rename",
      "enable",
      "disable",
      "token",
      "remove",
      "items",
      "search",
      "browse",
      "show"
    ]
  },
  "remote-hosts": {
    "hasRootCommand": false,
    "secondWords": [
      "list",
      "read",
      "save",
      "duplicate",
      "delete",
      "credential"
    ]
  },
  "reports": {
    "hasRootCommand": false,
    "secondWords": [
      "board"
    ]
  },
  "repository": {
    "hasRootCommand": false,
    "secondWords": [
      "upload"
    ]
  },
  "review": {
    "hasRootCommand": false,
    "secondWords": [
      "human",
      "reviewers",
      "verdict",
      "prepare-round",
      "new-round",
      "try-it",
      "get",
      "publication",
      "history",
      "creation-audience",
      "start",
      "import",
      "apply",
      "walkthrough",
      "explain-findings",
      "engines"
    ]
  },
  "reviews": {
    "hasRootCommand": false,
    "secondWords": [
      "comments",
      "list"
    ]
  },
  "roles": {
    "hasRootCommand": false,
    "secondWords": [
      "list",
      "get",
      "create",
      "update",
      "delete",
      "override"
    ]
  },
  "scm": {
    "hasRootCommand": false,
    "secondWords": [
      "commit",
      "hosting-repository",
      "diff-summary"
    ]
  },
  "secrets": {
    "hasRootCommand": false,
    "secondWords": [
      "shared",
      "list",
      "used-by",
      "sources",
      "create",
      "update",
      "delete",
      "link",
      "export"
    ]
  },
  "send": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "services": {
    "hasRootCommand": false,
    "secondWords": [
      "inventory",
      "launcher",
      "start",
      "preview",
      "public-preview",
      "copy-url",
      "open",
      "forget",
      "stop",
      "restart",
      "terminate"
    ]
  },
  "session": {
    "hasRootCommand": false,
    "secondWords": [
      "retention",
      "export",
      "organization",
      "pending",
      "terminals",
      "draft",
      "work",
      "list",
      "role",
      "roles",
      "notes",
      "folders",
      "tags",
      "preview",
      "capabilities",
      "access",
      "run",
      "open",
      "fork",
      "authoring",
      "input",
      "send",
      "exchange",
      "compact",
      "turn",
      "stop",
      "presentation",
      "board",
      "approval-profile",
      "coordinator",
      "set-status-reason",
      "set-status-progress",
      "clear-status",
      "set-title",
      "bot",
      "memory",
      "voice",
      "context",
      "instructions",
      "work-capacity",
      "view",
      "set-permission-mode",
      "set-model",
      "archive",
      "delete",
      "folder",
      "space-membership",
      "unarchive",
      "targets",
      "status",
      "manager",
      "responsibility",
      "public-link",
      "delivery",
      "read",
      "wait",
      "model"
    ]
  },
  "sessions": {
    "hasRootCommand": false,
    "secondWords": [
      "external"
    ]
  },
  "settings": {
    "hasRootCommand": false,
    "secondWords": [
      "column",
      "list",
      "get",
      "set",
      "reset",
      "invoke"
    ]
  },
  "shell": {
    "hasRootCommand": false,
    "secondWords": [
      "column"
    ]
  },
  "side-chat": {
    "hasRootCommand": false,
    "secondWords": [
      "open",
      "close",
      "focus",
      "switch",
      "list"
    ]
  },
  "skills": {
    "hasRootCommand": false,
    "secondWords": [
      "updates",
      "rules",
      "on",
      "off",
      "inherit",
      "found",
      "adopt",
      "machine-install",
      "machine-uninstall",
      "list",
      "show",
      "read",
      "create",
      "update",
      "edit",
      "auto",
      "pin",
      "unpin",
      "duplicate",
      "delete",
      "install",
      "export"
    ]
  },
  "stop": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "storage": {
    "hasRootCommand": false,
    "secondWords": [
      "inventory"
    ]
  },
  "store": {
    "hasRootCommand": false,
    "secondWords": [
      "adopt",
      "publish",
      "listing",
      "withdraw",
      "use",
      "creator",
      "following"
    ]
  },
  "supporter": {
    "hasRootCommand": false,
    "secondWords": [
      "code",
      "profile",
      "credits",
      "ring"
    ]
  },
  "tasks": {
    "hasRootCommand": false,
    "secondWords": [
      "internal"
    ]
  },
  "teams": {
    "hasRootCommand": false,
    "secondWords": [
      "billing",
      "credentials",
      "compute",
      "list",
      "get",
      "seats",
      "usage",
      "shared-resources",
      "create",
      "update",
      "logo",
      "policy",
      "archive",
      "restore",
      "members",
      "groups",
      "invitations",
      "identity",
      "external-group-bindings",
      "directory"
    ]
  },
  "template": {
    "hasRootCommand": false,
    "secondWords": [
      "draft",
      "release",
      "open",
      "preview",
      "export_file",
      "instantiate",
      "updates",
      "follow"
    ]
  },
  "ui": {
    "hasRootCommand": false,
    "secondWords": [
      "current-context",
      "command-palette",
      "find"
    ]
  },
  "wait": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "watch": {
    "hasRootCommand": true,
    "secondWords": null
  },
  "widgets": {
    "hasRootCommand": false,
    "secondWords": [
      "catalog",
      "item",
      "group",
      "area",
      "definition",
      "fragment",
      "snapshot"
    ]
  },
  "workflow": {
    "hasRootCommand": false,
    "secondWords": [
      "authoring",
      "run",
      "anomaly",
      "trigger",
      "starters",
      "library",
      "store",
      "subjects",
      "validate",
      "activity",
      "definition",
      "events"
    ]
  }
});
