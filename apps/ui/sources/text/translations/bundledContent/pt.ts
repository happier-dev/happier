import type { BundledContentTexts } from './en';

export const bundledContentPt = {
    bundledPlugins: {
        backupDestinations: {
            name: "Destinos de backup",
        },
        botTemplates: {
            name: "Modelos de bots",
            description: "Bots prontos a usar, do Happier.",
        },
        cloudflareAiGateway: {
            description: "Usa o Cloudflare AI Gateway com um token do gateway da conta; para o Claude também usa a sua própria chave de API da Anthropic.",
        },
        customAcp: {
            name: "Agente ACP personalizado",
        },
        deepseek: {
            description: "Usa modelos DeepSeek com agentes compatíveis com Anthropic ou OpenAI.",
        },
        deployCloudflare: {
            name: "Implantações no Cloudflare",
        },
        deploymentNeon: {
            name: "Implantações no Neon",
        },
        deploymentRailway: {
            name: "Bases de dados Railway",
        },
        deploymentSupabase: {
            name: "Implantações no Supabase",
        },
        deploymentTemplates: {
            name: "Modelos de implantação",
        },
        kiro: {
            description: "Agente de programação Kiro.",
        },
        klipy: {
            description: "Encontre e partilhe GIFs do KLIPY por link.",
        },
        langMarkdown: {
            description: "Links, títulos, referências e diagnósticos de Markdown na máquina do espaço de trabalho.",
        },
        langTypescript: {
            description: "Assistência para TypeScript e JavaScript na máquina do espaço de trabalho.",
        },
        langWeb: {
            name: "Linguagens web",
            description: "Assistência para JSON, CSS, SCSS, Less e HTML na máquina do espaço de trabalho.",
        },
        lmstudio: {
            description: "Usa modelos servidos localmente pelo LM Studio 0.4.1 ou mais recente.",
        },
        machineRecipes: {
            name: "Receitas de máquina",
            description: "Software à escolha para configurar uma máquina.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Atualizações de segurança automáticas",
                    description: "Aplica as atualizações de segurança do sistema no horário da distribuição, sem reiniciar automaticamente.",
                },
                sshHardening: {
                    title: "Reforço do SSH",
                    description: "Acesso de administrador só com chave, sem login root nem encaminhamento. A porta SSH e a política PAM do sistema mantêm-se.",
                },
                sshFail2ban: {
                    title: "Bloqueios de SSH",
                    description: "Vigia logins SSH falhados e bloqueios repetidos enquanto o SSH for público. Reveja cada tentativa e cada intervalo.",
                },
                auditLogging: {
                    title: "Registo de auditoria",
                    description: "Regista alterações às contas, ao SSH e às regras do sudo. As regras de auditoria existentes mantêm-se.",
                },
                boundedJournal: {
                    title: "Registo limitado",
                    description: "Guarda os registos do sistema dentro do tamanho que escolher.",
                },
                tailscaleServer: {
                    title: "Servidor Tailscale",
                    description: "Instala o pacote assinado do fabricante, desliga o perfil atual e autentica com a chave guardada escolhida. Sem nó de saída nem rotas anunciadas.",
                },
                dockerEngine: {
                    description: "Para sandboxes recomenda-se o Docker sem root. O acesso pelo grupo Docker funciona, mas equivale quase a ser administrador.",
                },
                railpack: {
                    description: "Prepara builds a partir de repositórios numa máquina Linux com Docker.",
                },
                cloudflared: {
                    description: "Cria URLs de teste públicos e temporários para serviços desta máquina.",
                },
                coolify: {
                    description: "Implante e gerencie as suas apps a partir do seu próprio servidor.",
                },
                dokploy: {
                    description: "Implante e gerencie as suas apps a partir do seu próprio servidor.",
                },
                caddy: {
                    description: "Serve as suas apps por HTTPS.",
                },
                coder: {
                    description: "Aloja um servidor Coder para os seus espaços de desenvolvimento.",
                },
                firewall: {
                    title: "Firewall",
                    description: "Bloqueia ligações de entrada nas portas que deixar fechadas.",
                },
                binfmtQemu: {
                    title: "Emulação de builds",
                    description: "Compila para outras arquiteturas Linux nesta máquina. Os builds emulados são mais lentos.",
                },
                backupReceiver: {
                    title: "Recetor de backups",
                    description: "Um acesso privado para onde outra máquina envia os seus backups. Ao removê-lo, todos os backups são mantidos.",
                },
                journalReader: {
                    title: "Ler registos do sistema",
                    description: "Permite que o Happier leia os registos do sistema desta máquina. Os agentes não têm acesso direto. Reinicie o Happier para ativar.",
                },
                installPackage: {
                    title: "Instalar um pacote pelo nome",
                    description: "Qualquer outra coisa, pelo nome exato no apt, dnf, Homebrew ou WinGet.",
                },
                googleChrome: {
                    description: "O navegador para agentes que testam sites e fazem capturas.",
                },
                fonts: {
                    title: "Tipos de letra",
                    description: "Tipos de letra para que capturas e páginas se leiam bem.",
                },
                ffmpeg: {
                    description: "Grava, converte e corta áudio e vídeo.",
                },
                virtualDisplay: {
                    title: "Ecrã virtual",
                    description: "Um ambiente de trabalho para bots que precisam de um ecrã. Só arranca quando um o pede.",
                },
                browserBotV1: {
                    title: "Bot de navegador",
                    description: "Chrome e tipos de letra, para um bot navegar e fazer capturas. Adicione «Ecrã virtual» se precisar de um ambiente de trabalho.",
                },
                secureWebHostV1: {
                    title: "Servidor web seguro",
                    description: "Atualizações de segurança, SSH só com chave e bloqueios, auditoria e registos limitados, Docker, Caddy e uma firewall aberta para SSH e web.",
                },
                privateBoxV1: {
                    title: "Máquina privada",
                    description: "Atualizações de segurança, SSH só com chave, registos limitados, Tailscale com uma chave guardada à sua escolha e uma firewall aberta só para SSH.",
                },
                productionWebServerV1: {
                    title: "Servidor web de produção",
                    description: "Configura o Docker e o Caddy num servidor web seguro. Adicione o Uptime Kuma do catálogo de apps para a sua própria monitorização.",
                },
            },
        },
        minimax: {
            description: "Usa modelos MiniMax com agentes compatíveis, pelo endpoint global ou pelo da China.",
        },
        ollama: {
            description: "Liga a modelos Ollama locais e ao Ollama Cloud.",
        },
        onepassword: {
            description: "Associa campos de segredos guardados ao 1Password, usa-os e testa os cofres com a CLI do 1Password nesta máquina.",
        },
        openaiModels: {
            description: "Usa modelos da API da OpenAI com uma chave guardada.",
        },
        openrouter: {
            description: "Usa modelos OpenRouter com uma ligação de provedor ou um gateway gerido.",
        },
        outboundNotify: {
            name: "Notificações de saída",
            description: "Envia notificações para ntfy, Teams Workflows, Mattermost, Gotify e Pushover.",
        },
        reviewCoderabbit: {
            name: "Motor de revisão CodeRabbit",
            description: "Usa o CodeRabbit apenas para rever código.",
        },
        reviewDeepsec: {
            name: "Motor de revisão DeepSec",
            description: "Usa o DeepSec para revisões de código e de segurança.",
        },
        reviewPanels: {
            description: "Revisões de código com um ou vários revisores na máquina selecionada.",
        },
        reviewSlices: {
            description: "Revê partes de um repositório com provas e pode ser retomado.",
        },
        scmGit: {
            name: "Controlo de versões com Git",
            description: "Suporte local do Happier para Git.",
            backend: "Repositórios Git locais.",
        },
        scmSapling: {
            name: "Controlo de versões com Sapling",
            description: "Suporte local do Happier para Sapling, com funções limitadas e verificadas.",
            backend: "Controlo de versões local com Sapling.",
        },
        seoDataforseo: {
            description: "Lê métricas de palavras-chave, resultados de pesquisa e backlinks com as suas credenciais do DataForSEO.",
            skills: {
                keywordResearch: "Usa a Search Console e o DataForSEO para priorizar oportunidades de pesquisa de um produto.",
            },
        },
        seo: {
            name: "SEO e crescimento",
            description: "Rastreia sites, verifica o SEO técnico e mede o desempenho na Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Rastrear um site após uma implantação",
                    description: "Compara o site com o último rastreio bem-sucedido e avisa de regressões críticas.",
                },
                seoDeployImpactLearning: {
                    title: "Aprender com as últimas implantações de SEO",
                    description: "Revê as páginas alteradas 14 a 28 dias após a implantação e guarda conclusões editáveis.",
                },
            },
            skills: {
                seoGrowth: "Verifica um site e prioriza melhorias de SEO com o rastreio e os dados da Search Console no Happier.",
                seoRegressions: "Encontra a origem de uma regressão na pesquisa após uma implantação e prepara uma correção verificada.",
                productMarketing: "Cria e mantém o contexto de marketing partilhado de um repositório.",
            },
        },
        vercelAiGateway: {
            description: "Usa modelos do Vercel AI Gateway com uma única ligação de provedor.",
        },
        zai: {
            description: "Usa modelos do Z.AI Coding Plan com agentes compatíveis.",
        },
    },
    builtInSkills: {
        happier: "Usar o Happier a partir desta sessão",
        deploy: "Preparar e publicar implantações, verificar o resultado e o estado, ou diagnosticar uma implantação falhada no Happier",
        workflows: "Criar ou editar os seus fluxos de trabalho, executar um uma única vez, configurar gatilhos e local, ou diagnosticar e reparar uma execução falhada no Happier",
        hatchPet: "Criar, reparar, validar e adicionar um animal de estimação animado a partir de uma ideia ou imagem",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Vigia a disponibilidade dos seus sites e serviços.",
            },
            healthchecks: {
                description: "Repara quando uma tarefa agendada deixa de dar sinal.",
            },
            ntfy: {
                description: "Executa um serviço de notificações push.",
            },
            chrome: {
                description: "Um navegador para testar sites e fazer capturas.",
            },
            coolify: {
                description: "Implante as suas apps a partir do seu próprio servidor.",
            },
            dokploy: {
                description: "Implante as suas apps a partir do seu próprio servidor, com o Dokploy.",
            },
            playwrightMcp: {
                description: "Deixa um agente percorrer o seu site num navegador real.",
                reason: "O agente percorre o seu site enquanto acompanha o mesmo servidor de desenvolvimento na pré-visualização do navegador.",
            },
            webappTesting: {
                description: "Ensina o seu agente a testar apps web locais.",
            },
            frontendDesign: {
                description: "Conselhos para desenhar e criar interfaces web com personalidade.",
            },
            goose: {
                description: "Experimente outro agente de programação de código aberto.",
            },
            mistralVibe: {
                description: "Experimente o agente de programação da Mistral.",
            },
            deepseekProvider: {
                description: "Liga modelos DeepSeek a um agente compatível.",
            },
            ollamaProvider: {
                description: "Liga a modelos servidos pelo Ollama.",
            },
            ollamaCloudProvider: {
                description: "Liga a modelos alojados pelo Ollama com uma chave de API do Ollama.",
            },
            supabaseMcp: {
                description: "Dá a um agente ferramentas para um projeto Supabase ligado.",
            },
            postgresBestPractices: {
                description: "Conselhos sobre esquemas, segurança e consultas Postgres, mantidos pela Supabase.",
            },
            sentryPlugin: {
                description: "Leva os erros do Sentry para «PRs e issues» do Happier.",
            },
            sentryMcp: {
                description: "Deixa um agente consultar erros e issues.",
            },
            glitchtip: {
                description: "Executa uma app de acompanhamento de erros no seu servidor.",
            },
            ffmpeg: {
                description: "Grava, converte e corta áudio e vídeo.",
            },
            notoSans: {
                description: "Tipos de letra para legendas e capturas.",
            },
            python: {
                description: "Um ambiente Python para os seus scripts de processamento multimédia.",
            },
            context7Plugin: {
                description: "Documentação atual de bibliotecas para o seu agente, da Upstash.",
                reason: "A importação de plugins leva este plugin do Claude Code a todos os seus agentes, com o servidor MCP incluído.",
            },
            codeReviewSkill: {
                description: "A habilidade de revisão de código de Matt Pocock para os seus agentes.",
                reason: "Adicione-a às sessões que revêem os seus pull requests em Revisões.",
            },
            n8n: {
                description: "Automatiza fluxos num servidor seu.",
                reason: "Implantações coloca-o na máquina que escolher e mostra cada serviço antes de arrancar.",
            },
            cline: {
                description: "Execute o agente de programação Cline nas suas máquinas.",
                reason: "Qualquer agente ACP funciona no Happier ao lado do Claude Code e do Codex, nas suas próprias máquinas.",
            },
        },
        categories: {
            monitoring: {
                title: "Monitorização",
                description: "Saiba quando um site ou uma tarefa agendada precisa de si.",
            },
            browserTesting: {
                title: "Testes no navegador",
                description: "Deixe agentes abrir, testar e capturar o seu site.",
            },
            codingAgentsModels: {
                title: "Agentes de programação e modelos",
                description: "Mais agentes, e mais modelos para eles.",
            },
            databases: {
                title: "Bases de dados",
                description: "Trabalhe com os seus dados e obtenha melhores esquemas e consultas do seu agente.",
            },
            errorTracking: {
                title: "Acompanhamento de erros",
                description: "Veja o que falhou e deixe um agente investigar.",
            },
            videoTools: {
                title: "Ferramentas de vídeo",
                description: "O que uma máquina precisa para gravar, legendar e cortar vídeo.",
            },
        },
        jobs: {
            down: {
                title: "Saber quando o meu site está em baixo",
                description: "Receba um aviso quando algo deixar de responder e deixe um agente descobrir porquê.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Vigiar sites e tarefas agendadas",
                    },
                    runANotificationService: {
                        title: "Executar um serviço de notificações",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Consultar erros durante uma investigação",
                    },
                },
            },
            browser: {
                title: "Dar aos agentes um navegador real",
                description: "Um navegador, uma ferramenta MCP e uma habilidade de testes para a web.",
                groups: {
                    browserSoftware: {
                        title: "Software de navegador",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Deixar um agente conduzir o navegador",
                    },
                    testALocalWebApp: {
                        title: "Testar uma app web local",
                    },
                },
            },
            agent: {
                title: "Experimentar outro agente de programação",
                description: "Adicione outro agente ou ligue mais modelos aos que já usa.",
                groups: {
                    codingAgents: {
                        title: "Agentes de programação",
                    },
                    optionalModelConnections: {
                        title: "Ligações de modelos opcionais",
                        description: "Escolha apenas um provedor suportado pelo agente selecionado.",
                    },
                },
            },
            db: {
                title: "Executar uma base de dados e fazer backup",
                description: "Execute o Postgres, ligue um projeto Supabase e deixe o seu agente ajudar com esquemas e consultas.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Executar o Postgres e fazer backup",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Consultar um projeto Supabase ligado",
                    },
                    designAndTunePostgres: {
                        title: "Desenhar e afinar o Postgres",
                    },
                },
            },
            errors: {
                title: "Acompanhar erros na minha app",
                description: "Traga os erros para o Happier, deixe um agente analisá-los ou execute uma app de acompanhamento de erros.",
                groups: {
                    errorsInHappier: {
                        title: "Erros no Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Erros que um agente pode analisar",
                    },
                    runAnErrortrackingApp: {
                        title: "Executar uma app de acompanhamento de erros",
                    },
                },
            },
            media: {
                title: "Gravar e editar vídeo",
                description: "Tudo o que uma máquina precisa para gravar, legendar e cortar vídeo.",
                groups: {
                    recordAndEditMedia: {
                        title: "Gravar e editar multimédia",
                    },
                    renderCaptions: {
                        title: "Gerar legendas",
                    },
                    runMediaprocessingScripts: {
                        title: "Executar scripts de processamento multimédia",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Responder ao pedido",
        "Find the pull request in PRs & Issues": "Encontrar a pull request em «PRs e issues»",
        "Read the connected source": "Ler a fonte ligada",
        "Read the pull request head": "Ler o estado da pull request",
        "Prepare the selected pull request": "Preparar a pull request escolhida",
        "Quick review": "Revisão rápida",
        "For each file": "Para cada ficheiro",
        "Analyze the file": "Analisar o ficheiro",
        "Review the analysis": "Rever a análise",
        "Repeat until it passes": "Repetir até passar",
        "Repair the task": "Reparar a tarefa",
        "Check the fix": "Verificar a correção",
        "Review the last fix": "Rever a última correção",
        "Classify the issue": "Classificar a issue",
        "If this is a bug": "Se for um erro",
        "Fix the bug": "Corrigir o erro",
        "Draft a reply": "Redigir uma resposta",
        "Prepare the morning digest": "Preparar o resumo da manhã",
        "Tell me about it": "Avisar-me",
        "Deploy the exact commit": "Publicar esse commit exato",
        "Tell me the agent needs input": "Avisar-me que o agente precisa de resposta",
        "Summarize this session": "Resumir esta sessão",
        "Memory upkeep": "Manutenção da memória",
        "Install dependencies in a new worktree": "Instalar dependências num worktree novo",
        "Run the tests": "Executar os testes",
        "Read the deployed service drift": "Ler as diferenças do serviço publicado",
        "Run the service job": "Executar a tarefa do serviço",
        "Verify the exact backup snapshot": "Verificar esse instantâneo exato",
        "Read the current backup target": "Ler o destino de cópia atual",
        "Back up the configured data": "Copiar os dados configurados",
        "Verify every returned snapshot": "Verificar cada instantâneo devolvido",
        "Verify this backup snapshot": "Verificar este instantâneo",
        "Apply the chosen retention policy": "Aplicar a retenção escolhida",
        "Read the Environment Domains": "Ler os domínios do ambiente",
        "Move this stateless app without Domains": "Mover esta app sem estado nem domínios",
        "Select the destination and retain the source": "Escolher o destino e manter a origem",
        "Prepare destination reference grants": "Preparar os acessos do destino",
        "Deploy the exact source receipt revision": "Publicar a revisão exata da origem",
        "Verify the settled destination": "Verificar o destino já estável",
        "Read the destination primary service": "Ler o serviço principal do destino",
        "Verify the observed destination service": "Verificar o serviço de destino observado",
        "Check the destination health once": "Verificar uma vez a saúde do destino",
        "Retire the source only after current healthy evidence": "Retirar a origem só com prova de boa saúde",
        "Retire only the replaced Machine and retain its data": "Retirar só a máquina substituída e manter os dados",
        "Detach the source after teardown proof": "Desligar a origem após prova da remoção",
        "Read the source link after teardown": "Ler a ligação da origem após a remoção",
        "Find the exact retained source link": "Encontrar a ligação mantida da origem",
        "Detach the reviewed source link": "Desligar a ligação revista da origem",
        "Complete Move with source teardown proof": "Concluir a mudança com prova da remoção",
        "Source retained": "Origem mantida",
        "Use every reviewed writer slot": "Usar cada lugar de escrita revisto",
        "Seal the source backup credential for the destination Machine": "Selar o acesso à cópia para a máquina de destino",
        "Quiesce this source writer": "Suspender as escritas desta origem",
        "Observe this source writer stopped": "Confirmar que a origem parou de escrever",
        "Capture the final backup with source writes quiesced": "Fazer a cópia final com as escritas suspensas",
        "Restore only the reviewed final data source": "Restaurar só a origem final revista",
        "Select the reviewed backup source": "Escolher a origem de cópia revista",
        "Verify the exact final snapshot": "Verificar o instantâneo final exato",
        "Resume source": "Retomar a origem",
        "Resume this source writer": "Retomar as escritas desta origem",
        "Observe source writer running": "Confirmar que a origem volta a escrever",
        "Check source recovery": "Verificar a recuperação da origem",
        "Needs decision": "Precisa de decisão",
        "Prepare the destination restore": "Preparar o restauro no destino",
        "Restore the verified final snapshot": "Restaurar o instantâneo final verificado",
        "Read the exact destination service": "Ler o serviço de destino exato",
        "Verify current serving health": "Verificar a saúde atual do serviço",
        "Accept the restore without its integrity check": "Aceitar o restauro sem verificação de integridade",
        "Apply the reviewed Connect and definition change": "Aplicar a alteração revista de Connect e da definição",
        "Deploy the app against the restored data": "Publicar a app com os dados restaurados",
        "Retire only explicitly reviewed source resources": "Retirar só os recursos revistos da origem",
        "Check whether the Action returned a result": "Verificar se a Action devolveu um resultado",
        "Ignore another backup source": "Ignorar outra origem de cópia",
        "Recover a missing final source snapshot": "Recuperar um instantâneo final em falta",
        "Review source writers": "Rever as escritas da origem",
        "Restore and check the retained drill Environment": "Restaurar e verificar o ambiente de ensaio",
        "Read the isolated Environment services": "Ler os serviços do ambiente isolado",
        "Start the retained drill services": "Iniciar os serviços de ensaio mantidos",
        "Start this drill service": "Iniciar este serviço de ensaio",
        "Verify the exact source snapshot": "Verificar o instantâneo de origem exato",
        "Prepare restore into the isolated Environment": "Preparar o restauro no ambiente isolado",
        "Restore this recovery point": "Restaurar este ponto de recuperação",
        "Read current health and backup facts": "Ler o estado de saúde e das cópias",
        "Read Project readiness": "Ler a prontidão do projeto",
        "Read each selected backup Automation": "Ler cada automação de cópia escolhida",
        "Read the saved schedule and its next due time": "Ler o agendamento e a próxima data",
        "Read actual backup run summaries": "Ler os resumos das cópias feitas",
        "Check whether updates require a restart": "Verificar se as atualizações pedem reinício",
        "Restart when needed": "Reiniciar quando necessário",
        "Investigate the failed checks": "Investigar as verificações falhadas",
        "Review an active pull request": "Rever uma pull request ativa",
        "Choose the review composition": "Escolher a composição da revisão",
        "Standard review": "Revisão padrão",
        "Check dependencies": "Verificar as dependências",
        "Investigate the issue": "Investigar a issue",
        "File follow-up tasks": "Criar tarefas de seguimento",
        "Review with the selected steps": "Rever com os passos escolhidos",
        "Review the repository": "Rever o repositório",
        "Read the Task": "Ler a tarefa",
        "Start a work Session": "Iniciar uma sessão de trabalho",
        "Claim the Task": "Assumir a tarefa",
        "Work the claimed Task": "Trabalhar na tarefa assumida",
        "Fix the issue": "Corrigir o problema",
        "Get an independent review": "Obter uma revisão independente",
        "Push the feature branch": "Enviar o branch da funcionalidade",
        "Open a pull request": "Abrir uma pull request",
        "Investigate": "Investigar",
        "Watch CI": "Vigiar a CI",
        "Check the incident pull request": "Verificar a pull request do incidente",
        "Check CI status": "Verificar o estado da CI",
        "If nothing needs attention": "Se nada precisar de atenção",
        "Nothing to do": "Nada a fazer",
        "Investigate failing CI checks": "Investigar as verificações de CI falhadas",
        "Check Sentry regressions": "Verificar regressões do Sentry",
        "Triage Sentry regression": "Avaliar a regressão do Sentry",
        "Check deployment health": "Verificar a saúde da publicação",
        "Diagnose deployment health issue": "Diagnosticar o problema da publicação",
        "Check dependency advisories": "Verificar avisos de dependências",
        "Assess dependency advisories": "Avaliar os avisos de dependências",
        "Check flaky test runs": "Verificar testes instáveis",
        "Collect flaky-test evidence": "Reunir provas de testes instáveis",
        "Tell me the session is blocked": "Avisar-me que a sessão está bloqueada",
        "Read pending session requests": "Ler os pedidos pendentes da sessão",
        "If there is no triggering question": "Se não houver uma pergunta que o ative",
        "Nothing to triage": "Nada para avaliar",
        "Triage the pending question": "Avaliar a pergunta pendente",
        "If the classifier abstains": "Se a classificação se abstiver",
        "Record the classifier’s decision": "Registar a decisão da classificação",
        "Leave decision for the person": "Deixar a decisão à pessoa",
        "Abstained for human decision": "Abstenção: decide uma pessoa",
        "Answer within approval profile bounds": "Responder dentro do perfil de aprovação",
        "Classify arrived file urgency": "Classificar a urgência do ficheiro recebido",
        "If the file should be ignored": "Se o ficheiro deve ser ignorado",
        "Ignore arrived file": "Ignorar o ficheiro recebido",
        "Summarize the arrived file": "Resumir o ficheiro recebido",
        "Send arrived-file summary": "Enviar o resumo do ficheiro recebido",
        "Project readiness": "Prontidão do projeto",
        "Last started backup runs": "Últimas cópias iniciadas",
        "Enabled schedules and next due": "Agendamentos ativos e próximas datas",
        "Leave the Task for review": "Deixar a tarefa para revisão",
        "Release the Task claim": "Libertar a tarefa",
        "Check whether the Run opened a pull request": "Verificar se a execução abriu uma pull request",
        "Settle the Task claim": "Fechar a atribuição da tarefa",
        "Read the retained drill services after the check": "Ler os serviços de ensaio após a verificação",
        "Stop this drill service": "Parar este serviço de ensaio",
        "Stop the isolated Environment and retain its data": "Parar o ambiente isolado e manter os dados",
        "Check this recovery point": "Verificar este ponto de recuperação",
        "Check the result: {step}": "Verificar o resultado: {step}",
    },
} satisfies BundledContentTexts;
