import type { BundledContentTexts } from './en';

export const bundledContentZhHans = {
    bundledPlugins: {
        backupDestinations: {
            name: "备份目标",
        },
        botTemplates: {
            name: "机器人模板",
            description: "Happier 提供的现成机器人。",
        },
        cloudflareAiGateway: {
            description: "使用账户网关令牌连接 Cloudflare AI Gateway；使用 Claude 时还会用到你自己的 Anthropic API 密钥。",
        },
        customAcp: {
            name: "自定义 ACP 智能体",
        },
        deepseek: {
            description: "通过兼容 Anthropic 或 OpenAI 的智能体使用 DeepSeek 模型。",
        },
        deployCloudflare: {
            name: "Cloudflare 部署",
        },
        deploymentNeon: {
            name: "Neon 部署",
        },
        deploymentRailway: {
            name: "Railway 数据库",
        },
        deploymentSupabase: {
            name: "Supabase 部署",
        },
        deploymentTemplates: {
            name: "部署模板",
        },
        kiro: {
            description: "Kiro 编程智能体。",
        },
        klipy: {
            description: "查找 KLIPY 的 GIF 并以链接分享。",
        },
        langMarkdown: {
            description: "在工作区所在机器上提供 Markdown 链接、标题、引用和诊断。",
        },
        langTypescript: {
            description: "在工作区所在机器上提供 TypeScript 和 JavaScript 语言支持。",
        },
        langWeb: {
            name: "Web 语言",
            description: "在工作区所在机器上提供 JSON、CSS、SCSS、Less 和 HTML 语言支持。",
        },
        lmstudio: {
            description: "使用 LM Studio 0.4.1 或更新版本在本地提供的模型。",
        },
        machineRecipes: {
            name: "机器配方",
            description: "设置机器时可选的软件。",
            recipes: {
                automaticSecurityUpdates: {
                    title: "自动安全更新",
                    description: "按发行版的计划安装系统安全更新，不会自动重启。",
                },
                sshHardening: {
                    title: "SSH 加固",
                    description: "管理员只能用密钥登录，禁止 root 登录和转发。SSH 端口和系统 PAM 策略保持不变。",
                },
                sshFail2ban: {
                    title: "SSH 封禁",
                    description: "在 SSH 公开期间监控失败登录和重复封禁。请检查每个重试次数和时间窗口。",
                },
                auditLogging: {
                    title: "审计日志",
                    description: "记录主机账户、SSH 和 sudo 规则的更改。现有审计规则保持不变。",
                },
                boundedJournal: {
                    title: "限量日志",
                    description: "在你选择的容量内持久保存系统日志。",
                },
                tailscaleServer: {
                    title: "Tailscale 服务器",
                    description: "安装供应商签名的软件包，断开当前配置，并用所选的已保存密钥登录。不设出口节点，也不通告路由。",
                },
                dockerEngine: {
                    description: "沙盒推荐使用无 root 的 Docker。通过 Docker 组访问也可以，但权限接近管理员。",
                },
                railpack: {
                    description: "在装有 Docker 的 Linux 机器上从仓库准备构建。",
                },
                cloudflared: {
                    description: "为这台机器上的服务创建临时公开测试网址。",
                },
                coolify: {
                    description: "从你自己的服务器部署和管理应用。",
                },
                dokploy: {
                    description: "从你自己的服务器部署和管理应用。",
                },
                caddy: {
                    description: "通过 HTTPS 提供你的应用。",
                },
                coder: {
                    description: "为你的开发工作区运行 Coder 服务器。",
                },
                firewall: {
                    title: "防火墙",
                    description: "阻止连接到你保持关闭的端口。",
                },
                binfmtQemu: {
                    title: "构建模拟",
                    description: "在这台机器上为其他 Linux 架构构建。模拟构建速度较慢。",
                },
                backupReceiver: {
                    title: "备份接收端",
                    description: "供另一台机器发送备份的私有登录。移除后所有备份仍会保留。",
                },
                journalReader: {
                    title: "读取系统日志",
                    description: "允许 Happier 读取这台机器的系统日志。智能体无法直接访问。重启 Happier 后生效。",
                },
                installPackage: {
                    title: "按名称安装软件包",
                    description: "其他任何软件，使用它在 apt、dnf、Homebrew 或 WinGet 中的准确名称。",
                },
                googleChrome: {
                    description: "供智能体测试网站和截图的浏览器。",
                },
                fonts: {
                    title: "字体",
                    description: "让截图和渲染页面清晰易读的字体。",
                },
                ffmpeg: {
                    description: "录制、转换和剪辑音视频。",
                },
                virtualDisplay: {
                    title: "虚拟显示器",
                    description: "供需要屏幕的机器人使用的桌面。仅在机器人请求时启动。",
                },
                browserBotV1: {
                    title: "浏览器机器人",
                    description: "Chrome 和字体，让机器人可以浏览和截图。如果需要桌面，请添加“虚拟显示器”。",
                },
                secureWebHostV1: {
                    title: "安全的 Web 主机",
                    description: "安全更新、仅密钥 SSH 与封禁、审计和限量日志、Docker、Caddy，以及只对 SSH 和 Web 开放的防火墙。",
                },
                privateBoxV1: {
                    title: "私有机器",
                    description: "安全更新、仅密钥 SSH、限量日志、使用你所选已保存密钥的 Tailscale，以及只对 SSH 开放的防火墙。",
                },
                productionWebServerV1: {
                    title: "生产 Web 服务器",
                    description: "在安全的 Web 主机上设置 Docker 和 Caddy。如果想自行监控，请从应用目录添加 Uptime Kuma。",
                },
            },
        },
        minimax: {
            description: "通过兼容的智能体在全球或中国端点使用 MiniMax 模型。",
        },
        ollama: {
            description: "连接本地 Ollama 和 Ollama Cloud 模型。",
        },
        onepassword: {
            description: "通过这台机器上的 1Password CLI 关联并使用已保存密钥的字段，并测试保险库连接。",
        },
        openaiModels: {
            description: "使用已保存的密钥连接并使用 OpenAI API 模型。",
        },
        openrouter: {
            description: "通过提供者连接或受管理的网关使用 OpenRouter 模型。",
        },
        outboundNotify: {
            name: "外发通知",
            description: "向 ntfy、Teams Workflows、Mattermost、Gotify 和 Pushover 发送通知。",
        },
        reviewCoderabbit: {
            name: "CodeRabbit 审查引擎",
            description: "仅将 CodeRabbit 用于代码审查。",
        },
        reviewDeepsec: {
            name: "DeepSec 审查引擎",
            description: "使用 DeepSec 进行代码审查和安全审查。",
        },
        reviewPanels: {
            description: "在所选机器上由一个或多个审查者进行代码审查。",
        },
        reviewSlices: {
            description: "审查仓库的各个部分并提供证据，可以继续中断的审查。",
        },
        scmGit: {
            name: "Git 版本控制",
            description: "Happier 的本地 Git 支持。",
            backend: "本地 Git 仓库。",
        },
        scmSapling: {
            name: "Sapling 版本控制",
            description: "Happier 的本地 Sapling 支持，功能有限但经过核查。",
            backend: "本地 Sapling 版本控制。",
        },
        seoDataforseo: {
            description: "使用你的 DataForSEO 凭据读取关键词指标、搜索结果和反向链接。",
            skills: {
                keywordResearch: "使用 Search Console 和 DataForSEO 为产品的搜索机会排定优先级。",
            },
        },
        seo: {
            name: "SEO 与增长",
            description: "抓取网站，检查技术 SEO，并衡量 Search Console 表现。",
            workflows: {
                crawlAfterDeploy: {
                    title: "部署后抓取网站",
                    description: "将网站与上次成功的抓取进行比较，并通知严重退化。",
                },
                seoDeployImpactLearning: {
                    title: "从最近的 SEO 部署中学习",
                    description: "在部署后 14 至 28 天检查更改过的页面，并保存可编辑的心得。",
                },
            },
            skills: {
                seoGrowth: "根据 Happier 中的抓取结果和 Search Console 数据检查网站，并为 SEO 改进排定优先级。",
                seoRegressions: "追查部署后的搜索退化，并准备经过验证的修复草稿。",
                productMarketing: "创建并维护仓库共享的产品营销背景。",
            },
        },
        vercelAiGateway: {
            description: "通过一个提供者连接使用 Vercel AI Gateway 模型。",
        },
        zai: {
            description: "通过兼容的智能体使用 Z.AI Coding Plan 模型。",
        },
    },
    builtInSkills: {
        happier: "在此会话中使用 Happier",
        deploy: "在 Happier 中准备和发布部署，核对结果与健康状况，或诊断失败的部署",
        workflows: "在 Happier 中创建或编辑工作流，一次性运行，配置触发器和运行位置，或诊断并修复失败的运行",
        hatchPet: "根据想法或参考图片创建、修复、验证并添加动画宠物",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "关注你的网站和服务是否可用。",
            },
            healthchecks: {
                description: "发现定时任务不再报到。",
            },
            ntfy: {
                description: "运行推送通知服务。",
            },
            chrome: {
                description: "用于测试网站和截图的浏览器。",
            },
            coolify: {
                description: "从你自己的服务器部署应用。",
            },
            dokploy: {
                description: "使用 Dokploy 从你自己的服务器部署应用。",
            },
            playwrightMcp: {
                description: "让智能体在真实浏览器中点击浏览你的网站。",
                reason: "智能体点击浏览你的网站时，你可以在浏览器预览中查看同一个开发服务器。",
            },
            webappTesting: {
                description: "教你的智能体测试本地 Web 应用。",
            },
            frontendDesign: {
                description: "设计和构建有特色的 Web 界面的指南。",
            },
            goose: {
                description: "试试另一个开源编程智能体。",
            },
            mistralVibe: {
                description: "试试 Mistral 的编程智能体。",
            },
            deepseekProvider: {
                description: "将 DeepSeek 模型连接到兼容的智能体。",
            },
            ollamaProvider: {
                description: "连接 Ollama 提供的模型。",
            },
            ollamaCloudProvider: {
                description: "使用 Ollama API 密钥连接由 Ollama 托管的模型。",
            },
            supabaseMcp: {
                description: "为智能体提供用于已连接 Supabase 项目的工具。",
            },
            postgresBestPractices: {
                description: "由 Supabase 维护的 Postgres 架构、安全和查询指南。",
            },
            sentryPlugin: {
                description: "将 Sentry 错误带入 Happier 的“PR 和议题”。",
            },
            sentryMcp: {
                description: "让智能体查询错误和议题。",
            },
            glitchtip: {
                description: "在你的服务器上运行错误跟踪应用。",
            },
            ffmpeg: {
                description: "录制、转换和剪辑音视频。",
            },
            notoSans: {
                description: "用于字幕和截图的字体。",
            },
            python: {
                description: "供媒体处理脚本使用的 Python 环境。",
            },
            context7Plugin: {
                description: "为你的智能体提供最新的库文档，来自 Upstash。",
                reason: "插件导入会把这个 Claude Code 插件（包括 MCP 服务器）带给你运行的每个智能体。",
            },
            codeReviewSkill: {
                description: "Matt Pocock 的代码审查技能，供你的智能体使用。",
                reason: "将它添加到在“审查”中检查拉取请求的会话。",
            },
            n8n: {
                description: "在你自己的服务器上自动化工作流程。",
                reason: "“部署”会把它放到你选择的机器上，并在启动前显示每个服务。",
            },
            cline: {
                description: "在你的机器上运行 Cline 编程智能体。",
                reason: "任何 ACP 智能体都能在你自己的机器上与 Claude Code 和 Codex 一起在 Happier 中运行。",
            },
        },
        categories: {
            monitoring: {
                title: "监控",
                description: "当网站或定时任务需要你时及时知道。",
            },
            browserTesting: {
                title: "浏览器测试",
                description: "让智能体打开、测试并截取你的网站。",
            },
            codingAgentsModels: {
                title: "编程智能体和模型",
                description: "更多智能体，以及更多可用模型。",
            },
            databases: {
                title: "数据库",
                description: "处理你的数据，并从智能体获得更好的架构和查询。",
            },
            errorTracking: {
                title: "错误跟踪",
                description: "看看哪里出了问题，并让智能体查明。",
            },
            videoTools: {
                title: "视频工具",
                description: "机器录制视频、添加字幕和剪辑所需的一切。",
            },
        },
        jobs: {
            down: {
                title: "网站宕机时通知我",
                description: "当某项服务停止响应时收到通知，并让智能体查明原因。",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "关注网站和定时报到",
                    },
                    runANotificationService: {
                        title: "运行通知服务",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "调查时查看错误",
                    },
                },
            },
            browser: {
                title: "给智能体一个真实浏览器",
                description: "用于 Web 工作的浏览器、MCP 工具和测试技能。",
                groups: {
                    browserSoftware: {
                        title: "浏览器软件",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "让智能体操控浏览器",
                    },
                    testALocalWebApp: {
                        title: "测试本地 Web 应用",
                    },
                },
            },
            agent: {
                title: "试试另一个编程智能体",
                description: "添加另一个智能体，或为你使用的智能体连接更多模型。",
                groups: {
                    codingAgents: {
                        title: "编程智能体",
                    },
                    optionalModelConnections: {
                        title: "可选的模型连接",
                        description: "只选择所选智能体支持的提供者。",
                    },
                },
            },
            db: {
                title: "运行并备份数据库",
                description: "运行 Postgres，连接 Supabase 项目，并让智能体协助处理架构和查询。",
                groups: {
                    runAndBackUpPostgres: {
                        title: "运行并备份 Postgres",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "查看已连接的 Supabase 项目",
                    },
                    designAndTunePostgres: {
                        title: "设计和优化 Postgres",
                    },
                },
            },
            errors: {
                title: "跟踪我的应用中的错误",
                description: "将错误带入 Happier，让智能体检查，或运行错误跟踪应用。",
                groups: {
                    errorsInHappier: {
                        title: "Happier 中的错误",
                    },
                    errorsAnAgentCanInspect: {
                        title: "智能体可以检查的错误",
                    },
                    runAnErrortrackingApp: {
                        title: "运行错误跟踪应用",
                    },
                },
            },
            media: {
                title: "录制和编辑视频",
                description: "机器录制视频、添加字幕和剪辑所需的一切。",
                groups: {
                    recordAndEditMedia: {
                        title: "录制和编辑媒体",
                    },
                    renderCaptions: {
                        title: "生成字幕",
                    },
                    runMediaprocessingScripts: {
                        title: "运行媒体处理脚本",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "回答请求",
        "Find the pull request in PRs & Issues": "在“PR 和议题”中查找拉取请求",
        "Read the connected source": "读取已连接的来源",
        "Read the pull request head": "读取拉取请求的最新提交",
        "Prepare the selected pull request": "准备所选的拉取请求",
        "Quick review": "快速审查",
        "For each file": "对每个文件",
        "Analyze the file": "分析文件",
        "Review the analysis": "审查分析",
        "Repeat until it passes": "重复直到通过",
        "Repair the task": "修复任务",
        "Check the fix": "检查修复",
        "Review the last fix": "查看上次修复",
        "Classify the issue": "给 Issue 分类",
        "If this is a bug": "如果这是缺陷",
        "Fix the bug": "修复缺陷",
        "Draft a reply": "起草回复",
        "Prepare the morning digest": "准备晨间摘要",
        "Tell me about it": "告诉我",
        "Deploy the exact commit": "部署该提交",
        "Tell me the agent needs input": "告诉我智能体需要输入",
        "Summarize this session": "总结此会话",
        "Memory upkeep": "记忆维护",
        "Install dependencies in a new worktree": "在新 worktree 中安装依赖",
        "Run the tests": "运行测试",
        "Read the deployed service drift": "读取已部署服务的偏差",
        "Run the service job": "运行服务任务",
        "Verify the exact backup snapshot": "验证该备份快照",
        "Read the current backup target": "读取当前备份目标",
        "Back up the configured data": "备份已配置的数据",
        "Verify every returned snapshot": "验证返回的每个快照",
        "Verify this backup snapshot": "验证此备份快照",
        "Apply the chosen retention policy": "应用所选保留策略",
        "Read the Environment Domains": "读取环境的域名",
        "Move this stateless app without Domains": "迁移此无状态、无域名的应用",
        "Select the destination and retain the source": "选择目标并保留来源",
        "Prepare destination reference grants": "准备目标的引用授权",
        "Deploy the exact source receipt revision": "部署来源的同一版本",
        "Verify the settled destination": "验证已稳定的目标",
        "Read the destination primary service": "读取目标的主服务",
        "Verify the observed destination service": "验证观察到的目标服务",
        "Check the destination health once": "检查一次目标健康状况",
        "Retire the source only after current healthy evidence": "确认健康后再停用来源",
        "Retire only the replaced Machine and retain its data": "仅停用被替换的机器并保留数据",
        "Detach the source after teardown proof": "确认拆除后分离来源",
        "Read the source link after teardown": "拆除后读取来源链接",
        "Find the exact retained source link": "查找保留的来源链接",
        "Detach the reviewed source link": "分离已审查的来源链接",
        "Complete Move with source teardown proof": "确认拆除后完成迁移",
        "Source retained": "已保留来源",
        "Use every reviewed writer slot": "使用每个已审查的写入位",
        "Seal the source backup credential for the destination Machine": "为目标机器封装备份凭据",
        "Quiesce this source writer": "暂停此来源的写入",
        "Observe this source writer stopped": "确认此来源已停止写入",
        "Capture the final backup with source writes quiesced": "暂停写入后创建最终备份",
        "Restore only the reviewed final data source": "仅恢复已审查的最终数据",
        "Select the reviewed backup source": "选择已审查的备份来源",
        "Verify the exact final snapshot": "验证最终快照",
        "Resume source": "恢复来源运行",
        "Resume this source writer": "恢复此来源的写入",
        "Observe source writer running": "确认来源重新写入",
        "Check source recovery": "检查来源恢复情况",
        "Needs decision": "需要决定",
        "Prepare the destination restore": "准备在目标上恢复",
        "Restore the verified final snapshot": "恢复已验证的最终快照",
        "Read the exact destination service": "读取该目标服务",
        "Verify current serving health": "验证当前运行状况",
        "Accept the restore without its integrity check": "接受未经完整性检查的恢复",
        "Apply the reviewed Connect and definition change": "应用已审查的 Connect 与定义更改",
        "Deploy the app against the restored data": "用恢复的数据部署应用",
        "Retire only explicitly reviewed source resources": "仅停用已审查的来源资源",
        "Check whether the Action returned a result": "检查 Action 是否返回结果",
        "Ignore another backup source": "忽略其他备份来源",
        "Recover a missing final source snapshot": "找回缺失的最终快照",
        "Review source writers": "审查来源的写入",
        "Restore and check the retained drill Environment": "恢复并检查保留的演练环境",
        "Read the isolated Environment services": "读取隔离环境的服务",
        "Start the retained drill services": "启动保留的演练服务",
        "Start this drill service": "启动此演练服务",
        "Verify the exact source snapshot": "验证来源快照",
        "Prepare restore into the isolated Environment": "准备恢复到隔离环境",
        "Restore this recovery point": "恢复此恢复点",
        "Read current health and backup facts": "读取当前健康与备份信息",
        "Read Project readiness": "读取项目就绪情况",
        "Read each selected backup Automation": "读取每个所选的备份自动化",
        "Read the saved schedule and its next due time": "读取计划及下次时间",
        "Read actual backup run summaries": "读取备份运行摘要",
        "Check whether updates require a restart": "检查更新是否需要重启",
        "Restart when needed": "需要时重启",
        "Investigate the failed checks": "调查失败的检查",
        "Review an active pull request": "审查活跃的拉取请求",
        "Choose the review composition": "选择审查组合",
        "Standard review": "标准审查",
        "Check dependencies": "检查依赖",
        "Investigate the issue": "调查 Issue",
        "File follow-up tasks": "创建后续任务",
        "Review with the selected steps": "用所选步骤审查",
        "Review the repository": "审查仓库",
        "Read the Task": "读取任务",
        "Start a work Session": "启动工作会话",
        "Claim the Task": "认领任务",
        "Work the claimed Task": "处理已认领的任务",
        "Fix the issue": "解决问题",
        "Get an independent review": "获取独立审查",
        "Push the feature branch": "推送功能分支",
        "Open a pull request": "打开拉取请求",
        "Investigate": "调查",
        "Watch CI": "关注 CI",
        "Check the incident pull request": "检查事件的拉取请求",
        "Check CI status": "检查 CI 状态",
        "If nothing needs attention": "如果无需处理",
        "Nothing to do": "无事可做",
        "Investigate failing CI checks": "调查失败的 CI 检查",
        "Check Sentry regressions": "检查 Sentry 回归",
        "Triage Sentry regression": "分诊 Sentry 回归",
        "Check deployment health": "检查部署健康状况",
        "Diagnose deployment health issue": "诊断部署健康问题",
        "Check dependency advisories": "检查依赖公告",
        "Assess dependency advisories": "评估依赖公告",
        "Check flaky test runs": "检查不稳定的测试",
        "Collect flaky-test evidence": "收集不稳定测试的证据",
        "Tell me the session is blocked": "告诉我会话被阻塞",
        "Read pending session requests": "读取待处理的会话请求",
        "If there is no triggering question": "如果没有触发问题",
        "Nothing to triage": "没有需要分诊的内容",
        "Triage the pending question": "分诊待处理的问题",
        "If the classifier abstains": "如果分类器弃权",
        "Record the classifier’s decision": "记录分类器的决定",
        "Leave decision for the person": "把决定留给人",
        "Abstained for human decision": "已弃权，由人决定",
        "Answer within approval profile bounds": "在审批配置范围内回答",
        "Classify arrived file urgency": "判断新文件的紧急程度",
        "If the file should be ignored": "如果应忽略该文件",
        "Ignore arrived file": "忽略新文件",
        "Summarize the arrived file": "总结新文件",
        "Send arrived-file summary": "发送新文件摘要",
        "Project readiness": "项目就绪情况",
        "Last started backup runs": "最近启动的备份",
        "Enabled schedules and next due": "已启用的计划与下次时间",
        "Leave the Task for review": "留下任务待审查",
        "Release the Task claim": "释放任务认领",
        "Check whether the Run opened a pull request": "检查运行是否打开了拉取请求",
        "Settle the Task claim": "结清任务认领",
        "Read the retained drill services after the check": "检查后读取保留的演练服务",
        "Stop this drill service": "停止此演练服务",
        "Stop the isolated Environment and retain its data": "停止隔离环境并保留数据",
        "Check this recovery point": "检查此恢复点",
        "Check the result: {step}": "检查结果：{step}",
    },
} satisfies BundledContentTexts;
