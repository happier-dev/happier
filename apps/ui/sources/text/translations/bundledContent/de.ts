import type { BundledContentTexts } from './en';

export const bundledContentDe = {
    bundledPlugins: {
        backupDestinations: {
            name: "Backup-Ziele",
        },
        botTemplates: {
            name: "Bot-Vorlagen",
            description: "Fertige Bots von Happier.",
        },
        cloudflareAiGateway: {
            description: "Nutzt Cloudflare AI Gateway mit einem Gateway-Token des Kontos. Für Claude wird zusätzlich dein eigener Anthropic-API-Schlüssel verwendet.",
        },
        customAcp: {
            name: "Eigener ACP-Agent",
        },
        deepseek: {
            description: "Nutzt DeepSeek-Modelle mit Agenten, die mit Anthropic oder OpenAI kompatibel sind.",
        },
        deployCloudflare: {
            name: "Cloudflare-Deployments",
        },
        deploymentNeon: {
            name: "Neon-Deployments",
        },
        deploymentRailway: {
            name: "Railway-Datenbanken",
        },
        deploymentSupabase: {
            name: "Supabase-Deployments",
        },
        deploymentTemplates: {
            name: "Deployment-Vorlagen",
        },
        kiro: {
            description: "Coding-Agent Kiro.",
        },
        klipy: {
            description: "GIFs aus KLIPY finden und als Link teilen.",
        },
        langMarkdown: {
            description: "Links, Überschriften, Verweise und Diagnosen für Markdown auf dem Rechner des Arbeitsbereichs.",
        },
        langTypescript: {
            description: "Sprachunterstützung für TypeScript und JavaScript auf dem Rechner des Arbeitsbereichs.",
        },
        langWeb: {
            name: "Websprachen",
            description: "Sprachunterstützung für JSON, CSS, SCSS, Less und HTML auf dem Rechner des Arbeitsbereichs.",
        },
        lmstudio: {
            description: "Nutzt Modelle, die LM Studio ab Version 0.4.1 lokal bereitstellt.",
        },
        machineRecipes: {
            name: "Rechner-Rezepte",
            description: "Software zur Auswahl beim Einrichten eines Rechners.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Automatische Sicherheitsupdates",
                    description: "Spielt Sicherheitsupdates des Systems nach dem Zeitplan der Distribution ein, ohne automatisch neu zu starten.",
                },
                sshHardening: {
                    title: "SSH absichern",
                    description: "Zugang für Administratoren nur mit Schlüssel, keine Root-Anmeldung, keine Weiterleitung. SSH-Port und PAM-Regeln des Systems bleiben unverändert.",
                },
                sshFail2ban: {
                    title: "SSH-Sperren",
                    description: "Überwacht fehlgeschlagene SSH-Anmeldungen und wiederholte Sperren, solange SSH öffentlich erreichbar ist. Prüfe alle Versuche und Zeitfenster.",
                },
                auditLogging: {
                    title: "Audit-Protokoll",
                    description: "Protokolliert Änderungen an Benutzerkonten, SSH und sudo-Regeln. Vorhandene Audit-Regeln bleiben erhalten.",
                },
                boundedJournal: {
                    title: "Begrenztes Systemprotokoll",
                    description: "Behält Systemprotokolle dauerhaft, bis zu der Größe, die du festlegst.",
                },
                tailscaleServer: {
                    title: "Tailscale-Server",
                    description: "Installiert das signierte Paket des Herstellers, trennt das aktuelle Profil und meldet sich mit dem ausgewählten gespeicherten Schlüssel an. Kein Exit-Node, keine angekündigten Routen.",
                },
                dockerEngine: {
                    description: "Für Sandboxes wird Docker ohne Root empfohlen. Der Zugang über die Docker-Gruppe funktioniert auch, kommt aber fast Administratorrechten gleich.",
                },
                railpack: {
                    description: "Bereitet Builds aus Repositories auf einem Linux-Rechner mit Docker vor.",
                },
                cloudflared: {
                    description: "Erstellt temporäre öffentliche Test-URLs für Dienste auf diesem Rechner.",
                },
                coolify: {
                    description: "Deine Apps vom eigenen Server aus bereitstellen und verwalten.",
                },
                dokploy: {
                    description: "Deine Apps vom eigenen Server aus bereitstellen und verwalten.",
                },
                caddy: {
                    description: "Liefert deine Apps über HTTPS aus.",
                },
                coder: {
                    description: "Betreibt einen Coder-Server für deine Entwicklungsumgebungen.",
                },
                firewall: {
                    title: "Firewall",
                    description: "Blockiert eingehende Verbindungen auf Ports, die du geschlossen lässt.",
                },
                binfmtQemu: {
                    title: "Build-Emulation",
                    description: "Baut auf diesem Rechner für andere Linux-Architekturen. Emulierte Builds sind langsamer.",
                },
                backupReceiver: {
                    title: "Backup-Empfänger",
                    description: "Ein privater Zugang, an den ein anderer Rechner seine Backups schickt. Beim Entfernen bleiben alle Backups erhalten.",
                },
                journalReader: {
                    title: "Systemprotokolle lesen",
                    description: "Lässt Happier die Systemprotokolle dieses Rechners lesen. Agenten haben keinen direkten Zugriff. Starte Happier neu, um es zu aktivieren.",
                },
                installPackage: {
                    title: "Paket nach Name installieren",
                    description: "Alles andere, mit dem genauen Namen aus apt, dnf, Homebrew oder WinGet.",
                },
                googleChrome: {
                    description: "Der Browser für Agenten, die Websites testen und Screenshots machen.",
                },
                fonts: {
                    title: "Schriften",
                    description: "Schriften, damit Screenshots und gerenderte Seiten gut lesbar sind.",
                },
                ffmpeg: {
                    description: "Audio und Video aufnehmen, umwandeln und schneiden.",
                },
                virtualDisplay: {
                    title: "Virtueller Bildschirm",
                    description: "Ein Desktop für Bots, die einen Bildschirm brauchen. Er startet nur, wenn ein Bot ihn anfordert.",
                },
                browserBotV1: {
                    title: "Browser-Bot",
                    description: "Chrome und Schriften, damit ein Bot surfen und Screenshots machen kann. Braucht er einen Desktop, füge „Virtueller Bildschirm“ hinzu.",
                },
                secureWebHostV1: {
                    title: "Sicherer Webserver",
                    description: "Sicherheitsupdates, SSH nur mit Schlüssel und Sperren, Audit und begrenzte Protokolle, Docker, Caddy und eine Firewall, die nur SSH und Web durchlässt.",
                },
                privateBoxV1: {
                    title: "Privater Rechner",
                    description: "Sicherheitsupdates, SSH nur mit Schlüssel, begrenzte Protokolle, Tailscale mit einem gespeicherten Schlüssel deiner Wahl und eine Firewall, die nur SSH durchlässt.",
                },
                productionWebServerV1: {
                    title: "Webserver für die Produktion",
                    description: "Richtet Docker und Caddy auf einem sicheren Webserver ein. Für eigene Überwachung füge Uptime Kuma aus dem App-Katalog hinzu.",
                },
            },
        },
        minimax: {
            description: "Nutzt MiniMax-Modelle mit kompatiblen Agenten, über den globalen oder den chinesischen Endpunkt.",
        },
        ollama: {
            description: "Verbindet lokale Ollama-Modelle und Modelle aus Ollama Cloud.",
        },
        onepassword: {
            description: "Verknüpft Felder gespeicherter Secrets mit 1Password, nutzt sie und testet Tresor-Verbindungen über die 1Password-CLI auf diesem Rechner.",
        },
        openaiModels: {
            description: "Nutzt OpenAI-API-Modelle über eine Verbindung mit gespeichertem Schlüssel.",
        },
        openrouter: {
            description: "Nutzt OpenRouter-Modelle über eine Anbieterverbindung oder ein verwaltetes Gateway.",
        },
        outboundNotify: {
            name: "Ausgehende Benachrichtigungen",
            description: "Sendet Benachrichtigungen an ntfy, Teams Workflows, Mattermost, Gotify und Pushover.",
        },
        reviewCoderabbit: {
            name: "Prüf-Engine CodeRabbit",
            description: "Nutzt CodeRabbit nur zum Prüfen von Code.",
        },
        reviewDeepsec: {
            name: "Prüf-Engine DeepSec",
            description: "Nutzt DeepSec für Code- und Sicherheitsprüfungen.",
        },
        reviewPanels: {
            description: "Code-Reviews mit einem oder mehreren Prüfern auf dem ausgewählten Rechner.",
        },
        reviewSlices: {
            description: "Prüft Teile eines Repositorys mit Belegen und lässt sich fortsetzen.",
        },
        scmGit: {
            name: "Versionsverwaltung mit Git",
            description: "Lokale Git-Unterstützung von Happier.",
            backend: "Lokale Git-Repositories.",
        },
        scmSapling: {
            name: "Versionsverwaltung mit Sapling",
            description: "Lokale Sapling-Unterstützung von Happier mit geprüftem, begrenztem Funktionsumfang.",
            backend: "Lokale Versionsverwaltung mit Sapling.",
        },
        seoDataforseo: {
            description: "Liest Keyword-Daten, Suchergebnisse und Backlinks mit deinen DataForSEO-Zugangsdaten.",
            skills: {
                keywordResearch: "Nutzt Search Console und DataForSEO, um Suchchancen für ein Produkt zu priorisieren.",
            },
        },
        seo: {
            name: "SEO & Wachstum",
            description: "Durchsucht Websites, prüft technisches SEO und misst die Leistung in der Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Website nach einem Deployment prüfen",
                    description: "Vergleicht die Website mit der letzten erfolgreichen Prüfung und meldet kritische Verschlechterungen.",
                },
                seoDeployImpactLearning: {
                    title: "Aus den letzten SEO-Deployments lernen",
                    description: "Prüft geänderte Seiten 14 bis 28 Tage nach dem Deployment und speichert Erkenntnisse, die du bearbeiten kannst.",
                },
            },
            skills: {
                seoGrowth: "Prüft eine Website und ordnet SEO-Verbesserungen anhand der Website-Prüfung und der Search-Console-Daten in Happier nach Wichtigkeit.",
                seoRegressions: "Verfolgt eine Verschlechterung in der Suche nach einem Deployment und bereitet einen geprüften Korrekturentwurf vor.",
                productMarketing: "Legt den gemeinsamen Marketing-Kontext eines Repositorys an und pflegt ihn.",
            },
        },
        vercelAiGateway: {
            description: "Nutzt Modelle aus Vercel AI Gateway über eine einzige Anbieterverbindung.",
        },
        zai: {
            description: "Nutzt Modelle aus dem Z.AI Coding Plan mit kompatiblen Agenten.",
        },
    },
    builtInSkills: {
        happier: "Happier aus dieser Session heraus nutzen",
        deploy: "Deployments vorbereiten und veröffentlichen, Ergebnis und Zustand prüfen oder ein fehlgeschlagenes Deployment in Happier untersuchen",
        workflows: "Eigene Workflows erstellen oder bearbeiten, einmalig ausführen, Auslöser und Ort einstellen oder einen fehlgeschlagenen Lauf in Happier untersuchen und reparieren",
        hatchPet: "Aus einer Idee oder einem Bild ein animiertes Haustier erstellen, reparieren, prüfen und hinzufügen",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Behält im Blick, ob deine Websites und Dienste erreichbar sind.",
            },
            healthchecks: {
                description: "Merkt, wenn ein geplanter Job sich nicht mehr meldet.",
            },
            ntfy: {
                description: "Betreibt einen Dienst für Push-Benachrichtigungen.",
            },
            chrome: {
                description: "Ein Browser zum Testen von Websites und für Screenshots.",
            },
            coolify: {
                description: "Stellt deine Apps auf deinem eigenen Server bereit.",
            },
            dokploy: {
                description: "Stellt deine Apps mit Dokploy auf deinem eigenen Server bereit.",
            },
            playwrightMcp: {
                description: "Lässt einen Agenten deine Website in einem echten Browser durchklicken.",
                reason: "Der Agent klickt sich durch deine Website, während du denselben Entwicklungsserver in der Browser-Vorschau verfolgst.",
            },
            webappTesting: {
                description: "Bringt deinem Agenten bei, lokale Web-Apps zu testen.",
            },
            frontendDesign: {
                description: "Anleitung zum Gestalten und Bauen unverwechselbarer Weboberflächen.",
            },
            goose: {
                description: "Probiere einen weiteren Open-Source-Coding-Agenten aus.",
            },
            mistralVibe: {
                description: "Probiere den Coding-Agenten von Mistral aus.",
            },
            deepseekProvider: {
                description: "Verbindet DeepSeek-Modelle mit einem kompatiblen Agenten.",
            },
            ollamaProvider: {
                description: "Verbindet Modelle, die Ollama bereitstellt.",
            },
            ollamaCloudProvider: {
                description: "Verbindet bei Ollama gehostete Modelle über einen Ollama-API-Schlüssel.",
            },
            supabaseMcp: {
                description: "Gibt einem Agenten Werkzeuge für ein verbundenes Supabase-Projekt.",
            },
            postgresBestPractices: {
                description: "Anleitungen zu Postgres-Schemas, Sicherheit und Abfragen, gepflegt von Supabase.",
            },
            sentryPlugin: {
                description: "Bringt Sentry-Fehler in „PRs & Issues“ von Happier.",
            },
            sentryMcp: {
                description: "Lässt einen Agenten Fehler und Issues nachschlagen.",
            },
            glitchtip: {
                description: "Betreibt eine App zur Fehlerverfolgung auf deinem Server.",
            },
            ffmpeg: {
                description: "Audio und Video aufnehmen, umwandeln und schneiden.",
            },
            notoSans: {
                description: "Schriften für Untertitel und Screenshots.",
            },
            python: {
                description: "Eine Python-Umgebung für deine Skripte zur Medienbearbeitung.",
            },
            context7Plugin: {
                description: "Aktuelle Bibliotheksdokumentation für deinen Agenten, von Upstash.",
                reason: "Der Plugin-Import bringt dieses Claude-Code-Plugin samt MCP-Server zu jedem Agenten, den du nutzt.",
            },
            codeReviewSkill: {
                description: "Matt Pococks Code-Review-Skill für deine Agenten.",
                reason: "Füge ihn den Sessions hinzu, die deine Pull Requests in „Reviews“ prüfen.",
            },
            n8n: {
                description: "Automatisiert Abläufe auf einem eigenen Server.",
                reason: "„Deployments“ installiert es auf einem Rechner deiner Wahl und zeigt dir vor dem Start jeden Dienst.",
            },
            cline: {
                description: "Lässt den Coding-Agenten Cline auf deinen Rechnern laufen.",
                reason: "Jeder ACP-Agent läuft in Happier neben Claude Code und Codex, auf deinen eigenen Rechnern.",
            },
        },
        categories: {
            monitoring: {
                title: "Überwachung",
                description: "Erfahre, wenn eine Website oder ein geplanter Job dich braucht.",
            },
            browserTesting: {
                title: "Browser-Tests",
                description: "Lass Agenten deine Website öffnen, testen und Screenshots machen.",
            },
            codingAgentsModels: {
                title: "Coding-Agenten und Modelle",
                description: "Mehr Agenten und mehr Modelle für sie.",
            },
            databases: {
                title: "Datenbanken",
                description: "Arbeite mit deinen Daten und bekomme von deinem Agenten bessere Schemas und Abfragen.",
            },
            errorTracking: {
                title: "Fehlerverfolgung",
                description: "Sieh, was kaputtging, und lass einen Agenten nachsehen.",
            },
            videoTools: {
                title: "Videowerkzeuge",
                description: "Was ein Rechner braucht, um Videos aufzunehmen, zu untertiteln und zu schneiden.",
            },
        },
        jobs: {
            down: {
                title: "Erfahren, wenn meine Website ausfällt",
                description: "Bekomme eine Nachricht, wenn etwas nicht mehr antwortet, und lass einen Agenten nachsehen, warum.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Websites und geplante Rückmeldungen überwachen",
                    },
                    runANotificationService: {
                        title: "Einen Benachrichtigungsdienst betreiben",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Fehler während einer Untersuchung ansehen",
                    },
                },
            },
            browser: {
                title: "Agenten einen echten Browser geben",
                description: "Ein Browser, ein MCP-Werkzeug und ein Test-Skill für die Arbeit am Web.",
                groups: {
                    browserSoftware: {
                        title: "Browser-Software",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Einen Agenten den Browser steuern lassen",
                    },
                    testALocalWebApp: {
                        title: "Eine lokale Web-App testen",
                    },
                },
            },
            agent: {
                title: "Einen weiteren Coding-Agenten ausprobieren",
                description: "Füge einen weiteren Agenten hinzu oder verbinde mehr Modelle mit denen, die du nutzt.",
                groups: {
                    codingAgents: {
                        title: "Coding-Agenten",
                    },
                    optionalModelConnections: {
                        title: "Optionale Modellverbindungen",
                        description: "Wähle nur einen Anbieter, den der gewählte Agent unterstützt.",
                    },
                },
            },
            db: {
                title: "Eine Datenbank betreiben und sichern",
                description: "Betreibe Postgres, verbinde ein Supabase-Projekt und lass deinen Agenten bei Schemas und Abfragen helfen.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Postgres betreiben und sichern",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Ein verbundenes Supabase-Projekt ansehen",
                    },
                    designAndTunePostgres: {
                        title: "Postgres entwerfen und optimieren",
                    },
                },
            },
            errors: {
                title: "Fehler in meiner App verfolgen",
                description: "Hol Fehler in Happier, lass sie von einem Agenten untersuchen oder betreibe eine App zur Fehlerverfolgung.",
                groups: {
                    errorsInHappier: {
                        title: "Fehler in Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Fehler, die ein Agent ansehen kann",
                    },
                    runAnErrortrackingApp: {
                        title: "Eine App zur Fehlerverfolgung betreiben",
                    },
                },
            },
            media: {
                title: "Video aufnehmen und bearbeiten",
                description: "Alles, was ein Rechner braucht, um Videos aufzunehmen, zu untertiteln und zu schneiden.",
                groups: {
                    recordAndEditMedia: {
                        title: "Medien aufnehmen und bearbeiten",
                    },
                    renderCaptions: {
                        title: "Untertitel erzeugen",
                    },
                    runMediaprocessingScripts: {
                        title: "Skripte zur Medienbearbeitung ausführen",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Anfrage beantworten",
        "Find the pull request in PRs & Issues": "Pull Request in PRs & Issues finden",
        "Read the connected source": "Verbundene Quelle lesen",
        "Read the pull request head": "Stand des Pull Requests lesen",
        "Prepare the selected pull request": "Ausgewählten Pull Request vorbereiten",
        "Quick review": "Schnelle Prüfung",
        "For each file": "Für jede Datei",
        "Analyze the file": "Datei analysieren",
        "Review the analysis": "Analyse prüfen",
        "Repeat until it passes": "Wiederholen, bis es klappt",
        "Repair the task": "Aufgabe reparieren",
        "Check the fix": "Korrektur prüfen",
        "Review the last fix": "Letzte Korrektur ansehen",
        "Classify the issue": "Issue einordnen",
        "If this is a bug": "Wenn es ein Fehler ist",
        "Fix the bug": "Fehler beheben",
        "Draft a reply": "Antwort entwerfen",
        "Prepare the morning digest": "Morgenüberblick vorbereiten",
        "Tell me about it": "Mir Bescheid geben",
        "Deploy the exact commit": "Genau diesen Commit deployen",
        "Tell me the agent needs input": "Melden, dass der Agent eine Eingabe braucht",
        "Summarize this session": "Diese Session zusammenfassen",
        "Memory upkeep": "Gedächtnis pflegen",
        "Install dependencies in a new worktree": "Abhängigkeiten im neuen Worktree installieren",
        "Run the tests": "Tests ausführen",
        "Read the deployed service drift": "Abweichungen des Dienstes lesen",
        "Run the service job": "Job des Dienstes ausführen",
        "Verify the exact backup snapshot": "Genau diesen Backup-Snapshot prüfen",
        "Read the current backup target": "Aktuelles Backup-Ziel lesen",
        "Back up the configured data": "Eingerichtete Daten sichern",
        "Verify every returned snapshot": "Jeden gelieferten Snapshot prüfen",
        "Verify this backup snapshot": "Diesen Backup-Snapshot prüfen",
        "Apply the chosen retention policy": "Gewählte Aufbewahrung anwenden",
        "Read the Environment Domains": "Domains der Umgebung lesen",
        "Move this stateless app without Domains": "Zustandslose App ohne Domains umziehen",
        "Select the destination and retain the source": "Ziel wählen und Quelle behalten",
        "Prepare destination reference grants": "Zugriffe für das Ziel vorbereiten",
        "Deploy the exact source receipt revision": "Genau die Version der Quelle deployen",
        "Verify the settled destination": "Fertiges Ziel prüfen",
        "Read the destination primary service": "Hauptdienst des Ziels lesen",
        "Verify the observed destination service": "Beobachteten Zieldienst prüfen",
        "Check the destination health once": "Zustand des Ziels einmal prüfen",
        "Retire the source only after current healthy evidence": "Quelle erst nach aktuellem Gesundheitsnachweis stilllegen",
        "Retire only the replaced Machine and retain its data": "Nur den ersetzten Rechner stilllegen, Daten behalten",
        "Detach the source after teardown proof": "Quelle nach belegtem Abbau trennen",
        "Read the source link after teardown": "Verknüpfung der Quelle nach dem Abbau lesen",
        "Find the exact retained source link": "Behaltene Verknüpfung der Quelle finden",
        "Detach the reviewed source link": "Geprüfte Verknüpfung der Quelle trennen",
        "Complete Move with source teardown proof": "Umzug mit belegtem Abbau abschließen",
        "Source retained": "Quelle behalten",
        "Use every reviewed writer slot": "Jeden geprüften Schreibplatz nutzen",
        "Seal the source backup credential for the destination Machine": "Backup-Zugang der Quelle für den Zielrechner versiegeln",
        "Quiesce this source writer": "Schreibzugriffe dieser Quelle anhalten",
        "Observe this source writer stopped": "Prüfen, ob die Quelle nicht mehr schreibt",
        "Capture the final backup with source writes quiesced": "Letztes Backup bei angehaltener Quelle erstellen",
        "Restore only the reviewed final data source": "Nur die geprüfte letzte Datenquelle wiederherstellen",
        "Select the reviewed backup source": "Geprüfte Backup-Quelle wählen",
        "Verify the exact final snapshot": "Genau den letzten Snapshot prüfen",
        "Resume source": "Quelle fortsetzen",
        "Resume this source writer": "Schreibzugriffe dieser Quelle fortsetzen",
        "Observe source writer running": "Prüfen, ob die Quelle wieder schreibt",
        "Check source recovery": "Wiederanlauf der Quelle prüfen",
        "Needs decision": "Entscheidung nötig",
        "Prepare the destination restore": "Wiederherstellung am Ziel vorbereiten",
        "Restore the verified final snapshot": "Geprüften letzten Snapshot wiederherstellen",
        "Read the exact destination service": "Genau den Zieldienst lesen",
        "Verify current serving health": "Aktuellen Betriebszustand prüfen",
        "Accept the restore without its integrity check": "Wiederherstellung ohne Integritätsprüfung annehmen",
        "Apply the reviewed Connect and definition change": "Geprüfte Änderung an Connect und Definition anwenden",
        "Deploy the app against the restored data": "App mit den wiederhergestellten Daten deployen",
        "Retire only explicitly reviewed source resources": "Nur ausdrücklich geprüfte Ressourcen der Quelle stilllegen",
        "Check whether the Action returned a result": "Prüfen, ob die Action ein Ergebnis lieferte",
        "Ignore another backup source": "Andere Backup-Quelle ignorieren",
        "Recover a missing final source snapshot": "Fehlenden letzten Snapshot der Quelle wiederherstellen",
        "Review source writers": "Schreibzugriffe der Quelle prüfen",
        "Restore and check the retained drill Environment": "Behaltene Übungsumgebung wiederherstellen und prüfen",
        "Read the isolated Environment services": "Dienste der isolierten Umgebung lesen",
        "Start the retained drill services": "Behaltene Übungsdienste starten",
        "Start this drill service": "Diesen Übungsdienst starten",
        "Verify the exact source snapshot": "Genau den Snapshot der Quelle prüfen",
        "Prepare restore into the isolated Environment": "Wiederherstellung in die isolierte Umgebung vorbereiten",
        "Restore this recovery point": "Diesen Wiederherstellungspunkt einspielen",
        "Read current health and backup facts": "Aktuelle Zustands- und Backup-Daten lesen",
        "Read Project readiness": "Bereitschaft des Projekts lesen",
        "Read each selected backup Automation": "Jede ausgewählte Backup-Automation lesen",
        "Read the saved schedule and its next due time": "Gespeicherten Zeitplan und nächsten Termin lesen",
        "Read actual backup run summaries": "Zusammenfassungen der Backup-Läufe lesen",
        "Check whether updates require a restart": "Prüfen, ob Updates einen Neustart brauchen",
        "Restart when needed": "Bei Bedarf neu starten",
        "Investigate the failed checks": "Fehlgeschlagene Checks untersuchen",
        "Review an active pull request": "Aktiven Pull Request prüfen",
        "Choose the review composition": "Zusammensetzung der Prüfung wählen",
        "Standard review": "Standardprüfung",
        "Check dependencies": "Abhängigkeiten prüfen",
        "Investigate the issue": "Issue untersuchen",
        "File follow-up tasks": "Folgeaufgaben anlegen",
        "Review with the selected steps": "Mit den gewählten Schritten prüfen",
        "Review the repository": "Repository prüfen",
        "Read the Task": "Aufgabe lesen",
        "Start a work Session": "Arbeits-Session starten",
        "Claim the Task": "Aufgabe übernehmen",
        "Work the claimed Task": "Übernommene Aufgabe bearbeiten",
        "Fix the issue": "Problem beheben",
        "Get an independent review": "Unabhängige Prüfung einholen",
        "Push the feature branch": "Feature-Branch pushen",
        "Open a pull request": "Pull Request öffnen",
        "Investigate": "Untersuchen",
        "Watch CI": "CI beobachten",
        "Check the incident pull request": "Pull Request zum Vorfall prüfen",
        "Check CI status": "CI-Status prüfen",
        "If nothing needs attention": "Wenn nichts zu tun ist",
        "Nothing to do": "Nichts zu tun",
        "Investigate failing CI checks": "Fehlgeschlagene CI-Checks untersuchen",
        "Check Sentry regressions": "Sentry-Regressionen prüfen",
        "Triage Sentry regression": "Sentry-Regression einordnen",
        "Check deployment health": "Zustand des Deployments prüfen",
        "Diagnose deployment health issue": "Problem mit dem Deployment-Zustand diagnostizieren",
        "Check dependency advisories": "Sicherheitshinweise zu Abhängigkeiten prüfen",
        "Assess dependency advisories": "Sicherheitshinweise zu Abhängigkeiten bewerten",
        "Check flaky test runs": "Instabile Testläufe prüfen",
        "Collect flaky-test evidence": "Belege für instabile Tests sammeln",
        "Tell me the session is blocked": "Melden, dass die Session blockiert ist",
        "Read pending session requests": "Offene Anfragen der Session lesen",
        "If there is no triggering question": "Wenn keine auslösende Frage vorliegt",
        "Nothing to triage": "Nichts einzuordnen",
        "Triage the pending question": "Offene Frage einordnen",
        "If the classifier abstains": "Wenn sich die Einordnung enthält",
        "Record the classifier’s decision": "Entscheidung der Einordnung festhalten",
        "Leave decision for the person": "Entscheidung der Person überlassen",
        "Abstained for human decision": "Enthalten, ein Mensch entscheidet",
        "Answer within approval profile bounds": "Im Rahmen des Genehmigungsprofils antworten",
        "Classify arrived file urgency": "Dringlichkeit der neuen Datei einordnen",
        "If the file should be ignored": "Wenn die Datei ignoriert werden soll",
        "Ignore arrived file": "Neue Datei ignorieren",
        "Summarize the arrived file": "Neue Datei zusammenfassen",
        "Send arrived-file summary": "Zusammenfassung der neuen Datei senden",
        "Project readiness": "Bereitschaft des Projekts",
        "Last started backup runs": "Zuletzt gestartete Backup-Läufe",
        "Enabled schedules and next due": "Aktive Zeitpläne und nächste Termine",
        "Leave the Task for review": "Aufgabe zur Prüfung liegen lassen",
        "Release the Task claim": "Aufgabe wieder freigeben",
        "Check whether the Run opened a pull request": "Prüfen, ob der Lauf einen Pull Request geöffnet hat",
        "Settle the Task claim": "Übernahme der Aufgabe abschließen",
        "Read the retained drill services after the check": "Behaltene Übungsdienste nach der Prüfung lesen",
        "Stop this drill service": "Diesen Übungsdienst stoppen",
        "Stop the isolated Environment and retain its data": "Isolierte Umgebung stoppen und Daten behalten",
        "Check this recovery point": "Diesen Wiederherstellungspunkt prüfen",
        "Check the result: {step}": "Ergebnis prüfen: {step}",
    },
} satisfies BundledContentTexts;
