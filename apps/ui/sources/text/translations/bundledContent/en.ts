/**
 * The App's words for content that ships with Happier and carries no translation files of its own: bundled
 * plugins without an i18n folder, Happier's own Skills, the curated Store catalogue and the steps of the
 * Workflow examples. A plugin manifest names these keys with its English text; the App shows a translation
 * only while both English texts agree.
 */
export const bundledContentEn = {
    bundledPlugins: {
        backupDestinations: {
            name: "Backup destinations",
        },
        botTemplates: {
            name: "Bot templates",
            description: "Ready-made Bots from Happier.",
        },
        cloudflareAiGateway: {
            description: "Use Cloudflare AI Gateway with an account gateway token; Claude pass-through also uses your own Anthropic API key.",
        },
        customAcp: {
            name: "Custom ACP Agent",
        },
        deepseek: {
            description: "Use DeepSeek models through Anthropic- or OpenAI-compatible agents.",
        },
        deployCloudflare: {
            name: "Cloudflare deployments",
        },
        deploymentNeon: {
            name: "Neon deployments",
        },
        deploymentRailway: {
            name: "Railway databases",
        },
        deploymentSupabase: {
            name: "Supabase deployments",
        },
        deploymentTemplates: {
            name: "Deployment templates",
        },
        kiro: {
            description: "Kiro coding agent.",
        },
        klipy: {
            description: "Find and share linked GIFs from KLIPY.",
        },
        langMarkdown: {
            description: "Markdown links, headings, references and diagnostics on the workspace Machine.",
        },
        langTypescript: {
            description: "TypeScript and JavaScript language intelligence on the workspace Machine.",
        },
        langWeb: {
            name: "Web languages",
            description: "JSON, CSS, SCSS, Less and HTML language intelligence on the workspace Machine.",
        },
        lmstudio: {
            description: "Use models served locally by LM Studio 0.4.1 or newer.",
        },
        machineRecipes: {
            name: "Machine recipes",
            description: "Declarative software choices for machine setup.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Automatic security updates",
                    description: "Apply native security updates without automatic reboots, using the distribution’s timer.",
                },
                sshHardening: {
                    title: "SSH hardening",
                    description: "Key-only administrator access, no root login or forwarding. Keep the current SSH port and the platform PAM policy.",
                },
                sshFail2ban: {
                    title: "SSH bans",
                    description: "Watch failed SSH logins and repeated bans while public SSH remains open. Review every retry and time window.",
                },
                auditLogging: {
                    title: "Audit logging",
                    description: "Audit changes to host accounts, SSH and sudo policy. Existing audit rules remain in place.",
                },
                boundedJournal: {
                    title: "Bounded journal",
                    description: "Keep persistent system logs within the capacity you choose.",
                },
                tailscaleServer: {
                    title: "Tailscale server",
                    description: "Install the signed vendor package, disconnect the current profile and authenticate with the selected saved key. No exit node or advertised routes.",
                },
                dockerEngine: {
                    description: "Rootless Docker is recommended for sandboxes. Docker group access is compatible but close to administrator power.",
                },
                railpack: {
                    description: "Prepare builds from repositories on a Linux Docker builder.",
                },
                cloudflared: {
                    description: "Create temporary public test URLs for services running on this Machine.",
                },
                coolify: {
                    description: "Deploy and manage your apps from your own server.",
                },
                dokploy: {
                    description: "Deploy and manage your apps from your own server.",
                },
                caddy: {
                    description: "Serves your apps over HTTPS.",
                },
                coder: {
                    description: "Host a Coder server for your development workspaces.",
                },
                firewall: {
                    title: "Firewall",
                    description: "Blocks incoming connections on ports you leave closed.",
                },
                binfmtQemu: {
                    title: "Build emulation",
                    description: "Build for other Linux architectures on this Machine. Emulated builds are slower.",
                },
                backupReceiver: {
                    title: "Backup receiver",
                    description: "A private login that another Machine sends its backups to. Removing it keeps every backup.",
                },
                journalReader: {
                    title: "Read system logs",
                    description: "Let Happier read this Machine’s system logs. Agents get no direct access. Restart Happier to turn it on.",
                },
                installPackage: {
                    title: "Install a package by name",
                    description: "Anything else, by its exact name from apt, dnf, Homebrew or WinGet.",
                },
                googleChrome: {
                    description: "The browser, for agents that test sites and take screenshots.",
                },
                fonts: {
                    title: "Fonts",
                    description: "Fonts so screenshots and rendered pages read properly.",
                },
                ffmpeg: {
                    description: "Record, convert and cut audio and video.",
                },
                virtualDisplay: {
                    title: "Virtual display",
                    description: "A desktop for bots that need a screen. It starts only when one asks for it.",
                },
                browserBotV1: {
                    title: "Browser bot",
                    description: "Chrome and fonts, so a bot can browse and take screenshots. Add Virtual display if it needs a desktop.",
                },
                secureWebHostV1: {
                    title: "Secure web host",
                    description: "Security updates, key-only SSH with bans, audit and bounded logs, Docker, Caddy, and a firewall open for SSH and the web.",
                },
                privateBoxV1: {
                    title: "Private box",
                    description: "Security updates, key-only SSH, bounded logs, Tailscale with a saved key you choose, and a firewall open only for SSH.",
                },
                productionWebServerV1: {
                    title: "Production web server",
                    description: "Set up Docker and Caddy on a secure web host. Add Uptime Kuma from the app catalog if you want to run your own monitors.",
                },
            },
        },
        minimax: {
            description: "Use MiniMax models through compatible agents on the global or China endpoint.",
        },
        ollama: {
            description: "Connect to local Ollama and Ollama Cloud models.",
        },
        onepassword: {
            description: "Link and use Saved Secret fields and test vault connections using 1Password CLI on this Machine.",
        },
        openaiModels: {
            description: "Use OpenAI API models through a SavedSecret-backed provider connection.",
        },
        openrouter: {
            description: "Use OpenRouter models with a Provider connection or a managed gateway.",
        },
        outboundNotify: {
            name: "Outbound notifications",
            description: "Send notifications to ntfy, Teams Workflows, Mattermost, Gotify and Pushover.",
        },
        reviewCoderabbit: {
            name: "CodeRabbit review engine",
            description: "Runs CodeRabbit as a review-only execution engine.",
        },
        reviewDeepsec: {
            name: "DeepSec review engine",
            description: "Runs DeepSec as a review and security-review execution engine.",
        },
        reviewPanels: {
            description: "Native single and panel code reviews on the selected Machine.",
        },
        reviewSlices: {
            description: "Review repository slices with native evidence and resumable engine state.",
        },
        scmGit: {
            name: "Git SCM backend",
            description: "First-party local Git SCM backend.",
            backend: "Local Git repository backend.",
        },
        scmSapling: {
            name: "Sapling SCM backend",
            description: "Provides the first-party local Sapling SCM backend with audited limited capabilities.",
            backend: "Sapling local source control backend.",
        },
        seoDataforseo: {
            description: "Read keyword metrics, search results and backlinks with your DataForSEO credentials.",
            skills: {
                keywordResearch: "Use Search Console and DataForSEO to prioritize search opportunities for a product.",
            },
        },
        seo: {
            name: "SEO & Growth",
            description: "Crawl sites, audit technical SEO and measure Search Console performance.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Crawl a site after a deploy",
                    description: "Compare the site with the previous successful crawl and notify on critical regressions.",
                },
                seoDeployImpactLearning: {
                    title: "Learn from recent SEO deployments",
                    description: "Review changed pages 14 to 28 days after deployment and save editable takeaways.",
                },
            },
            skills: {
                seoGrowth: "Audit a site and prioritize SEO improvements using crawl evidence and Search Console data in Happier.",
                seoRegressions: "Trace a post-deploy search regression and prepare a verified draft fix.",
                productMarketing: "Bootstrap and maintain a repository's shared product marketing context.",
            },
        },
        vercelAiGateway: {
            description: "Use Vercel AI Gateway models through one provider connection.",
        },
        zai: {
            description: "Use Z.AI Coding Plan models through compatible agents.",
        },
    },
    builtInSkills: {
        happier: "Use Happier from this session",
        deploy: "Prepare and publish deployments, verify receipts and health, or diagnose a failed deployment in Happier",
        workflows: "Create or edit user Workflows, run a one-off Workflow, configure triggers and placement, or diagnose and repair a failed Run in Happier",
        hatchPet: "Create, repair, validate and add an animated pet from a concept or reference image",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Watch the availability of your sites and services.",
            },
            healthchecks: {
                description: "Notice when a scheduled job stops checking in.",
            },
            ntfy: {
                description: "Run a service for push notifications.",
            },
            chrome: {
                description: "A browser for testing sites and taking screenshots.",
            },
            coolify: {
                description: "Deploy your apps from your own server.",
            },
            dokploy: {
                description: "Deploy your apps from your own server, with Dokploy.",
            },
            playwrightMcp: {
                description: "Let an agent click through your site in a real browser.",
                reason: "The agent clicks through your site while you follow the same dev server in Browser preview.",
            },
            webappTesting: {
                description: "Teach your agent to test local web apps.",
            },
            frontendDesign: {
                description: "Guidance for designing and building distinctive web interfaces.",
            },
            goose: {
                description: "Try another open-source coding agent.",
            },
            mistralVibe: {
                description: "Try Mistral's coding agent.",
            },
            deepseekProvider: {
                description: "Connect DeepSeek models to a compatible agent.",
            },
            ollamaProvider: {
                description: "Connect to models served by Ollama.",
            },
            ollamaCloudProvider: {
                description: "Connect to models hosted by Ollama using an Ollama API key.",
            },
            supabaseMcp: {
                description: "Give an agent tools for a connected Supabase project.",
            },
            postgresBestPractices: {
                description: "Postgres schema, security and query guidance maintained by Supabase.",
            },
            sentryPlugin: {
                description: "Bring Sentry error issues into Happier's PRs & Issues surface.",
            },
            sentryMcp: {
                description: "Let an agent look up errors and issues.",
            },
            glitchtip: {
                description: "Run an error-tracking app on your server.",
            },
            ffmpeg: {
                description: "Record, convert and cut audio and video.",
            },
            notoSans: {
                description: "Fonts for captions and screenshots.",
            },
            python: {
                description: "A Python runtime for your media-processing scripts.",
            },
            context7Plugin: {
                description: "Current library docs for your agent, from Upstash.",
                reason: "Plugin import brings this Claude Code plugin to every agent you run, MCP server included.",
            },
            codeReviewSkill: {
                description: "Matt Pocock's code review skill for your agents.",
                reason: "Add it to the sessions that review your pull requests in Reviews.",
            },
            n8n: {
                description: "Automate workflows on a server you own.",
                reason: "Deployments puts it on a Machine you choose and shows every service before it starts.",
            },
            cline: {
                description: "Run the Cline coding agent on your Machines.",
                reason: "Any ACP agent runs in Happier beside Claude Code and Codex, on your own Machines.",
            },
        },
        categories: {
            monitoring: {
                title: "Monitoring",
                description: "Know when a site or a scheduled job needs you.",
            },
            browserTesting: {
                title: "Browser testing",
                description: "Let agents open, test and screenshot your site.",
            },
            codingAgentsModels: {
                title: "Coding agents and models",
                description: "More agents, and more models for them to use.",
            },
            databases: {
                title: "Databases",
                description: "Work with your data and get better schemas and queries from your agent.",
            },
            errorTracking: {
                title: "Error tracking",
                description: "See what broke, and let an agent look into it.",
            },
            videoTools: {
                title: "Video tools",
                description: "What a Machine needs to record, caption and cut video.",
            },
        },
        jobs: {
            down: {
                title: "Know when my site is down",
                description: "Get a ping when something stops responding, and let an agent look into why.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Watch sites and scheduled check-ins",
                    },
                    runANotificationService: {
                        title: "Run a notification service",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Inspect errors during an investigation",
                    },
                },
            },
            browser: {
                title: "Give agents a real browser",
                description: "A browser, an MCP tool and a testing skill for web work.",
                groups: {
                    browserSoftware: {
                        title: "Browser software",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Let an agent drive the browser",
                    },
                    testALocalWebApp: {
                        title: "Test a local web app",
                    },
                },
            },
            agent: {
                title: "Try another coding agent",
                description: "Add another agent, or connect more models to the ones you use.",
                groups: {
                    codingAgents: {
                        title: "Coding agents",
                    },
                    optionalModelConnections: {
                        title: "Optional model connections",
                        description: "Choose only a Provider the selected Agent supports.",
                    },
                },
            },
            db: {
                title: "Run and back up a database",
                description: "Run Postgres, connect a Supabase project, and let your agent help with schemas and queries.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Run and back up Postgres",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Inspect a connected Supabase project",
                    },
                    designAndTunePostgres: {
                        title: "Design and tune Postgres",
                    },
                },
            },
            errors: {
                title: "Track errors in my app",
                description: "Bring errors into Happier, let an agent inspect them, or run an error-tracking app.",
                groups: {
                    errorsInHappier: {
                        title: "Errors in Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Errors an agent can inspect",
                    },
                    runAnErrortrackingApp: {
                        title: "Run an error-tracking app",
                    },
                },
            },
            media: {
                title: "Record and edit video",
                description: "Everything a Machine needs to record, caption and cut video.",
                groups: {
                    recordAndEditMedia: {
                        title: "Record and edit media",
                    },
                    renderCaptions: {
                        title: "Render captions",
                    },
                    runMediaprocessingScripts: {
                        title: "Run media-processing scripts",
                    },
                },
            },
        },
    },
    /** Step names of the Workflow examples, by the name the example carries. */
    workflowStarterSteps: {
        "Answer the request": "Answer the request",
        "Find the pull request in PRs & Issues": "Find the pull request in PRs & Issues",
        "Read the connected source": "Read the connected source",
        "Read the pull request head": "Read the pull request head",
        "Prepare the selected pull request": "Prepare the selected pull request",
        "Quick review": "Quick review",
        "For each file": "For each file",
        "Analyze the file": "Analyze the file",
        "Review the analysis": "Review the analysis",
        "Repeat until it passes": "Repeat until it passes",
        "Repair the task": "Repair the task",
        "Check the fix": "Check the fix",
        "Review the last fix": "Review the last fix",
        "Classify the issue": "Classify the issue",
        "If this is a bug": "If this is a bug",
        "Fix the bug": "Fix the bug",
        "Draft a reply": "Draft a reply",
        "Prepare the morning digest": "Prepare the morning digest",
        "Tell me about it": "Tell me about it",
        "Deploy the exact commit": "Deploy the exact commit",
        "Tell me the agent needs input": "Tell me the agent needs input",
        "Summarize this session": "Summarize this session",
        "Memory upkeep": "Memory upkeep",
        "Install dependencies in a new worktree": "Install dependencies in a new worktree",
        "Run the tests": "Run the tests",
        "Read the deployed service drift": "Read the deployed service drift",
        "Run the service job": "Run the service job",
        "Verify the exact backup snapshot": "Verify the exact backup snapshot",
        "Read the current backup target": "Read the current backup target",
        "Back up the configured data": "Back up the configured data",
        "Verify every returned snapshot": "Verify every returned snapshot",
        "Verify this backup snapshot": "Verify this backup snapshot",
        "Apply the chosen retention policy": "Apply the chosen retention policy",
        "Read the Environment Domains": "Read the Environment Domains",
        "Move this stateless app without Domains": "Move this stateless app without Domains",
        "Select the destination and retain the source": "Select the destination and retain the source",
        "Prepare destination reference grants": "Prepare destination reference grants",
        "Deploy the exact source receipt revision": "Deploy the exact source receipt revision",
        "Verify the settled destination": "Verify the settled destination",
        "Read the destination primary service": "Read the destination primary service",
        "Verify the observed destination service": "Verify the observed destination service",
        "Check the destination health once": "Check the destination health once",
        "Retire the source only after current healthy evidence": "Retire the source only after current healthy evidence",
        "Retire only the replaced Machine and retain its data": "Retire only the replaced Machine and retain its data",
        "Detach the source after teardown proof": "Detach the source after teardown proof",
        "Read the source link after teardown": "Read the source link after teardown",
        "Find the exact retained source link": "Find the exact retained source link",
        "Detach the reviewed source link": "Detach the reviewed source link",
        "Complete Move with source teardown proof": "Complete Move with source teardown proof",
        "Source retained": "Source retained",
        "Use every reviewed writer slot": "Use every reviewed writer slot",
        "Seal the source backup credential for the destination Machine": "Seal the source backup credential for the destination Machine",
        "Quiesce this source writer": "Quiesce this source writer",
        "Observe this source writer stopped": "Observe this source writer stopped",
        "Capture the final backup with source writes quiesced": "Capture the final backup with source writes quiesced",
        "Restore only the reviewed final data source": "Restore only the reviewed final data source",
        "Select the reviewed backup source": "Select the reviewed backup source",
        "Verify the exact final snapshot": "Verify the exact final snapshot",
        "Resume source": "Resume source",
        "Resume this source writer": "Resume this source writer",
        "Observe source writer running": "Observe source writer running",
        "Check source recovery": "Check source recovery",
        "Needs decision": "Needs decision",
        "Prepare the destination restore": "Prepare the destination restore",
        "Restore the verified final snapshot": "Restore the verified final snapshot",
        "Read the exact destination service": "Read the exact destination service",
        "Verify current serving health": "Verify current serving health",
        "Accept the restore without its integrity check": "Accept the restore without its integrity check",
        "Apply the reviewed Connect and definition change": "Apply the reviewed Connect and definition change",
        "Deploy the app against the restored data": "Deploy the app against the restored data",
        "Retire only explicitly reviewed source resources": "Retire only explicitly reviewed source resources",
        "Check whether the Action returned a result": "Check whether the Action returned a result",
        "Ignore another backup source": "Ignore another backup source",
        "Recover a missing final source snapshot": "Recover a missing final source snapshot",
        "Review source writers": "Review source writers",
        "Restore and check the retained drill Environment": "Restore and check the retained drill Environment",
        "Read the isolated Environment services": "Read the isolated Environment services",
        "Start the retained drill services": "Start the retained drill services",
        "Start this drill service": "Start this drill service",
        "Verify the exact source snapshot": "Verify the exact source snapshot",
        "Prepare restore into the isolated Environment": "Prepare restore into the isolated Environment",
        "Restore this recovery point": "Restore this recovery point",
        "Read current health and backup facts": "Read current health and backup facts",
        "Read Project readiness": "Read Project readiness",
        "Read each selected backup Automation": "Read each selected backup Automation",
        "Read the saved schedule and its next due time": "Read the saved schedule and its next due time",
        "Read actual backup run summaries": "Read actual backup run summaries",
        "Check whether updates require a restart": "Check whether updates require a restart",
        "Restart when needed": "Restart when needed",
        "Investigate the failed checks": "Investigate the failed checks",
        "Review an active pull request": "Review an active pull request",
        "Choose the review composition": "Choose the review composition",
        "Standard review": "Standard review",
        "Check dependencies": "Check dependencies",
        "Investigate the issue": "Investigate the issue",
        "File follow-up tasks": "File follow-up tasks",
        "Review with the selected steps": "Review with the selected steps",
        "Review the repository": "Review the repository",
        "Read the Task": "Read the Task",
        "Start a work Session": "Start a work Session",
        "Claim the Task": "Claim the Task",
        "Work the claimed Task": "Work the claimed Task",
        "Fix the issue": "Fix the issue",
        "Get an independent review": "Get an independent review",
        "Push the feature branch": "Push the feature branch",
        "Open a pull request": "Open a pull request",
        "Investigate": "Investigate",
        "Watch CI": "Watch CI",
        "Check the incident pull request": "Check the incident pull request",
        "Check CI status": "Check CI status",
        "If nothing needs attention": "If nothing needs attention",
        "Nothing to do": "Nothing to do",
        "Investigate failing CI checks": "Investigate failing CI checks",
        "Check Sentry regressions": "Check Sentry regressions",
        "Triage Sentry regression": "Triage Sentry regression",
        "Check deployment health": "Check deployment health",
        "Diagnose deployment health issue": "Diagnose deployment health issue",
        "Check dependency advisories": "Check dependency advisories",
        "Assess dependency advisories": "Assess dependency advisories",
        "Check flaky test runs": "Check flaky test runs",
        "Collect flaky-test evidence": "Collect flaky-test evidence",
        "Tell me the session is blocked": "Tell me the session is blocked",
        "Read pending session requests": "Read pending session requests",
        "If there is no triggering question": "If there is no triggering question",
        "Nothing to triage": "Nothing to triage",
        "Triage the pending question": "Triage the pending question",
        "If the classifier abstains": "If the classifier abstains",
        "Record the classifier’s decision": "Record the classifier’s decision",
        "Leave decision for the person": "Leave decision for the person",
        "Abstained for human decision": "Abstained for human decision",
        "Answer within approval profile bounds": "Answer within approval profile bounds",
        "Classify arrived file urgency": "Classify arrived file urgency",
        "If the file should be ignored": "If the file should be ignored",
        "Ignore arrived file": "Ignore arrived file",
        "Summarize the arrived file": "Summarize the arrived file",
        "Send arrived-file summary": "Send arrived-file summary",
        "Project readiness": "Project readiness",
        "Last started backup runs": "Last started backup runs",
        "Enabled schedules and next due": "Enabled schedules and next due",
        "Leave the Task for review": "Leave the Task for review",
        "Release the Task claim": "Release the Task claim",
        "Check whether the Run opened a pull request": "Check whether the Run opened a pull request",
        "Settle the Task claim": "Settle the Task claim",
        "Read the retained drill services after the check": "Read the retained drill services after the check",
        "Stop this drill service": "Stop this drill service",
        "Stop the isolated Environment and retain its data": "Stop the isolated Environment and retain its data",
        "Check this recovery point": "Check this recovery point",
        "Check the result: {step}": "Check the result: {step}",
    },
};

type Texts<T> = { readonly [K in keyof T]: T[K] extends string ? string : Texts<T[K]> };
export type BundledContentTexts = Texts<typeof bundledContentEn>;
