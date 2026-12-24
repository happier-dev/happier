import type { BundledContentTexts } from './en';

export const bundledContentCa = {
    bundledPlugins: {
        backupDestinations: {
            name: "Destinacions de còpia de seguretat",
        },
        botTemplates: {
            name: "Plantilles de bots",
            description: "Bots a punt per fer servir, de Happier.",
        },
        cloudflareAiGateway: {
            description: "Fa servir Cloudflare AI Gateway amb un testimoni de la passarel·la del compte; per a Claude també fa servir la teva clau d’API d’Anthropic.",
        },
        customAcp: {
            name: "Agent ACP personalitzat",
        },
        deepseek: {
            description: "Fa servir models de DeepSeek amb agents compatibles amb Anthropic o OpenAI.",
        },
        deployCloudflare: {
            name: "Desplegaments a Cloudflare",
        },
        deploymentNeon: {
            name: "Desplegaments a Neon",
        },
        deploymentRailway: {
            name: "Bases de dades de Railway",
        },
        deploymentSupabase: {
            name: "Desplegaments a Supabase",
        },
        deploymentTemplates: {
            name: "Plantilles de desplegament",
        },
        kiro: {
            description: "Agent de programació Kiro.",
        },
        klipy: {
            description: "Troba i comparteix GIF de KLIPY amb un enllaç.",
        },
        langMarkdown: {
            description: "Enllaços, títols, referències i diagnòstics de Markdown a la màquina de l’espai de treball.",
        },
        langTypescript: {
            description: "Assistència per a TypeScript i JavaScript a la màquina de l’espai de treball.",
        },
        langWeb: {
            name: "Llenguatges web",
            description: "Assistència per a JSON, CSS, SCSS, Less i HTML a la màquina de l’espai de treball.",
        },
        lmstudio: {
            description: "Fa servir models servits localment per LM Studio 0.4.1 o posterior.",
        },
        machineRecipes: {
            name: "Receptes de màquina",
            description: "Programari a triar per configurar una màquina.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Actualitzacions de seguretat automàtiques",
                    description: "Aplica les actualitzacions de seguretat del sistema segons el calendari de la distribució, sense reiniciar automàticament.",
                },
                sshHardening: {
                    title: "Reforç de SSH",
                    description: "Accés d’administrador només amb clau, sense inici de sessió root ni reenviament. Es mantenen el port SSH i la política PAM del sistema.",
                },
                sshFail2ban: {
                    title: "Bloquejos de SSH",
                    description: "Vigila els inicis de sessió SSH fallits i els bloquejos repetits mentre SSH sigui públic. Revisa cada intent i cada termini.",
                },
                auditLogging: {
                    title: "Registre d’auditoria",
                    description: "Registra els canvis als comptes, a SSH i a les regles de sudo. Les regles d’auditoria existents es mantenen.",
                },
                boundedJournal: {
                    title: "Registre limitat",
                    description: "Conserva els registres del sistema dins de la mida que triïs.",
                },
                tailscaleServer: {
                    title: "Servidor Tailscale",
                    description: "Instal·la el paquet signat del fabricant, desconnecta el perfil actual i s’autentica amb la clau desada triada. Sense node de sortida ni rutes anunciades.",
                },
                dockerEngine: {
                    description: "Per a entorns aïllats es recomana Docker sense root. L’accés pel grup de Docker funciona, però gairebé equival a ser administrador.",
                },
                railpack: {
                    description: "Prepara compilacions a partir de repositoris en una màquina Linux amb Docker.",
                },
                cloudflared: {
                    description: "Crea URL de prova públics i temporals per als serveis d’aquesta màquina.",
                },
                coolify: {
                    description: "Desplega i gestiona les teves apps des del teu servidor.",
                },
                dokploy: {
                    description: "Desplega i gestiona les teves apps des del teu servidor.",
                },
                caddy: {
                    description: "Serveix les teves apps per HTTPS.",
                },
                coder: {
                    description: "Allotja un servidor Coder per als teus espais de desenvolupament.",
                },
                firewall: {
                    title: "Tallafoc",
                    description: "Bloqueja les connexions entrants als ports que deixis tancats.",
                },
                binfmtQemu: {
                    title: "Emulació de compilació",
                    description: "Compila per a altres arquitectures Linux en aquesta màquina. Les compilacions emulades són més lentes.",
                },
                backupReceiver: {
                    title: "Receptor de còpies de seguretat",
                    description: "Un accés privat on una altra màquina envia les seves còpies. Si el treus, es conserven totes les còpies.",
                },
                journalReader: {
                    title: "Llegir els registres del sistema",
                    description: "Permet que Happier llegeixi els registres del sistema d’aquesta màquina. Els agents no hi tenen accés directe. Reinicia Happier per activar-ho.",
                },
                installPackage: {
                    title: "Instal·lar un paquet pel nom",
                    description: "Qualsevol altra cosa, pel seu nom exacte a apt, dnf, Homebrew o WinGet.",
                },
                googleChrome: {
                    description: "El navegador per a agents que proven llocs i fan captures.",
                },
                fonts: {
                    title: "Tipus de lletra",
                    description: "Tipus de lletra perquè les captures i les pàgines es llegeixin bé.",
                },
                ffmpeg: {
                    description: "Enregistra, converteix i talla àudio i vídeo.",
                },
                virtualDisplay: {
                    title: "Pantalla virtual",
                    description: "Un escriptori per a bots que necessiten una pantalla. Només arrenca quan un la demana.",
                },
                browserBotV1: {
                    title: "Bot de navegador",
                    description: "Chrome i tipus de lletra, perquè un bot navegui i faci captures. Afegeix «Pantalla virtual» si necessita un escriptori.",
                },
                secureWebHostV1: {
                    title: "Servidor web segur",
                    description: "Actualitzacions de seguretat, SSH només amb clau i bloquejos, auditoria i registres limitats, Docker, Caddy i un tallafoc obert per a SSH i el web.",
                },
                privateBoxV1: {
                    title: "Màquina privada",
                    description: "Actualitzacions de seguretat, SSH només amb clau, registres limitats, Tailscale amb una clau desada que triïs i un tallafoc obert només per a SSH.",
                },
                productionWebServerV1: {
                    title: "Servidor web de producció",
                    description: "Configura Docker i Caddy en un servidor web segur. Afegeix Uptime Kuma des del catàleg d’apps si vols la teva pròpia monitorització.",
                },
            },
        },
        minimax: {
            description: "Fa servir models de MiniMax amb agents compatibles, pel punt d’accés global o el de la Xina.",
        },
        ollama: {
            description: "Connecta amb models locals d’Ollama i amb Ollama Cloud.",
        },
        onepassword: {
            description: "Vincula camps de secrets desats amb 1Password, els fa servir i prova les caixes fortes amb la CLI de 1Password en aquesta màquina.",
        },
        openaiModels: {
            description: "Fa servir models de l’API d’OpenAI amb una clau desada.",
        },
        openrouter: {
            description: "Fa servir models d’OpenRouter amb una connexió de proveïdor o una passarel·la gestionada.",
        },
        outboundNotify: {
            name: "Notificacions sortints",
            description: "Envia notificacions a ntfy, Teams Workflows, Mattermost, Gotify i Pushover.",
        },
        reviewCoderabbit: {
            name: "Motor de revisió CodeRabbit",
            description: "Fa servir CodeRabbit només per revisar codi.",
        },
        reviewDeepsec: {
            name: "Motor de revisió DeepSec",
            description: "Fa servir DeepSec per a revisions de codi i de seguretat.",
        },
        reviewPanels: {
            description: "Revisions de codi amb un o més revisors a la màquina seleccionada.",
        },
        reviewSlices: {
            description: "Revisa parts d’un repositori amb proves i es pot reprendre.",
        },
        scmGit: {
            name: "Control de versions amb Git",
            description: "Compatibilitat local amb Git, de Happier.",
            backend: "Repositoris Git locals.",
        },
        scmSapling: {
            name: "Control de versions amb Sapling",
            description: "Compatibilitat local amb Sapling, de Happier, amb funcions limitades i verificades.",
            backend: "Control de versions local amb Sapling.",
        },
        seoDataforseo: {
            description: "Llegeix mètriques de paraules clau, resultats de cerca i enllaços entrants amb les teves credencials de DataForSEO.",
            skills: {
                keywordResearch: "Fa servir Search Console i DataForSEO per prioritzar oportunitats de cerca d’un producte.",
            },
        },
        seo: {
            name: "SEO i creixement",
            description: "Rastreja llocs, revisa el SEO tècnic i mesura el rendiment a Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Rastreja un lloc després d’un desplegament",
                    description: "Compara el lloc amb l’últim rastreig correcte i avisa de regressions crítiques.",
                },
                seoDeployImpactLearning: {
                    title: "Aprèn dels últims desplegaments de SEO",
                    description: "Revisa les pàgines canviades entre 14 i 28 dies després del desplegament i desa conclusions editables.",
                },
            },
            skills: {
                seoGrowth: "Revisa un lloc i prioritza millores de SEO amb el rastreig i les dades de Search Console a Happier.",
                seoRegressions: "Troba l’origen d’una regressió de cerca després d’un desplegament i prepara una correcció verificada.",
                productMarketing: "Crea i manté el context de màrqueting compartit d’un repositori.",
            },
        },
        vercelAiGateway: {
            description: "Fa servir models de Vercel AI Gateway amb una sola connexió de proveïdor.",
        },
        zai: {
            description: "Fa servir models de Z.AI Coding Plan amb agents compatibles.",
        },
    },
    builtInSkills: {
        happier: "Fer servir Happier des d’aquesta sessió",
        deploy: "Preparar i publicar desplegaments, comprovar-ne el resultat i l’estat, o diagnosticar un desplegament fallit a Happier",
        workflows: "Crear o editar els teus fluxos de treball, executar-ne un una sola vegada, configurar activadors i ubicació, o diagnosticar i reparar una execució fallida a Happier",
        hatchPet: "Crear, reparar, validar i afegir una mascota animada a partir d’una idea o una imatge",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Vigila la disponibilitat dels teus llocs i serveis.",
            },
            healthchecks: {
                description: "Detecta quan una tasca programada deixa de donar senyals.",
            },
            ntfy: {
                description: "Executa un servei de notificacions push.",
            },
            chrome: {
                description: "Un navegador per provar llocs i fer captures.",
            },
            coolify: {
                description: "Desplega les teves apps des del teu servidor.",
            },
            dokploy: {
                description: "Desplega les teves apps des del teu servidor, amb Dokploy.",
            },
            playwrightMcp: {
                description: "Deixa que un agent recorri el teu lloc en un navegador real.",
                reason: "L’agent recorre el teu lloc mentre segueixes el mateix servidor de desenvolupament a la previsualització del navegador.",
            },
            webappTesting: {
                description: "Ensenya el teu agent a provar apps web locals.",
            },
            frontendDesign: {
                description: "Consells per dissenyar i crear interfícies web amb personalitat.",
            },
            goose: {
                description: "Prova un altre agent de programació de codi obert.",
            },
            mistralVibe: {
                description: "Prova l’agent de programació de Mistral.",
            },
            deepseekProvider: {
                description: "Connecta models de DeepSeek amb un agent compatible.",
            },
            ollamaProvider: {
                description: "Connecta amb models servits per Ollama.",
            },
            ollamaCloudProvider: {
                description: "Connecta amb models allotjats per Ollama amb una clau d’API d’Ollama.",
            },
            supabaseMcp: {
                description: "Dona a un agent eines per a un projecte de Supabase connectat.",
            },
            postgresBestPractices: {
                description: "Consells sobre esquemes, seguretat i consultes de Postgres, mantinguts per Supabase.",
            },
            sentryPlugin: {
                description: "Porta els errors de Sentry a «PR i incidències» de Happier.",
            },
            sentryMcp: {
                description: "Deixa que un agent consulti errors i incidències.",
            },
            glitchtip: {
                description: "Executa una app de seguiment d’errors al teu servidor.",
            },
            ffmpeg: {
                description: "Enregistra, converteix i talla àudio i vídeo.",
            },
            notoSans: {
                description: "Tipus de lletra per a subtítols i captures.",
            },
            python: {
                description: "Un entorn Python per als teus scripts de processament multimèdia.",
            },
            context7Plugin: {
                description: "Documentació actualitzada de biblioteques per al teu agent, d’Upstash.",
                reason: "La importació de plugins porta aquest plugin de Claude Code a tots els teus agents, amb el servidor MCP inclòs.",
            },
            codeReviewSkill: {
                description: "L’habilitat de revisió de codi de Matt Pocock per als teus agents.",
                reason: "Afegeix-la a les sessions que revisen les teves pull requests a Revisions.",
            },
            n8n: {
                description: "Automatitza fluxos en un servidor teu.",
                reason: "Desplegaments l’instal·la a la màquina que triïs i mostra cada servei abans d’arrencar.",
            },
            cline: {
                description: "Executa l’agent de programació Cline a les teves màquines.",
                reason: "Qualsevol agent ACP funciona a Happier al costat de Claude Code i Codex, a les teves màquines.",
            },
        },
        categories: {
            monitoring: {
                title: "Monitorització",
                description: "Assabenta’t quan un lloc o una tasca programada et necessiti.",
            },
            browserTesting: {
                title: "Proves al navegador",
                description: "Deixa que els agents obrin, provin i capturin el teu lloc.",
            },
            codingAgentsModels: {
                title: "Agents de programació i models",
                description: "Més agents, i més models per a ells.",
            },
            databases: {
                title: "Bases de dades",
                description: "Treballa amb les teves dades i obtén millors esquemes i consultes del teu agent.",
            },
            errorTracking: {
                title: "Seguiment d’errors",
                description: "Mira què s’ha trencat i deixa que un agent ho investigui.",
            },
            videoTools: {
                title: "Eines de vídeo",
                description: "El que necessita una màquina per enregistrar, subtitular i tallar vídeo.",
            },
        },
        jobs: {
            down: {
                title: "Saber quan cau el meu lloc",
                description: "Rep un avís quan alguna cosa deixi de respondre i deixa que un agent n’esbrini el motiu.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Vigilar llocs i tasques programades",
                    },
                    runANotificationService: {
                        title: "Executar un servei de notificacions",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Consultar errors durant una investigació",
                    },
                },
            },
            browser: {
                title: "Donar als agents un navegador real",
                description: "Un navegador, una eina MCP i una habilitat de proves per al web.",
                groups: {
                    browserSoftware: {
                        title: "Programari de navegador",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Deixar que un agent condueixi el navegador",
                    },
                    testALocalWebApp: {
                        title: "Provar una app web local",
                    },
                },
            },
            agent: {
                title: "Provar un altre agent de programació",
                description: "Afegeix un altre agent o connecta més models als que ja fas servir.",
                groups: {
                    codingAgents: {
                        title: "Agents de programació",
                    },
                    optionalModelConnections: {
                        title: "Connexions de models opcionals",
                        description: "Tria només un proveïdor compatible amb l’agent seleccionat.",
                    },
                },
            },
            db: {
                title: "Executar una base de dades i fer-ne còpies",
                description: "Executa Postgres, connecta un projecte de Supabase i deixa que el teu agent t’ajudi amb esquemes i consultes.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Executar Postgres i fer-ne còpies",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Consultar un projecte de Supabase connectat",
                    },
                    designAndTunePostgres: {
                        title: "Dissenyar i afinar Postgres",
                    },
                },
            },
            errors: {
                title: "Seguir els errors de la meva app",
                description: "Porta els errors a Happier, deixa que un agent els revisi o executa una app de seguiment d’errors.",
                groups: {
                    errorsInHappier: {
                        title: "Errors a Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Errors que un agent pot revisar",
                    },
                    runAnErrortrackingApp: {
                        title: "Executar una app de seguiment d’errors",
                    },
                },
            },
            media: {
                title: "Enregistrar i editar vídeo",
                description: "Tot el que necessita una màquina per enregistrar, subtitular i tallar vídeo.",
                groups: {
                    recordAndEditMedia: {
                        title: "Enregistrar i editar contingut multimèdia",
                    },
                    renderCaptions: {
                        title: "Generar subtítols",
                    },
                    runMediaprocessingScripts: {
                        title: "Executar scripts de processament multimèdia",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Respon a la sol·licitud",
        "Find the pull request in PRs & Issues": "Troba la pull request a PR i incidències",
        "Read the connected source": "Llegeix la font connectada",
        "Read the pull request head": "Llegeix l’estat de la pull request",
        "Prepare the selected pull request": "Prepara la pull request triada",
        "Quick review": "Revisió ràpida",
        "For each file": "Per a cada fitxer",
        "Analyze the file": "Analitza el fitxer",
        "Review the analysis": "Revisa l’anàlisi",
        "Repeat until it passes": "Repeteix fins que passi",
        "Repair the task": "Repara la tasca",
        "Check the fix": "Comprova la correcció",
        "Review the last fix": "Revisa l’última correcció",
        "Classify the issue": "Classifica la incidència",
        "If this is a bug": "Si és un error",
        "Fix the bug": "Corregeix l’error",
        "Draft a reply": "Redacta una resposta",
        "Prepare the morning digest": "Prepara el resum del matí",
        "Tell me about it": "Avisa’m",
        "Deploy the exact commit": "Desplega aquell commit exacte",
        "Tell me the agent needs input": "Avisa’m que l’agent necessita resposta",
        "Summarize this session": "Resumeix aquesta sessió",
        "Memory upkeep": "Manteniment de la memòria",
        "Install dependencies in a new worktree": "Instal·la dependències en un worktree nou",
        "Run the tests": "Executa les proves",
        "Read the deployed service drift": "Llegeix les diferències del servei desplegat",
        "Run the service job": "Executa la feina del servei",
        "Verify the exact backup snapshot": "Verifica aquella instantània exacta",
        "Read the current backup target": "Llegeix la destinació de còpia actual",
        "Back up the configured data": "Copia les dades configurades",
        "Verify every returned snapshot": "Verifica cada instantània retornada",
        "Verify this backup snapshot": "Verifica aquesta instantània",
        "Apply the chosen retention policy": "Aplica la retenció triada",
        "Read the Environment Domains": "Llegeix els dominis de l’entorn",
        "Move this stateless app without Domains": "Mou aquesta app sense estat ni dominis",
        "Select the destination and retain the source": "Tria la destinació i conserva l’origen",
        "Prepare destination reference grants": "Prepara els accessos de la destinació",
        "Deploy the exact source receipt revision": "Desplega la revisió exacta de l’origen",
        "Verify the settled destination": "Verifica la destinació ja estable",
        "Read the destination primary service": "Llegeix el servei principal de la destinació",
        "Verify the observed destination service": "Verifica el servei de destinació observat",
        "Check the destination health once": "Comprova un cop la salut de la destinació",
        "Retire the source only after current healthy evidence": "Retira l’origen només amb prova de bona salut",
        "Retire only the replaced Machine and retain its data": "Retira només la màquina substituïda i conserva les dades",
        "Detach the source after teardown proof": "Separa l’origen després de provar el desmuntatge",
        "Read the source link after teardown": "Llegeix l’enllaç de l’origen després del desmuntatge",
        "Find the exact retained source link": "Troba l’enllaç conservat de l’origen",
        "Detach the reviewed source link": "Separa l’enllaç revisat de l’origen",
        "Complete Move with source teardown proof": "Acaba el trasllat amb prova del desmuntatge",
        "Source retained": "Origen conservat",
        "Use every reviewed writer slot": "Fes servir cada lloc d’escriptura revisat",
        "Seal the source backup credential for the destination Machine": "Segella l’accés a la còpia per a la màquina de destinació",
        "Quiesce this source writer": "Atura les escriptures d’aquest origen",
        "Observe this source writer stopped": "Comprova que l’origen ja no escriu",
        "Capture the final backup with source writes quiesced": "Fes la còpia final amb les escriptures aturades",
        "Restore only the reviewed final data source": "Restaura només l’origen final revisat",
        "Select the reviewed backup source": "Tria l’origen de còpia revisat",
        "Verify the exact final snapshot": "Verifica la instantània final exacta",
        "Resume source": "Reprèn l’origen",
        "Resume this source writer": "Reprèn les escriptures d’aquest origen",
        "Observe source writer running": "Comprova que l’origen torna a escriure",
        "Check source recovery": "Comprova la recuperació de l’origen",
        "Needs decision": "Cal una decisió",
        "Prepare the destination restore": "Prepara la restauració a la destinació",
        "Restore the verified final snapshot": "Restaura la instantània final verificada",
        "Read the exact destination service": "Llegeix el servei de destinació exacte",
        "Verify current serving health": "Verifica la salut actual del servei",
        "Accept the restore without its integrity check": "Accepta la restauració sense control d’integritat",
        "Apply the reviewed Connect and definition change": "Aplica el canvi revisat de Connect i la definició",
        "Deploy the app against the restored data": "Desplega l’app amb les dades restaurades",
        "Retire only explicitly reviewed source resources": "Retira només els recursos revisats de l’origen",
        "Check whether the Action returned a result": "Comprova si l’Action ha tornat un resultat",
        "Ignore another backup source": "Ignora un altre origen de còpia",
        "Recover a missing final source snapshot": "Recupera una instantània final que falta",
        "Review source writers": "Revisa les escriptures de l’origen",
        "Restore and check the retained drill Environment": "Restaura i comprova l’entorn de simulacre",
        "Read the isolated Environment services": "Llegeix els serveis de l’entorn aïllat",
        "Start the retained drill services": "Inicia els serveis de simulacre conservats",
        "Start this drill service": "Inicia aquest servei de simulacre",
        "Verify the exact source snapshot": "Verifica la instantània d’origen exacta",
        "Prepare restore into the isolated Environment": "Prepara la restauració a l’entorn aïllat",
        "Restore this recovery point": "Restaura aquest punt de recuperació",
        "Read current health and backup facts": "Llegeix l’estat de salut i de les còpies",
        "Read Project readiness": "Llegeix la preparació del projecte",
        "Read each selected backup Automation": "Llegeix cada automatització de còpia triada",
        "Read the saved schedule and its next due time": "Llegeix la programació i la pròxima data",
        "Read actual backup run summaries": "Llegeix els resums de les còpies fetes",
        "Check whether updates require a restart": "Comprova si les actualitzacions demanen reinici",
        "Restart when needed": "Reinicia quan calgui",
        "Investigate the failed checks": "Investiga les comprovacions fallides",
        "Review an active pull request": "Revisa una pull request activa",
        "Choose the review composition": "Tria la composició de la revisió",
        "Standard review": "Revisió estàndard",
        "Check dependencies": "Comprova les dependències",
        "Investigate the issue": "Investiga la incidència",
        "File follow-up tasks": "Crea tasques de seguiment",
        "Review with the selected steps": "Revisa amb els passos triats",
        "Review the repository": "Revisa el repositori",
        "Read the Task": "Llegeix la tasca",
        "Start a work Session": "Inicia una sessió de treball",
        "Claim the Task": "Assumeix la tasca",
        "Work the claimed Task": "Treballa en la tasca assumida",
        "Fix the issue": "Corregeix el problema",
        "Get an independent review": "Demana una revisió independent",
        "Push the feature branch": "Envia la branca de la funció",
        "Open a pull request": "Obre una pull request",
        "Investigate": "Investiga",
        "Watch CI": "Vigila la CI",
        "Check the incident pull request": "Comprova la pull request de l’incident",
        "Check CI status": "Comprova l’estat de la CI",
        "If nothing needs attention": "Si res no demana atenció",
        "Nothing to do": "Res a fer",
        "Investigate failing CI checks": "Investiga les comprovacions de CI fallides",
        "Check Sentry regressions": "Comprova regressions de Sentry",
        "Triage Sentry regression": "Classifica la regressió de Sentry",
        "Check deployment health": "Comprova la salut del desplegament",
        "Diagnose deployment health issue": "Diagnostica el problema del desplegament",
        "Check dependency advisories": "Comprova avisos de dependències",
        "Assess dependency advisories": "Valora els avisos de dependències",
        "Check flaky test runs": "Comprova proves inestables",
        "Collect flaky-test evidence": "Reuneix dades de proves inestables",
        "Tell me the session is blocked": "Avisa’m que la sessió està bloquejada",
        "Read pending session requests": "Llegeix les sol·licituds pendents de la sessió",
        "If there is no triggering question": "Si no hi ha cap pregunta que ho activi",
        "Nothing to triage": "Res a classificar",
        "Triage the pending question": "Classifica la pregunta pendent",
        "If the classifier abstains": "Si la classificació s’absté",
        "Record the classifier’s decision": "Anota la decisió de la classificació",
        "Leave decision for the person": "Deixa la decisió a la persona",
        "Abstained for human decision": "Abstenció: decideix una persona",
        "Answer within approval profile bounds": "Respon dins del perfil d’aprovació",
        "Classify arrived file urgency": "Classifica la urgència del fitxer rebut",
        "If the file should be ignored": "Si cal ignorar el fitxer",
        "Ignore arrived file": "Ignora el fitxer rebut",
        "Summarize the arrived file": "Resumeix el fitxer rebut",
        "Send arrived-file summary": "Envia el resum del fitxer rebut",
        "Project readiness": "Preparació del projecte",
        "Last started backup runs": "Últimes còpies iniciades",
        "Enabled schedules and next due": "Programacions actives i pròximes dates",
        "Leave the Task for review": "Deixa la tasca per revisar",
        "Release the Task claim": "Allibera la tasca",
        "Check whether the Run opened a pull request": "Comprova si l’execució ha obert una pull request",
        "Settle the Task claim": "Tanca l’assignació de la tasca",
        "Read the retained drill services after the check": "Llegeix els serveis de simulacre després de la comprovació",
        "Stop this drill service": "Atura aquest servei de simulacre",
        "Stop the isolated Environment and retain its data": "Atura l’entorn aïllat i conserva les dades",
        "Check this recovery point": "Comprova aquest punt de recuperació",
        "Check the result: {step}": "Comprova el resultat: {step}",
    },
} satisfies BundledContentTexts;
