#!/usr/bin/env python3
"""Reconcile one retained stack database to the consolidated 0.3 migrations (host side).

usage: reconcile.py <config.json> <stack> <sqlite|postgres> <source> <copy|live>
  source: SQLite database path, or the name of an env var holding the PostgreSQL URL.
  copy:   work on a private copy (SQLite backup API from a read-only connection; PostgreSQL
          full dump restored into the run's disposable container). Never touches the source.
  live:   first take the backup (SQLite file copy / full pg_dump -Fc into the run dir), then reconcile
          the source itself. The caller has stopped the stack's writers through hstack.
Steps (apps/stack/AGENTS.md "Repo-local development database reconciliation"):
  1 bring the target to the pre-cut chain head with the app's own deploy (old folders)
    and drop the Voice lease trigger, add the PostgreSQL index AutomationRun_state_dueAt_idx
  2 scratch = canonical deploy of released 0.2 + consolidated folders; semantic compare must be clean
  3 one transaction: add the consolidated rows with their file sha256 if absent, assert the ledger set, commit.
    Nothing is deleted: the rows of the single 0.3 migrations stay as the record of what ran
  4 compare again, integrity/FK checks (SQLite), row counts unchanged, canonical deploy twice applies
    nothing, every released and consolidated checksum matches its file
Prints one JSON result line (also appended to <job>/results.jsonl).
"""
import hashlib, json, os, sqlite3, subprocess, sys, time, uuid

CFG_PATH, STACK, PROVIDER, SOURCE, MODE = sys.argv[1:6]
assert MODE in ("copy", "live") and PROVIDER in ("sqlite", "postgres")
if PROVIDER == "sqlite": SOURCE = os.path.abspath(SOURCE)  # the deployer runs in another folder
cfg = json.load(open(CFG_PATH))
if PROVIDER == "postgres" and MODE == "live":
    cfg["pg"]["external"] = {"TARGET": os.environ[SOURCE]}
    json.dump(cfg, open(CFG_PATH, "w"), indent=1)
sys.argv = [sys.argv[0], PROVIDER, CFG_PATH]
import consolidate as C  # noqa: E402

rep = {"stack": STACK, "provider": PROVIDER, "mode": MODE, "host": os.uname().nodename, "started": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
released = C.migration_names(os.path.join(C.TAG_DIR, "migrations"))
current = C.migration_names(os.path.join(C.REF_DIR, "migrations"))
only = [n for n in current if n not in set(released)]
cons_dir = cfg["consolidated"][PROVIDER]
cons = sorted(n for n in os.listdir(cons_dir) if os.path.isdir(os.path.join(cons_dir, n)))
rel = [(n, os.path.join(C.TAG_DIR, "migrations", n)) for n in released]
v_full = C.variant("full", rel + [(n, os.path.join(C.REF_DIR, "migrations", n)) for n in only])
v_cons = C.variant("cons", rel + [(n, os.path.join(cons_dir, n)) for n in cons])
backup_dir = os.path.join(C.JOB, "backup"); os.makedirs(backup_dir, exist_ok=True)


def sh(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw).stdout


def backup_target():
    if PROVIDER == "sqlite":
        st = lambda p: {"bytes": os.path.getsize(p), "mtime": time.strftime("%FT%T", time.localtime(os.path.getmtime(p)))} if os.path.exists(p) else None
        rep["source"] = {"db": st(SOURCE), "wal": st(SOURCE + "-wal")}
        dst = C.DB.path("TARGET") if MODE == "copy" else os.path.join(backup_dir, f"{STACK}.sqlite")
        if MODE == "copy": C.DB.create("TARGET")
        s = sqlite3.connect(f"file:{SOURCE}?mode=ro", uri=True); d = sqlite3.connect(dst); s.backup(d); s.close(); d.close()
        rep["copy" if MODE == "copy" else "backup"] = {"path": dst, "bytes": os.path.getsize(dst)}
        if MODE == "live":
            C.DB.path = (lambda orig: (lambda n: SOURCE if n == "TARGET" else orig(n)))(C.DB.path)
            C.DB.url = lambda n: "file:" + C.DB.path(n)
    else:
        url = os.environ[SOURCE]
        ctr = cfg["pg"]["container"]
        path = os.path.join(backup_dir, f"{STACK}.pgdump")
        with open(path, "xb") as dump:
            subprocess.run(["docker", "exec", "-i", ctr, "sh", "-c",
                            'IFS= read -r PGDATABASE && export PGDATABASE && exec pg_dump -d "$PGDATABASE" -Fc'],
                           input=(url + "\n").encode(), stdout=dump, check=True)
        rep["copy" if MODE == "copy" else "backup"] = {"path": path, "bytes": os.path.getsize(path)}
        if MODE == "copy":
            C.DB.create("TARGET")
            with open(path, "rb") as dump:
                subprocess.run(["docker", "exec", "-i", ctr, "pg_restore",
                                "-U", "happier", "-p", str(cfg["pg"]["inner_port"]), "-d", "TARGET",
                                "--no-owner", "--no-privileges", "--exit-on-error"],
                               stdin=dump, check=True)


def ledger():
    if PROVIDER == "sqlite":
        return C.DB.rows("TARGET", "SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")
    return C.DB.json("TARGET", "SELECT COALESCE(jsonb_agg(jsonb_build_object('migration_name',migration_name,'checksum',checksum)),'[]') FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")


def counts():
    if PROVIDER == "sqlite":
        return {t["name"]: C.DB.rows("TARGET", f'SELECT count(*) n FROM "{t["name"]}"')[0]["n"] for t in C.DB.rows("TARGET", "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'_prisma_migrations'")}
    tables = C.DB.json("TARGET", "SELECT COALESCE(jsonb_agg(tablename),'[]') FROM pg_tables WHERE schemaname=current_schema() AND tablename<>'_prisma_migrations'")
    union = " UNION ALL ".join(f'SELECT {C.literal(t)} AS t, count(*) AS n FROM "{t}"' for t in tables)
    return C.DB.json("TARGET", f"SELECT jsonb_object_agg(t, n) FROM ({union}) counted")


rep["ledger_state"] = "untouched"
deployers = []
try:
    backup_target()
    names_before = ledger()
    names = {r["migration_name"] for r in names_before}
    rep["ledger_before"] = {"rows": len(names_before), "released": len(names & set(released)),
                            "only_0_3": len(names & set(only)), "not_in_current_chain": sorted(names - set(current))}
    old = C.Deployer(C.CFG["tree"])
    deployers.append(old)
    new = C.Deployer(C.CFG["overlay"])
    deployers.append(new)
    rep["ledger_state"] = "unknown"
    # ---- 1 pre-cut chain head
    if PROVIDER == "postgres":  # a start before this step left a failed record; its transaction changed nothing else
        C.DB.execute("TARGET", "UPDATE _prisma_migrations SET rolled_back_at = now() WHERE finished_at IS NULL AND rolled_back_at IS NULL"
                               f" AND migration_name IN ({', '.join(C.literal(n) for n in cons)});")
    old.deploy("TARGET", v_full, False)
    pre_cut = {n: hashlib.sha256(open(os.path.join(v_full, "migrations", n, "migration.sql"), "rb").read()).hexdigest()
               for n in current}
    sums = {n: hashlib.sha256(open(os.path.join(cons_dir, n, "migration.sql"), "rb").read()).hexdigest()
            for n in cons}
    expected = pre_cut | sums
    pre_cut_ledger = ledger()
    observed = {r["migration_name"]: r["checksum"] for r in pre_cut_ledger}
    if len(pre_cut_ledger) != len(observed) or observed not in (pre_cut, expected):
        raise RuntimeError("Ledger does not match the authored or reconciled migration source")
    already_reconciled = observed == expected
    rep["step1_pre_cut_ledger_rows"] = len(pre_cut_ledger)
    rep["ledger_state"] = "consolidated" if already_reconciled else "pre_cut"
    # The consolidated set leaves out the trigger for 0.2 servers and adds one index to PostgreSQL.
    C.DB.execute("TARGET", 'DROP TRIGGER IF EXISTS "VoiceSessionLease_preserve_conversation_grant";' if PROVIDER == "sqlite" else (
        'DROP TRIGGER IF EXISTS "VoiceSessionLease_preserve_conversation_grant" ON "VoiceSessionLease";'
        'DROP FUNCTION IF EXISTS "preserveVoiceConversationGrantBeforeLeaseDelete"();'
        'CREATE INDEX IF NOT EXISTS "AutomationRun_state_dueAt_idx" ON "AutomationRun"("state", "dueAt");'))
    # ---- 2 scratch + compare
    C.DB.create("SCRATCH"); new.deploy("SCRATCH", v_cons, False)
    before = C.compare(C.snapshot("TARGET"), C.snapshot("SCRATCH"))
    rep["step2_compare_before"] = C.compare_summary(before)
    json.dump(before, open(os.path.join(C.JOB, f"compare-before-{STACK}.json"), "w"), indent=1)
    if before:
        rep["verdict"] = "FAIL"
        rep["reason"] = "schema differs after pre-cut deploy; ledger was not changed"
    else:
        rows_before = counts()
        rep["ledger_state"] = "unknown"
        if already_reconciled:
            rep["step3_transaction"] = {"inserted": [], "committed": True}
        elif PROVIDER == "sqlite":
            c = sqlite3.connect(C.DB.path("TARGET"), isolation_level=None)
            try:
                c.execute("BEGIN IMMEDIATE")
                for n in cons:
                    c.execute("INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count) VALUES (?, ?, CURRENT_TIMESTAMP, ?, 1)", (str(uuid.uuid4()), sums[n], n))
                final = {r[0] for r in c.execute("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")}
                if final != expected.keys(): raise RuntimeError(f"ledger mismatch {sorted(final ^ expected.keys())[:10]}")
                c.execute("COMMIT"); rep["step3_transaction"] = {"inserted": cons, "committed": True}
            except Exception as e:
                if c.in_transaction:
                    c.execute("ROLLBACK")
                rep["step3_transaction"] = {"committed": False, "error": str(e)}
                rep["ledger_state"] = "pre_cut"
            finally:
                c.close()
        else:
            ins = "".join(f"INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES ('{uuid.uuid4()}', '{sums[n]}', now(), '{n}', now(), 1);\n" for n in cons)
            exp_list = ",".join("'" + n + "'" for n in sorted(expected))
            sql = (f"LOCK TABLE _prisma_migrations IN EXCLUSIVE MODE;\n"
                   f"{ins}"
                   f"DO $$ BEGIN IF (SELECT array_agg(DISTINCT migration_name::text ORDER BY migration_name::text) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)"
                   f" IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[{exp_list}]::text[]) x) THEN RAISE EXCEPTION 'ledger mismatch'; END IF; END $$;\n")
            try:
                C.DB.execute("TARGET", sql)
                rep["step3_transaction"] = {"inserted": cons, "committed": True}
            except Exception as e:
                rep["step3_transaction"] = {"committed": False, "error": str(e)[-500:]}
        if not rep["step3_transaction"].get("committed"):
            raise RuntimeError("ledger transaction rolled back; database unchanged")
        rep["ledger_state"] = "consolidated"
        after = C.compare(C.snapshot("TARGET"), C.snapshot("SCRATCH"))
        rep["step4_compare_after"] = C.compare_summary(after)
        if PROVIDER == "sqlite":
            rep["step4_integrity"] = C.DB.rows("TARGET", "PRAGMA integrity_check")[0].get("integrity_check")
            rep["step4_foreign_key_violations"] = len(C.DB.rows("TARGET", "PRAGMA foreign_key_check"))
        else:
            unvalidated = C.DB.json("TARGET", """SELECT count(*) FROM pg_constraint c
                JOIN pg_namespace n ON n.oid=c.connamespace
                WHERE n.nspname=current_schema() AND NOT c.convalidated""")
            invalid_indexes = C.DB.json("TARGET", """SELECT count(*) FROM pg_index i
                JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
                WHERE n.nspname=current_schema() AND NOT i.indisvalid""")
            rep["step4_integrity"] = "ok" if not invalid_indexes and not unvalidated else "invalid catalog objects"
            rep["step4_unvalidated_constraints"] = unvalidated
            rep["step4_invalid_indexes"] = invalid_indexes
        rep["step4_row_counts_unchanged"] = counts() == rows_before
        before_deploy = ledger()
        applied = []
        ledgers = []
        for _ in range(2):
            applied.append(new.deploy("TARGET", v_cons, False)["applied"])
            ledgers.append(ledger())
        rep["step4_deploy_twice"] = {"applied": applied, "ledger_rows": [len(before_deploy), *map(len, ledgers)]}
        without_order = lambda rows: sorted((r["migration_name"], r["checksum"]) for r in rows)
        nothing = all(without_order(rows) == without_order(before_deploy) for rows in ledgers)
        if PROVIDER == "sqlite":
            nothing = nothing and applied == [[], []]
        rep["step4_deploy_twice"]["unchanged"] = nothing
        files = {n: hashlib.sha256(open(os.path.join(v_cons, "migrations", n, "migration.sql"), "rb").read()).hexdigest() for n in released + cons}
        led2 = {r["migration_name"]: r["checksum"] for r in ledgers[-1]}
        rep["step4_checksums_match"] = len(led2) == len(ledgers[-1]) and files.items() <= led2.items()
        rep["step4_single_rows_kept"] = pre_cut.items() <= led2.items()
        ok = (not after and rep["step3_transaction"].get("committed") and rep["step4_row_counts_unchanged"] and nothing
              and rep["step4_checksums_match"] and rep["step4_single_rows_kept"] and rep.get("step4_integrity") in ("ok", "n/a (PostgreSQL enforces constraints)")
              and not rep.get("step4_foreign_key_violations"))
        rep["verdict"] = "PASS" if ok else "FAIL"
except Exception as e:
    rep["verdict"] = "ERROR"; rep["error"] = str(e)[-1500:]
finally:
    for x in deployers:
        try:
            x.p.stdin.close()
            x.p.wait()
        except OSError as e:
            rep.setdefault("cleanup_errors", []).append(type(e).__name__)
rep["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
line = json.dumps(rep, default=str)
open(os.path.join(cfg["job"], "results.jsonl"), "a").write(line + "\n")
print(line)
sys.exit(0 if rep["verdict"] == "PASS" else 1)
