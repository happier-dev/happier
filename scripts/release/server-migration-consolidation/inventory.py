#!/usr/bin/env python3
"""Inventory of 0.3-only migrations and their data steps, per provider.

usage: inventory.py <prisma-root-of-ref> <prisma-root-of-tag> <out-dir>
Both roots are extracted `apps/server/prisma` trees (git archive). Writes, per provider:
  sets-<p>.txt   0.3-only migration names (and the released count)
  data-<p>.tsv   every 0.3-only migration with a data statement, with a static verdict:
                 KEEP  touches rows that exist after an upgrade from the 0.2 baseline (a 0.2 table, or a 0.3
                       table already populated from 0.2 rows by an earlier KEEP step), or seeds rows
                 DROP  only touches 0.3 tables that are empty on an upgrade from the 0.2 baseline
The verdict is static; the dry run's data comparison is the empirical check.
"""
import os, re, sys

PROVIDERS = {"postgres": "", "sqlite": "sqlite", "mysql": "mysql"}
IDENT = re.compile(r"[`\"](\w+)[`\"]")
# Programmatic (TypeScript) data steps owned by application code, keyed by migration name.
TS_STEPS = {
    "20260725100000_activate_qualified_connected_accounts_v4": "SQLite preparation directive (qualifiedConnectedAccountsV4SqliteMigration.ts)",
    "20261101151500_plugin_webhook_check_identity": "SQLite preparation directive (checkIdDigest)",
    "20260810120000_contract_session_system_record_addresses": "TS backfill between EXPAND 20260731170000 and this CONTRACT (deployServerMigrations)",
    "20261030193100_plugin_collection_usage_backfilled": "TS backfill between EXPAND 20261030193000 and this CONTRACT",
    "20261206210500_seal_team_credential_recipient_material": "TS backfill before this CONTRACT (recipientMaterialMigration.ts)",
}


DOLLAR_QUOTE = re.compile(r"\$(\w*)\$")


def sql_tokens(sql):
    """Yield token kind and source offsets, keeping quoted text and comments intact."""
    i, n = 0, len(sql)
    while i < n:
        c = sql[i]
        j, kind = i + 1, "code"
        if sql.startswith("--", i):
            newline = sql.find("\n", i)
            j, kind = (n if newline < 0 else newline), "line_comment"
        elif sql.startswith("/*", i):
            j, depth, kind = i + 2, 1, "block_comment"
            while j < n and depth:
                if sql.startswith("/*", j):
                    depth += 1
                    j += 2
                elif sql.startswith("*/", j):
                    depth -= 1
                    j += 2
                else:
                    j += 1
        elif c in "'\"`":
            kind = "identifier" if c == '\"' else "quoted"
            escaped = c == "'" and i > 0 and sql[i - 1] in "Ee" and (
                i == 1 or not (sql[i - 2].isalnum() or sql[i - 2] in "_$")
            )
            while j < n:
                if escaped and sql[j] == "\\":
                    j = min(j + 2, n)
                elif sql[j] != c:
                    j += 1
                elif j + 1 < n and sql[j + 1] == c:
                    j += 2
                else:
                    j += 1
                    break
        elif c == "$" and (match := DOLLAR_QUOTE.match(sql, i)):
            tag = match.group()
            closing = sql.find(tag, match.end())
            j, kind = (n if closing < 0 else closing + len(tag)), "quoted"
        elif c == ";":
            kind = "terminator"
        yield kind, i, j
        i = j


def statement_spans(sql):
    """Yield the statement text and its source range, ignoring comments and nested SQL bodies."""
    buf, start = [], None
    for kind, i, j in sql_tokens(sql):
        if kind == "line_comment":
            continue
        if kind == "block_comment":
            buf.append(" ")
            continue
        if kind == "terminator":
            if start is not None:
                yield "".join(buf).strip(), start, j
            buf, start = [], None
            continue
        token = sql[i:j]
        if start is None and not token.isspace():
            start = i
        buf.append(token)
    if start is not None:
        yield "".join(buf).strip(), start, len(sql)


def split_statements(sql):
    return [statement for statement, _, _ in statement_spans(sql)]


SCHEMA_STMT = re.compile(r"^\s*(CREATE\s+(OR\s+REPLACE\s+)?(TRIGGER|FUNCTION|PROCEDURE|VIEW)|DROP\s+(TRIGGER|FUNCTION))", re.I)
DML = re.compile(r"(?<!ON\s)\b(UPDATE|INSERT(?:\s+OR\s+\w+|\s+IGNORE)?\s+INTO|DELETE\s+FROM|REPLACE\s+INTO|MERGE\s+INTO)\s+[`\"]?(\w+)", re.I)


def strip_comments(sql):
    return re.sub(r"--[^\n]*", " ", re.sub(r"/\*.*?\*/", " ", sql, flags=re.S))


def is_redefine_copy(stmt):
    m = re.match(r'INSERT\s+INTO\s+[`"](\w+)[`"]\s*\(([^)]*)\)\s*SELECT\s+(.*?)\s+FROM\s+[`"](\w+)[`"]\s*$', stmt, re.S | re.I)
    if not m:
        return False
    norm = lambda s: [c.strip().strip('`"') for c in s.split(",")]
    return norm(m.group(2)) == norm(m.group(3)) and (m.group(1).startswith("new_") or m.group(4).startswith(("_old", "old_")) or m.group(4).endswith("_old"))


def model_names(schema_text):
    names = set(re.findall(r"^model (\w+)", schema_text, re.M))
    names |= set(re.findall(r'@@map\("(\w+)"\)', schema_text))
    return names


def main():
    REF, TAG, OUT = sys.argv[1:4]
    os.makedirs(OUT, exist_ok=True)
    summary = []
    released_unchanged = True
    for prov, sub in PROVIDERS.items():
        ref_dir = os.path.join(REF, sub, "migrations"); tag_dir = os.path.join(TAG, sub, "migrations")
        released = {n for n in os.listdir(tag_dir) if re.match(r"^\d{14}_", n)}
        current = sorted(n for n in os.listdir(ref_dir) if re.match(r"^\d{14}_", n))
        missing = sorted(released - set(current))
        changed = sorted(n for n in released & set(current)
                         if open(os.path.join(ref_dir, n, "migration.sql"), "rb").read() != open(os.path.join(tag_dir, n, "migration.sql"), "rb").read())
        released_unchanged = released_unchanged and not changed and not missing
        only = [n for n in current if n not in released]
        populated = model_names(open(os.path.join(TAG, sub, "schema.prisma")).read())
        rows = []
        for n in only:
            sql = open(os.path.join(ref_dir, n, "migration.sql")).read()
            for m in re.finditer(r'ALTER\s+TABLE\s+[`"](\w+)[`"]\s+RENAME\s+TO\s+[`"](\w+)[`"]', sql, re.I):
                if m.group(1) in populated: populated.add(m.group(2))
            targets, sources, seeds, stmts = set(), set(), 0, 0
            for s in split_statements(sql):
                if SCHEMA_STMT.match(s) or is_redefine_copy(s):
                    continue
                dml = [(k.upper(), t) for k, t in DML.findall(s)]
                if not dml:
                    continue
                stmts += 1
                for _, t in dml: targets.add(t)
                idents = set(IDENT.findall(s))
                sources |= {t for t in idents if t[0].isupper() and t not in targets}
                if re.search(r"\bVALUES\b", s, re.I) and not re.search(r"\bSELECT\b", s, re.I):
                    seeds += 1
            ts = TS_STEPS.get(n)
            carried_probe = re.search(r'ALTER\s+TABLE\s+[`"](\w+)[`"][^;]*?(?:RENAME\s+COLUMN|CHANGE\s+COLUMN|\bUSING\b|SET\s+DEFAULT)', strip_comments(sql), re.I | re.S)
            if not stmts and not ts and not carried_probe:
                continue
            # Renames, USING-casts and add-then-SET-DEFAULT on populated tables carry 0.2 values that a schema
            # diff would lose (drop+add, or the final default instead of the backfilled one).
            carried = {m.group(1) for m in re.finditer(r'ALTER\s+TABLE\s+[`"](\w+)[`"][^;]*?(?:RENAME\s+COLUMN|CHANGE\s+COLUMN|\bUSING\b|SET\s+DEFAULT)', strip_comments(sql), re.I | re.S)} & populated
            if carried:
                stmts = stmts or 1
                targets |= carried
            touched = (targets | sources) & populated
            keep = bool(touched) or seeds > 0
            if keep:
                populated |= {t for t in targets if t[0].isupper()}
            verdict = "KEEP" if keep else "DROP"
            if ts:
                tsrc = {"20260725100000_activate_qualified_connected_accounts_v4": True, "20260810120000_contract_session_system_record_addresses": True}.get(n, False)
                verdict = ("KEEP" if (keep or tsrc) else "DROP") + "+TS"
            rows.append((n, verdict, stmts, seeds, ",".join(sorted(targets)), ",".join(sorted(touched)) or "-", ts or ""))
        with open(f"{OUT}/sets-{prov}.txt", "w") as f:
            f.write(f"# {prov}: released={len(released)} (byte-identical in ref: {len(released) - len(changed) - len(missing)}; changed={changed}; missing={missing}); 0.3-only={len(only)}\n")
            f.write("\n".join(only) + "\n")
        with open(f"{OUT}/data-{prov}.tsv", "w") as f:
            f.write("migration\tverdict\tdml_statements\tseed_statements\ttargets\trows_from_0.2_upgrade_touched\tts_step\n")
            for r in rows:
                f.write("\t".join(map(str, r)) + "\n")
        k = sum(1 for r in rows if r[1].startswith("KEEP"))
        summary.append(f"{prov}: 0.3-only={len(only)} released={len(released)} changed={len(changed)} missing={len(missing)} data-steps={len(rows)} KEEP={k} DROP={len(rows) - k}")
    open(f"{OUT}/summary.txt", "w").write("\n".join(summary) + "\n")
    print("\n".join(summary))
    if not released_unchanged:
        raise SystemExit("Released migration folders are missing or modified")


if __name__ == "__main__":
    main()
