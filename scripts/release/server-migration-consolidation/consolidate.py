#!/usr/bin/env python3
"""Generate and prove the consolidated 0.3 migrations for one provider (dry run, disposable DBs only).

usage: consolidate.py <provider> <config.json>

config: job, ref (apps/server/prisma of the target revision), tag (apps/server/prisma of the released 0.2 baseline, server-v0.2.29),
        inv (inventory.py output dir), tree (app source tree with node_modules), overlay (same tree with the
        app's migration-name constants renamed to the consolidated names), prisma (6.19.2 CLI),
        pg / mysql: {container, port}, pg_semantic_query (file), names (consolidated folder names).

Generation (segmented, data-preserving by construction):
  The 0.3-only chain is cut at every KEEP data step and at the app-owned TS boundaries. Between two
  cut points the schema change is computed between two databases built from the old chain (A = state
  after the previous kept step, B = state before the next one). MySQL uses its catalog and exact table
  DDL, while SQLite and PostgreSQL use `prisma migrate diff` plus a catalog patch. Each kept
  step's migration.sql is replayed at its original position, so it runs on the schema it was written
  for. Joined PostgreSQL steps use the folder's transaction. Released 0.2 folders are never touched.
  released-rows/<provider>.sql opens the first folder: it converts or refuses the released rows that
  0.3 does not take. upgraded_step() removes the authored steps' own checks for them.
Proofs:
  (a) fresh install: released 0.2 chain + consolidated folders == old chain (upgrade order), semantically.
      The old chain in today's interleaved fresh-install order must also have the same schema.
  (b) upgrade: a baseline database with sample rows, upgraded by the old chain vs. by the consolidated
      folders (both through deployServerMigrations), gives identical rows except the two logged
      migration-authored update timestamps.
"""
import hashlib, json, os, re, shutil, sqlite3, subprocess, sys, time
from pathlib import Path

from inventory import sql_tokens, statement_spans

PROVIDER, CFG = sys.argv[1], json.load(open(sys.argv[2]))
JOB = os.path.join(CFG["job"], PROVIDER)
SUB = {"postgres": "", "sqlite": "sqlite", "mysql": "mysql"}[PROVIDER]
REF_DIR = os.path.join(CFG["ref"], SUB); TAG_DIR = os.path.join(CFG["tag"], SUB)
SSR_EXPAND = "20260731170000_expand_session_system_record_addresses"
SSR_CONTRACT = "20260810120000_contract_session_system_record_addresses"
V4 = "20260725100000_activate_qualified_connected_accounts_v4"
ACCOUNT_SIGN_OUT = "20261214100000_add_account_sign_out"
ACCOUNT_REBUILD = "20261210110200_cloud_machine_default_access_full"
MYSQL_ACCOUNT_CHANGE_SESSION_INDEX = "20261211081000_index_account_change_session"
POSTGRES_AUTOMATION_STAGING = "20260815110000_add_account_encryption_transition_automation_staging"
EVENT_AUTOMATIONS = "20260816231000_add_event_automations_v1"
SESSION_ENVELOPES = "20260906160000_expand_session_data_key_envelopes"
VOICE_GRANT = "20260729102000_add_voice_conversation_grant_provenance"
VOICE_LEASE_REBUILD = "20261202172000_hosted_voice_lease_reservation"
DISCUSSION_MENTIONS = "20261019120000_discussion_typed_account_mentions"
NAMES = CFG["names"]  # base (sqlite only), expand, contract
LOG = open(os.path.join(CFG["job"], f"{PROVIDER}.log"), "a")


def log(*a):
    line = time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a)
    print(line, flush=True); LOG.write(line + "\n"); LOG.flush()


def run(cmd, input=None, check=True, cwd=None, env=None):
    p = subprocess.run(cmd, input=input, capture_output=True, text=True, cwd=cwd, env=env)
    if check and p.returncode != 0:
        raise RuntimeError(f"{cmd[:6]} exit {p.returncode}: {p.stderr[-3000:]}{p.stdout[-1500:]}")
    return p


def migration_names(d):
    return sorted(n for n in os.listdir(d) if re.match(r"^\d{14}_", n) and os.path.isdir(os.path.join(d, n)))


# ---------------------------------------------------------------- databases
class Sqlite:
    def __init__(self):
        self.dir = os.path.join(JOB, "db"); os.makedirs(self.dir, exist_ok=True)

    def path(self, n): return os.path.join(self.dir, n + ".db")
    def url(self, n): return "file:" + self.path(n)

    def create(self, n):
        for s in ("", "-wal", "-shm", "-journal"):
            if os.path.exists(self.path(n) + s): os.remove(self.path(n) + s)

    def copy(self, a, b):
        self.create(b)
        src, dst = sqlite3.connect(self.path(a)), sqlite3.connect(self.path(b))
        src.backup(dst); src.close(); dst.close()

    def execute(self, n, sql):
        c = sqlite3.connect(self.path(n), isolation_level=None)
        fk = re.search(r"^\s*PRAGMA\s+foreign_keys\s*=\s*OFF\s*;\s*$", sql, re.I | re.M) and re.search(r"^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;\s*$", sql, re.I | re.M)
        if fk: c.execute("PRAGMA foreign_keys=OFF")
        else: c.execute("PRAGMA foreign_keys=ON")
        try:
            c.executescript("BEGIN;\n" + sql + "\nCOMMIT;")
        except Exception:
            if c.in_transaction: c.execute("ROLLBACK")
            raise
        finally:
            c.close()

    def rows(self, n, sql, params=()):
        c = sqlite3.connect(self.path(n)); c.row_factory = sqlite3.Row
        try: return [dict(r) for r in c.execute(sql, params)]
        finally: c.close()


class Postgres:
    def __init__(self):
        self.ctr, self.port = CFG["pg"]["container"], CFG["pg"]["port"]
        # Named external databases (a live stack in reconcile mode) are reached by URL through the
        # same container's psql client; everything else lives inside the disposable container.
        self.external = CFG["pg"].get("external", {})

    def url(self, n): return self.external.get(n) or f"postgresql://happier:happier@127.0.0.1:{self.port}/{n}"

    def psql(self, n, sql, single=False):
        target = ["-d", self.external[n]] if n in self.external else ["-U", "happier", "-p", str(CFG["pg"].get("inner_port", 5432)), "-d", n]
        cmd = ["docker", "exec", "-i", self.ctr, "psql", "-X", "-q", *target, "-v", "ON_ERROR_STOP=1", "-At"]
        if single: cmd.append("-1")
        return run(cmd, input=sql).stdout

    def create(self, n):
        self.psql("happier", f'DROP DATABASE IF EXISTS "{n}" WITH (FORCE);'); self.psql("happier", f'CREATE DATABASE "{n}";')

    def copy(self, a, b):
        self.psql("happier", f'DROP DATABASE IF EXISTS "{b}" WITH (FORCE);'); self.psql("happier", f'CREATE DATABASE "{b}" TEMPLATE "{a}";')

    def execute(self, n, sql): self.psql(n, sql, single=True)
    def json(self, n, sql): return json.loads(self.psql(n, sql).strip() or "null")


class Mysql:
    def __init__(self):
        self.ctr, self.port = CFG["mysql"]["container"], CFG["mysql"]["port"]

    def url(self, n): return f"mysql://root:happier@127.0.0.1:{self.port}/{n}"

    def cli(self, n, sql, extra=()):
        return run(["docker", "exec", "-i", self.ctr, "mysql", "-uroot", "-phappier", "--default-character-set=utf8mb4", *extra, n], input=sql).stdout

    def create(self, n):
        self.cli("mysql", f"DROP DATABASE IF EXISTS `{n}`; CREATE DATABASE `{n}`;")

    def copy(self, a, b):
        self.create(b)
        dump = run(["docker", "exec", self.ctr, "mysqldump", "-uroot", "-phappier", "--routines", "--triggers", "--hex-blob", "--single-transaction", "--set-gtid-purged=OFF", a]).stdout
        self.cli(b, dump)

    def execute(self, n, sql): self.cli(n, sql)

    def execute_statements(self, n, stmts):
        """Trigger bodies contain ';', which the mysql client would split on."""
        self.cli(n, "DELIMITER //\n" + "".join(st.rstrip().rstrip(";") + "\n//\n" for st in stmts))

    def json(self, n, sql):
        out = self.cli(n, sql, ("-N", "-B", "--raw")).strip()
        return None if out in ("", "NULL") else json.loads(out)


DB = {"sqlite": Sqlite, "postgres": Postgres, "mysql": Mysql}[PROVIDER]()


# ---------------------------------------------------------------- deployer (app code)
class Deployer:
    def __init__(self, tree):
        self.tree = tree
        self.p = subprocess.Popen(
            ["node", "--conditions=happier-source", "--import", os.path.join(tree, "packages/cli-common/registerSourceRuntime.mjs"), CFG["deploy_mjs"]],
            cwd=os.path.join(tree, "apps/server"), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(os.path.join(JOB, f"deployer-{os.path.basename(tree)}.stderr"), "a"), text=True)

    def deploy(self, db, variant, raw):
        self.p.stdin.write(json.dumps({"provider": PROVIDER, "url": DB.url(db), "variant": variant, "raw": raw}) + "\n"); self.p.stdin.flush()
        while True:
            line = self.p.stdout.readline()
            if not line: raise RuntimeError("deployer exited")
            if line.startswith("@@DEPLOY "):
                r = json.loads(line[9:])
                if not r["ok"]: raise RuntimeError(f"deploy {variant} -> {db}: {r['error']}")
                return r


VARIANTS = os.path.join(JOB, "variants")


def variant(name, folders):
    """folders: list of (name, source_dir). Hard-links migration files into a private variant dir."""
    d = os.path.join(VARIANTS, name)
    if os.path.isdir(d): return d
    os.makedirs(os.path.join(d, "migrations"))
    shutil.copy(os.path.join(REF_DIR, "schema.prisma"), os.path.join(d, "schema.prisma"))
    shutil.copy(os.path.join(REF_DIR, "migrations", "migration_lock.toml"), os.path.join(d, "migrations", "migration_lock.toml"))
    for n, src in folders:
        os.makedirs(os.path.join(d, "migrations", n))
        for f in os.listdir(src):
            os.link(os.path.join(src, f), os.path.join(d, "migrations", n, f))
    return d


# ---------------------------------------------------------------- semantic schema
def norm_sql(s):
    if s is None: return None
    s = re.sub(r"[\"`\[\]]", "", str(s)); s = re.sub(r"\s+", " ", s).strip().lower()
    return re.sub(r"\s*([(),=<>])\s*", r"\1", s)


def norm_pg_expr(s):
    """Deparsed CHECK text depends on the column type at creation time (varchar vs text casts)."""
    if s is None: return None
    s = re.sub(r"::(?:character varying|text|integer|bigint|numeric|jsonb|json|boolean)(?:\[\])?", "", s)
    return re.sub(r"[\s()]", "", s)


def sqlite_checks(sql):
    out, i = [], 0
    for m in re.finditer(r"\bCHECK\s*\(", sql, re.I):
        j, depth = m.end(), 1
        while j < len(sql) and depth:
            depth += {"(": 1, ")": -1}.get(sql[j], 0); j += 1
        out.append(norm_sql(sql[m.end():j - 1]))
    return sorted(out)


def snapshot(db):
    if PROVIDER == "sqlite":
        snap = {"tables": {}, "columns": {}, "fks": {}, "indexes": {}, "triggers": {}, "views": {}}
        master = DB.rows(db, "SELECT type, name, tbl_name, sql FROM sqlite_master")
        for r in master:
            if r["type"] != "table" or r["name"].startswith("sqlite_") or r["name"] == "_prisma_migrations": continue
            t, sql = r["name"], r["sql"] or ""
            uniques = sorted(
                ",".join(x["name"] for x in DB.rows(db, f"SELECT name FROM pragma_index_info('{il['name']}') ORDER BY seqno"))
                for il in DB.rows(db, f"SELECT name, origin FROM pragma_index_list('{t}')") if il["origin"] in ("u", "pk"))
            snap["tables"][t] = {"checks": sqlite_checks(sql), "strict": bool(re.search(r"\)\s*STRICT\b", sql, re.I)),
                                 "without_rowid": bool(re.search(r"WITHOUT\s+ROWID", sql, re.I)), "uniques": uniques}
            for c in DB.rows(db, f"SELECT * FROM pragma_table_xinfo('{t}')"):
                snap["columns"][f"{t}.{c['name']}"] = {"type": (c["type"] or "").upper(), "notnull": c["notnull"], "default": norm_sql(c["dflt_value"]), "pk": c["pk"], "hidden": c["hidden"]}
            fks = {}
            for f in DB.rows(db, f"SELECT * FROM pragma_foreign_key_list('{t}')"):
                fks.setdefault(f["id"], []).append(f)
            for fl in fks.values():
                fl.sort(key=lambda x: x["seq"])
                key = f"{t}({','.join(x['from'] for x in fl)})->{fl[0]['table']}({','.join(str(x['to']) for x in fl)})"
                snap["fks"][key] = {"on_update": fl[0]["on_update"], "on_delete": fl[0]["on_delete"], "match": fl[0]["match"]}
        for r in master:
            if r["type"] == "index" and r["sql"]:
                cols = [(x["name"], x["desc"], x["coll"]) for x in DB.rows(db, f"SELECT name, [desc], coll FROM pragma_index_xinfo('{r['name']}') WHERE key=1 ORDER BY seqno")]
                where = re.search(r"\bWHERE\b(.*)$", r["sql"], re.I | re.S)
                unique = bool(re.match(r"\s*CREATE\s+UNIQUE", r["sql"], re.I))
                snap["indexes"][r["name"]] = {"table": r["tbl_name"], "unique": unique, "cols": cols, "where": norm_sql(where.group(1)) if where else None}
            elif r["type"] == "trigger":
                snap["triggers"][r["name"]] = {"table": r["tbl_name"], "sql": norm_sql(r["sql"])}
            elif r["type"] == "view":
                snap["views"][r["name"]] = norm_sql(r["sql"])
        return snap
    if PROVIDER == "postgres":
        raw = DB.json(db, open(CFG["pg_semantic_query"]).read())
        enums = DB.json(db, """SELECT COALESCE(jsonb_agg(jsonb_build_object('type',t.typname,'labels',(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid)) ORDER BY t.typname),'[]') FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=current_schema() AND t.typtype='e'""")
        funcs = DB.json(db, """SELECT COALESCE(jsonb_agg(jsonb_build_object('name',p.proname,'def',pg_get_functiondef(p.oid)) ORDER BY p.proname),'[]') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=current_schema() AND p.prokind='f'""")
        return {"tables": {r["table_name"]: r for r in raw["tables"]},
                "columns": {f"{r['table_name']}.{r['column_name']}": r for r in raw["columns"]},
                "constraints": {f"{r['table_name']}.{r['conname']}": {**r, "definition": norm_pg_expr(r["definition"])} for r in raw["constraints"]},
                "indexes": {f"{r['table_name']}.{r['index_name']}": r for r in raw["indexes"]},
                "triggers": {f"{r['table_name']}.{r['trigger_name']}": r for r in raw["triggers"]},
                "enums": {r["type"]: r["labels"] for r in enums},
                "functions": {r["name"]: r["def"] for r in funcs}}
    q = lambda sql: DB.json(db, sql) or []
    w = "TABLE_SCHEMA=DATABASE() AND TABLE_NAME<>'_prisma_migrations'"
    snap = {"tables": {r["t"]: r for r in q(f"SELECT JSON_ARRAYAGG(JSON_OBJECT('t',TABLE_NAME,'engine',ENGINE,'coll',TABLE_COLLATION)) FROM information_schema.TABLES WHERE {w} AND TABLE_TYPE='BASE TABLE'")},
            "columns": {f"{r['t']}.{r['c']}": r for r in q(f"SELECT JSON_ARRAYAGG(JSON_OBJECT('t',TABLE_NAME,'c',COLUMN_NAME,'type',COLUMN_TYPE,'null',IS_NULLABLE,'default',COLUMN_DEFAULT,'extra',EXTRA,'coll',COLLATION_NAME,'gen',GENERATION_EXPRESSION)) FROM information_schema.COLUMNS WHERE {w}")},
            "indexes": {}, "fks": {}, "checks": {}, "triggers": {}}
    for r in sorted(q(f"SELECT JSON_ARRAYAGG(JSON_OBJECT('t',TABLE_NAME,'i',INDEX_NAME,'nu',NON_UNIQUE,'seq',SEQ_IN_INDEX,'c',COLUMN_NAME,'sub',SUB_PART,'coll',COLLATION,'expr',EXPRESSION,'type',INDEX_TYPE)) FROM information_schema.STATISTICS WHERE {w}"), key=lambda r: r["seq"]):
        e = snap["indexes"].setdefault(f"{r['t']}.{r['i']}", {"unique": r["nu"] == 0, "type": r["type"], "cols": []})
        e["cols"].append([r["c"], r["sub"], r["coll"], r["expr"]])
    for r in q("SELECT JSON_ARRAYAGG(JSON_OBJECT('t',k.TABLE_NAME,'n',k.CONSTRAINT_NAME,'c',k.COLUMN_NAME,'rt',k.REFERENCED_TABLE_NAME,'rc',k.REFERENCED_COLUMN_NAME,'pos',k.ORDINAL_POSITION,'upd',r.UPDATE_RULE,'del',r.DELETE_RULE)) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.TABLE_SCHEMA=DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL"):
        e = snap["fks"].setdefault(f"{r['t']}.{r['n']}", {"rt": r["rt"], "upd": r["upd"], "del": r["del"], "cols": []})
        e["cols"].append([r["pos"], r["c"], r["rc"]]); e["cols"].sort()
    for r in q("SELECT JSON_ARRAYAGG(JSON_OBJECT('t',tc.TABLE_NAME,'n',tc.CONSTRAINT_NAME,'clause',cc.CHECK_CLAUSE)) FROM information_schema.TABLE_CONSTRAINTS tc JOIN information_schema.CHECK_CONSTRAINTS cc ON cc.CONSTRAINT_SCHEMA=tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME=tc.CONSTRAINT_NAME WHERE tc.TABLE_SCHEMA=DATABASE() AND tc.CONSTRAINT_TYPE='CHECK'"):
        snap["checks"][f"{r['t']}.{r['n']}"] = r["clause"]
    # Stored CHECK text carries the creating connection's charset introducers; compare it without them.
    snap["checks"] = {k: re.sub(r"_utf8mb[34]|_utf8|_ascii|_latin1|_binary|\\|[`\s()]", "", v or "") for k, v in snap["checks"].items()}
    for r in q("SELECT JSON_ARRAYAGG(JSON_OBJECT('n',TRIGGER_NAME,'t',EVENT_OBJECT_TABLE,'timing',ACTION_TIMING,'event',EVENT_MANIPULATION,'body',ACTION_STATEMENT,'ord',ACTION_ORDER)) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()"):
        snap["triggers"][r["n"]] = r
    return snap


def compare(a, b):
    out = {}
    for cat in sorted(set(a) | set(b)):
        A, B = a.get(cat, {}), b.get(cat, {})
        d = {"only_left": sorted(set(A) - set(B)), "only_right": sorted(set(B) - set(A)),
             "changed": sorted(k for k in set(A) & set(B) if A[k] != B[k])}
        if any(d.values()): out[cat] = d
    return out


def compare_summary(c):
    return {cat: {k: len(v) for k, v in d.items() if v} for cat, d in c.items()}


# ---------------------------------------------------------------- patch generation (what prisma's differ leaves)
def q_ident(s): return {"mysql": f"`{s}`"}.get(PROVIDER, f'"{s}"')


def patch(work, target, cmp):
    """SQL that turns `work` into `target` for the categories prisma's differ does not manage."""
    W, T, sql = snapshot(work), snapshot(target), []
    if PROVIDER == "postgres":
        for key in cmp.get("functions", {}).get("only_right", []) + cmp.get("functions", {}).get("changed", []):
            sql.append(T["functions"][key].rstrip().rstrip(";") + ";")
        for key in cmp.get("triggers", {}).get("only_left", []) + cmp.get("triggers", {}).get("changed", []):
            t, g = W["triggers"][key]["table_name"], W["triggers"][key]["trigger_name"]
            sql.append(f'DROP TRIGGER IF EXISTS "{g}" ON "{t}";')
        for key in cmp.get("triggers", {}).get("only_right", []) + cmp.get("triggers", {}).get("changed", []):
            r = T["triggers"][key]
            sql.append(r["function_definition"].rstrip().rstrip(";") + ";"); sql.append(r["definition"].rstrip(";") + ";")
        for key in cmp.get("constraints", {}).get("only_left", []) + cmp.get("constraints", {}).get("changed", []):
            r = W["constraints"][key]; sql.append(f'ALTER TABLE "{r["table_name"]}" DROP CONSTRAINT IF EXISTS "{r["conname"]}";')
        for key in cmp.get("constraints", {}).get("only_right", []) + cmp.get("constraints", {}).get("changed", []):
            r = T["constraints"][key]
            d = DB.json(target, f"SELECT to_jsonb(pg_get_constraintdef(k.oid)) FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid WHERE c.relname='{r['table_name']}' AND k.conname='{r['conname']}' AND c.relnamespace=to_regnamespace(current_schema())")
            sql.append(f'ALTER TABLE "{r["table_name"]}" ADD CONSTRAINT "{r["conname"]}" {d};')
        cons = {r["conname"] for r in T["constraints"].values()}
        for key in cmp.get("indexes", {}).get("only_left", []) + cmp.get("indexes", {}).get("changed", []):
            r = W["indexes"][key]
            if r["index_name"] not in cons: sql.append(f'DROP INDEX IF EXISTS "{r["index_name"]}";')
        for key in cmp.get("indexes", {}).get("only_right", []) + cmp.get("indexes", {}).get("changed", []):
            r = T["indexes"][key]
            if r["index_name"] not in cons: sql.append(r["definition"] + ";")
        for key in cmp.get("columns", {}).get("changed", []):
            a, b = W["columns"][key], T["columns"][key]; t, c = b["table_name"], b["column_name"]
            if a["column_default"] != b["column_default"]:
                sql.append(f'ALTER TABLE "{t}" ALTER COLUMN "{c}" ' + (f'SET DEFAULT {b["column_default"]};' if b["column_default"] is not None else "DROP DEFAULT;"))
            if (a["data_type"], a["collation_name"]) != (b["data_type"], b["collation_name"]):
                coll = f' COLLATE "{b["collation_schema"]}"."{b["collation_name"]}"' if b["collation_name"] else ""
                sql.append(f'ALTER TABLE "{t}" ALTER COLUMN "{c}" TYPE {b["data_type"]}{coll};')
            if a["is_nullable"] != b["is_nullable"]:
                sql.append(f'ALTER TABLE "{t}" ALTER COLUMN "{c}" ' + ("DROP NOT NULL;" if b["is_nullable"] else "SET NOT NULL;"))
        return "\n".join(sql)
    if PROVIDER == "sqlite":
        master_t = {r["name"]: r for r in DB.rows(target, "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL")}
        rebuild = set()
        for cat in ("tables", "columns", "fks"):
            for k in sum(cmp.get(cat, {}).values(), []):
                t = k.split(".")[0].split("(")[0]
                if t in T["tables"] and t in W["tables"]: rebuild.add(t)
        for t in sorted(rebuild):
            cols_w = {k.split(".", 1)[1] for k in W["columns"] if k.split(".", 1)[0] == t and not W["columns"][k]["hidden"]}
            cols_t = [k.split(".", 1)[1] for k in T["columns"] if k.split(".", 1)[0] == t and not T["columns"][k]["hidden"]]
            common = ", ".join(f'"{c}"' for c in cols_t if c in cols_w)
            ddl = re.sub(r'^\s*CREATE\s+TABLE\s+("?)' + re.escape(t) + r'\1', f'CREATE TABLE "new_{t}"', master_t[t]["sql"], count=1, flags=re.I)
            sql += [ddl + ";", f'INSERT INTO "new_{t}" ({common}) SELECT {common} FROM "{t}";', f'DROP TABLE "{t}";', f'ALTER TABLE "new_{t}" RENAME TO "{t}";']
            for r in master_t.values():
                if r["tbl_name"] == t and r["type"] in ("index", "trigger"): sql.append(r["sql"] + ";")
        for cat, typ in (("indexes", "INDEX"), ("triggers", "TRIGGER"), ("views", "VIEW")):
            d = cmp.get(cat, {})
            for k in d.get("only_left", []) + d.get("changed", []):
                if (W[cat][k].get("table") if isinstance(W[cat][k], dict) else None) not in rebuild: sql.append(f'DROP {typ} IF EXISTS "{k}";')
            for k in d.get("only_right", []) + d.get("changed", []):
                if (T[cat][k].get("table") if isinstance(T[cat][k], dict) else None) not in rebuild: sql.append(master_t[k]["sql"] + ";")
        if rebuild: sql = ["PRAGMA foreign_keys=OFF;"] + sql + ["PRAGMA foreign_keys=ON;"]
        return "\n".join(sql)
    raise ValueError(f"Prisma residual patch is unsupported for {PROVIDER}")


def preserve_postgres_retired_custody_constraint_names(sql):
    # Prisma folds the authored table rename into a CREATE. Preserve the names
    # that the old table's five existing NOT NULL constraints carry through the
    # rename. PostgreSQL 17 accepts column constraint names without storing them.
    def name_columns(match):
        body = match[2]
        for column in ("id", "accountId", "pluginId", "capacitySlot", "retiredAt"):
            name = f"SessionSubagentCustodyRetiredGeneration_{column}_not_null"
            body, count = re.subn(
                rf'^([ \t]*"{column}" [^\n]+?) NOT NULL\b',
                rf'\1 CONSTRAINT "{name}" NOT NULL', body, flags=re.MULTILINE,
            )
            if count != 1:
                raise RuntimeError(f"Expected one NOT NULL column SessionSubagentCustodyRetiredSource.{column}")
        return match[1] + body + match[3]

    return re.sub(
        r'(CREATE TABLE "public"\."SessionSubagentCustodyRetiredSource" \(\n)(.*?)(\n\);)',
        name_columns, sql, flags=re.DOTALL,
    )


def use_postgres_deployment_schema(sql):
    """Keep authored PostgreSQL's search-path semantics in generated single-schema DDL."""
    chunks, start = [], 0
    for kind, i, j in sql_tokens(sql):
        if kind == "identifier" and sql[i:j] == '"public"' and sql.startswith('."', j):
            chunks.append(sql[start:i])
            start = j + 1
    chunks.append(sql[start:])
    return "".join(chunks)


def prisma_diff(a, b):
    p = run([CFG["prisma"], "migrate", "diff", "--from-url", DB.url(a), "--to-url", DB.url(b), "--script"], cwd=JOB)
    s = "" if "This is an empty migration" in p.stdout else p.stdout.strip()
    if PROVIDER == "sqlite" and s:
        # SQLite refuses Prisma's generated names for UNIQUE-constraint autoindexes.
        # The catalog patch restores table-level uniqueness from the target DDL.
        s = re.sub(r'(?:--[^\n]*\n)?(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\s+"sqlite_autoindex_[^"]*"[^;]*;\n?', "", s)
    if PROVIDER == "postgres":
        s = use_postgres_deployment_schema(preserve_postgres_retired_custody_constraint_names(s))
    return s


def mysql_create_table(db, table):
    output = DB.cli(db, f"SHOW CREATE TABLE `{table}`", ("-N", "-B", "--raw"))
    return re.sub(r" AUTO_INCREMENT=\d+(?= |$)", "", output.split("\t", 1)[1].strip())


def mysql_catalog_delta(source, target):
    """Use catalog comparisons and exact SHOW CREATE definitions to preserve MySQL DDL."""
    before, after = snapshot(source), snapshot(target)
    delta = compare(before, after)
    sql = []

    def lost(category):
        changes = delta.get(category, {})
        return set(changes.get("only_left", [])) | set(changes.get("changed", []))

    def gained(category):
        changes = delta.get(category, {})
        return set(changes.get("only_right", [])) | set(changes.get("changed", []))

    def member(key):
        return key.split(".", 1)

    dropped_tables = before["tables"].keys() - after["tables"].keys()
    created_tables = after["tables"].keys() - before["tables"].keys()
    structural_tables = dropped_tables | {member(k)[0] for k in lost("indexes") | lost("columns")}
    old_fks = lost("fks") | {
        k for k, fk in before["fks"].items()
        if member(k)[0] in structural_tables or fk["rt"] in structural_tables
    }
    new_fks = gained("fks") | (old_fks & after["fks"].keys())

    # Release both sides of any affected FK before touching its supporting indexes or columns.
    # Reinstall the target FK after all participating tables and keys exist so MySQL validates rows.
    for key in sorted(old_fks):
        table, name = member(key)
        sql.append(f"ALTER TABLE `{table}` DROP FOREIGN KEY `{name}`;")
    for name in sorted(lost("triggers")):
        sql.append(f"DROP TRIGGER `{name}`;")
    for table in sorted(dropped_tables):
        sql.append(f"DROP TABLE `{table}`;")

    def strip_fks(ddl):
        lines = [line for line in ddl.splitlines() if not re.match(r"\s*CONSTRAINT `[^`]+` FOREIGN KEY", line)]
        return re.sub(r",\n\)", "\n)", "\n".join(lines))

    alter = {}
    definitions = {}

    def add(table, clause):
        alter.setdefault(table, []).append(clause)

    def definition(category, table, name):
        if table not in definitions:
            definitions[table] = mysql_create_table(target, table).splitlines()
        patterns = {
            "columns": rf"^`{re.escape(name)}` ",
            "checks": rf"^CONSTRAINT `{re.escape(name)}` CHECK ",
            "indexes": (r"^PRIMARY KEY " if name == "PRIMARY"
                        else rf"^(?:(?:UNIQUE|FULLTEXT|SPATIAL) )?KEY `{re.escape(name)}` "),
            "fks": rf"^CONSTRAINT `{re.escape(name)}` FOREIGN KEY ",
        }
        matches = [line.strip().removesuffix(",") for line in definitions[table] if re.match(patterns[category], line.strip())]
        if len(matches) != 1:
            raise RuntimeError(f"Expected one SHOW CREATE definition for {table}.{name} ({category})")
        return matches[0]

    for table in sorted(created_tables):
        sql.append(strip_fks(mysql_create_table(target, table)) + ";")
    for category in ("checks", "indexes", "columns"):
        for key in sorted(lost(category)):
            table, name = member(key)
            if table in dropped_tables:
                continue
            if category == "columns" and key in after["columns"]:
                continue
            kind = {"checks": "CHECK", "indexes": "INDEX", "columns": "COLUMN"}[category]
            add(table, "DROP PRIMARY KEY" if category == "indexes" and name == "PRIMARY" else f"DROP {kind} `{name}`")
    for category in ("columns", "indexes", "checks"):
        for key in sorted(gained(category)):
            table, name = member(key)
            if table in created_tables:
                continue
            verb = "MODIFY COLUMN" if category == "columns" and key in before["columns"] else "ADD"
            add(table, f"{verb} {definition(category, table, name)}")
    for table in sorted(alter):
        # A combined ALTER lets MySQL replace a primary key on an AUTO_INCREMENT column atomically.
        sql.append(f"ALTER TABLE `{table}` " + ", ".join(alter[table]) + ";")
    for key in sorted(new_fks):
        table, name = member(key)
        sql.append(f"ALTER TABLE `{table}` ADD {definition('fks', table, name)};")
    for name in sorted(gained("triggers"), key=lambda k: (after["triggers"][k]["t"], after["triggers"][k]["ord"], k)):
        trigger = after["triggers"][name]
        sql.append(f"CREATE TRIGGER `{name}` {trigger['timing']} {trigger['event']} ON `{trigger['t']}` FOR EACH ROW {trigger['body']};")
    return sql


# ---------------------------------------------------------------- generation
POSTGRES_TRANSACTION_CONTROL = re.compile(
    r"^(?:BEGIN|END|COMMIT|ROLLBACK|ABORT|SAVEPOINT|RELEASE|START\s+TRANSACTION|"
    r"PREPARE\s+TRANSACTION|SET\s+(?:(?:SESSION\s+CHARACTERISTICS\s+AS|LOCAL|SESSION)\s+)?TRANSACTION)\b",
    re.I,
)


def postgres_joined_step(sql):
    """Remove a standalone transaction wrapper from an authored PostgreSQL step."""
    statements = list(statement_spans(sql))
    control = [(statement, start, end) for statement, start, end in statements
               if POSTGRES_TRANSACTION_CONTROL.match(statement)]
    if not control:
        return sql
    if control != [statements[0], statements[-1]] or [s.upper() for s, _, _ in control] != ["BEGIN", "COMMIT"]:
        raise RuntimeError(f"Unsupported transaction control in joined PostgreSQL step: {control[0][0]}")
    lines = []
    for statement, start, end in control:
        line_start = sql.rfind("\n", 0, start) + 1
        newline = sql.find("\n", end)
        line_end = len(sql) if newline == -1 else newline + 1
        if sql[line_start:line_end].strip().upper() != f"{statement.upper()};":
            raise RuntimeError(f"Unsupported transaction control in joined PostgreSQL step: {statement}")
        lines.append((line_start, line_end))
    (begin_start, begin_end), (commit_start, commit_end) = lines
    return sql[:begin_start] + sql[begin_end:commit_start] + sql[commit_end:]


def kept_migration_names(only):
    kept = [l.split("\t")[0] for l in open(os.path.join(CFG["inv"], f"data-{PROVIDER}.tsv")).read().splitlines()[1:] if l.split("\t")[1].startswith("KEEP")]
    if PROVIDER == "mysql" and MYSQL_ACCOUNT_CHANGE_SESSION_INDEX in only:
        # MySQL replaces an implicit FK index when this index is created, but keeps an explicit
        # FK index after a logical restore. Replay the authored CREATE so MySQL makes that decision.
        kept.append(MYSQL_ACCOUNT_CHANGE_SESSION_INDEX)
    if PROVIDER == "postgres" and POSTGRES_AUTOMATION_STAGING in only:
        # The long staging table names collide when the engine generates NOT NULL
        # names. Replay their authored CREATE order to keep the same suffixes.
        kept.append(POSTGRES_AUTOMATION_STAGING)
    return kept


def released_services():
    """The connected services of a released Home, from the map the server itself uses."""
    script = (
        "import { createHash } from 'node:crypto';"
        "import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID as services } from "
        "'./packages/protocol/src/connect/generatedBuiltInLegacyConnectedAccountCompatibility.ts';"
        "console.log(JSON.stringify(Object.entries(services).map(([id, entry]) => {"
        "const { pluginId, localId } = entry.service;"
        "const modes = { ...entry.unsupportedAuthenticationModeByCredentialKind, ...entry.authenticationModeByCredentialKind };"
        "return [id, pluginId, localId, createHash('sha256').update(JSON.stringify(['service', pluginId, localId])).digest('hex'),"
        "entry.defaultAuthenticationModeId, modes.oauth, modes.token];})));"
    )
    rows = json.loads(run(["node", "--input-type=module", "-e", script], cwd=CFG["overlay"]).stdout)
    if not all(value and "'" not in value for row in rows for value in row):
        raise RuntimeError("Every released connected service needs a mode for both credential kinds")
    return rows


def released_rows():
    """What happens to released rows that 0.3 does not take, before the first schema change."""
    sql = Path(__file__).with_name("released-rows").joinpath(f"{PROVIDER}.sql").read_text()
    if sql.count("/* known services */") != 1:
        raise RuntimeError("The released rows need one list of known services")
    return sql.replace("/* known services */", ", ".join(f"'{row[0]}'" for row in released_services()))


def upgraded_step(name, sql):
    """Correct an authored step for a stopped released Home. Its predecessor checks are answered by released_rows()."""
    def cut(start, end, keep_end=False):
        nonlocal sql
        i = sql.find(start)
        j = sql.find(end, i)
        if i < 0 or j < 0 or sql.find(start, j + len(end)) >= 0:
            raise RuntimeError(f"Recheck the upgrade correction of {name}: {start}")
        sql = sql[:i] + sql[j + (0 if keep_end else len(end)):]

    if name == V4 and PROVIDER != "sqlite":
        if PROVIDER == "postgres":
            cut('CREATE TEMPORARY TABLE "_QualifiedActivationGuard"', ") violations;\n\n")
        else:
            cut("-- Fail closed on every legacy-data violation", "rejects the predecessor data.\n\n")
            cut("-- MySQL's default text collation", "-- facts fail the preflight instead of being silently converted or cross-linked.\n")
            cut("DROP TEMPORARY TABLE IF EXISTS `_QualifiedActivationGuard`;", "\nDROP TEMPORARY TABLE `_QualifiedActivationGuard`;\n\n")
        rows = ",\n".join("    (" + ", ".join(f"'{value}'" for value in row) + ")" for row in released_services())
        sql, count = re.subn(rf"(INSERT INTO {q_ident('_QualifiedLegacyServiceMap')} VALUES\n)[^;]*;",
                             lambda match: match[1] + rows + ";", sql)
        if count != 1:
            raise RuntimeError(f"Recheck the connected service map of {name}")
    elif name == EVENT_AUTOMATIONS:
        cut("-- Pre-effect V2 queued/claimed Runs", {
            "postgres": "END $$;\n\n", "sqlite": 'DROP TABLE "_AutomationRun_open_frozen_input_preflight";\n\n',
            "mysql": "DROP TEMPORARY TABLE `_AutomationRun_open_frozen_input_preflight`;\n\n"}[PROVIDER])
        if PROVIDER == "postgres":  # SQLite and MySQL create it here; the PostgreSQL step left it out.
            sql = sql.rstrip() + '\n\nCREATE INDEX "AutomationRun_state_dueAt_idx" ON "AutomationRun"("state", "dueAt");\n'
    elif name == SESSION_ENVELOPES:
        table = q_ident("session_envelope_conflicting_legacy_bytes")
        cut(f"CREATE TEMPORARY TABLE {table}", f"DROP {'TEMPORARY ' if PROVIDER == 'mysql' else ''}TABLE {table};\n\n")
    elif name == VOICE_GRANT:  # the trigger served 0.2 servers that still wrote during a rolling deployment
        cut("-- Rolling-deploy compatibility", "-- Preserve exact known provenance", keep_end=True)
        cut(" Install the\n", "race the backfill.")
    elif name == VOICE_LEASE_REBUILD and PROVIDER == "sqlite":
        cut('DROP TRIGGER "VoiceSessionLease_preserve_conversation_grant";', "\n")
        cut('CREATE TRIGGER "VoiceSessionLease_preserve_conversation_grant"', "\nEND;\n\n")
    elif name == DISCUSSION_MENTIONS and PROVIDER == "sqlite":
        # Its ordered aggregate needs SQLite 3.44; Bun uses the older system SQLite of a Mac.
        sql = "-- No released Home has Discussions, so there is no mention to rewrite.\n"
    return sql


def upgrade_sources(released, only):
    sources = {n: os.path.join(REF_DIR, "migrations", n) for n in only}

    def correct(name, sql):
        target = Path(JOB) / "corrected" / name
        target.mkdir(parents=True, exist_ok=True)
        (target / "migration.sql").write_text(sql)
        sources[name] = str(target)

    first = only[0]
    correct(first, released_rows() + "\n" + (Path(sources[first]) / "migration.sql").read_text())
    for name in (V4, EVENT_AUTOMATIONS, SESSION_ENVELOPES, VOICE_GRANT, VOICE_LEASE_REBUILD, DISCUSSION_MENTIONS):
        if name in sources:
            authored = (Path(sources[name]) / "migration.sql").read_text()
            if (sql := upgraded_step(name, authored)) != authored:
                correct(name, sql)
    if PROVIDER != "sqlite" or ACCOUNT_SIGN_OUT not in released or ACCOUNT_REBUILD not in sources:
        return sources

    # 0.2.29 already added this column before the earlier-dated 0.3 rebuild.
    # Correct the private upgrade input only. Fresh interleaved installs add it later.
    sql = (Path(sources[ACCOUNT_REBUILD]) / "migration.sql").read_text()
    end = '\n);\nINSERT INTO "new_Account"'
    if sql.count(end) != 1 or sql.count('"tokenEpoch",') != 2 or '"signInEpoch"' in sql:
        raise RuntimeError("Recheck SQLite Account copy against the released sign-out migration")
    sql = sql.replace(end, ',\n    "signInEpoch" INTEGER NOT NULL DEFAULT 0' + end)
    correct(ACCOUNT_REBUILD, sql.replace('"tokenEpoch",', '"tokenEpoch", "signInEpoch",'))
    return sources


def postgres_witness(name, body):
    # Prisma sends the file as one transaction. Each relation is introduced here and survives its commit. It
    # distinguishes a rollback from a commit interrupted before Prisma records completion.
    witness = {
        "20261220000100_v03_consolidated": "AccountLiveActivityTarget",
        "20261220000200_v03_consolidated_contract": "AccountPluginIntent",
        "20261220000201_v03_consolidated_part": "AccountApiToken",
        "20261220000202_v03_consolidated_part": "Discussion",
        "20261220000203_v03_consolidated_part": "Artifact_accountId_kind_idx",
        "20261220000204_v03_consolidated_part": "Session_accountId_externalIdentityTag_key",
        "20261220000205_v03_consolidated_part": "ProjectSource_audience_live_gin",
        "20261220000206_v03_consolidated_part": "Machine_active_live_id_idx",
    }[name]
    creates = re.compile(rf'^CREATE (?:UNIQUE )?(?:TABLE|INDEX) "{re.escape(witness)}"\s', re.MULTILINE)
    if len(creates.findall(body)) != 1:
        raise RuntimeError(f"Expected exactly one creation of the rollback witness {witness} in {name}")
    return f"-- happier:postgres-rollback-witness {witness}\n{body.rstrip()}\n"


def generate():
    released = migration_names(os.path.join(TAG_DIR, "migrations"))
    current = migration_names(os.path.join(REF_DIR, "migrations"))
    only = [n for n in current if n not in set(released)]
    kept = kept_migration_names(only)
    cps = sorted(set(kept) | {SSR_EXPAND, SSR_CONTRACT}, key=only.index)
    log(f"released={len(released)} 0.3-only={len(only)} kept={len(kept)} checkpoints={len(cps)}")
    rel = [(n, os.path.join(TAG_DIR, "migrations", n)) for n in released]
    sources = upgrade_sources(released, only)
    pfx = lambda k: variant(f"pfx-{k:04d}", rel + [(n, sources[n]) for n in only[:k]])
    dep = Deployer(CFG["tree"])
    for d in ("A", "B"): DB.create(d); dep.deploy(d, pfx(0), True)
    pos_a = pos_b = 0
    segs = [{"parts": [], "starts_with": None}]
    start_before = {V4} if PROVIDER == "sqlite" else set()
    if only[0] in cps:
        raise RuntimeError(f"{only[0]} would carry the released rows twice")
    segs[0]["parts"].append(f"-- ==== released rows\n{released_rows()}\n")

    def close_to(i):
        nonlocal pos_b
        if i > pos_b: dep.deploy("B", pfx(i), True); pos_b = i
        if pos_a == pos_b: return
        stmts = mysql_catalog_delta("A", "B") if PROVIDER == "mysql" else None
        dsql = "\n".join(stmts) if stmts is not None else prisma_diff("A", "B")
        open(os.path.join(JOB, f"diff-{i:04d}.sql"), "w").write(dsql)
        if PROVIDER == "mysql":  # mysqldump cannot round-trip some trigger bodies; rebuild C from the chain
            DB.create("C"); dep.deploy("C", pfx(0), True); dep.deploy("C", pfx(pos_a), True)
        else:
            DB.copy("A", "C")
        if stmts:
            DB.execute_statements("C", stmts)
        elif dsql:
            DB.execute("C", dsql)
        cmp = compare(snapshot("C"), snapshot("B"))
        psql = patch("C", "B", cmp) if cmp and stmts is None else ""
        if psql:
            DB.execute("C", psql)
        sc, sb = snapshot("C"), snapshot("B")
        left = compare(sc, sb)
        for cat, d in left.items():
            d["values"] = {k: [sc[cat].get(k), sb[cat].get(k)] for k in d["changed"][:20]}
        log(f"  segment diff {only[pos_a] if pos_a < len(only) else '-'}..{only[i - 1]}: diff={len(dsql)}B patch={len(psql)}B residual={compare_summary(left)}")
        if left:
            json.dump(left, open(os.path.join(JOB, f"residual-{i:04d}.json"), "w"), indent=1)
            raise RuntimeError(f"residual schema difference before {only[i] if i < len(only) else 'end'}")
        tag = f"{only[pos_a]} .. {only[i - 1]}"
        if dsql:
            owner = "MySQL catalog" if stmts is not None else "prisma migrate diff"
            segs[-1]["parts"].append(f"-- ==== schema: {owner} ({tag})\n{dsql}\n")
        if psql: segs[-1]["parts"].append(f"-- ==== schema: catalog patch, objects prisma's differ does not manage ({tag})\n{psql}\n")

    for k in cps:
        i = only.index(k)
        close_to(i)
        # A preparation directive must open its folder. The CONTRACT folder is the one opened after the
        # EXPAND folder: steps between EXPAND and CONTRACT ran after the TS backfill in the old chain too.
        if k in start_before and segs[-1]["parts"]: segs.append({"parts": [], "starts_with": None})
        if k == SSR_CONTRACT: segs[-1]["starts_with"] = SSR_CONTRACT
        body = open(os.path.join(sources[k], "migration.sql")).read()
        if segs[-1]["parts"] and body.lstrip().startswith("SELECT happier_prepare_"):
            raise RuntimeError(f"{k} carries a preparation directive and must start its folder")
        kept_body = postgres_joined_step(body) if PROVIDER == "postgres" else body
        annotation = (" (transaction wrapper removed)" if kept_body != body
                      else " (verbatim)" if sources[k].startswith(REF_DIR) else " (corrected for the upgrade)")
        segs[-1]["parts"].append(f"-- ==== kept: {k}/migration.sql{annotation}\n{kept_body.rstrip()}\n")
        for d in ("A", "B"): dep.deploy(d, pfx(i + 1), True)
        pos_a = pos_b = i + 1
        log(f"kept {k}")
        if k == SSR_EXPAND: segs.append({"parts": [], "starts_with": None})
    close_to(len(only))
    segs = [s for s in segs if s["parts"]]
    # An enum value
    # added by ALTER TYPE ... ADD VALUE cannot be used before commit (55P04), so split after that part.
    pieces = []
    for sg in segs:
        cur = []
        for part in sg["parts"]:
            cur.append(part)
            if PROVIDER == "postgres" and re.search(r"ALTER\s+TYPE\s+\S+\s+ADD\s+VALUE", part, re.I):
                pieces.append(cur); cur = []
        if cur: pieces.append(cur)
    # Names: the folder holding the SSR EXPAND step and the one holding the CONTRACT step keep the fixed
    # role names the app code is pointed at; other folders are numbered around them in order.
    out = os.path.join(JOB, "consolidated"); shutil.rmtree(out, ignore_errors=True); os.makedirs(out)
    named, group, seq = [], 0, 0
    for parts in pieces:
        text = "".join(parts)
        if PROVIDER == "postgres":
            for statement, _, _ in statement_spans(text):
                if POSTGRES_TRANSACTION_CONTROL.match(statement):
                    raise RuntimeError(f"Unsupported transaction control in joined PostgreSQL folder: {statement}")
        if f"kept: {SSR_EXPAND}/" in text: name, group, seq = NAMES["expand"], 1, 0
        elif f"kept: {SSR_CONTRACT}/" in text: name, group, seq = NAMES["contract"], 2, 0
        else:
            seq += 1
            name = f"2026122000{group:02d}{seq:02d}_v03_consolidated_part"
        if named and named[-1][0] >= name: raise RuntimeError(f"folder order clash at {name}: {[n for n, _ in named]}")
        if text.startswith(f"-- ==== kept: {V4}/") and PROVIDER == "sqlite" and name != NAMES["expand"]:
            raise RuntimeError("the SQLite V4 directive folder must be the EXPAND folder (app constant)")
        os.makedirs(os.path.join(out, name))
        body = text
        if "SELECT happier_prepare_" in body.split("\n", 2)[1]:
            body = body.split("\n", 1)[1]  # a preparation directive must stay the first statement
        if PROVIDER == "postgres":
            body = postgres_witness(name, body)
        with open(os.path.join(out, name, "migration.sql"), "w") as f: f.write(body)
        named.append((name, os.path.join(out, name)))
    log("consolidated folders: " + ", ".join(f"{n} ({os.path.getsize(os.path.join(p, 'migration.sql'))}B)" for n, p in named))
    snap_b = snapshot("B")
    json.dump(snap_b, open(os.path.join(JOB, "schema-old-chain-upgrade-order.json"), "w"), indent=1, sort_keys=True)
    dep.p.stdin.close(); dep.p.wait()
    return released, sources, rel, named


# ---------------------------------------------------------------- sample data on a baseline database
OVERRIDES = {
    "SessionSystemRecord": {"namespace": "fixture", "kind": "note"},
    "SessionPendingMessage": {"providerAction": "send"},
}
# These connected-service relationships and automation schedules need valid legacy values to reach
# their data migrations. seed_legacy_upgrade_examples inserts them after the generic fixtures.
EXPLICIT_SAMPLE = {"ServiceAccountToken", "ConnectedServiceAuthGroup", "ConnectedServiceAuthGroupMember",
                   "ConnectedServiceUsageSource", "Automation", "AutomationAssignment", "AutomationRun",
                   "AutomationRunEvent"}


def columns_of(db):
    if PROVIDER == "sqlite":
        tabs = [r["name"] for r in DB.rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'_prisma_migrations'")]
        cols = {t: [{"name": c["name"], "type": (c["type"] or "").upper(), "null": not c["notnull"], "pk": c["pk"], "default": c["dflt_value"]} for c in DB.rows(db, f"SELECT * FROM pragma_table_info('{t}')")] for t in tabs}
        fks = {t: [(f["from"], f["table"], f["to"]) for f in DB.rows(db, f"SELECT * FROM pragma_foreign_key_list('{t}')")] for t in tabs}
        return cols, fks, {}
    if PROVIDER == "postgres":
        rows = DB.json(db, """SELECT jsonb_agg(jsonb_build_object('t',c.table_name,'c',c.column_name,'type',c.data_type,'udt',c.udt_name,'null',c.is_nullable='YES','default',c.column_default,'pos',c.ordinal_position,'gen',c.is_generated='ALWAYS')) FROM information_schema.columns c WHERE c.table_schema=current_schema() AND c.table_name<>'_prisma_migrations'""")
        fk = DB.json(db, """SELECT COALESCE(jsonb_agg(jsonb_build_object('t',cl.relname,'c',a.attname,'rt',rc.relname,'rc',ra.attname)),'[]') FROM pg_constraint k JOIN pg_class cl ON cl.oid=k.conrelid JOIN pg_class rc ON rc.oid=k.confrelid JOIN LATERAL unnest(k.conkey,k.confkey) AS u(a1,a2) ON true JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=u.a1 JOIN pg_attribute ra ON ra.attrelid=k.confrelid AND ra.attnum=u.a2 WHERE k.contype='f' AND cl.relnamespace=to_regnamespace(current_schema())""")
        enums = DB.json(db, "SELECT COALESCE(jsonb_object_agg(t.typname,(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid)),'{}') FROM pg_type t WHERE t.typtype='e'")
        cols, fks = {}, {}
        for r in sorted(rows, key=lambda r: r["pos"]):
            cols.setdefault(r["t"], []).append({"name": r["c"], "type": r["type"].upper(), "udt": r["udt"], "null": r["null"], "default": r["default"], "pk": 0, "extra": "GENERATED" if r.get("gen") else ""})
        for r in fk: fks.setdefault(r["t"], []).append((r["c"], r["rt"], r["rc"]))
        return cols, fks, enums
    rows = DB.json(db, "SELECT JSON_ARRAYAGG(JSON_OBJECT('t',TABLE_NAME,'c',COLUMN_NAME,'type',COLUMN_TYPE,'null',IS_NULLABLE='YES','default',COLUMN_DEFAULT,'extra',EXTRA,'gen',GENERATION_EXPRESSION<>'','pos',ORDINAL_POSITION)) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME<>'_prisma_migrations'")
    fk = DB.json(db, "SELECT JSON_ARRAYAGG(JSON_OBJECT('t',TABLE_NAME,'c',COLUMN_NAME,'rt',REFERENCED_TABLE_NAME,'rc',REFERENCED_COLUMN_NAME)) FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL") or []
    cols, fks = {}, {}
    for r in sorted(rows, key=lambda r: r["pos"]):
        extra = "GENERATED" if r["gen"] else r["extra"].replace("DEFAULT_GENERATED", "")
        cols.setdefault(r["t"], []).append({"name": r["c"], "type": r["type"].upper(), "null": bool(r["null"]), "default": r["default"], "pk": 0, "extra": extra})
    for r in fk: fks.setdefault(r["t"], []).append((r["c"], r["rt"], r["rc"]))
    return cols, fks, {}


def literal(v):
    if v is None: return "NULL"
    if isinstance(v, bool): return ("TRUE" if v else "FALSE") if PROVIDER != "sqlite" else str(int(v))
    if isinstance(v, (int, float)): return str(v)
    if isinstance(v, bytes): return {"postgres": f"'\\x{v.hex()}'::bytea", "mysql": f"X'{v.hex()}'", "sqlite": f"X'{v.hex()}'"}[PROVIDER]
    return "'" + str(v).replace("'", "''") + "'"


def sample_value(t, c, i, enums):
    ty, name = c["type"], c["name"]
    if t in OVERRIDES and name in OVERRIDES[t]: return OVERRIDES[t][name]
    if c.get("udt") in enums: return enums[c["udt"]][i % len(enums[c["udt"]])]
    if ty.startswith("ENUM("): return re.findall(r"'([^']*)'", ty)[i % len(re.findall(r"'([^']*)'", ty))]
    if "JSON" in ty: return json.dumps({"sample": f"{t}.{name}", "i": i})
    if "BOOL" in ty or ty == "TINYINT(1)": return i % 2 == 0
    if re.search(r"INT|SERIAL", ty): return i + 1
    if re.search(r"REAL|DOUBLE|FLOAT|NUMERIC|DECIMAL", ty): return i + 0.5
    if re.search(r"TIMESTAMP|DATETIME|DATE", ty): return f"2026-11-0{i + 1} 10:00:0{i}"
    if re.search(r"BYTEA|BLOB|BINARY", ty): return bytes([i + 1] * 32)
    m = re.search(r"\((\d+)\)", ty); width = int(m.group(1)) if m else 191
    return f"{t[:14]}-{name[:14]}-{i}"[:width]


def insert_sample(db, table, row):
    columns = ", ".join(q_ident(key) for key in row)
    values = ", ".join(literal(value) for value in row.values())
    DB.execute(db, f"INSERT INTO {q_ident(table)} ({columns}) VALUES ({values});")


def seed_legacy_upgrade_examples(db, values):
    clock = "2026-11-05 10:00:00"
    clocks = {"createdAt": clock, "updatedAt": clock}
    service = "claude-subscription"
    for i, (schedule, target) in enumerate((("cron", "existing_session"), ("interval", "new_session"))):
        account = values[("Account", i)]["id"]
        machine = values[("Machine", i)]["id"]
        usage = values[("ProviderAccountUsageRecord", i)]["recordId"]
        group, automation, run_id = (f"legacy-{kind}-{i}" for kind in ("group", "automation", "run"))
        group_keys = {"accountId": account, "vendor": service, "groupId": "primary"}
        for profile, kind in (("work", "token"), ("home", "oauth")):
            insert_sample(db, "ServiceAccountToken", {
                **clocks, "id": f"legacy-credential-{i}-{profile}", "accountId": account, "vendor": service,
                "profileId": profile, "metadata": json.dumps({"kind": kind}), "token": profile.encode(),
            })
        insert_sample(db, "ConnectedServiceAuthGroup", {
            **clocks, **group_keys, "id": group, "activeProfileId": "work", "policyJson": "{}",
        })
        for priority, profile in enumerate(("work", "home")):
            insert_sample(db, "ConnectedServiceAuthGroupMember", {
                **clocks, **group_keys, "id": f"legacy-member-{i}-{profile}", "groupDbId": group,
                "profileId": profile, "priority": priority, "enabled": profile == "work",
            })
        insert_sample(db, "ConnectedServiceUsageSource", {
            **clocks, "id": f"legacy-source-{i}", "accountId": account, "serviceId": service,
            "profileId": "work", "sourceKey": f"legacy-usage-{i}", "providerAccountUsageRecordId": usage,
            "bindingKind": "profile", "groupId": "primary", "groupGeneration": 3,
        })
        schedule_fields = {"scheduleExpr": "0 9 * * *", "timezone": "Europe/Zurich"} if schedule == "cron" else {"everyMs": 900000}
        insert_sample(db, "Automation", {
            **clocks, **schedule_fields, "id": automation, "accountId": account, "name": automation,
            "scheduleKind": schedule, "targetType": target, "templateCiphertext": f"cipher-{i}",
            "nextRunAt": "2026-12-20 09:00:00",
        })
        insert_sample(db, "AutomationAssignment", {
            **clocks, "id": f"legacy-assignment-{i}", "automationId": automation, "machineId": machine,
        })
        state = "succeeded" if i == 0 else "failed"
        insert_sample(db, "AutomationRun", {
            **clocks, "id": run_id, "automationId": automation, "accountId": account, "state": state,
            "scheduledAt": clock, "dueAt": clock, "claimedAt": clock, "startedAt": clock, "finishedAt": clock,
            "claimedByMachineId": machine, "attempt": 1,
        })
        insert_sample(db, "AutomationRunEvent", {
            "id": f"legacy-event-{i}", "runId": run_id, "ts": clock, "type": state,
            "payload": json.dumps({"fixture": i}),
        })


def seed_sample(db, rows_per_table=3):
    cols, fks, enums = columns_of(db)
    order, seen = [], set()
    def visit(t, stack=()):
        if t in seen or t in stack: return
        for _, rt, _ in fks.get(t, []):
            if rt != t: visit(rt, stack + (t,))
        seen.add(t); order.append(t)
    for t in sorted(cols): visit(t)
    values, failed = {}, {}
    for t in order:
        if t in EXPLICIT_SAMPLE: continue
        fkmap = {c: (rt, rc) for c, rt, rc in fks.get(t, [])}
        for i in range(rows_per_table):
            row = {}
            for c in cols[t]:
                if "auto_increment" in (c.get("extra") or "") or "GENERATED" in (c.get("extra") or "") or (c.get("default") or "").startswith("nextval("): continue
                if c["name"] in fkmap:
                    rt, rc = fkmap[c["name"]]
                    row[c["name"]] = None if rt == t else values.get((rt, i), {}).get(rc)
                    continue
                row[c["name"]] = None if (c["null"] and i == 0) else sample_value(t, c, i, enums)
            values[(t, i)] = row
            try: insert_sample(db, t, row)
            except Exception as e: failed[f"{t}#{i}"] = str(e)[-300:]
    if not failed:
        seed_legacy_upgrade_examples(db, values)
    return order, failed


def dump(db):
    out = {}
    cols, _, _ = columns_of(db)
    for t, cs in cols.items():
        names = [c["name"] for c in cs]
        if PROVIDER == "sqlite":
            rs = DB.rows(db, f'SELECT * FROM "{t}"')
            rows = [{k: (v.hex() if isinstance(v, bytes) else v) for k, v in r.items()} for r in rs]
        elif PROVIDER == "postgres":
            rows = DB.json(db, f'SELECT COALESCE(jsonb_agg(to_jsonb(x)),\'[]\') FROM "{t}" x')
        else:
            obj = ",".join(f"'{n}',`{n}`" for n in names)
            rows = DB.json(db, f"SELECT JSON_ARRAYAGG(JSON_OBJECT({obj})) FROM `{t}`") or []
        out[t] = sorted(json.dumps(r, sort_keys=True, default=str) for r in rows)
    return out


def data_compare(a, b):
    diff = {}
    for t in sorted(set(a) | set(b)):
        if a.get(t) == b.get(t): continue
        ra, rb = [json.loads(x) for x in a.get(t, [])], [json.loads(x) for x in b.get(t, [])]
        cols = sorted({k for r in ra + rb for k in r})
        bad = [c for c in cols if sorted(json.dumps(r.get(c), default=str) for r in ra) != sorted(json.dumps(r.get(c), default=str) for r in rb)]
        diff[t] = {"rows_old": len(ra), "rows_new": len(rb), "columns_differing": bad,
                   "values": {c: [sorted(str(r.get(c)) for r in ra)[:3], sorted(str(r.get(c)) for r in rb)[:3]] for c in bad[:5]}}
    return diff


def mysql_foreign_key_violations(db, fks):
    checks = []
    for key, fk in fks.items():
        table, _ = key.split(".", 1)
        references = [f"child.{q_ident(c)}" for _, c, _ in fk["cols"]]
        non_null = " AND ".join(f"{col} IS NOT NULL" for col in references)
        matches = " AND ".join(f"parent.{q_ident(parent)} = {child}"
                               for (_, _, parent), child in zip(fk["cols"], references))
        checks.append(f"SELECT {literal(key)} AS fk FROM {q_ident(table)} child WHERE {non_null} "
                      f"AND NOT EXISTS (SELECT 1 FROM {q_ident(fk['rt'])} parent WHERE {matches})")
    if not checks:
        return []
    union = " UNION ".join(checks)
    return DB.json(db, f"SELECT JSON_ARRAYAGG(fk) FROM ({union}) violations") or []


# ---------------------------------------------------------------- main
def migration_ledger(db):
    columns = "migration_name, checksum"
    where = "WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
    if PROVIDER == "sqlite":
        rows = DB.rows(db, f"SELECT {columns} FROM _prisma_migrations {where}")
        return {r["migration_name"]: r["checksum"] for r in rows}
    pairs = ("jsonb_object_agg" if PROVIDER == "postgres" else "JSON_OBJECTAGG")
    return DB.json(db, f"SELECT {pairs}(migration_name, checksum) FROM _prisma_migrations {where}")


def main():
    os.makedirs(JOB, exist_ok=True)
    report = {"provider": PROVIDER, "started": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    released, sources, rel, named = generate()
    report["consolidated"] = [{"name": n, "bytes": os.path.getsize(os.path.join(p, "migration.sql")),
                               "sha256": hashlib.sha256(open(os.path.join(p, "migration.sql"), "rb").read()).hexdigest()} for n, p in named]
    v_full = variant("full", rel + list(sources.items()))
    # A fresh interleaved install runs these two before the last released tables and columns exist.
    early = (next(iter(sources)), ACCOUNT_REBUILD)
    authored = [(n, os.path.join(REF_DIR, "migrations", n) if n in early else p) for n, p in sources.items()]
    interleaved = v_full if authored == list(sources.items()) else variant("interleaved", rel + authored)
    v_tag = variant("pfx-0000", rel)
    v_cons = variant("cons", rel + named)
    old, new = Deployer(CFG["tree"]), Deployer(CFG["overlay"])
    # (a) fresh install: released + consolidated vs. old chain (upgrade order) and old chain (interleaved).
    DB.create("FRESH_CONS"); new.deploy("FRESH_CONS", v_cons, False)
    DB.create("FRESH_OLD_INTERLEAVED"); old.deploy("FRESH_OLD_INTERLEAVED", interleaved, False)
    DB.create("UP_OLD_SCHEMA"); old.deploy("UP_OLD_SCHEMA", v_tag, False); old.deploy("UP_OLD_SCHEMA", v_full, False)
    s_cons, s_up, s_int = snapshot("FRESH_CONS"), snapshot("UP_OLD_SCHEMA"), snapshot("FRESH_OLD_INTERLEAVED")
    a = compare(s_cons, s_up); report["a_fresh_consolidated_vs_old_upgrade_order"] = compare_summary(a)
    report["a_old_interleaved_vs_old_upgrade_order"] = compare_summary(compare(s_int, s_up))
    json.dump({"vs_upgrade_order": a, "interleaved_vs_upgrade_order": compare(s_int, s_up)}, open(os.path.join(JOB, "a-schema-compare.json"), "w"), indent=1)
    ledger = migration_ledger("FRESH_CONS")
    redeploy_applied, redeploy_ledgers = [], []
    for _ in range(2):
        redeploy_applied.append(new.deploy("FRESH_CONS", v_cons, False)["applied"])
        redeploy_ledgers.append(migration_ledger("FRESH_CONS"))
    report["a_redeploy_applied"] = redeploy_applied
    sums = {n: hashlib.sha256(open(os.path.join(p, "migration.sql"), "rb").read()).hexdigest() for n, p in rel + named}
    report["a_redeploy_unchanged"] = (
        all(current == ledger == sums for current in redeploy_ledgers)
        and (PROVIDER != "sqlite" or report["a_redeploy_applied"] == [[], []])
    )
    json.dump(report, open(os.path.join(CFG["job"], f"report-{PROVIDER}.json"), "w"), indent=1, default=str)
    log("REPORT-A " + json.dumps(report, default=str)[:3000])
    # (b) upgrade a populated baseline database both ways.
    failed = {}
    for db in ("UP_OLD", "UP_CONS"):
        DB.create(db); old.deploy(db, v_tag, False)
        order, inserts = seed_sample(db)
        failed.update({f"{db}.{row}": error for row, error in inserts.items()})
    report["b_sample_tables"] = len(order); report["b_sample_insert_failures"] = failed
    predecessor = dump("UP_OLD")
    predecessor_diff = data_compare(predecessor, dump("UP_CONS"))
    if failed or predecessor_diff:
        json.dump({"failed_inserts": failed, "different_rows": predecessor_diff},
                  open(os.path.join(JOB, "b-predecessor-compare.json"), "w"), indent=1)
        raise RuntimeError("could not seed identical populated predecessor databases")
    old.deploy("UP_OLD", v_full, False); new.deploy("UP_CONS", v_cons, False)
    d_old, d_new = dump("UP_OLD"), dump("UP_CONS")
    if PROVIDER == "sqlite" and ACCOUNT_SIGN_OUT in released:
        # Equivalence alone misses both chains resetting a released sign-out.
        epochs = {r["id"]: r["signInEpoch"] for r in map(json.loads, predecessor["Account"])}
        if not any(epochs.values()):
            raise RuntimeError("SQLite predecessor needs a nonzero sign-out epoch")
        for rows in (d_old, d_new):
            if {r["id"]: r["tokenEpoch"] for r in map(json.loads, rows["Account"])} != epochs:
                raise RuntimeError("SQLite upgrade did not carry forward the released sign-out epoch")
    report["b_tables_compared"] = len(d_old)
    report["b_rows_old_chain"] = sum(len(v) for v in d_old.values())
    report["b_data_differences"] = data_compare(d_old, d_new)

    def without_migration_clocks(tables):
        result = dict(tables)
        for t in ("SessionSystemRecord", "Account"):
            if t not in result:
                continue
            # The address backfill writes migration-time timestamps. The old usage backfill also
            # touches Account.updatedAt when setting the initial collection counters to zero.
            rows = [json.loads(row) for row in result[t]]
            for row in rows:
                row.pop("updatedAt", None)
            result[t] = sorted(json.dumps(row, sort_keys=True) for row in rows)
        return result

    report["b_non_clock_data_differences"] = data_compare(without_migration_clocks(d_old), without_migration_clocks(d_new))
    upgrades = {db: snapshot(db) for db in ("UP_CONS", "UP_OLD")}
    upgrade_diff = compare(upgrades["UP_CONS"], upgrades["UP_OLD"])
    json.dump(upgrade_diff, open(os.path.join(JOB, "b-schema-compare.json"), "w"), indent=1)
    report["b_schema_after_upgrade_cons_vs_old"] = compare_summary(upgrade_diff)
    if PROVIDER == "mysql":
        report["b_foreign_key_violations"] = {db: mysql_foreign_key_violations(db, schema["fks"])
                                              for db, schema in upgrades.items()}
    for d in (old, new): d.p.stdin.close(); d.p.wait()
    report["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    json.dump(report, open(os.path.join(CFG["job"], f"report-{PROVIDER}.json"), "w"), indent=1, default=str)
    log("REPORT " + json.dumps(report, default=str)[:3000])
    if (a or report["a_old_interleaved_vs_old_upgrade_order"] or not report["a_redeploy_unchanged"]
            or report["b_non_clock_data_differences"] or report["b_schema_after_upgrade_cons_vs_old"]
            or any(report.get("b_foreign_key_violations", {}).values())
            or not d_old.get("SessionSystemRecord")):
        raise RuntimeError("consolidated migration equivalence or predecessor fixture failed")


if __name__ == "__main__":
    main()
