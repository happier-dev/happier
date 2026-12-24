import type { BundledContentTexts } from './en';

export const bundledContentPl = {
    bundledPlugins: {
        backupDestinations: {
            name: "Miejsca kopii zapasowych",
        },
        botTemplates: {
            name: "Szablony botów",
            description: "Gotowe boty od Happier.",
        },
        cloudflareAiGateway: {
            description: "Używa Cloudflare AI Gateway z tokenem bramy konta; dla Claude używa też Twojego klucza API Anthropic.",
        },
        customAcp: {
            name: "Własny agent ACP",
        },
        deepseek: {
            description: "Używa modeli DeepSeek z agentami zgodnymi z Anthropic lub OpenAI.",
        },
        deployCloudflare: {
            name: "Wdrożenia Cloudflare",
        },
        deploymentNeon: {
            name: "Wdrożenia Neon",
        },
        deploymentRailway: {
            name: "Bazy danych Railway",
        },
        deploymentSupabase: {
            name: "Wdrożenia Supabase",
        },
        deploymentTemplates: {
            name: "Szablony wdrożeń",
        },
        kiro: {
            description: "Agent programistyczny Kiro.",
        },
        klipy: {
            description: "Znajduj GIF-y z KLIPY i udostępniaj je linkiem.",
        },
        langMarkdown: {
            description: "Linki, nagłówki, odwołania i diagnostyka Markdown na maszynie obszaru roboczego.",
        },
        langTypescript: {
            description: "Wsparcie języków TypeScript i JavaScript na maszynie obszaru roboczego.",
        },
        langWeb: {
            name: "Języki webowe",
            description: "Wsparcie języków JSON, CSS, SCSS, Less i HTML na maszynie obszaru roboczego.",
        },
        lmstudio: {
            description: "Używa modeli udostępnianych lokalnie przez LM Studio 0.4.1 lub nowsze.",
        },
        machineRecipes: {
            name: "Przepisy na maszynę",
            description: "Oprogramowanie do wyboru przy konfiguracji maszyny.",
            recipes: {
                automaticSecurityUpdates: {
                    title: "Automatyczne aktualizacje zabezpieczeń",
                    description: "Instaluje systemowe aktualizacje zabezpieczeń według harmonogramu dystrybucji, bez automatycznego restartu.",
                },
                sshHardening: {
                    title: "Wzmocnienie SSH",
                    description: "Dostęp administratora tylko kluczem, bez logowania root i przekierowań. Port SSH i zasady PAM systemu pozostają bez zmian.",
                },
                sshFail2ban: {
                    title: "Blokady SSH",
                    description: "Śledzi nieudane logowania SSH i powtarzające się blokady, dopóki SSH jest publiczne. Sprawdź każdą próbę i każdy przedział czasu.",
                },
                auditLogging: {
                    title: "Dziennik audytu",
                    description: "Zapisuje zmiany kont, SSH i reguł sudo. Istniejące reguły audytu pozostają.",
                },
                boundedJournal: {
                    title: "Ograniczony dziennik",
                    description: "Przechowuje dzienniki systemowe w wybranym przez Ciebie rozmiarze.",
                },
                tailscaleServer: {
                    title: "Serwer Tailscale",
                    description: "Instaluje podpisany pakiet producenta, odłącza bieżący profil i loguje się wybranym zapisanym kluczem. Bez węzła wyjściowego i ogłaszanych tras.",
                },
                dockerEngine: {
                    description: "Dla piaskownic zalecany jest Docker bez uprawnień root. Dostęp przez grupę Docker działa, ale daje niemal uprawnienia administratora.",
                },
                railpack: {
                    description: "Przygotowuje buildy z repozytoriów na maszynie z Linuksem i Dockerem.",
                },
                cloudflared: {
                    description: "Tworzy tymczasowe publiczne adresy testowe dla usług na tej maszynie.",
                },
                coolify: {
                    description: "Wdrażaj aplikacje i zarządzaj nimi z własnego serwera.",
                },
                dokploy: {
                    description: "Wdrażaj aplikacje i zarządzaj nimi z własnego serwera.",
                },
                caddy: {
                    description: "Udostępnia Twoje aplikacje przez HTTPS.",
                },
                coder: {
                    description: "Uruchamia serwer Coder dla Twoich środowisk programistycznych.",
                },
                firewall: {
                    title: "Zapora",
                    description: "Blokuje połączenia przychodzące na portach, które pozostawisz zamknięte.",
                },
                binfmtQemu: {
                    title: "Emulacja buildów",
                    description: "Buduje na tej maszynie dla innych architektur Linuksa. Emulowane buildy są wolniejsze.",
                },
                backupReceiver: {
                    title: "Odbiornik kopii zapasowych",
                    description: "Prywatny dostęp, na który inna maszyna wysyła swoje kopie. Usunięcie go zachowuje wszystkie kopie.",
                },
                journalReader: {
                    title: "Odczyt dzienników systemowych",
                    description: "Pozwala Happier czytać dzienniki systemowe tej maszyny. Agenci nie mają bezpośredniego dostępu. Uruchom Happier ponownie, aby to włączyć.",
                },
                installPackage: {
                    title: "Zainstaluj pakiet według nazwy",
                    description: "Cokolwiek innego, pod dokładną nazwą z apt, dnf, Homebrew lub WinGet.",
                },
                googleChrome: {
                    description: "Przeglądarka dla agentów, którzy testują strony i robią zrzuty ekranu.",
                },
                fonts: {
                    title: "Czcionki",
                    description: "Czcionki, dzięki którym zrzuty ekranu i strony są czytelne.",
                },
                ffmpeg: {
                    description: "Nagrywa, konwertuje i tnie dźwięk oraz wideo.",
                },
                virtualDisplay: {
                    title: "Wirtualny ekran",
                    description: "Pulpit dla botów, które potrzebują ekranu. Uruchamia się tylko, gdy bot o niego poprosi.",
                },
                browserBotV1: {
                    title: "Bot przeglądarkowy",
                    description: "Chrome i czcionki, aby bot mógł przeglądać strony i robić zrzuty. Dodaj „Wirtualny ekran”, jeśli potrzebuje pulpitu.",
                },
                secureWebHostV1: {
                    title: "Bezpieczny serwer WWW",
                    description: "Aktualizacje zabezpieczeń, SSH tylko z kluczem i blokadami, audyt i ograniczone dzienniki, Docker, Caddy oraz zapora otwarta dla SSH i WWW.",
                },
                privateBoxV1: {
                    title: "Prywatna maszyna",
                    description: "Aktualizacje zabezpieczeń, SSH tylko z kluczem, ograniczone dzienniki, Tailscale z wybranym zapisanym kluczem i zapora otwarta tylko dla SSH.",
                },
                productionWebServerV1: {
                    title: "Produkcyjny serwer WWW",
                    description: "Konfiguruje Docker i Caddy na bezpiecznym serwerze WWW. Dodaj Uptime Kuma z katalogu aplikacji, jeśli chcesz mieć własny monitoring.",
                },
            },
        },
        minimax: {
            description: "Używa modeli MiniMax ze zgodnymi agentami, przez globalny lub chiński punkt dostępu.",
        },
        ollama: {
            description: "Łączy z lokalnymi modelami Ollama i z Ollama Cloud.",
        },
        onepassword: {
            description: "Łączy pola zapisanych sekretów z 1Password, używa ich i testuje sejfy przez CLI 1Password na tej maszynie.",
        },
        openaiModels: {
            description: "Używa modeli API OpenAI z zapisanym kluczem.",
        },
        openrouter: {
            description: "Używa modeli OpenRouter przez połączenie z dostawcą lub zarządzaną bramę.",
        },
        outboundNotify: {
            name: "Powiadomienia wychodzące",
            description: "Wysyła powiadomienia do ntfy, Teams Workflows, Mattermost, Gotify i Pushover.",
        },
        reviewCoderabbit: {
            name: "Silnik recenzji CodeRabbit",
            description: "Używa CodeRabbit wyłącznie do recenzji kodu.",
        },
        reviewDeepsec: {
            name: "Silnik recenzji DeepSec",
            description: "Używa DeepSec do recenzji kodu i bezpieczeństwa.",
        },
        reviewPanels: {
            description: "Recenzje kodu przez jednego lub kilku recenzentów na wybranej maszynie.",
        },
        reviewSlices: {
            description: "Recenzuje części repozytorium z dowodami i można go wznowić.",
        },
        scmGit: {
            name: "Kontrola wersji Git",
            description: "Lokalna obsługa Git w Happier.",
            backend: "Lokalne repozytoria Git.",
        },
        scmSapling: {
            name: "Kontrola wersji Sapling",
            description: "Lokalna obsługa Sapling w Happier, ze sprawdzonym, ograniczonym zakresem funkcji.",
            backend: "Lokalna kontrola wersji Sapling.",
        },
        seoDataforseo: {
            description: "Odczytuje dane słów kluczowych, wyniki wyszukiwania i linki zwrotne przy użyciu Twoich danych DataForSEO.",
            skills: {
                keywordResearch: "Używa Search Console i DataForSEO, aby ustalić najważniejsze szanse produktu w wyszukiwarce.",
            },
        },
        seo: {
            name: "SEO i wzrost",
            description: "Skanuje strony, sprawdza techniczne SEO i mierzy wyniki w Search Console.",
            workflows: {
                crawlAfterDeploy: {
                    title: "Przeskanuj stronę po wdrożeniu",
                    description: "Porównuje stronę z ostatnim udanym skanem i powiadamia o krytycznych pogorszeniach.",
                },
                seoDeployImpactLearning: {
                    title: "Wyciągnij wnioski z ostatnich wdrożeń SEO",
                    description: "Przegląda zmienione strony od 14 do 28 dni po wdrożeniu i zapisuje wnioski, które możesz edytować.",
                },
            },
            skills: {
                seoGrowth: "Sprawdza stronę i porządkuje ulepszenia SEO na podstawie skanu i danych Search Console w Happier.",
                seoRegressions: "Znajduje źródło pogorszenia w wyszukiwarce po wdrożeniu i przygotowuje sprawdzoną poprawkę.",
                productMarketing: "Tworzy i utrzymuje wspólny kontekst marketingowy repozytorium.",
            },
        },
        vercelAiGateway: {
            description: "Używa modeli Vercel AI Gateway przez jedno połączenie z dostawcą.",
        },
        zai: {
            description: "Używa modeli Z.AI Coding Plan ze zgodnymi agentami.",
        },
    },
    builtInSkills: {
        happier: "Korzystaj z Happier z tej sesji",
        deploy: "Przygotowuj i publikuj wdrożenia, sprawdzaj ich wynik i stan albo diagnozuj nieudane wdrożenie w Happier",
        workflows: "Twórz lub edytuj swoje przepływy pracy, uruchamiaj je jednorazowo, ustawiaj wyzwalacze i miejsce albo diagnozuj i naprawiaj nieudane uruchomienie w Happier",
        hatchPet: "Twórz, naprawiaj, sprawdzaj i dodawaj animowanego zwierzaka z pomysłu lub obrazu",
    },
    storeCatalog: {
        items: {
            uptimeKuma: {
                description: "Sprawdza dostępność Twoich stron i usług.",
            },
            healthchecks: {
                description: "Zauważa, gdy zaplanowane zadanie przestaje się zgłaszać.",
            },
            ntfy: {
                description: "Uruchamia usługę powiadomień push.",
            },
            chrome: {
                description: "Przeglądarka do testowania stron i robienia zrzutów ekranu.",
            },
            coolify: {
                description: "Wdrażaj aplikacje z własnego serwera.",
            },
            dokploy: {
                description: "Wdrażaj aplikacje z własnego serwera za pomocą Dokploy.",
            },
            playwrightMcp: {
                description: "Pozwala agentowi klikać po Twojej stronie w prawdziwej przeglądarce.",
                reason: "Agent klika po Twojej stronie, a Ty śledzisz ten sam serwer deweloperski w podglądzie przeglądarki.",
            },
            webappTesting: {
                description: "Uczy Twojego agenta testować lokalne aplikacje webowe.",
            },
            frontendDesign: {
                description: "Wskazówki, jak projektować i tworzyć wyraziste interfejsy webowe.",
            },
            goose: {
                description: "Wypróbuj innego agenta programistycznego open source.",
            },
            mistralVibe: {
                description: "Wypróbuj agenta programistycznego Mistral.",
            },
            deepseekProvider: {
                description: "Łączy modele DeepSeek ze zgodnym agentem.",
            },
            ollamaProvider: {
                description: "Łączy z modelami udostępnianymi przez Ollama.",
            },
            ollamaCloudProvider: {
                description: "Łączy z modelami hostowanymi przez Ollama za pomocą klucza API Ollama.",
            },
            supabaseMcp: {
                description: "Daje agentowi narzędzia do połączonego projektu Supabase.",
            },
            postgresBestPractices: {
                description: "Wskazówki o schematach, bezpieczeństwie i zapytaniach Postgres, utrzymywane przez Supabase.",
            },
            sentryPlugin: {
                description: "Przenosi błędy Sentry do „PR-y i zgłoszenia” w Happier.",
            },
            sentryMcp: {
                description: "Pozwala agentowi wyszukiwać błędy i zgłoszenia.",
            },
            glitchtip: {
                description: "Uruchamia na Twoim serwerze aplikację do śledzenia błędów.",
            },
            ffmpeg: {
                description: "Nagrywa, konwertuje i tnie dźwięk oraz wideo.",
            },
            notoSans: {
                description: "Czcionki do napisów i zrzutów ekranu.",
            },
            python: {
                description: "Środowisko Python dla Twoich skryptów przetwarzania multimediów.",
            },
            context7Plugin: {
                description: "Aktualna dokumentacja bibliotek dla Twojego agenta, od Upstash.",
                reason: "Import wtyczek daje tę wtyczkę Claude Code każdemu Twojemu agentowi, razem z serwerem MCP.",
            },
            codeReviewSkill: {
                description: "Umiejętność recenzji kodu Matta Pococka dla Twoich agentów.",
                reason: "Dodaj ją do sesji, które recenzują Twoje pull requesty w Recenzjach.",
            },
            n8n: {
                description: "Automatyzuje przepływy na Twoim własnym serwerze.",
                reason: "Wdrożenia instalują to na wybranej maszynie i pokazują każdą usługę przed startem.",
            },
            cline: {
                description: "Uruchamiaj agenta programistycznego Cline na swoich maszynach.",
                reason: "Każdy agent ACP działa w Happier obok Claude Code i Codex, na Twoich maszynach.",
            },
        },
        categories: {
            monitoring: {
                title: "Monitorowanie",
                description: "Dowiedz się, kiedy strona lub zaplanowane zadanie Cię potrzebuje.",
            },
            browserTesting: {
                title: "Testy w przeglądarce",
                description: "Pozwól agentom otwierać i testować Twoją stronę oraz robić jej zrzuty.",
            },
            codingAgentsModels: {
                title: "Agenci programistyczni i modele",
                description: "Więcej agentów i więcej modeli dla nich.",
            },
            databases: {
                title: "Bazy danych",
                description: "Pracuj ze swoimi danymi i otrzymuj od agenta lepsze schematy i zapytania.",
            },
            errorTracking: {
                title: "Śledzenie błędów",
                description: "Zobacz, co się zepsuło, i pozwól agentowi to sprawdzić.",
            },
            videoTools: {
                title: "Narzędzia wideo",
                description: "To, czego maszyna potrzebuje do nagrywania, napisów i cięcia wideo.",
            },
        },
        jobs: {
            down: {
                title: "Wiedzieć, kiedy moja strona nie działa",
                description: "Otrzymaj powiadomienie, gdy coś przestanie odpowiadać, i pozwól agentowi sprawdzić dlaczego.",
                groups: {
                    watchSitesAndScheduledCheckins: {
                        title: "Obserwuj strony i zaplanowane zadania",
                    },
                    runANotificationService: {
                        title: "Uruchom usługę powiadomień",
                    },
                    inspectErrorsDuringAnInvestigation: {
                        title: "Przeglądaj błędy podczas analizy",
                    },
                },
            },
            browser: {
                title: "Daj agentom prawdziwą przeglądarkę",
                description: "Przeglądarka, narzędzie MCP i umiejętność testowania do pracy w sieci.",
                groups: {
                    browserSoftware: {
                        title: "Oprogramowanie przeglądarki",
                    },
                    letAnAgentDriveTheBrowser: {
                        title: "Pozwól agentowi sterować przeglądarką",
                    },
                    testALocalWebApp: {
                        title: "Przetestuj lokalną aplikację webową",
                    },
                },
            },
            agent: {
                title: "Wypróbuj innego agenta programistycznego",
                description: "Dodaj kolejnego agenta lub połącz więcej modeli z tymi, których używasz.",
                groups: {
                    codingAgents: {
                        title: "Agenci programistyczni",
                    },
                    optionalModelConnections: {
                        title: "Opcjonalne połączenia z modelami",
                        description: "Wybierz tylko dostawcę obsługiwanego przez wybranego agenta.",
                    },
                },
            },
            db: {
                title: "Uruchom bazę danych i twórz jej kopie",
                description: "Uruchom Postgres, połącz projekt Supabase i pozwól agentowi pomóc przy schematach i zapytaniach.",
                groups: {
                    runAndBackUpPostgres: {
                        title: "Uruchom Postgres i twórz kopie",
                    },
                    inspectAConnectedSupabaseProject: {
                        title: "Przeglądaj połączony projekt Supabase",
                    },
                    designAndTunePostgres: {
                        title: "Projektuj i dostrajaj Postgres",
                    },
                },
            },
            errors: {
                title: "Śledzić błędy w mojej aplikacji",
                description: "Przenieś błędy do Happier, pozwól agentowi je zbadać lub uruchom aplikację do śledzenia błędów.",
                groups: {
                    errorsInHappier: {
                        title: "Błędy w Happier",
                    },
                    errorsAnAgentCanInspect: {
                        title: "Błędy, które może zbadać agent",
                    },
                    runAnErrortrackingApp: {
                        title: "Uruchom aplikację do śledzenia błędów",
                    },
                },
            },
            media: {
                title: "Nagrywać i montować wideo",
                description: "Wszystko, czego maszyna potrzebuje do nagrywania, napisów i cięcia wideo.",
                groups: {
                    recordAndEditMedia: {
                        title: "Nagrywaj i edytuj multimedia",
                    },
                    renderCaptions: {
                        title: "Generuj napisy",
                    },
                    runMediaprocessingScripts: {
                        title: "Uruchamiaj skrypty przetwarzania multimediów",
                    },
                },
            },
        },
    },
    workflowStarterSteps: {
        "Answer the request": "Odpowiedz na prośbę",
        "Find the pull request in PRs & Issues": "Znajdź pull request w PR-ach i zgłoszeniach",
        "Read the connected source": "Odczytaj połączone źródło",
        "Read the pull request head": "Odczytaj stan pull requesta",
        "Prepare the selected pull request": "Przygotuj wybrany pull request",
        "Quick review": "Szybki przegląd",
        "For each file": "Dla każdego pliku",
        "Analyze the file": "Przeanalizuj plik",
        "Review the analysis": "Sprawdź analizę",
        "Repeat until it passes": "Powtarzaj aż do skutku",
        "Repair the task": "Napraw zadanie",
        "Check the fix": "Sprawdź poprawkę",
        "Review the last fix": "Przejrzyj ostatnią poprawkę",
        "Classify the issue": "Sklasyfikuj zgłoszenie",
        "If this is a bug": "Jeśli to błąd",
        "Fix the bug": "Napraw błąd",
        "Draft a reply": "Przygotuj odpowiedź",
        "Prepare the morning digest": "Przygotuj poranne podsumowanie",
        "Tell me about it": "Daj mi znać",
        "Deploy the exact commit": "Wdróż dokładnie ten commit",
        "Tell me the agent needs input": "Powiedz mi, że agent czeka na odpowiedź",
        "Summarize this session": "Podsumuj tę sesję",
        "Memory upkeep": "Porządki w pamięci",
        "Install dependencies in a new worktree": "Zainstaluj zależności w nowym worktree",
        "Run the tests": "Uruchom testy",
        "Read the deployed service drift": "Odczytaj różnice wdrożonej usługi",
        "Run the service job": "Uruchom zadanie usługi",
        "Verify the exact backup snapshot": "Sprawdź dokładnie tę migawkę kopii",
        "Read the current backup target": "Odczytaj bieżące miejsce kopii",
        "Back up the configured data": "Wykonaj kopię skonfigurowanych danych",
        "Verify every returned snapshot": "Sprawdź każdą zwróconą migawkę",
        "Verify this backup snapshot": "Sprawdź tę migawkę kopii",
        "Apply the chosen retention policy": "Zastosuj wybrany czas przechowywania",
        "Read the Environment Domains": "Odczytaj domeny środowiska",
        "Move this stateless app without Domains": "Przenieś tę bezstanową aplikację bez domen",
        "Select the destination and retain the source": "Wybierz cel i zachowaj źródło",
        "Prepare destination reference grants": "Przygotuj dostępy dla celu",
        "Deploy the exact source receipt revision": "Wdróż dokładną wersję źródła",
        "Verify the settled destination": "Sprawdź gotowy cel",
        "Read the destination primary service": "Odczytaj główną usługę celu",
        "Verify the observed destination service": "Sprawdź zaobserwowaną usługę celu",
        "Check the destination health once": "Sprawdź raz stan celu",
        "Retire the source only after current healthy evidence": "Wycofaj źródło dopiero po potwierdzeniu dobrego stanu",
        "Retire only the replaced Machine and retain its data": "Wycofaj tylko zastąpioną maszynę i zachowaj dane",
        "Detach the source after teardown proof": "Odłącz źródło po potwierdzonym usunięciu",
        "Read the source link after teardown": "Odczytaj powiązanie źródła po usunięciu",
        "Find the exact retained source link": "Znajdź zachowane powiązanie źródła",
        "Detach the reviewed source link": "Odłącz sprawdzone powiązanie źródła",
        "Complete Move with source teardown proof": "Zakończ przenosiny z potwierdzonym usunięciem",
        "Source retained": "Źródło zachowane",
        "Use every reviewed writer slot": "Użyj każdego sprawdzonego miejsca zapisu",
        "Seal the source backup credential for the destination Machine": "Zabezpiecz dostęp do kopii dla maszyny docelowej",
        "Quiesce this source writer": "Wstrzymaj zapisy tego źródła",
        "Observe this source writer stopped": "Sprawdź, czy źródło już nie zapisuje",
        "Capture the final backup with source writes quiesced": "Wykonaj końcową kopię przy wstrzymanych zapisach",
        "Restore only the reviewed final data source": "Przywróć tylko sprawdzone końcowe źródło",
        "Select the reviewed backup source": "Wybierz sprawdzone źródło kopii",
        "Verify the exact final snapshot": "Sprawdź dokładną końcową migawkę",
        "Resume source": "Wznów źródło",
        "Resume this source writer": "Wznów zapisy tego źródła",
        "Observe source writer running": "Sprawdź, czy źródło znów zapisuje",
        "Check source recovery": "Sprawdź powrót źródła",
        "Needs decision": "Potrzebna decyzja",
        "Prepare the destination restore": "Przygotuj przywracanie w celu",
        "Restore the verified final snapshot": "Przywróć sprawdzoną końcową migawkę",
        "Read the exact destination service": "Odczytaj dokładną usługę celu",
        "Verify current serving health": "Sprawdź bieżący stan usługi",
        "Accept the restore without its integrity check": "Zaakceptuj przywrócenie bez kontroli integralności",
        "Apply the reviewed Connect and definition change": "Zastosuj sprawdzoną zmianę Connect i definicji",
        "Deploy the app against the restored data": "Wdróż aplikację na przywróconych danych",
        "Retire only explicitly reviewed source resources": "Wycofaj tylko sprawdzone zasoby źródła",
        "Check whether the Action returned a result": "Sprawdź, czy Action zwróciła wynik",
        "Ignore another backup source": "Pomiń inne źródło kopii",
        "Recover a missing final source snapshot": "Odzyskaj brakującą końcową migawkę",
        "Review source writers": "Przejrzyj zapisy źródła",
        "Restore and check the retained drill Environment": "Przywróć i sprawdź środowisko próbne",
        "Read the isolated Environment services": "Odczytaj usługi odizolowanego środowiska",
        "Start the retained drill services": "Uruchom zachowane usługi próbne",
        "Start this drill service": "Uruchom tę usługę próbną",
        "Verify the exact source snapshot": "Sprawdź dokładną migawkę źródła",
        "Prepare restore into the isolated Environment": "Przygotuj przywracanie do odizolowanego środowiska",
        "Restore this recovery point": "Przywróć ten punkt odzyskiwania",
        "Read current health and backup facts": "Odczytaj stan i dane o kopiach",
        "Read Project readiness": "Odczytaj gotowość projektu",
        "Read each selected backup Automation": "Odczytaj każdą wybraną automatyzację kopii",
        "Read the saved schedule and its next due time": "Odczytaj harmonogram i najbliższy termin",
        "Read actual backup run summaries": "Odczytaj podsumowania wykonanych kopii",
        "Check whether updates require a restart": "Sprawdź, czy aktualizacje wymagają restartu",
        "Restart when needed": "Uruchom ponownie w razie potrzeby",
        "Investigate the failed checks": "Zbadaj nieudane testy",
        "Review an active pull request": "Przejrzyj aktywny pull request",
        "Choose the review composition": "Wybierz skład przeglądu",
        "Standard review": "Standardowy przegląd",
        "Check dependencies": "Sprawdź zależności",
        "Investigate the issue": "Zbadaj zgłoszenie",
        "File follow-up tasks": "Utwórz dalsze zadania",
        "Review with the selected steps": "Przejrzyj wybranymi krokami",
        "Review the repository": "Przejrzyj repozytorium",
        "Read the Task": "Odczytaj zadanie",
        "Start a work Session": "Rozpocznij sesję roboczą",
        "Claim the Task": "Przejmij zadanie",
        "Work the claimed Task": "Wykonaj przejęte zadanie",
        "Fix the issue": "Napraw problem",
        "Get an independent review": "Uzyskaj niezależny przegląd",
        "Push the feature branch": "Wypchnij gałąź funkcji",
        "Open a pull request": "Otwórz pull request",
        "Investigate": "Zbadaj sprawę",
        "Watch CI": "Obserwuj CI",
        "Check the incident pull request": "Sprawdź pull request incydentu",
        "Check CI status": "Sprawdź stan CI",
        "If nothing needs attention": "Jeśli nic nie wymaga uwagi",
        "Nothing to do": "Nic do zrobienia",
        "Investigate failing CI checks": "Zbadaj nieudane testy CI",
        "Check Sentry regressions": "Sprawdź regresje w Sentry",
        "Triage Sentry regression": "Oceń regresję z Sentry",
        "Check deployment health": "Sprawdź stan wdrożenia",
        "Diagnose deployment health issue": "Zdiagnozuj problem z wdrożeniem",
        "Check dependency advisories": "Sprawdź ostrzeżenia o zależnościach",
        "Assess dependency advisories": "Oceń ostrzeżenia o zależnościach",
        "Check flaky test runs": "Sprawdź niestabilne testy",
        "Collect flaky-test evidence": "Zbierz dowody niestabilnych testów",
        "Tell me the session is blocked": "Powiedz mi, że sesja jest zablokowana",
        "Read pending session requests": "Odczytaj oczekujące prośby sesji",
        "If there is no triggering question": "Jeśli nie ma pytania wyzwalającego",
        "Nothing to triage": "Nic do oceny",
        "Triage the pending question": "Oceń oczekujące pytanie",
        "If the classifier abstains": "Jeśli klasyfikacja się wstrzyma",
        "Record the classifier’s decision": "Zapisz decyzję klasyfikacji",
        "Leave decision for the person": "Zostaw decyzję człowiekowi",
        "Abstained for human decision": "Wstrzymano, decyduje człowiek",
        "Answer within approval profile bounds": "Odpowiedz w granicach profilu zatwierdzania",
        "Classify arrived file urgency": "Określ pilność nowego pliku",
        "If the file should be ignored": "Jeśli plik należy pominąć",
        "Ignore arrived file": "Pomiń nowy plik",
        "Summarize the arrived file": "Podsumuj nowy plik",
        "Send arrived-file summary": "Wyślij podsumowanie nowego pliku",
        "Project readiness": "Gotowość projektu",
        "Last started backup runs": "Ostatnio rozpoczęte kopie",
        "Enabled schedules and next due": "Aktywne harmonogramy i najbliższe terminy",
        "Leave the Task for review": "Zostaw zadanie do przeglądu",
        "Release the Task claim": "Zwolnij zadanie",
        "Check whether the Run opened a pull request": "Sprawdź, czy przebieg otworzył pull request",
        "Settle the Task claim": "Zamknij przejęcie zadania",
        "Read the retained drill services after the check": "Odczytaj zachowane usługi próbne po sprawdzeniu",
        "Stop this drill service": "Zatrzymaj tę usługę próbną",
        "Stop the isolated Environment and retain its data": "Zatrzymaj odizolowane środowisko i zachowaj dane",
        "Check this recovery point": "Sprawdź ten punkt odzyskiwania",
        "Check the result: {step}": "Sprawdź wynik: {step}",
    },
} satisfies BundledContentTexts;
