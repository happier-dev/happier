import type { BundledContentTexts } from './en';

export const bundledContentRu = {
    bundledPlugins: {
        backupDestinations: {
            name: "Места резервных копий",
        },
        botTemplates: {
            name: "Шаблоны ботов",
            description: "Готовые боты от Happier.",
        },
        cloudflareAiGateway: {
            description: "Использует Cloudflare AI Gateway с токеном шлюза аккаунта; для Claude нужен и ваш ключ API Anthropic.",
        },
        customAcp: {
            name: "Свой агент ACP",
        },
        deepseek: {
            description: "Использует модели DeepSeek с агентами, совместимыми с Anthropic или OpenAI.",
        },
        deployCloudflare: {
            name: "Развёртывания Cloudflare",
        },
        deploymentNeon: {
            name: "Развёртывания Neon",
        },
        deploymentRailway: {
            name: "Базы данных Railway",
        },
        deploymentSupabase: {
            name: "Развёртывания Supabase",
        },
        deploymentTemplates: {
            name: "Шаблоны развёртывания",
        },
        kiro: {
            description: "Агент для программирования Kiro.",
        },
        klipy: {
            description: "Находите GIF в KLIPY и делитесь ими по ссылке.",
        },
        langMarkdown: {
            description: "Ссылки, заголовки, отсылки и диагностика Markdown на машине рабочего пространства.",
        },
        langTypescript: {
            description: "Поддержка TypeScript и JavaScript на машине рабочего пространства.",
        },
        langWeb: {
            name: "Веб-языки",
            description: "Поддержка JSON, CSS, SCSS, Less и HTML на машине рабочего пространства.",
        },
        lmstudio: {
            description: "Использует модели, которые локально отдаёт LM Studio 0.4.1 или новее.",
        },
        machineRecipes: {
            name: "Рецепты для машины",
            description: "Программы на выбор для настройки машины.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Автоматические обновления безопасности",
                    description: "Ставит системные обновления безопасности по расписанию дистрибутива, без автоматической перезагрузки.",
                },
                sshHardening: {
                    title: "Защита SSH",
                    description: "Доступ администратора только по ключу, без входа root и переадресации. Порт SSH и политика PAM системы не меняются.",
                },
                sshFail2ban: {
                    title: "Блокировки SSH",
                    description: "Следит за неудачными входами по SSH и повторными блокировками, пока SSH открыт. Проверьте каждую попытку и каждый интервал.",
                },
                auditLogging: {
                    title: "Журнал аудита",
                    description: "Записывает изменения учётных записей, SSH и правил sudo. Существующие правила аудита остаются.",
                },
                boundedJournal: {
                    title: "Ограниченный журнал",
                    description: "Хранит системные журналы в пределах выбранного размера.",
                },
                tailscaleServer: {
                    title: "Сервер Tailscale",
                    description: "Устанавливает подписанный пакет разработчика, отключает текущий профиль и входит с выбранным сохранённым ключом. Без выходного узла и объявленных маршрутов.",
                },
                dockerEngine: {
                    description: "Для песочниц рекомендуется Docker без root. Доступ через группу Docker работает, но почти равен правам администратора.",
                },
                railpack: {
                    description: "Готовит сборки из репозиториев на машине Linux с Docker.",
                },
                cloudflared: {
                    description: "Создаёт временные публичные тестовые адреса для сервисов этой машины.",
                },
                coolify: {
                    description: "Развёртывайте приложения и управляйте ими со своего сервера.",
                },
                dokploy: {
                    description: "Развёртывайте приложения и управляйте ими со своего сервера.",
                },
                caddy: {
                    description: "Отдаёт ваши приложения по HTTPS.",
                },
                coder: {
                    description: "Запускает сервер Coder для ваших сред разработки.",
                },
                firewall: {
                    title: "Брандмауэр",
                    description: "Блокирует входящие соединения на портах, которые вы оставили закрытыми.",
                },
                binfmtQemu: {
                    title: "Эмуляция сборки",
                    description: "Собирает на этой машине для других архитектур Linux. Сборки с эмуляцией медленнее.",
                },
                backupReceiver: {
                    title: "Приёмник резервных копий",
                    description: "Закрытый вход, куда другая машина отправляет свои копии. При удалении все копии сохраняются.",
                },
                journalReader: {
                    title: "Чтение системных журналов",
                    description: "Разрешает Happier читать системные журналы этой машины. У агентов нет прямого доступа. Перезапустите Happier, чтобы включить.",
                },
                installPackage: {
                    title: "Установить пакет по имени",
                    description: "Всё остальное — по точному имени из apt, dnf, Homebrew или WinGet.",
                },
                googleChrome: {
                    description: "Браузер для агентов, которые проверяют сайты и делают снимки экрана.",
                },
                fonts: {
                    title: "Шрифты",
                    description: "Шрифты, чтобы снимки экрана и страницы хорошо читались.",
                },
                ffmpeg: {
                    description: "Записывает, преобразует и режет аудио и видео.",
                },
                virtualDisplay: {
                    title: "Виртуальный экран",
                    description: "Рабочий стол для ботов, которым нужен экран. Запускается, только когда бот его запросит.",
                },
                browserBotV1: {
                    title: "Браузерный бот",
                    description: "Chrome и шрифты, чтобы бот мог ходить по сайтам и делать снимки. Добавьте «Виртуальный экран», если нужен рабочий стол.",
                },
                secureWebHostV1: {
                    title: "Защищённый веб-сервер",
                    description: "Обновления безопасности, SSH только по ключу с блокировками, аудит и ограниченные журналы, Docker, Caddy и брандмауэр, открытый для SSH и веба.",
                },
                privateBoxV1: {
                    title: "Личная машина",
                    description: "Обновления безопасности, SSH только по ключу, ограниченные журналы, Tailscale с выбранным сохранённым ключом и брандмауэр, открытый только для SSH.",
                },
                productionWebServerV1: {
                    title: "Рабочий веб-сервер",
                    description: "Настраивает Docker и Caddy на защищённом веб-сервере. Добавьте Uptime Kuma из каталога приложений для своего мониторинга.",
                },
            },
        },
        minimax: {
            description: "Использует модели MiniMax с совместимыми агентами через глобальный или китайский адрес.",
        },
        ollama: {
            description: "Подключает локальные модели Ollama и Ollama Cloud.",
        },
        onepassword: {
            description: "Связывает поля сохранённых секретов с 1Password, использует их и проверяет хранилища через CLI 1Password на этой машине.",
        },
        openaiModels: {
            description: "Использует модели OpenAI API с сохранённым ключом.",
        },
        openrouter: {
            description: "Использует модели OpenRouter через подключение поставщика или управляемый шлюз.",
        },
        outboundNotify: {
            name: "Исходящие уведомления",
            description: "Отправляет уведомления в ntfy, Teams Workflows, Mattermost, Gotify и Pushover.",
        },
        reviewCoderabbit: {
            name: "Движок проверки CodeRabbit",
            description: "Использует CodeRabbit только для проверки кода.",
        },
        reviewDeepsec: {
            name: "Движок проверки DeepSec",
            description: "Использует DeepSec для проверки кода и безопасности.",
        },
        reviewPanels: {
            description: "Проверка кода одним или несколькими рецензентами на выбранной машине.",
        },
        reviewSlices: {
            description: "Проверяет части репозитория с доказательствами; проверку можно продолжить.",
        },
        scmGit: {
            name: "Контроль версий Git",
            description: "Локальная поддержка Git в Happier.",
            backend: "Локальные репозитории Git.",
        },
        scmSapling: {
            name: "Контроль версий Sapling",
            description: "Локальная поддержка Sapling в Happier с проверенным ограниченным набором функций.",
            backend: "Локальный контроль версий Sapling.",
        },
        seoDataforseo: {
            description: "Читает показатели ключевых слов, результаты поиска и обратные ссылки с вашими данными DataForSEO.",
            skills: {
                keywordResearch: "С помощью Search Console и DataForSEO определяет главные возможности продукта в поиске.",
            },
        },
        seo: {
            name: "SEO и рост",
            description: "Обходит сайты, проверяет техническое SEO и измеряет показатели Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Обойти сайт после развёртывания",
                    description: "Сравнивает сайт с последним успешным обходом и сообщает о критических ухудшениях.",
                },
                seoDeployImpactLearning: {
                    title: "Извлечь уроки из последних SEO-развёртываний",
                    description: "Просматривает изменённые страницы через 14–28 дней после развёртывания и сохраняет выводы, которые можно править.",
                },
            },
            skills: {
                seoGrowth: "Проверяет сайт и расставляет приоритеты SEO по данным обхода и Search Console в Happier.",
                seoRegressions: "Находит причину ухудшения в поиске после развёртывания и готовит проверенное исправление.",
                productMarketing: "Создаёт и поддерживает общий маркетинговый контекст репозитория.",
            },
        },
        vercelAiGateway: {
            description: "Использует модели Vercel AI Gateway через одно подключение поставщика.",
        },
        zai: {
            description: "Использует модели Z.AI Coding Plan с совместимыми агентами.",
        },
    },
    builtInSkills: {
        happier: "Использовать Happier из этой сессии",
        deploy: "Подготовить и опубликовать развёртывания, проверить их результат и состояние или разобрать неудачное развёртывание в Happier",
        workflows: "Создать или изменить свои рабочие процессы, запустить один раз, настроить триггеры и место или разобрать и исправить неудачный запуск в Happier",
        hatchPet: "Создать, исправить, проверить и добавить анимированного питомца по идее или картинке",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Следит за доступностью ваших сайтов и сервисов.",
            },
            healthchecks: {
                description: "Замечает, когда задание по расписанию перестаёт отмечаться.",
            },
            ntfy: {
                description: "Запускает сервис push-уведомлений.",
            },
            chrome: {
                description: "Браузер для проверки сайтов и снимков экрана.",
            },
            coolify: {
                description: "Развёртывайте приложения на своём сервере.",
            },
            dokploy: {
                description: "Развёртывайте приложения на своём сервере с Dokploy.",
            },
            playwrightMcp: {
                description: "Позволяет агенту пройтись по вашему сайту в настоящем браузере.",
                reason: "Агент ходит по вашему сайту, а вы видите тот же сервер разработки в предпросмотре браузера.",
            },
            webappTesting: {
                description: "Учит вашего агента проверять локальные веб-приложения.",
            },
            frontendDesign: {
                description: "Советы, как придумать и создать выразительный веб-интерфейс.",
            },
            goose: {
                description: "Попробуйте ещё одного открытого агента для программирования.",
            },
            mistralVibe: {
                description: "Попробуйте агента для программирования от Mistral.",
            },
            deepseekProvider: {
                description: "Подключает модели DeepSeek к совместимому агенту.",
            },
            ollamaProvider: {
                description: "Подключает модели, которые отдаёт Ollama.",
            },
            ollamaCloudProvider: {
                description: "Подключает модели, размещённые у Ollama, с ключом API Ollama.",
            },
            supabaseMcp: {
                description: "Даёт агенту инструменты для подключённого проекта Supabase.",
            },
            postgresBestPractices: {
                description: "Советы по схемам, безопасности и запросам Postgres от Supabase.",
            },
            sentryPlugin: {
                description: "Приносит ошибки Sentry в «PR и задачи» Happier.",
            },
            sentryMcp: {
                description: "Позволяет агенту искать ошибки и задачи.",
            },
            glitchtip: {
                description: "Запускает на вашем сервере приложение для отслеживания ошибок.",
            },
            ffmpeg: {
                description: "Записывает, преобразует и режет аудио и видео.",
            },
            notoSans: {
                description: "Шрифты для субтитров и снимков экрана.",
            },
            python: {
                description: "Среда Python для ваших скриптов обработки медиа.",
            },
            context7Plugin: {
                description: "Свежая документация библиотек для вашего агента, от Upstash.",
                reason: "Импорт плагинов даёт этот плагин Claude Code всем вашим агентам, вместе с сервером MCP.",
            },
            codeReviewSkill: {
                description: "Навык проверки кода Мэтта Покока для ваших агентов.",
                reason: "Добавьте его в сессии, которые проверяют ваши пул-реквесты в «Ревью».",
            },
            n8n: {
                description: "Автоматизирует процессы на вашем собственном сервере.",
                reason: "«Развёртывания» ставят его на выбранную машину и показывают каждый сервис до запуска.",
            },
            cline: {
                description: "Запускайте агента Cline на своих машинах.",
                reason: "Любой агент ACP работает в Happier рядом с Claude Code и Codex, на ваших машинах.",
            },
        },
        categories: {
            monitoring: {
                title: "Мониторинг",
                description: "Узнавайте, когда сайту или заданию по расписанию нужны вы.",
            },
            browserTesting: {
                title: "Проверка в браузере",
                description: "Пусть агенты открывают и проверяют ваш сайт и делают его снимки.",
            },
            codingAgentsModels: {
                title: "Агенты для программирования и модели",
                description: "Больше агентов и больше моделей для них.",
            },
            databases: {
                title: "Базы данных",
                description: "Работайте с данными и получайте от агента более удачные схемы и запросы.",
            },
            errorTracking: {
                title: "Отслеживание ошибок",
                description: "Посмотрите, что сломалось, и пусть агент разберётся.",
            },
            videoTools: {
                title: "Инструменты для видео",
                description: "Что нужно машине, чтобы записывать видео, делать субтитры и монтаж.",
            },
        },
        jobs: {
            down: {
                title: "Узнавать, когда мой сайт недоступен",
                description: "Получайте уведомление, когда что-то перестаёт отвечать, и пусть агент выяснит почему.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Следить за сайтами и заданиями по расписанию",
                    },
                    runANotificationService: {
                        title: "Запустить сервис уведомлений",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Смотреть ошибки во время разбора",
                    },
                },
            },
            browser: {
                title: "Дать агентам настоящий браузер",
                description: "Браузер, инструмент MCP и навык проверки для работы с вебом.",
                groups: {
                    browserSoftware: {
                        title: "Программы-браузеры",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Дать агенту управлять браузером",
                    },
                    testALocalWebApp: {
                        title: "Проверить локальное веб-приложение",
                    },
                },
            },
            agent: {
                title: "Попробовать другого агента для программирования",
                description: "Добавьте ещё одного агента или подключите больше моделей к тем, что уже есть.",
                groups: {
                    codingAgents: {
                        title: "Агенты для программирования",
                    },
                    optionalModelConnections: {
                        title: "Дополнительные подключения моделей",
                        description: "Выбирайте только поставщика, которого поддерживает выбранный агент.",
                    },
                },
            },
            db: {
                title: "Запустить базу данных и делать копии",
                description: "Запустите Postgres, подключите проект Supabase и пусть агент поможет со схемами и запросами.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Запустить Postgres и делать копии",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Посмотреть подключённый проект Supabase",
                    },
                    designAndTunePostgres: {
                        title: "Спроектировать и настроить Postgres",
                    },
                },
            },
            errors: {
                title: "Отслеживать ошибки в моём приложении",
                description: "Соберите ошибки в Happier, поручите их агенту или запустите приложение для отслеживания ошибок.",
                groups: {
                    errorsInHappier: {
                        title: "Ошибки в Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Ошибки, которые может изучить агент",
                    },
                    runAnErrortrackingApp: {
                        title: "Запустить приложение для отслеживания ошибок",
                    },
                },
            },
            media: {
                title: "Записывать и монтировать видео",
                description: "Всё, что нужно машине, чтобы записывать видео, делать субтитры и монтаж.",
                groups: {
                    recordAndEditMedia: {
                        title: "Записывать и редактировать медиа",
                    },
                    renderCaptions: {
                        title: "Создавать субтитры",
                    },
                    runMediaprocessingScripts: {
                        title: "Запускать скрипты обработки медиа",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Ответить на запрос",
        "Find the pull request in PRs & Issues": "Найти pull request в «PR и задачах»",
        "Read the connected source": "Прочитать подключённый источник",
        "Read the pull request head": "Прочитать состояние pull request",
        "Prepare the selected pull request": "Подготовить выбранный pull request",
        "Quick review": "Быстрая проверка",
        "For each file": "Для каждого файла",
        "Analyze the file": "Проанализировать файл",
        "Review the analysis": "Проверить анализ",
        "Repeat until it passes": "Повторять, пока не получится",
        "Repair the task": "Исправить задачу",
        "Check the fix": "Проверить исправление",
        "Review the last fix": "Просмотреть последнее исправление",
        "Classify the issue": "Определить тип задачи",
        "If this is a bug": "Если это ошибка",
        "Fix the bug": "Исправить ошибку",
        "Draft a reply": "Составить ответ",
        "Prepare the morning digest": "Подготовить утреннюю сводку",
        "Tell me about it": "Сообщить мне",
        "Deploy the exact commit": "Развернуть именно этот коммит",
        "Tell me the agent needs input": "Сообщить, что агент ждёт ответа",
        "Summarize this session": "Подвести итог этой сессии",
        "Memory upkeep": "Уход за памятью",
        "Install dependencies in a new worktree": "Установить зависимости в новом worktree",
        "Run the tests": "Запустить тесты",
        "Read the deployed service drift": "Прочитать расхождения сервиса",
        "Run the service job": "Запустить задание сервиса",
        "Verify the exact backup snapshot": "Проверить именно этот снимок",
        "Read the current backup target": "Прочитать текущее место копий",
        "Back up the configured data": "Скопировать настроенные данные",
        "Verify every returned snapshot": "Проверить каждый полученный снимок",
        "Verify this backup snapshot": "Проверить этот снимок",
        "Apply the chosen retention policy": "Применить выбранный срок хранения",
        "Read the Environment Domains": "Прочитать домены окружения",
        "Move this stateless app without Domains": "Перенести приложение без состояния и доменов",
        "Select the destination and retain the source": "Выбрать цель и сохранить источник",
        "Prepare destination reference grants": "Подготовить доступы для цели",
        "Deploy the exact source receipt revision": "Развернуть точную версию источника",
        "Verify the settled destination": "Проверить готовую цель",
        "Read the destination primary service": "Прочитать основной сервис цели",
        "Verify the observed destination service": "Проверить наблюдаемый сервис цели",
        "Check the destination health once": "Один раз проверить состояние цели",
        "Retire the source only after current healthy evidence": "Вывести источник только после подтверждения исправности",
        "Retire only the replaced Machine and retain its data": "Вывести только заменённый компьютер, сохранив данные",
        "Detach the source after teardown proof": "Отсоединить источник после подтверждённого удаления",
        "Read the source link after teardown": "Прочитать связь источника после удаления",
        "Find the exact retained source link": "Найти сохранённую связь источника",
        "Detach the reviewed source link": "Отсоединить проверенную связь источника",
        "Complete Move with source teardown proof": "Завершить перенос с подтверждённым удалением",
        "Source retained": "Источник сохранён",
        "Use every reviewed writer slot": "Использовать каждое проверенное место записи",
        "Seal the source backup credential for the destination Machine": "Запечатать доступ к копии для целевого компьютера",
        "Quiesce this source writer": "Приостановить запись этого источника",
        "Observe this source writer stopped": "Убедиться, что источник не пишет",
        "Capture the final backup with source writes quiesced": "Сделать последнюю копию при остановленной записи",
        "Restore only the reviewed final data source": "Восстановить только проверенный последний источник",
        "Select the reviewed backup source": "Выбрать проверенный источник копии",
        "Verify the exact final snapshot": "Проверить именно последний снимок",
        "Resume source": "Возобновить источник",
        "Resume this source writer": "Возобновить запись этого источника",
        "Observe source writer running": "Убедиться, что источник снова пишет",
        "Check source recovery": "Проверить восстановление источника",
        "Needs decision": "Нужно решение",
        "Prepare the destination restore": "Подготовить восстановление на цели",
        "Restore the verified final snapshot": "Восстановить проверенный последний снимок",
        "Read the exact destination service": "Прочитать именно целевой сервис",
        "Verify current serving health": "Проверить текущее состояние сервиса",
        "Accept the restore without its integrity check": "Принять восстановление без проверки целостности",
        "Apply the reviewed Connect and definition change": "Применить проверенное изменение Connect и описания",
        "Deploy the app against the restored data": "Развернуть приложение на восстановленных данных",
        "Retire only explicitly reviewed source resources": "Вывести только проверенные ресурсы источника",
        "Check whether the Action returned a result": "Проверить, вернула ли Action результат",
        "Ignore another backup source": "Пропустить другой источник копии",
        "Recover a missing final source snapshot": "Восстановить недостающий последний снимок",
        "Review source writers": "Просмотреть запись источника",
        "Restore and check the retained drill Environment": "Восстановить и проверить учебное окружение",
        "Read the isolated Environment services": "Прочитать сервисы изолированного окружения",
        "Start the retained drill services": "Запустить сохранённые учебные сервисы",
        "Start this drill service": "Запустить этот учебный сервис",
        "Verify the exact source snapshot": "Проверить именно исходный снимок",
        "Prepare restore into the isolated Environment": "Подготовить восстановление в изолированное окружение",
        "Restore this recovery point": "Восстановить эту точку",
        "Read current health and backup facts": "Прочитать состояние и данные о копиях",
        "Read Project readiness": "Прочитать готовность проекта",
        "Read each selected backup Automation": "Прочитать каждую выбранную автоматизацию копий",
        "Read the saved schedule and its next due time": "Прочитать расписание и ближайший срок",
        "Read actual backup run summaries": "Прочитать итоги выполненных копий",
        "Check whether updates require a restart": "Проверить, нужен ли перезапуск после обновлений",
        "Restart when needed": "Перезапустить при необходимости",
        "Investigate the failed checks": "Разобрать неудачные проверки",
        "Review an active pull request": "Проверить активный pull request",
        "Choose the review composition": "Выбрать состав проверки",
        "Standard review": "Обычная проверка",
        "Check dependencies": "Проверить зависимости",
        "Investigate the issue": "Изучить задачу",
        "File follow-up tasks": "Создать последующие задачи",
        "Review with the selected steps": "Проверить выбранными шагами",
        "Review the repository": "Проверить репозиторий",
        "Read the Task": "Прочитать задачу",
        "Start a work Session": "Начать рабочую сессию",
        "Claim the Task": "Взять задачу",
        "Work the claimed Task": "Выполнить взятую задачу",
        "Fix the issue": "Устранить проблему",
        "Get an independent review": "Получить независимую проверку",
        "Push the feature branch": "Отправить ветку функции",
        "Open a pull request": "Открыть pull request",
        "Investigate": "Разобраться",
        "Watch CI": "Следить за CI",
        "Check the incident pull request": "Проверить pull request по инциденту",
        "Check CI status": "Проверить состояние CI",
        "If nothing needs attention": "Если ничего не требует внимания",
        "Nothing to do": "Делать нечего",
        "Investigate failing CI checks": "Разобрать неудачные проверки CI",
        "Check Sentry regressions": "Проверить регрессии в Sentry",
        "Triage Sentry regression": "Оценить регрессию из Sentry",
        "Check deployment health": "Проверить состояние развёртывания",
        "Diagnose deployment health issue": "Найти причину проблемы развёртывания",
        "Check dependency advisories": "Проверить предупреждения о зависимостях",
        "Assess dependency advisories": "Оценить предупреждения о зависимостях",
        "Check flaky test runs": "Проверить нестабильные тесты",
        "Collect flaky-test evidence": "Собрать данные о нестабильных тестах",
        "Tell me the session is blocked": "Сообщить, что сессия заблокирована",
        "Read pending session requests": "Прочитать ожидающие запросы сессии",
        "If there is no triggering question": "Если нет вызвавшего вопроса",
        "Nothing to triage": "Нечего разбирать",
        "Triage the pending question": "Разобрать ожидающий вопрос",
        "If the classifier abstains": "Если классификация воздержалась",
        "Record the classifier’s decision": "Записать решение классификации",
        "Leave decision for the person": "Оставить решение человеку",
        "Abstained for human decision": "Воздержание: решает человек",
        "Answer within approval profile bounds": "Ответить в рамках профиля одобрения",
        "Classify arrived file urgency": "Определить срочность нового файла",
        "If the file should be ignored": "Если файл нужно пропустить",
        "Ignore arrived file": "Пропустить новый файл",
        "Summarize the arrived file": "Кратко изложить новый файл",
        "Send arrived-file summary": "Отправить сводку по новому файлу",
        "Project readiness": "Готовность проекта",
        "Last started backup runs": "Последние запущенные копии",
        "Enabled schedules and next due": "Активные расписания и ближайшие сроки",
        "Leave the Task for review": "Оставить задачу на проверку",
        "Release the Task claim": "Освободить задачу",
        "Check whether the Run opened a pull request": "Проверить, открыт ли pull request",
        "Settle the Task claim": "Закрыть взятие задачи",
        "Read the retained drill services after the check": "Прочитать учебные сервисы после проверки",
        "Stop this drill service": "Остановить этот учебный сервис",
        "Stop the isolated Environment and retain its data": "Остановить изолированное окружение, сохранив данные",
        "Check this recovery point": "Проверить эту точку восстановления",
        "Check the result: {step}": "Проверить результат: {step}",
    },
} satisfies BundledContentTexts;
