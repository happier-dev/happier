import type { BundledContentTexts } from './en';

export const bundledContentIt = {
    bundledPlugins: {
        backupDestinations: {
            name: "Destinazioni di backup",
        },
        botTemplates: {
            name: "Modelli di bot",
            description: "Bot pronti all’uso, da Happier.",
        },
        cloudflareAiGateway: {
            description: "Usa Cloudflare AI Gateway con un token del gateway dell’account; per Claude serve anche la tua chiave API Anthropic.",
        },
        customAcp: {
            name: "Agente ACP personalizzato",
        },
        deepseek: {
            description: "Usa i modelli DeepSeek con agenti compatibili con Anthropic o OpenAI.",
        },
        deployCloudflare: {
            name: "Distribuzioni Cloudflare",
        },
        deploymentNeon: {
            name: "Distribuzioni Neon",
        },
        deploymentRailway: {
            name: "Database Railway",
        },
        deploymentSupabase: {
            name: "Distribuzioni Supabase",
        },
        deploymentTemplates: {
            name: "Modelli di distribuzione",
        },
        kiro: {
            description: "Agente di programmazione Kiro.",
        },
        klipy: {
            description: "Trova e condividi GIF di KLIPY tramite link.",
        },
        langMarkdown: {
            description: "Link, titoli, riferimenti e diagnostica Markdown sulla macchina dello spazio di lavoro.",
        },
        langTypescript: {
            description: "Assistenza per TypeScript e JavaScript sulla macchina dello spazio di lavoro.",
        },
        langWeb: {
            name: "Linguaggi web",
            description: "Assistenza per JSON, CSS, SCSS, Less e HTML sulla macchina dello spazio di lavoro.",
        },
        lmstudio: {
            description: "Usa i modelli serviti in locale da LM Studio 0.4.1 o successivo.",
        },
        machineRecipes: {
            name: "Ricette per macchine",
            description: "Software da scegliere quando configuri una macchina.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Aggiornamenti di sicurezza automatici",
                    description: "Applica gli aggiornamenti di sicurezza del sistema secondo i tempi della distribuzione, senza riavvii automatici.",
                },
                sshHardening: {
                    title: "Protezione di SSH",
                    description: "Accesso amministratore solo con chiave, senza login root né inoltro. La porta SSH e i criteri PAM del sistema restano invariati.",
                },
                sshFail2ban: {
                    title: "Blocchi SSH",
                    description: "Controlla gli accessi SSH falliti e i blocchi ripetuti finché SSH è pubblico. Verifica ogni tentativo e intervallo.",
                },
                auditLogging: {
                    title: "Registro di audit",
                    description: "Registra le modifiche ad account, SSH e regole sudo. Le regole di audit esistenti restano attive.",
                },
                boundedJournal: {
                    title: "Registro limitato",
                    description: "Conserva i log di sistema entro la dimensione che scegli.",
                },
                tailscaleServer: {
                    title: "Server Tailscale",
                    description: "Installa il pacchetto firmato del produttore, disconnette il profilo attuale e si autentica con la chiave salvata scelta. Nessun exit node né route annunciate.",
                },
                dockerEngine: {
                    description: "Per le sandbox si consiglia Docker senza root. L’accesso tramite il gruppo Docker funziona, ma equivale quasi ai poteri di amministratore.",
                },
                railpack: {
                    description: "Prepara build dai repository su una macchina Linux con Docker.",
                },
                cloudflared: {
                    description: "Crea URL di prova pubblici e temporanei per i servizi di questa macchina.",
                },
                coolify: {
                    description: "Distribuisci e gestisci le tue app dal tuo server.",
                },
                dokploy: {
                    description: "Distribuisci e gestisci le tue app dal tuo server.",
                },
                caddy: {
                    description: "Serve le tue app tramite HTTPS.",
                },
                coder: {
                    description: "Ospita un server Coder per i tuoi spazi di sviluppo.",
                },
                firewall: {
                    title: "Firewall",
                    description: "Blocca le connessioni in entrata sulle porte che lasci chiuse.",
                },
                binfmtQemu: {
                    title: "Emulazione delle build",
                    description: "Compila per altre architetture Linux su questa macchina. Le build emulate sono più lente.",
                },
                backupReceiver: {
                    title: "Ricevitore di backup",
                    description: "Un accesso privato a cui un’altra macchina invia i suoi backup. Se lo rimuovi, tutti i backup restano.",
                },
                journalReader: {
                    title: "Leggere i log di sistema",
                    description: "Consente a Happier di leggere i log di sistema di questa macchina. Gli agenti non hanno accesso diretto. Riavvia Happier per attivarlo.",
                },
                installPackage: {
                    title: "Installa un pacchetto per nome",
                    description: "Qualsiasi altra cosa, con il nome esatto in apt, dnf, Homebrew o WinGet.",
                },
                googleChrome: {
                    description: "Il browser per gli agenti che provano siti e fanno screenshot.",
                },
                fonts: {
                    title: "Font",
                    description: "Font per rendere ben leggibili screenshot e pagine.",
                },
                ffmpeg: {
                    description: "Registra, converte e taglia audio e video.",
                },
                virtualDisplay: {
                    title: "Schermo virtuale",
                    description: "Un desktop per i bot che hanno bisogno di uno schermo. Si avvia solo quando uno lo richiede.",
                },
                browserBotV1: {
                    title: "Bot del browser",
                    description: "Chrome e font, così un bot può navigare e fare screenshot. Aggiungi «Schermo virtuale» se gli serve un desktop.",
                },
                secureWebHostV1: {
                    title: "Server web sicuro",
                    description: "Aggiornamenti di sicurezza, SSH solo con chiave e blocchi, audit e log limitati, Docker, Caddy e un firewall aperto per SSH e web.",
                },
                privateBoxV1: {
                    title: "Macchina privata",
                    description: "Aggiornamenti di sicurezza, SSH solo con chiave, log limitati, Tailscale con una chiave salvata a tua scelta e un firewall aperto solo per SSH.",
                },
                productionWebServerV1: {
                    title: "Server web di produzione",
                    description: "Configura Docker e Caddy su un server web sicuro. Aggiungi Uptime Kuma dal catalogo app per il tuo monitoraggio.",
                },
            },
        },
        minimax: {
            description: "Usa i modelli MiniMax con agenti compatibili, dall’endpoint globale o da quello cinese.",
        },
        ollama: {
            description: "Si collega ai modelli Ollama locali e a Ollama Cloud.",
        },
        onepassword: {
            description: "Collega i campi dei segreti salvati a 1Password, li usa e prova le casseforti con la CLI 1Password su questa macchina.",
        },
        openaiModels: {
            description: "Usa i modelli dell’API OpenAI con una chiave salvata.",
        },
        openrouter: {
            description: "Usa i modelli OpenRouter con una connessione al fornitore o un gateway gestito.",
        },
        outboundNotify: {
            name: "Notifiche in uscita",
            description: "Invia notifiche a ntfy, Teams Workflows, Mattermost, Gotify e Pushover.",
        },
        reviewCoderabbit: {
            name: "Motore di revisione CodeRabbit",
            description: "Usa CodeRabbit solo per rivedere il codice.",
        },
        reviewDeepsec: {
            name: "Motore di revisione DeepSec",
            description: "Usa DeepSec per revisioni del codice e della sicurezza.",
        },
        reviewPanels: {
            description: "Revisioni del codice con uno o più revisori sulla macchina selezionata.",
        },
        reviewSlices: {
            description: "Rivede parti di un repository con prove e può riprendere da dove si era fermato.",
        },
        scmGit: {
            name: "Controllo versione con Git",
            description: "Supporto locale per Git di Happier.",
            backend: "Repository Git locali.",
        },
        scmSapling: {
            name: "Controllo versione con Sapling",
            description: "Supporto locale per Sapling di Happier, con funzioni limitate e verificate.",
            backend: "Controllo versione locale con Sapling.",
        },
        seoDataforseo: {
            description: "Legge metriche delle parole chiave, risultati di ricerca e backlink con le tue credenziali DataForSEO.",
            skills: {
                keywordResearch: "Usa Search Console e DataForSEO per dare priorità alle opportunità di ricerca di un prodotto.",
            },
        },
        seo: {
            name: "SEO e crescita",
            description: "Scansiona siti, verifica la SEO tecnica e misura le prestazioni in Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Scansiona un sito dopo una distribuzione",
                    description: "Confronta il sito con l’ultima scansione riuscita e avvisa delle regressioni critiche.",
                },
                seoDeployImpactLearning: {
                    title: "Impara dalle ultime distribuzioni SEO",
                    description: "Rivede le pagine modificate da 14 a 28 giorni dopo la distribuzione e salva conclusioni modificabili.",
                },
            },
            skills: {
                seoGrowth: "Verifica un sito e ordina i miglioramenti SEO in base alla scansione e ai dati di Search Console in Happier.",
                seoRegressions: "Risale a una regressione nella ricerca dopo una distribuzione e prepara una correzione verificata.",
                productMarketing: "Crea e mantiene il contesto di marketing condiviso di un repository.",
            },
        },
        vercelAiGateway: {
            description: "Usa i modelli Vercel AI Gateway con un’unica connessione al fornitore.",
        },
        zai: {
            description: "Usa i modelli Z.AI Coding Plan con agenti compatibili.",
        },
    },
    builtInSkills: {
        happier: "Usare Happier da questa sessione",
        deploy: "Preparare e pubblicare distribuzioni, verificarne risultato e stato, o diagnosticare una distribuzione fallita in Happier",
        workflows: "Creare o modificare i tuoi flussi di lavoro, eseguirne uno una sola volta, configurare attivatori e posizione, o diagnosticare e riparare un’esecuzione fallita in Happier",
        hatchPet: "Creare, riparare, verificare e aggiungere un animaletto animato da un’idea o da un’immagine",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Controlla la disponibilità dei tuoi siti e servizi.",
            },
            healthchecks: {
                description: "Si accorge quando un’attività pianificata smette di farsi viva.",
            },
            ntfy: {
                description: "Esegue un servizio di notifiche push.",
            },
            chrome: {
                description: "Un browser per provare siti e fare screenshot.",
            },
            coolify: {
                description: "Distribuisci le tue app dal tuo server.",
            },
            dokploy: {
                description: "Distribuisci le tue app dal tuo server, con Dokploy.",
            },
            playwrightMcp: {
                description: "Lascia che un agente navighi il tuo sito in un vero browser.",
                reason: "L’agente naviga il tuo sito mentre segui lo stesso server di sviluppo nell’anteprima del browser.",
            },
            webappTesting: {
                description: "Insegna al tuo agente a provare app web locali.",
            },
            frontendDesign: {
                description: "Consigli per progettare e creare interfacce web con carattere.",
            },
            goose: {
                description: "Prova un altro agente di programmazione open source.",
            },
            mistralVibe: {
                description: "Prova l’agente di programmazione di Mistral.",
            },
            deepseekProvider: {
                description: "Collega i modelli DeepSeek a un agente compatibile.",
            },
            ollamaProvider: {
                description: "Si collega ai modelli serviti da Ollama.",
            },
            ollamaCloudProvider: {
                description: "Si collega ai modelli ospitati da Ollama con una chiave API Ollama.",
            },
            supabaseMcp: {
                description: "Dà a un agente strumenti per un progetto Supabase collegato.",
            },
            postgresBestPractices: {
                description: "Consigli su schemi, sicurezza e query Postgres, curati da Supabase.",
            },
            sentryPlugin: {
                description: "Porta gli errori di Sentry in «PR e issue» di Happier.",
            },
            sentryMcp: {
                description: "Lascia che un agente consulti errori e issue.",
            },
            glitchtip: {
                description: "Esegue un’app di monitoraggio degli errori sul tuo server.",
            },
            ffmpeg: {
                description: "Registra, converte e taglia audio e video.",
            },
            notoSans: {
                description: "Font per sottotitoli e screenshot.",
            },
            python: {
                description: "Un ambiente Python per i tuoi script di elaborazione multimediale.",
            },
            context7Plugin: {
                description: "Documentazione aggiornata delle librerie per il tuo agente, da Upstash.",
                reason: "L’importazione dei plugin porta questo plugin di Claude Code a tutti i tuoi agenti, server MCP incluso.",
            },
            codeReviewSkill: {
                description: "L’abilità di revisione del codice di Matt Pocock per i tuoi agenti.",
                reason: "Aggiungila alle sessioni che rivedono le tue pull request in Revisioni.",
            },
            n8n: {
                description: "Automatizza flussi su un server tuo.",
                reason: "Distribuzioni lo installa sulla macchina che scegli e mostra ogni servizio prima dell’avvio.",
            },
            cline: {
                description: "Esegui l’agente di programmazione Cline sulle tue macchine.",
                reason: "Qualsiasi agente ACP funziona in Happier accanto a Claude Code e Codex, sulle tue macchine.",
            },
        },
        categories: {
            monitoring: {
                title: "Monitoraggio",
                description: "Scopri quando un sito o un’attività pianificata ha bisogno di te.",
            },
            browserTesting: {
                title: "Test nel browser",
                description: "Lascia che gli agenti aprano, provino e fotografino il tuo sito.",
            },
            codingAgentsModels: {
                title: "Agenti di programmazione e modelli",
                description: "Più agenti, e più modelli per loro.",
            },
            databases: {
                title: "Database",
                description: "Lavora con i tuoi dati e ottieni schemi e query migliori dal tuo agente.",
            },
            errorTracking: {
                title: "Monitoraggio degli errori",
                description: "Guarda cosa si è rotto e lascia che un agente indaghi.",
            },
            videoTools: {
                title: "Strumenti video",
                description: "Ciò che serve a una macchina per registrare, sottotitolare e tagliare video.",
            },
        },
        jobs: {
            down: {
                title: "Sapere quando il mio sito non funziona",
                description: "Ricevi un avviso quando qualcosa smette di rispondere e lascia che un agente cerchi il motivo.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Controllare siti e attività pianificate",
                    },
                    runANotificationService: {
                        title: "Eseguire un servizio di notifiche",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Consultare gli errori durante un’indagine",
                    },
                },
            },
            browser: {
                title: "Dare agli agenti un vero browser",
                description: "Un browser, uno strumento MCP e un’abilità di test per il web.",
                groups: {
                    browserSoftware: {
                        title: "Software del browser",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Lasciare che un agente guidi il browser",
                    },
                    testALocalWebApp: {
                        title: "Provare un’app web locale",
                    },
                },
            },
            agent: {
                title: "Provare un altro agente di programmazione",
                description: "Aggiungi un altro agente o collega più modelli a quelli che usi.",
                groups: {
                    codingAgents: {
                        title: "Agenti di programmazione",
                    },
                    optionalModelConnections: {
                        title: "Connessioni ai modelli facoltative",
                        description: "Scegli solo un fornitore supportato dall’agente selezionato.",
                    },
                },
            },
            db: {
                title: "Eseguire un database e farne il backup",
                description: "Esegui Postgres, collega un progetto Supabase e lascia che il tuo agente aiuti con schemi e query.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Eseguire Postgres e farne il backup",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Consultare un progetto Supabase collegato",
                    },
                    designAndTunePostgres: {
                        title: "Progettare e ottimizzare Postgres",
                    },
                },
            },
            errors: {
                title: "Seguire gli errori della mia app",
                description: "Porta gli errori in Happier, falli esaminare da un agente o esegui un’app di monitoraggio degli errori.",
                groups: {
                    errorsInHappier: {
                        title: "Errori in Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Errori che un agente può esaminare",
                    },
                    runAnErrortrackingApp: {
                        title: "Eseguire un’app di monitoraggio degli errori",
                    },
                },
            },
            media: {
                title: "Registrare e modificare video",
                description: "Tutto ciò che serve a una macchina per registrare, sottotitolare e tagliare video.",
                groups: {
                    recordAndEditMedia: {
                        title: "Registrare e modificare contenuti multimediali",
                    },
                    renderCaptions: {
                        title: "Generare sottotitoli",
                    },
                    runMediaprocessingScripts: {
                        title: "Eseguire script di elaborazione multimediale",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Rispondi alla richiesta",
        "Find the pull request in PRs & Issues": "Trova la pull request in PR e issue",
        "Read the connected source": "Leggi la fonte collegata",
        "Read the pull request head": "Leggi la testa della pull request",
        "Prepare the selected pull request": "Prepara la pull request scelta",
        "Quick review": "Revisione rapida",
        "For each file": "Per ogni file",
        "Analyze the file": "Analizza il file",
        "Review the analysis": "Rivedi l’analisi",
        "Repeat until it passes": "Ripeti finché non riesce",
        "Repair the task": "Ripara l’attività",
        "Check the fix": "Controlla la correzione",
        "Review the last fix": "Rivedi l’ultima correzione",
        "Classify the issue": "Classifica l’issue",
        "If this is a bug": "Se è un bug",
        "Fix the bug": "Correggi il bug",
        "Draft a reply": "Scrivi una risposta",
        "Prepare the morning digest": "Prepara il riepilogo del mattino",
        "Tell me about it": "Avvisami",
        "Deploy the exact commit": "Distribuisci esattamente quel commit",
        "Tell me the agent needs input": "Dimmi che l’agente aspetta una risposta",
        "Summarize this session": "Riassumi questa sessione",
        "Memory upkeep": "Cura della memoria",
        "Install dependencies in a new worktree": "Installa le dipendenze in un nuovo worktree",
        "Run the tests": "Esegui i test",
        "Read the deployed service drift": "Leggi le differenze del servizio distribuito",
        "Run the service job": "Esegui il job del servizio",
        "Verify the exact backup snapshot": "Verifica quello snapshot di backup preciso",
        "Read the current backup target": "Leggi la destinazione di backup attuale",
        "Back up the configured data": "Esegui il backup dei dati configurati",
        "Verify every returned snapshot": "Verifica ogni snapshot restituito",
        "Verify this backup snapshot": "Verifica questo snapshot di backup",
        "Apply the chosen retention policy": "Applica la conservazione scelta",
        "Read the Environment Domains": "Leggi i domini dell’ambiente",
        "Move this stateless app without Domains": "Sposta questa app senza stato né domini",
        "Select the destination and retain the source": "Scegli la destinazione e conserva l’origine",
        "Prepare destination reference grants": "Prepara gli accessi della destinazione",
        "Deploy the exact source receipt revision": "Distribuisci la revisione esatta dell’origine",
        "Verify the settled destination": "Verifica la destinazione stabilizzata",
        "Read the destination primary service": "Leggi il servizio principale della destinazione",
        "Verify the observed destination service": "Verifica il servizio di destinazione osservato",
        "Check the destination health once": "Controlla una volta la salute della destinazione",
        "Retire the source only after current healthy evidence": "Ritira l’origine solo con prova di buona salute",
        "Retire only the replaced Machine and retain its data": "Ritira solo la macchina sostituita e conserva i dati",
        "Detach the source after teardown proof": "Scollega l’origine dopo la prova di smontaggio",
        "Read the source link after teardown": "Leggi il collegamento dell’origine dopo lo smontaggio",
        "Find the exact retained source link": "Trova il collegamento conservato dell’origine",
        "Detach the reviewed source link": "Scollega il collegamento rivisto dell’origine",
        "Complete Move with source teardown proof": "Completa lo spostamento con prova di smontaggio",
        "Source retained": "Origine conservata",
        "Use every reviewed writer slot": "Usa ogni posto di scrittura rivisto",
        "Seal the source backup credential for the destination Machine": "Sigilla l’accesso al backup per la macchina di destinazione",
        "Quiesce this source writer": "Sospendi le scritture di questa origine",
        "Observe this source writer stopped": "Verifica che l’origine non scriva più",
        "Capture the final backup with source writes quiesced": "Fai il backup finale con le scritture sospese",
        "Restore only the reviewed final data source": "Ripristina solo l’origine finale rivista",
        "Select the reviewed backup source": "Scegli l’origine di backup rivista",
        "Verify the exact final snapshot": "Verifica lo snapshot finale preciso",
        "Resume source": "Riprendi l’origine",
        "Resume this source writer": "Riprendi le scritture di questa origine",
        "Observe source writer running": "Verifica che l’origine scriva di nuovo",
        "Check source recovery": "Controlla la ripresa dell’origine",
        "Needs decision": "Serve una decisione",
        "Prepare the destination restore": "Prepara il ripristino nella destinazione",
        "Restore the verified final snapshot": "Ripristina lo snapshot finale verificato",
        "Read the exact destination service": "Leggi il servizio di destinazione preciso",
        "Verify current serving health": "Verifica la salute attuale del servizio",
        "Accept the restore without its integrity check": "Accetta il ripristino senza controllo di integrità",
        "Apply the reviewed Connect and definition change": "Applica la modifica rivista a Connect e definizione",
        "Deploy the app against the restored data": "Distribuisci l’app sui dati ripristinati",
        "Retire only explicitly reviewed source resources": "Ritira solo le risorse dell’origine riviste",
        "Check whether the Action returned a result": "Controlla se l’Action ha dato un risultato",
        "Ignore another backup source": "Ignora un’altra origine di backup",
        "Recover a missing final source snapshot": "Recupera uno snapshot finale mancante",
        "Review source writers": "Rivedi le scritture dell’origine",
        "Restore and check the retained drill Environment": "Ripristina e controlla l’ambiente di prova",
        "Read the isolated Environment services": "Leggi i servizi dell’ambiente isolato",
        "Start the retained drill services": "Avvia i servizi di prova conservati",
        "Start this drill service": "Avvia questo servizio di prova",
        "Verify the exact source snapshot": "Verifica lo snapshot di origine preciso",
        "Prepare restore into the isolated Environment": "Prepara il ripristino nell’ambiente isolato",
        "Restore this recovery point": "Ripristina questo punto di recupero",
        "Read current health and backup facts": "Leggi lo stato di salute e dei backup",
        "Read Project readiness": "Leggi la preparazione del progetto",
        "Read each selected backup Automation": "Leggi ogni automazione di backup scelta",
        "Read the saved schedule and its next due time": "Leggi la pianificazione e la prossima scadenza",
        "Read actual backup run summaries": "Leggi i riepiloghi dei backup eseguiti",
        "Check whether updates require a restart": "Controlla se gli aggiornamenti richiedono un riavvio",
        "Restart when needed": "Riavvia quando serve",
        "Investigate the failed checks": "Indaga sui controlli falliti",
        "Review an active pull request": "Rivedi una pull request attiva",
        "Choose the review composition": "Scegli la composizione della revisione",
        "Standard review": "Revisione standard",
        "Check dependencies": "Controlla le dipendenze",
        "Investigate the issue": "Indaga sull’issue",
        "File follow-up tasks": "Crea le attività successive",
        "Review with the selected steps": "Rivedi con i passaggi scelti",
        "Review the repository": "Rivedi il repository",
        "Read the Task": "Leggi l’attività",
        "Start a work Session": "Avvia una sessione di lavoro",
        "Claim the Task": "Prendi in carico l’attività",
        "Work the claimed Task": "Lavora sull’attività presa in carico",
        "Fix the issue": "Risolvi il problema",
        "Get an independent review": "Ottieni una revisione indipendente",
        "Push the feature branch": "Invia il branch della funzione",
        "Open a pull request": "Apri una pull request",
        "Investigate": "Indaga",
        "Watch CI": "Osserva la CI",
        "Check the incident pull request": "Controlla la pull request dell’incidente",
        "Check CI status": "Controlla lo stato della CI",
        "If nothing needs attention": "Se nulla richiede attenzione",
        "Nothing to do": "Niente da fare",
        "Investigate failing CI checks": "Indaga sui controlli CI falliti",
        "Check Sentry regressions": "Controlla le regressioni di Sentry",
        "Triage Sentry regression": "Valuta la regressione di Sentry",
        "Check deployment health": "Controlla la salute della distribuzione",
        "Diagnose deployment health issue": "Diagnostica il problema della distribuzione",
        "Check dependency advisories": "Controlla gli avvisi sulle dipendenze",
        "Assess dependency advisories": "Valuta gli avvisi sulle dipendenze",
        "Check flaky test runs": "Controlla i test instabili",
        "Collect flaky-test evidence": "Raccogli prove sui test instabili",
        "Tell me the session is blocked": "Dimmi che la sessione è bloccata",
        "Read pending session requests": "Leggi le richieste in sospeso della sessione",
        "If there is no triggering question": "Se non c’è una domanda che lo attiva",
        "Nothing to triage": "Niente da valutare",
        "Triage the pending question": "Valuta la domanda in sospeso",
        "If the classifier abstains": "Se la classificazione si astiene",
        "Record the classifier’s decision": "Registra la decisione della classificazione",
        "Leave decision for the person": "Lascia la decisione alla persona",
        "Abstained for human decision": "Astensione: decide una persona",
        "Answer within approval profile bounds": "Rispondi entro il profilo di approvazione",
        "Classify arrived file urgency": "Classifica l’urgenza del file arrivato",
        "If the file should be ignored": "Se il file va ignorato",
        "Ignore arrived file": "Ignora il file arrivato",
        "Summarize the arrived file": "Riassumi il file arrivato",
        "Send arrived-file summary": "Invia il riassunto del file arrivato",
        "Project readiness": "Preparazione del progetto",
        "Last started backup runs": "Ultimi backup avviati",
        "Enabled schedules and next due": "Pianificazioni attive e prossime scadenze",
        "Leave the Task for review": "Lascia l’attività da rivedere",
        "Release the Task claim": "Rilascia l’attività",
        "Check whether the Run opened a pull request": "Controlla se l’esecuzione ha aperto una pull request",
        "Settle the Task claim": "Chiudi la presa in carico dell’attività",
        "Read the retained drill services after the check": "Leggi i servizi di prova conservati dopo il controllo",
        "Stop this drill service": "Ferma questo servizio di prova",
        "Stop the isolated Environment and retain its data": "Ferma l’ambiente isolato e conserva i dati",
        "Check this recovery point": "Controlla questo punto di recupero",
        "Check the result: {step}": "Controlla il risultato: {step}",
    },
} satisfies BundledContentTexts;
