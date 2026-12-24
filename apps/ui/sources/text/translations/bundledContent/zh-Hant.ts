import type { BundledContentTexts } from './en';

export const bundledContentZhHant = {
    bundledPlugins: {
        backupDestinations: {
            name: "備份目的地",
        },
        botTemplates: {
            name: "機器人範本",
            description: "Happier 提供的現成機器人。",
        },
        cloudflareAiGateway: {
            description: "使用帳號閘道權杖連接 Cloudflare AI Gateway；使用 Claude 時也會用到你自己的 Anthropic API 金鑰。",
        },
        customAcp: {
            name: "自訂 ACP 代理",
        },
        deepseek: {
            description: "透過相容 Anthropic 或 OpenAI 的代理使用 DeepSeek 模型。",
        },
        deployCloudflare: {
            name: "Cloudflare 部署",
        },
        deploymentNeon: {
            name: "Neon 部署",
        },
        deploymentRailway: {
            name: "Railway 資料庫",
        },
        deploymentSupabase: {
            name: "Supabase 部署",
        },
        deploymentTemplates: {
            name: "部署範本",
        },
        kiro: {
            description: "Kiro 程式設計代理。",
        },
        klipy: {
            description: "尋找 KLIPY 的 GIF 並以連結分享。",
        },
        langMarkdown: {
            description: "在工作區所在機器上提供 Markdown 連結、標題、參照和診斷。",
        },
        langTypescript: {
            description: "在工作區所在機器上提供 TypeScript 和 JavaScript 語言支援。",
        },
        langWeb: {
            name: "Web 語言",
            description: "在工作區所在機器上提供 JSON、CSS、SCSS、Less 和 HTML 語言支援。",
        },
        lmstudio: {
            description: "使用 LM Studio 0.4.1 或更新版本在本機提供的模型。",
        },
        machineRecipes: {
            name: "機器配方",
            description: "設定機器時可選的軟體。",
            recipes: {
                automaticSecurityUpdates: {
                    title: "自動安全性更新",
                    description: "依發行版的排程安裝系統安全性更新，不會自動重新啟動。",
                },
                sshHardening: {
                    title: "SSH 強化",
                    description: "管理員只能用金鑰登入，禁止 root 登入和轉送。SSH 連接埠和系統 PAM 原則維持不變。",
                },
                sshFail2ban: {
                    title: "SSH 封鎖",
                    description: "在 SSH 公開期間監看失敗登入和重複封鎖。請檢查每個重試次數和時間範圍。",
                },
                auditLogging: {
                    title: "稽核記錄",
                    description: "記錄主機帳號、SSH 和 sudo 規則的變更。現有稽核規則維持不變。",
                },
                boundedJournal: {
                    title: "限量記錄",
                    description: "在你選擇的容量內持續保存系統記錄。",
                },
                tailscaleServer: {
                    title: "Tailscale 伺服器",
                    description: "安裝供應商簽署的套件，中斷目前的設定檔，並用所選的已儲存金鑰登入。不設出口節點，也不通告路由。",
                },
                dockerEngine: {
                    description: "沙盒建議使用無 root 的 Docker。透過 Docker 群組存取也可以，但權限接近管理員。",
                },
                railpack: {
                    description: "在裝有 Docker 的 Linux 機器上從儲存庫準備建置。",
                },
                cloudflared: {
                    description: "為這台機器上的服務建立臨時公開測試網址。",
                },
                coolify: {
                    description: "從你自己的伺服器部署和管理應用程式。",
                },
                dokploy: {
                    description: "從你自己的伺服器部署和管理應用程式。",
                },
                caddy: {
                    description: "透過 HTTPS 提供你的應用程式。",
                },
                coder: {
                    description: "為你的開發工作區執行 Coder 伺服器。",
                },
                firewall: {
                    title: "防火牆",
                    description: "封鎖連到你保持關閉之連接埠的連線。",
                },
                binfmtQemu: {
                    title: "建置模擬",
                    description: "在這台機器上為其他 Linux 架構建置。模擬建置速度較慢。",
                },
                backupReceiver: {
                    title: "備份接收端",
                    description: "供另一台機器傳送備份的私人登入。移除後所有備份仍會保留。",
                },
                journalReader: {
                    title: "讀取系統記錄",
                    description: "允許 Happier 讀取這台機器的系統記錄。代理無法直接存取。重新啟動 Happier 後生效。",
                },
                installPackage: {
                    title: "依名稱安裝套件",
                    description: "其他任何軟體，使用它在 apt、dnf、Homebrew 或 WinGet 中的準確名稱。",
                },
                googleChrome: {
                    description: "供代理測試網站和擷取畫面的瀏覽器。",
                },
                fonts: {
                    title: "字型",
                    description: "讓螢幕截圖和頁面清楚易讀的字型。",
                },
                ffmpeg: {
                    description: "錄製、轉換和剪輯音訊與影片。",
                },
                virtualDisplay: {
                    title: "虛擬顯示器",
                    description: "供需要螢幕的機器人使用的桌面。只在機器人要求時啟動。",
                },
                browserBotV1: {
                    title: "瀏覽器機器人",
                    description: "Chrome 和字型，讓機器人可以瀏覽和擷取畫面。如果需要桌面，請新增「虛擬顯示器」。",
                },
                secureWebHostV1: {
                    title: "安全的 Web 主機",
                    description: "安全性更新、僅限金鑰的 SSH 與封鎖、稽核和限量記錄、Docker、Caddy，以及只對 SSH 和 Web 開放的防火牆。",
                },
                privateBoxV1: {
                    title: "私人機器",
                    description: "安全性更新、僅限金鑰的 SSH、限量記錄、使用你所選已儲存金鑰的 Tailscale，以及只對 SSH 開放的防火牆。",
                },
                productionWebServerV1: {
                    title: "正式環境 Web 伺服器",
                    description: "在安全的 Web 主機上設定 Docker 和 Caddy。如果想自行監控，請從應用程式目錄新增 Uptime Kuma。",
                },
            },
        },
        minimax: {
            description: "透過相容的代理在全球或中國端點使用 MiniMax 模型。",
        },
        ollama: {
            description: "連接本機 Ollama 和 Ollama Cloud 模型。",
        },
        onepassword: {
            description: "透過這台機器上的 1Password CLI 連結並使用已儲存祕密的欄位，並測試保險庫連線。",
        },
        openaiModels: {
            description: "使用已儲存的金鑰連接並使用 OpenAI API 模型。",
        },
        openrouter: {
            description: "透過提供者連線或受管理的閘道使用 OpenRouter 模型。",
        },
        outboundNotify: {
            name: "對外通知",
            description: "向 ntfy、Teams Workflows、Mattermost、Gotify 和 Pushover 傳送通知。",
        },
        reviewCoderabbit: {
            name: "CodeRabbit 審查引擎",
            description: "僅將 CodeRabbit 用於程式碼審查。",
        },
        reviewDeepsec: {
            name: "DeepSec 審查引擎",
            description: "使用 DeepSec 進行程式碼審查和安全性審查。",
        },
        reviewPanels: {
            description: "在所選機器上由一位或多位審查者進行程式碼審查。",
        },
        reviewSlices: {
            description: "審查儲存庫的各個部分並提供證據，可以繼續中斷的審查。",
        },
        scmGit: {
            name: "Git 版本控制",
            description: "Happier 的本機 Git 支援。",
            backend: "本機 Git 儲存庫。",
        },
        scmSapling: {
            name: "Sapling 版本控制",
            description: "Happier 的本機 Sapling 支援，功能有限但經過查核。",
            backend: "本機 Sapling 版本控制。",
        },
        seoDataforseo: {
            description: "使用你的 DataForSEO 憑證讀取關鍵字指標、搜尋結果和反向連結。",
            skills: {
                keywordResearch: "使用 Search Console 和 DataForSEO 為產品的搜尋機會排定優先順序。",
            },
        },
        seo: {
            name: "SEO 與成長",
            description: "檢索網站，檢查技術 SEO，並衡量 Search Console 成效。",
            workflows: {
                crawlAfterDeploy: {
                    title: "部署後檢索網站",
                    description: "將網站與上次成功的檢索進行比較，並通知嚴重退化。",
                },
                seoDeployImpactLearning: {
                    title: "從最近的 SEO 部署中學習",
                    description: "在部署後 14 至 28 天檢查變更過的頁面，並儲存可編輯的心得。",
                },
            },
            skills: {
                seoGrowth: "根據 Happier 中的檢索結果和 Search Console 資料檢查網站，並為 SEO 改進排定優先順序。",
                seoRegressions: "追查部署後的搜尋退化，並準備經過驗證的修正草稿。",
                productMarketing: "建立並維護儲存庫共用的產品行銷背景。",
            },
        },
        vercelAiGateway: {
            description: "透過一個提供者連線使用 Vercel AI Gateway 模型。",
        },
        zai: {
            description: "透過相容的代理使用 Z.AI Coding Plan 模型。",
        },
    },
    builtInSkills: {
        happier: "在此會話中使用 Happier",
        deploy: "在 Happier 中準備和發布部署，核對結果與健康狀況，或診斷失敗的部署",
        workflows: "在 Happier 中建立或編輯工作流程，單次執行，設定觸發條件和執行位置，或診斷並修復失敗的執行",
        hatchPet: "根據想法或參考圖片建立、修復、驗證並新增動畫寵物",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "留意你的網站和服務是否可用。",
            },
            healthchecks: {
                description: "發現排程工作不再回報。",
            },
            ntfy: {
                description: "執行推播通知服務。",
            },
            chrome: {
                description: "用於測試網站和擷取畫面的瀏覽器。",
            },
            coolify: {
                description: "從你自己的伺服器部署應用程式。",
            },
            dokploy: {
                description: "使用 Dokploy 從你自己的伺服器部署應用程式。",
            },
            playwrightMcp: {
                description: "讓代理在真實瀏覽器中點擊瀏覽你的網站。",
                reason: "代理點擊瀏覽你的網站時，你可以在瀏覽器預覽中查看同一個開發伺服器。",
            },
            webappTesting: {
                description: "教你的代理測試本機 Web 應用程式。",
            },
            frontendDesign: {
                description: "設計和打造有特色的 Web 介面的指南。",
            },
            goose: {
                description: "試試另一個開放原始碼的程式設計代理。",
            },
            mistralVibe: {
                description: "試試 Mistral 的程式設計代理。",
            },
            deepseekProvider: {
                description: "將 DeepSeek 模型連接到相容的代理。",
            },
            ollamaProvider: {
                description: "連接 Ollama 提供的模型。",
            },
            ollamaCloudProvider: {
                description: "使用 Ollama API 金鑰連接由 Ollama 託管的模型。",
            },
            supabaseMcp: {
                description: "為代理提供用於已連接 Supabase 專案的工具。",
            },
            postgresBestPractices: {
                description: "由 Supabase 維護的 Postgres 結構描述、安全性和查詢指南。",
            },
            sentryPlugin: {
                description: "將 Sentry 錯誤帶入 Happier 的「PR 和議題」。",
            },
            sentryMcp: {
                description: "讓代理查詢錯誤和議題。",
            },
            glitchtip: {
                description: "在你的伺服器上執行錯誤追蹤應用程式。",
            },
            ffmpeg: {
                description: "錄製、轉換和剪輯音訊與影片。",
            },
            notoSans: {
                description: "用於字幕和螢幕截圖的字型。",
            },
            python: {
                description: "供媒體處理指令碼使用的 Python 環境。",
            },
            context7Plugin: {
                description: "為你的代理提供最新的函式庫文件，來自 Upstash。",
                reason: "外掛匯入會把這個 Claude Code 外掛（包括 MCP 伺服器）帶給你執行的每個代理。",
            },
            codeReviewSkill: {
                description: "Matt Pocock 的程式碼審查技能，供你的代理使用。",
                reason: "將它新增到在「審查」中檢查拉取請求的會話。",
            },
            n8n: {
                description: "在你自己的伺服器上自動化工作流程。",
                reason: "「部署」會把它放到你選擇的機器上，並在啟動前顯示每個服務。",
            },
            cline: {
                description: "在你的機器上執行 Cline 程式設計代理。",
                reason: "任何 ACP 代理都能在你自己的機器上與 Claude Code 和 Codex 一起在 Happier 中執行。",
            },
        },
        categories: {
            monitoring: {
                title: "監控",
                description: "當網站或排程工作需要你時及時知道。",
            },
            browserTesting: {
                title: "瀏覽器測試",
                description: "讓代理開啟、測試並擷取你的網站。",
            },
            codingAgentsModels: {
                title: "程式設計代理和模型",
                description: "更多代理，以及更多可用模型。",
            },
            databases: {
                title: "資料庫",
                description: "處理你的資料，並從代理獲得更好的結構描述和查詢。",
            },
            errorTracking: {
                title: "錯誤追蹤",
                description: "看看哪裡出了問題，並讓代理查明。",
            },
            videoTools: {
                title: "影片工具",
                description: "機器錄製影片、加上字幕和剪輯所需的一切。",
            },
        },
        jobs: {
            down: {
                title: "網站中斷時通知我",
                description: "當某項服務停止回應時收到通知，並讓代理查明原因。",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "留意網站和排程回報",
                    },
                    runANotificationService: {
                        title: "執行通知服務",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "調查時查看錯誤",
                    },
                },
            },
            browser: {
                title: "給代理一個真實瀏覽器",
                description: "用於 Web 工作的瀏覽器、MCP 工具和測試技能。",
                groups: {
                    browserSoftware: {
                        title: "瀏覽器軟體",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "讓代理操控瀏覽器",
                    },
                    testALocalWebApp: {
                        title: "測試本機 Web 應用程式",
                    },
                },
            },
            agent: {
                title: "試試另一個程式設計代理",
                description: "新增另一個代理，或為你使用的代理連接更多模型。",
                groups: {
                    codingAgents: {
                        title: "程式設計代理",
                    },
                    optionalModelConnections: {
                        title: "可選的模型連線",
                        description: "只選擇所選代理支援的提供者。",
                    },
                },
            },
            db: {
                title: "執行並備份資料庫",
                description: "執行 Postgres，連接 Supabase 專案，並讓代理協助處理結構描述和查詢。",
                groups: {
                    runAndBackUpPostgres: {
                        title: "執行並備份 Postgres",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "查看已連接的 Supabase 專案",
                    },
                    designAndTunePostgres: {
                        title: "設計和調校 Postgres",
                    },
                },
            },
            errors: {
                title: "追蹤我的應用程式中的錯誤",
                description: "將錯誤帶入 Happier，讓代理檢查，或執行錯誤追蹤應用程式。",
                groups: {
                    errorsInHappier: {
                        title: "Happier 中的錯誤",
                    },
                    errorsAnAgentCanInspect: {
                        title: "代理可以檢查的錯誤",
                    },
                    runAnErrortrackingApp: {
                        title: "執行錯誤追蹤應用程式",
                    },
                },
            },
            media: {
                title: "錄製和編輯影片",
                description: "機器錄製影片、加上字幕和剪輯所需的一切。",
                groups: {
                    recordAndEditMedia: {
                        title: "錄製和編輯媒體",
                    },
                    renderCaptions: {
                        title: "產生字幕",
                    },
                    runMediaprocessingScripts: {
                        title: "執行媒體處理指令碼",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "回答請求",
        "Find the pull request in PRs & Issues": "在「PR 和議題」中尋找拉取請求",
        "Read the connected source": "讀取已連接的來源",
        "Read the pull request head": "讀取拉取請求的最新提交",
        "Prepare the selected pull request": "準備所選的拉取請求",
        "Quick review": "快速審查",
        "For each file": "對每個檔案",
        "Analyze the file": "分析檔案",
        "Review the analysis": "審查分析",
        "Repeat until it passes": "重複直到通過",
        "Repair the task": "修復任務",
        "Check the fix": "檢查修復",
        "Review the last fix": "檢視上次修復",
        "Classify the issue": "為 Issue 分類",
        "If this is a bug": "如果這是錯誤",
        "Fix the bug": "修正錯誤",
        "Draft a reply": "草擬回覆",
        "Prepare the morning digest": "準備晨間摘要",
        "Tell me about it": "告訴我",
        "Deploy the exact commit": "部署該提交",
        "Tell me the agent needs input": "告訴我代理需要輸入",
        "Summarize this session": "總結此工作階段",
        "Memory upkeep": "記憶維護",
        "Install dependencies in a new worktree": "在新 worktree 中安裝相依套件",
        "Run the tests": "執行測試",
        "Read the deployed service drift": "讀取已部署服務的偏差",
        "Run the service job": "執行服務工作",
        "Verify the exact backup snapshot": "驗證該備份快照",
        "Read the current backup target": "讀取目前的備份目標",
        "Back up the configured data": "備份已設定的資料",
        "Verify every returned snapshot": "驗證傳回的每個快照",
        "Verify this backup snapshot": "驗證此備份快照",
        "Apply the chosen retention policy": "套用所選保留政策",
        "Read the Environment Domains": "讀取環境的網域",
        "Move this stateless app without Domains": "遷移此無狀態、無網域的應用程式",
        "Select the destination and retain the source": "選擇目標並保留來源",
        "Prepare destination reference grants": "準備目標的參照授權",
        "Deploy the exact source receipt revision": "部署來源的同一版本",
        "Verify the settled destination": "驗證已穩定的目標",
        "Read the destination primary service": "讀取目標的主要服務",
        "Verify the observed destination service": "驗證觀察到的目標服務",
        "Check the destination health once": "檢查一次目標健康狀況",
        "Retire the source only after current healthy evidence": "確認健康後再停用來源",
        "Retire only the replaced Machine and retain its data": "僅停用被取代的機器並保留資料",
        "Detach the source after teardown proof": "確認拆除後分離來源",
        "Read the source link after teardown": "拆除後讀取來源連結",
        "Find the exact retained source link": "尋找保留的來源連結",
        "Detach the reviewed source link": "分離已審查的來源連結",
        "Complete Move with source teardown proof": "確認拆除後完成遷移",
        "Source retained": "已保留來源",
        "Use every reviewed writer slot": "使用每個已審查的寫入位",
        "Seal the source backup credential for the destination Machine": "為目標機器封裝備份憑證",
        "Quiesce this source writer": "暫停此來源的寫入",
        "Observe this source writer stopped": "確認此來源已停止寫入",
        "Capture the final backup with source writes quiesced": "暫停寫入後建立最終備份",
        "Restore only the reviewed final data source": "僅還原已審查的最終資料",
        "Select the reviewed backup source": "選擇已審查的備份來源",
        "Verify the exact final snapshot": "驗證最終快照",
        "Resume source": "恢復來源運作",
        "Resume this source writer": "恢復此來源的寫入",
        "Observe source writer running": "確認來源重新寫入",
        "Check source recovery": "檢查來源恢復情況",
        "Needs decision": "需要決定",
        "Prepare the destination restore": "準備在目標上還原",
        "Restore the verified final snapshot": "還原已驗證的最終快照",
        "Read the exact destination service": "讀取該目標服務",
        "Verify current serving health": "驗證目前運作狀況",
        "Accept the restore without its integrity check": "接受未經完整性檢查的還原",
        "Apply the reviewed Connect and definition change": "套用已審查的 Connect 與定義變更",
        "Deploy the app against the restored data": "用還原的資料部署應用程式",
        "Retire only explicitly reviewed source resources": "僅停用已審查的來源資源",
        "Check whether the Action returned a result": "檢查 Action 是否傳回結果",
        "Ignore another backup source": "忽略其他備份來源",
        "Recover a missing final source snapshot": "找回缺少的最終快照",
        "Review source writers": "審查來源的寫入",
        "Restore and check the retained drill Environment": "還原並檢查保留的演練環境",
        "Read the isolated Environment services": "讀取隔離環境的服務",
        "Start the retained drill services": "啟動保留的演練服務",
        "Start this drill service": "啟動此演練服務",
        "Verify the exact source snapshot": "驗證來源快照",
        "Prepare restore into the isolated Environment": "準備還原到隔離環境",
        "Restore this recovery point": "還原此還原點",
        "Read current health and backup facts": "讀取目前健康與備份資訊",
        "Read Project readiness": "讀取專案就緒情況",
        "Read each selected backup Automation": "讀取每個所選的備份自動化",
        "Read the saved schedule and its next due time": "讀取排程及下次時間",
        "Read actual backup run summaries": "讀取備份執行摘要",
        "Check whether updates require a restart": "檢查更新是否需要重新啟動",
        "Restart when needed": "需要時重新啟動",
        "Investigate the failed checks": "調查失敗的檢查",
        "Review an active pull request": "審查進行中的拉取請求",
        "Choose the review composition": "選擇審查組合",
        "Standard review": "標準審查",
        "Check dependencies": "檢查相依套件",
        "Investigate the issue": "調查 Issue",
        "File follow-up tasks": "建立後續任務",
        "Review with the selected steps": "用所選步驟審查",
        "Review the repository": "審查儲存庫",
        "Read the Task": "讀取任務",
        "Start a work Session": "開始工作階段",
        "Claim the Task": "認領任務",
        "Work the claimed Task": "處理已認領的任務",
        "Fix the issue": "解決問題",
        "Get an independent review": "取得獨立審查",
        "Push the feature branch": "推送功能分支",
        "Open a pull request": "開啟拉取請求",
        "Investigate": "調查",
        "Watch CI": "關注 CI",
        "Check the incident pull request": "檢查事件的拉取請求",
        "Check CI status": "檢查 CI 狀態",
        "If nothing needs attention": "如果不需處理",
        "Nothing to do": "沒有要做的事",
        "Investigate failing CI checks": "調查失敗的 CI 檢查",
        "Check Sentry regressions": "檢查 Sentry 迴歸",
        "Triage Sentry regression": "分類 Sentry 迴歸",
        "Check deployment health": "檢查部署健康狀況",
        "Diagnose deployment health issue": "診斷部署健康問題",
        "Check dependency advisories": "檢查相依套件公告",
        "Assess dependency advisories": "評估相依套件公告",
        "Check flaky test runs": "檢查不穩定的測試",
        "Collect flaky-test evidence": "收集不穩定測試的證據",
        "Tell me the session is blocked": "告訴我工作階段受阻",
        "Read pending session requests": "讀取待處理的工作階段請求",
        "If there is no triggering question": "如果沒有觸發的問題",
        "Nothing to triage": "沒有需要分類的內容",
        "Triage the pending question": "分類待處理的問題",
        "If the classifier abstains": "如果分類器棄權",
        "Record the classifier’s decision": "記錄分類器的決定",
        "Leave decision for the person": "把決定留給人",
        "Abstained for human decision": "已棄權，由人決定",
        "Answer within approval profile bounds": "在核准設定檔範圍內回答",
        "Classify arrived file urgency": "判斷新檔案的緊急程度",
        "If the file should be ignored": "如果應忽略該檔案",
        "Ignore arrived file": "忽略新檔案",
        "Summarize the arrived file": "總結新檔案",
        "Send arrived-file summary": "傳送新檔案摘要",
        "Project readiness": "專案就緒情況",
        "Last started backup runs": "最近啟動的備份",
        "Enabled schedules and next due": "已啟用的排程與下次時間",
        "Leave the Task for review": "留下任務待審查",
        "Release the Task claim": "釋放任務認領",
        "Check whether the Run opened a pull request": "檢查執行是否開啟了拉取請求",
        "Settle the Task claim": "結清任務認領",
        "Read the retained drill services after the check": "檢查後讀取保留的演練服務",
        "Stop this drill service": "停止此演練服務",
        "Stop the isolated Environment and retain its data": "停止隔離環境並保留資料",
        "Check this recovery point": "檢查此還原點",
        "Check the result: {step}": "檢查結果：{step}",
    },
} satisfies BundledContentTexts;
