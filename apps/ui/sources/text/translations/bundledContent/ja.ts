import type { BundledContentTexts } from './en';

export const bundledContentJa = {
    bundledPlugins: {
        backupDestinations: {
            name: "バックアップ先",
        },
        botTemplates: {
            name: "ボットのテンプレート",
            description: "Happier が用意した、すぐ使えるボット。",
        },
        cloudflareAiGateway: {
            description: "アカウントのゲートウェイトークンで Cloudflare AI Gateway を使います。Claude では自分の Anthropic API キーも使います。",
        },
        customAcp: {
            name: "カスタム ACP エージェント",
        },
        deepseek: {
            description: "Anthropic または OpenAI 互換のエージェントで DeepSeek モデルを使います。",
        },
        deployCloudflare: {
            name: "Cloudflare デプロイ",
        },
        deploymentNeon: {
            name: "Neon デプロイ",
        },
        deploymentRailway: {
            name: "Railway データベース",
        },
        deploymentSupabase: {
            name: "Supabase デプロイ",
        },
        deploymentTemplates: {
            name: "デプロイのテンプレート",
        },
        kiro: {
            description: "コーディングエージェント Kiro。",
        },
        klipy: {
            description: "KLIPY の GIF を探してリンクで共有します。",
        },
        langMarkdown: {
            description: "ワークスペースのマシンで Markdown のリンク、見出し、参照、診断を使えます。",
        },
        langTypescript: {
            description: "ワークスペースのマシンで TypeScript と JavaScript の言語支援を使えます。",
        },
        langWeb: {
            name: "Web 言語",
            description: "ワークスペースのマシンで JSON、CSS、SCSS、Less、HTML の言語支援を使えます。",
        },
        lmstudio: {
            description: "LM Studio 0.4.1 以降がローカルで提供するモデルを使います。",
        },
        machineRecipes: {
            name: "マシンのレシピ",
            description: "マシンの設定で選べるソフトウェア。",
            recipes: {
                automaticSecurityUpdates: {
                    title: "セキュリティの自動更新",
                    description: "ディストリビューションの予定に沿ってセキュリティ更新を適用します。自動再起動はしません。",
                },
                sshHardening: {
                    title: "SSH の強化",
                    description: "管理者は鍵だけでログインし、root ログインと転送は使えません。SSH ポートとシステムの PAM 設定はそのままです。",
                },
                sshFail2ban: {
                    title: "SSH のブロック",
                    description: "SSH が公開されている間、ログイン失敗と繰り返しのブロックを監視します。再試行と時間枠をそれぞれ確認してください。",
                },
                auditLogging: {
                    title: "監査ログ",
                    description: "アカウント、SSH、sudo の変更を記録します。既存の監査ルールはそのままです。",
                },
                boundedJournal: {
                    title: "容量制限付きログ",
                    description: "システムログを、選んだ容量の範囲で保存します。",
                },
                tailscaleServer: {
                    title: "Tailscale サーバー",
                    description: "提供元の署名付きパッケージをインストールし、現在のプロファイルを切断して、選んだ保存済みキーで認証します。出口ノードや経路の広告はありません。",
                },
                dockerEngine: {
                    description: "サンドボックスには root なしの Docker を推奨します。Docker グループでも使えますが、管理者に近い権限になります。",
                },
                railpack: {
                    description: "Docker のある Linux マシンで、リポジトリからビルドを準備します。",
                },
                cloudflared: {
                    description: "このマシンのサービス用に、一時的な公開テスト URL を作成します。",
                },
                coolify: {
                    description: "自分のサーバーからアプリをデプロイして管理します。",
                },
                dokploy: {
                    description: "自分のサーバーからアプリをデプロイして管理します。",
                },
                caddy: {
                    description: "アプリを HTTPS で配信します。",
                },
                coder: {
                    description: "開発ワークスペース用の Coder サーバーを動かします。",
                },
                firewall: {
                    title: "ファイアウォール",
                    description: "閉じたままのポートへの受信接続をブロックします。",
                },
                binfmtQemu: {
                    title: "ビルドのエミュレーション",
                    description: "このマシンで別の Linux アーキテクチャ向けにビルドします。エミュレーションは時間がかかります。",
                },
                backupReceiver: {
                    title: "バックアップの受け取り先",
                    description: "別のマシンがバックアップを送る専用ログイン。削除してもバックアップはすべて残ります。",
                },
                journalReader: {
                    title: "システムログの読み取り",
                    description: "Happier がこのマシンのシステムログを読めるようにします。エージェントは直接アクセスできません。有効にするには Happier を再起動してください。",
                },
                installPackage: {
                    title: "名前でパッケージをインストール",
                    description: "その他のものは、apt、dnf、Homebrew、WinGet での正確な名前で指定します。",
                },
                googleChrome: {
                    description: "サイトのテストやスクリーンショットを行うエージェント用のブラウザ。",
                },
                fonts: {
                    title: "フォント",
                    description: "スクリーンショットやページを読みやすくするフォント。",
                },
                ffmpeg: {
                    description: "音声と動画の録画、変換、カット。",
                },
                virtualDisplay: {
                    title: "仮想ディスプレイ",
                    description: "画面が必要なボット用のデスクトップ。ボットが求めたときだけ起動します。",
                },
                browserBotV1: {
                    title: "ブラウザボット",
                    description: "ボットが閲覧とスクリーンショットをできるようにする Chrome とフォント。デスクトップが必要なら「仮想ディスプレイ」を追加してください。",
                },
                secureWebHostV1: {
                    title: "安全な Web サーバー",
                    description: "セキュリティ更新、鍵だけの SSH とブロック、監査と容量制限付きログ、Docker、Caddy、SSH と Web だけを開けたファイアウォール。",
                },
                privateBoxV1: {
                    title: "プライベートなマシン",
                    description: "セキュリティ更新、鍵だけの SSH、容量制限付きログ、選んだ保存済みキーの Tailscale、SSH だけを開けたファイアウォール。",
                },
                productionWebServerV1: {
                    title: "本番用 Web サーバー",
                    description: "安全な Web サーバーに Docker と Caddy を設定します。自分で監視するなら、アプリカタログから Uptime Kuma を追加してください。",
                },
            },
        },
        minimax: {
            description: "グローバルまたは中国のエンドポイントで、互換エージェントから MiniMax モデルを使います。",
        },
        ollama: {
            description: "ローカルの Ollama と Ollama Cloud のモデルに接続します。",
        },
        onepassword: {
            description: "このマシンの 1Password CLI で、保存済みシークレットの項目を連携して使い、保管庫の接続をテストします。",
        },
        openaiModels: {
            description: "保存済みキーの接続で OpenAI API のモデルを使います。",
        },
        openrouter: {
            description: "プロバイダー接続または管理されたゲートウェイで OpenRouter モデルを使います。",
        },
        outboundNotify: {
            name: "外部への通知",
            description: "ntfy、Teams Workflows、Mattermost、Gotify、Pushover に通知を送ります。",
        },
        reviewCoderabbit: {
            name: "CodeRabbit レビューエンジン",
            description: "CodeRabbit をコードレビュー専用で使います。",
        },
        reviewDeepsec: {
            name: "DeepSec レビューエンジン",
            description: "DeepSec をコードレビューとセキュリティレビューに使います。",
        },
        reviewPanels: {
            description: "選んだマシンで、1 人または複数のレビュアーによるコードレビューを行います。",
        },
        reviewSlices: {
            description: "リポジトリの一部を根拠つきでレビューし、途中から再開できます。",
        },
        scmGit: {
            name: "Git バージョン管理",
            description: "Happier のローカル Git 対応。",
            backend: "ローカルの Git リポジトリ。",
        },
        scmSapling: {
            name: "Sapling バージョン管理",
            description: "Happier のローカル Sapling 対応。確認済みの限られた機能を提供します。",
            backend: "ローカルの Sapling バージョン管理。",
        },
        seoDataforseo: {
            description: "DataForSEO の認証情報で、キーワード指標、検索結果、被リンクを読み取ります。",
            skills: {
                keywordResearch: "Search Console と DataForSEO で、製品の検索機会に優先順位をつけます。",
            },
        },
        seo: {
            name: "SEO と成長",
            description: "サイトをクロールし、技術的な SEO を確認して、Search Console の成果を測ります。",
            workflows: {
                crawlAfterDeploy: {
                    title: "デプロイ後にサイトをクロール",
                    description: "前回成功したクロールとサイトを比べ、重大な悪化を知らせます。",
                },
                seoDeployImpactLearning: {
                    title: "最近の SEO デプロイから学ぶ",
                    description: "デプロイの 14〜28 日後に変更ページを見直し、編集できる学びを保存します。",
                },
            },
            skills: {
                seoGrowth: "Happier のクロール結果と Search Console のデータでサイトを確認し、SEO 改善に優先順位をつけます。",
                seoRegressions: "デプロイ後の検索の悪化を追跡し、確認済みの修正案を用意します。",
                productMarketing: "リポジトリで共有するマーケティングの前提を作成し、保守します。",
            },
        },
        vercelAiGateway: {
            description: "1 つのプロバイダー接続で Vercel AI Gateway のモデルを使います。",
        },
        zai: {
            description: "互換エージェントで Z.AI Coding Plan のモデルを使います。",
        },
    },
    builtInSkills: {
        happier: "このセッションから Happier を使う",
        deploy: "Happier でデプロイを準備・公開し、結果と状態を確認し、失敗したデプロイを調べる",
        workflows: "Happier でワークフローを作成・編集し、1 回だけ実行し、トリガーと実行場所を設定し、失敗した実行を調べて直す",
        hatchPet: "アイデアや参考画像から、動くペットを作成、修復、確認、追加する",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "サイトやサービスが使えるかを見守ります。",
            },
            healthchecks: {
                description: "予定ジョブの報告が途絶えたら気づきます。",
            },
            ntfy: {
                description: "プッシュ通知のサービスを動かします。",
            },
            chrome: {
                description: "サイトのテストとスクリーンショット用のブラウザ。",
            },
            coolify: {
                description: "自分のサーバーからアプリをデプロイします。",
            },
            dokploy: {
                description: "Dokploy で、自分のサーバーからアプリをデプロイします。",
            },
            playwrightMcp: {
                description: "エージェントが本物のブラウザであなたのサイトを操作します。",
                reason: "エージェントがサイトを操作する間、同じ開発サーバーをブラウザプレビューで見られます。",
            },
            webappTesting: {
                description: "ローカルの Web アプリのテスト方法をエージェントに教えます。",
            },
            frontendDesign: {
                description: "個性ある Web インターフェースをデザインして作るためのガイド。",
            },
            goose: {
                description: "別のオープンソースのコーディングエージェントを試せます。",
            },
            mistralVibe: {
                description: "Mistral のコーディングエージェントを試せます。",
            },
            deepseekProvider: {
                description: "DeepSeek のモデルを互換エージェントにつなぎます。",
            },
            ollamaProvider: {
                description: "Ollama が提供するモデルに接続します。",
            },
            ollamaCloudProvider: {
                description: "Ollama API キーで、Ollama がホストするモデルに接続します。",
            },
            supabaseMcp: {
                description: "接続した Supabase プロジェクト用のツールをエージェントに渡します。",
            },
            postgresBestPractices: {
                description: "Supabase が管理する、Postgres のスキーマ、セキュリティ、クエリのガイド。",
            },
            sentryPlugin: {
                description: "Sentry のエラーを Happier の「PR と Issue」に取り込みます。",
            },
            sentryMcp: {
                description: "エージェントがエラーや Issue を調べられます。",
            },
            glitchtip: {
                description: "自分のサーバーでエラー追跡アプリを動かします。",
            },
            ffmpeg: {
                description: "音声と動画の録画、変換、カット。",
            },
            notoSans: {
                description: "字幕とスクリーンショット用のフォント。",
            },
            python: {
                description: "メディア処理スクリプト用の Python 環境。",
            },
            context7Plugin: {
                description: "エージェント向けの最新ライブラリドキュメント。提供は Upstash。",
                reason: "プラグインの取り込みで、この Claude Code プラグインを MCP サーバーごと、すべてのエージェントで使えます。",
            },
            codeReviewSkill: {
                description: "Matt Pocock のコードレビュースキルをあなたのエージェントに。",
                reason: "「レビュー」でプルリクエストを見るセッションに追加してください。",
            },
            n8n: {
                description: "自分のサーバーで作業を自動化します。",
                reason: "「デプロイ」が選んだマシンに配置し、起動前にすべてのサービスを表示します。",
            },
            cline: {
                description: "自分のマシンでコーディングエージェント Cline を動かします。",
                reason: "どの ACP エージェントも、Claude Code や Codex と並んで、自分のマシンの Happier で動きます。",
            },
        },
        categories: {
            monitoring: {
                title: "監視",
                description: "サイトや予定ジョブに対応が必要なときに気づけます。",
            },
            browserTesting: {
                title: "ブラウザテスト",
                description: "エージェントがサイトを開き、テストし、スクリーンショットを撮ります。",
            },
            codingAgentsModels: {
                title: "コーディングエージェントとモデル",
                description: "エージェントと、使えるモデルを増やせます。",
            },
            databases: {
                title: "データベース",
                description: "データを扱い、エージェントからよりよいスキーマとクエリを得られます。",
            },
            errorTracking: {
                title: "エラー追跡",
                description: "何が壊れたかを確認し、エージェントに調べさせます。",
            },
            videoTools: {
                title: "動画ツール",
                description: "動画の録画、字幕、カットに必要なもの。",
            },
        },
        jobs: {
            down: {
                title: "サイトが落ちたら知りたい",
                description: "応答がなくなったら通知を受け取り、理由をエージェントに調べさせます。",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "サイトと予定ジョブを見守る",
                    },
                    runANotificationService: {
                        title: "通知サービスを動かす",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "調査中にエラーを確認する",
                    },
                },
            },
            browser: {
                title: "エージェントに本物のブラウザを渡す",
                description: "Web 作業のためのブラウザ、MCP ツール、テスト用スキル。",
                groups: {
                    browserSoftware: {
                        title: "ブラウザソフトウェア",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "エージェントにブラウザを操作させる",
                    },
                    testALocalWebApp: {
                        title: "ローカルの Web アプリをテストする",
                    },
                },
            },
            agent: {
                title: "別のコーディングエージェントを試す",
                description: "エージェントを追加するか、使用中のエージェントにモデルを増やします。",
                groups: {
                    codingAgents: {
                        title: "コーディングエージェント",
                    },
                    optionalModelConnections: {
                        title: "任意のモデル接続",
                        description: "選んだエージェントが対応するプロバイダーだけを選んでください。",
                    },
                },
            },
            db: {
                title: "データベースを動かしてバックアップする",
                description: "Postgres を動かし、Supabase プロジェクトをつなぎ、スキーマとクエリをエージェントに手伝ってもらいます。",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Postgres を動かしてバックアップする",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "接続した Supabase プロジェクトを確認する",
                    },
                    designAndTunePostgres: {
                        title: "Postgres を設計・調整する",
                    },
                },
            },
            errors: {
                title: "アプリのエラーを追跡する",
                description: "エラーを Happier に取り込み、エージェントに調べさせるか、エラー追跡アプリを動かします。",
                groups: {
                    errorsInHappier: {
                        title: "Happier のエラー",
                    },
                    errorsAnAgentCanInspect: {
                        title: "エージェントが調べられるエラー",
                    },
                    runAnErrortrackingApp: {
                        title: "エラー追跡アプリを動かす",
                    },
                },
            },
            media: {
                title: "動画を録画・編集する",
                description: "動画の録画、字幕、カットに必要なものすべて。",
                groups: {
                    recordAndEditMedia: {
                        title: "メディアを録画・編集する",
                    },
                    renderCaptions: {
                        title: "字幕を生成する",
                    },
                    runMediaprocessingScripts: {
                        title: "メディア処理スクリプトを実行する",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "依頼に答える",
        "Find the pull request in PRs & Issues": "「PR と Issue」でプルリクエストを探す",
        "Read the connected source": "接続したソースを読む",
        "Read the pull request head": "プルリクエストの先頭を読む",
        "Prepare the selected pull request": "選んだプルリクエストを準備",
        "Quick review": "クイックレビュー",
        "For each file": "ファイルごとに",
        "Analyze the file": "ファイルを分析",
        "Review the analysis": "分析をレビュー",
        "Repeat until it passes": "通るまで繰り返す",
        "Repair the task": "タスクを修復",
        "Check the fix": "修正を確認",
        "Review the last fix": "最後の修正をレビュー",
        "Classify the issue": "Issue を分類",
        "If this is a bug": "バグの場合",
        "Fix the bug": "バグを修正",
        "Draft a reply": "返信の下書き",
        "Prepare the morning digest": "朝のまとめを準備",
        "Tell me about it": "知らせる",
        "Deploy the exact commit": "そのコミットをデプロイ",
        "Tell me the agent needs input": "エージェントが入力待ちだと知らせる",
        "Summarize this session": "このセッションを要約",
        "Memory upkeep": "メモリの手入れ",
        "Install dependencies in a new worktree": "新しい worktree に依存関係を入れる",
        "Run the tests": "テストを実行",
        "Read the deployed service drift": "サービスの差分を読む",
        "Run the service job": "サービスのジョブを実行",
        "Verify the exact backup snapshot": "そのバックアップを検証",
        "Read the current backup target": "現在のバックアップ先を読む",
        "Back up the configured data": "設定したデータをバックアップ",
        "Verify every returned snapshot": "返されたスナップショットをすべて検証",
        "Verify this backup snapshot": "このスナップショットを検証",
        "Apply the chosen retention policy": "選んだ保持期間を適用",
        "Read the Environment Domains": "環境のドメインを読む",
        "Move this stateless app without Domains": "ドメインのないステートレスアプリを移す",
        "Select the destination and retain the source": "移行先を選び、移行元を残す",
        "Prepare destination reference grants": "移行先の参照権限を準備",
        "Deploy the exact source receipt revision": "移行元と同じリビジョンをデプロイ",
        "Verify the settled destination": "落ち着いた移行先を検証",
        "Read the destination primary service": "移行先の主サービスを読む",
        "Verify the observed destination service": "確認した移行先サービスを検証",
        "Check the destination health once": "移行先の状態を一度確認",
        "Retire the source only after current healthy evidence": "正常を確認してから移行元を廃止",
        "Retire only the replaced Machine and retain its data": "置き換えたマシンだけ廃止し、データは残す",
        "Detach the source after teardown proof": "撤去を確認してから移行元を切り離す",
        "Read the source link after teardown": "撤去後に移行元のリンクを読む",
        "Find the exact retained source link": "残した移行元のリンクを探す",
        "Detach the reviewed source link": "確認済みの移行元リンクを切り離す",
        "Complete Move with source teardown proof": "撤去の確認とともに移行を完了",
        "Source retained": "移行元は保持",
        "Use every reviewed writer slot": "確認済みの書き込み枠をすべて使う",
        "Seal the source backup credential for the destination Machine": "移行先マシン用にバックアップの認証情報を封をする",
        "Quiesce this source writer": "この移行元の書き込みを止める",
        "Observe this source writer stopped": "移行元の書き込み停止を確認",
        "Capture the final backup with source writes quiesced": "書き込みを止めて最終バックアップを取る",
        "Restore only the reviewed final data source": "確認済みの最終データだけ復元",
        "Select the reviewed backup source": "確認済みのバックアップ元を選ぶ",
        "Verify the exact final snapshot": "最終スナップショットを検証",
        "Resume source": "移行元を再開",
        "Resume this source writer": "この移行元の書き込みを再開",
        "Observe source writer running": "移行元の書き込み再開を確認",
        "Check source recovery": "移行元の復帰を確認",
        "Needs decision": "判断が必要",
        "Prepare the destination restore": "移行先での復元を準備",
        "Restore the verified final snapshot": "検証済みの最終スナップショットを復元",
        "Read the exact destination service": "移行先サービスを読む",
        "Verify current serving health": "現在の稼働状態を検証",
        "Accept the restore without its integrity check": "整合性の確認なしで復元を受け入れる",
        "Apply the reviewed Connect and definition change": "確認済みの Connect と定義の変更を適用",
        "Deploy the app against the restored data": "復元したデータでアプリをデプロイ",
        "Retire only explicitly reviewed source resources": "確認済みの移行元リソースだけ廃止",
        "Check whether the Action returned a result": "アクションが結果を返したか確認",
        "Ignore another backup source": "別のバックアップ元は無視",
        "Recover a missing final source snapshot": "欠けた最終スナップショットを回復",
        "Review source writers": "移行元の書き込みを確認",
        "Restore and check the retained drill Environment": "残した訓練環境を復元して確認",
        "Read the isolated Environment services": "隔離環境のサービスを読む",
        "Start the retained drill services": "残した訓練サービスを開始",
        "Start this drill service": "この訓練サービスを開始",
        "Verify the exact source snapshot": "元のスナップショットを検証",
        "Prepare restore into the isolated Environment": "隔離環境への復元を準備",
        "Restore this recovery point": "この復元ポイントを復元",
        "Read current health and backup facts": "現在の状態とバックアップを読む",
        "Read Project readiness": "プロジェクトの準備状況を読む",
        "Read each selected backup Automation": "選んだバックアップの自動化を読む",
        "Read the saved schedule and its next due time": "予定と次の実行時刻を読む",
        "Read actual backup run summaries": "バックアップ実行の要約を読む",
        "Check whether updates require a restart": "更新に再起動が必要か確認",
        "Restart when needed": "必要なら再起動",
        "Investigate the failed checks": "失敗したチェックを調べる",
        "Review an active pull request": "進行中のプルリクエストをレビュー",
        "Choose the review composition": "レビューの構成を選ぶ",
        "Standard review": "標準レビュー",
        "Check dependencies": "依存関係を確認",
        "Investigate the issue": "Issue を調べる",
        "File follow-up tasks": "フォローアップのタスクを作る",
        "Review with the selected steps": "選んだ手順でレビュー",
        "Review the repository": "リポジトリをレビュー",
        "Read the Task": "タスクを読む",
        "Start a work Session": "作業セッションを開始",
        "Claim the Task": "タスクを引き受ける",
        "Work the claimed Task": "引き受けたタスクを進める",
        "Fix the issue": "問題を修正",
        "Get an independent review": "独立したレビューを受ける",
        "Push the feature branch": "機能ブランチをプッシュ",
        "Open a pull request": "プルリクエストを開く",
        "Investigate": "調べる",
        "Watch CI": "CI を見守る",
        "Check the incident pull request": "インシデントのプルリクエストを確認",
        "Check CI status": "CI の状態を確認",
        "If nothing needs attention": "対応が要らない場合",
        "Nothing to do": "することはありません",
        "Investigate failing CI checks": "失敗した CI チェックを調べる",
        "Check Sentry regressions": "Sentry の再発を確認",
        "Triage Sentry regression": "Sentry の再発を仕分け",
        "Check deployment health": "デプロイの状態を確認",
        "Diagnose deployment health issue": "デプロイの問題を診断",
        "Check dependency advisories": "依存関係の警告を確認",
        "Assess dependency advisories": "依存関係の警告を評価",
        "Check flaky test runs": "不安定なテストを確認",
        "Collect flaky-test evidence": "不安定なテストの証拠を集める",
        "Tell me the session is blocked": "セッションが止まっていると知らせる",
        "Read pending session requests": "保留中のセッションの依頼を読む",
        "If there is no triggering question": "きっかけの質問がない場合",
        "Nothing to triage": "仕分けるものはありません",
        "Triage the pending question": "保留中の質問を仕分け",
        "If the classifier abstains": "分類できない場合",
        "Record the classifier’s decision": "分類の判断を記録",
        "Leave decision for the person": "判断を人に任せる",
        "Abstained for human decision": "保留：人が判断",
        "Answer within approval profile bounds": "承認プロファイルの範囲で答える",
        "Classify arrived file urgency": "届いたファイルの緊急度を分類",
        "If the file should be ignored": "ファイルを無視する場合",
        "Ignore arrived file": "届いたファイルを無視",
        "Summarize the arrived file": "届いたファイルを要約",
        "Send arrived-file summary": "届いたファイルの要約を送る",
        "Project readiness": "プロジェクトの準備状況",
        "Last started backup runs": "最近始めたバックアップ",
        "Enabled schedules and next due": "有効な予定と次の実行",
        "Leave the Task for review": "タスクをレビュー待ちにする",
        "Release the Task claim": "タスクを手放す",
        "Check whether the Run opened a pull request": "実行がプルリクエストを開いたか確認",
        "Settle the Task claim": "タスクの引き受けを片付ける",
        "Read the retained drill services after the check": "確認後に残した訓練サービスを読む",
        "Stop this drill service": "この訓練サービスを停止",
        "Stop the isolated Environment and retain its data": "隔離環境を止め、データは残す",
        "Check this recovery point": "この復元ポイントを確認",
        "Check the result: {step}": "結果を確認：{step}",
    },
} satisfies BundledContentTexts;
