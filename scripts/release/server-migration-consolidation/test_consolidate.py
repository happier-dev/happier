"""Regression tests for server migration consolidation."""

from contextlib import ExitStack
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


GENERATOR = Path(__file__).with_name("consolidate.py")
AUTOMATION_STAGING = "20260815110000_add_account_encryption_transition_automation_staging"

# Prisma's native PostgreSQL output for the table that the authored chain renames.
RETIRED_CUSTODY_DDL = """CREATE TABLE "public"."SessionSubagentCustodyRetiredSource" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "capacitySlot" INTEGER NOT NULL,
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceCustodyKind" TEXT NOT NULL,
    "sourceCustodyId" TEXT NOT NULL,

    CONSTRAINT "SessionSubagentCustodyRetiredGeneration_pkey" PRIMARY KEY ("id")
);"""

UNRELATED_DDL = """CREATE TABLE "public"."Other" (
    "id" TEXT NOT NULL
);"""


class ConsolidationTest(unittest.TestCase):
    def load_generator(self, provider):
        with ExitStack() as stack:
            root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            config_path = root / "config.json"
            config_path.write_text(json.dumps({
                "job": str(root), "ref": str(root), "tag": str(root), "inv": str(root),
                "prisma": "prisma", "pg": {"container": "unused", "port": 1},
                "mysql": {"container": "unused", "port": 1},
                "names": {},
            }))
            Path(root, f"data-{provider}.tsv").write_text("name\tverdict\n")
            spec = spec_from_file_location("d412_generator", GENERATOR)
            generator = module_from_spec(spec)
            with patch.object(sys, "argv", [str(GENERATOR), provider, str(config_path)]):
                spec.loader.exec_module(generator)
            stack.callback(generator.LOG.close)
            self.addCleanup(stack.pop_all().close)
            return generator

    def test_sqlite_deployer_returns_applied_migration_names(self):
        sqlite = self.load_generator("sqlite")
        sqlite.CFG["deploy_mjs"] = str(GENERATOR.with_name("deploy.mjs").resolve())
        variant = Path(sqlite.JOB, "variant")
        name = "20260101000000_create_probe"
        migration = variant / "migrations" / name
        migration.mkdir(parents=True)
        (migration / "migration.sql").write_text("CREATE TABLE probe (id INTEGER PRIMARY KEY);\n")

        with patch.dict(os.environ, {"HANDY_MASTER_SECRET": ""}):
            deployer = sqlite.Deployer(str(GENERATOR.resolve().parents[3]))
        self.addCleanup(deployer.p.wait)
        self.addCleanup(deployer.p.stdout.close)
        self.addCleanup(deployer.p.stdin.close)

        with self.subTest(raw=True):
            self.assertEqual(deployer.deploy("raw", str(variant), raw=True)["applied"], [name])
        with self.subTest(raw=False):
            self.assertEqual(deployer.deploy("ordinary", str(variant), raw=False)["applied"], [name])
            self.assertEqual(deployer.deploy("ordinary", str(variant), raw=False)["applied"], [])

    def test_postgres_replays_authored_automation_stage_creation_order(self):
        postgres = self.load_generator("postgres")
        sqlite = self.load_generator("sqlite")

        self.assertIn(AUTOMATION_STAGING, postgres.kept_migration_names([AUTOMATION_STAGING]))
        self.assertNotIn(AUTOMATION_STAGING, sqlite.kept_migration_names([AUTOMATION_STAGING]))

    def test_postgres_prisma_delta_uses_the_retired_custody_names(self):
        postgres = self.load_generator("postgres")
        prisma_output = f"{RETIRED_CUSTODY_DDL}\n\n{UNRELATED_DDL}"
        response = subprocess.CompletedProcess(["prisma"], 0, stdout=prisma_output)
        with patch.object(postgres.subprocess, "run", return_value=response):
            sql = postgres.prisma_diff("before", "after")

        for column, column_type in (
            ("id", "TEXT"), ("accountId", "TEXT"), ("pluginId", "TEXT"),
            ("capacitySlot", "INTEGER"), ("retiredAt", "TIMESTAMP(3)"),
        ):
            name = f"SessionSubagentCustodyRetiredGeneration_{column}_not_null"
            self.assertIn(f'"{column}" {column_type} CONSTRAINT "{name}" NOT NULL', sql)
        self.assertIn("NOT NULL DEFAULT CURRENT_TIMESTAMP", sql)
        self.assertIn('"sourceCustodyId" TEXT NOT NULL', sql)
        self.assertTrue(sql.endswith(UNRELATED_DDL.replace('"public".', "")))

    def test_postgres_prisma_delta_uses_the_deployment_search_path(self):
        postgres = self.load_generator("postgres")
        prisma_output = """-- Example reference: "public"."VoiceConversation"
ALTER TABLE "public"."VoiceConversation" ADD COLUMN "providerConversationKey" TEXT;
ALTER TYPE "public"."AutomationRunState" ADD VALUE 'pause_requested';
ALTER TABLE "public"."Child" ADD FOREIGN KEY ("parentId") REFERENCES "public"."Parent" ("id");
ALTER TABLE "public"."Child" ADD COLUMN "help" TEXT DEFAULT '"public"."Parent"';
ALTER TABLE "public"."Child" ADD COLUMN "other" "extensions"."Other";
ALTER TABLE "public"."Child" ADD COLUMN "quoted" TEXT DEFAULT $$"public"."Parent"$$;
ALTER TABLE "public"."Child" ADD COLUMN "with""public" TEXT;
"""
        expected = """-- Example reference: "public"."VoiceConversation"
ALTER TABLE "VoiceConversation" ADD COLUMN "providerConversationKey" TEXT;
ALTER TYPE "AutomationRunState" ADD VALUE 'pause_requested';
ALTER TABLE "Child" ADD FOREIGN KEY ("parentId") REFERENCES "Parent" ("id");
ALTER TABLE "Child" ADD COLUMN "help" TEXT DEFAULT '"public"."Parent"';
ALTER TABLE "Child" ADD COLUMN "other" "extensions"."Other";
ALTER TABLE "Child" ADD COLUMN "quoted" TEXT DEFAULT $$"public"."Parent"$$;
ALTER TABLE "Child" ADD COLUMN "with""public" TEXT;"""
        response = subprocess.CompletedProcess(["prisma"], 0, stdout=prisma_output)
        with patch.object(postgres.subprocess, "run", return_value=response):
            self.assertEqual(postgres.prisma_diff("before", "after"), expected)

    def test_joined_postgres_step_uses_the_folders_transaction(self):
        postgres = self.load_generator("postgres")
        body = "-- Keep the comment\nDO $body$\nBEGIN;\nEND;\n$body$;\nSELECT 'COMMIT;';\n"
        self.assertEqual(postgres.postgres_joined_step(f"BEGIN;\n{body}COMMIT;\n"), body)
        self.assertEqual(postgres.postgres_joined_step(body), body)
        for control in (
            "START /* comment */ TRANSACTION;", "COMMIT WORK;", "END;",
            "ROLLBACK TO SAVEPOINT x;", "SAVEPOINT x;", "RELEASE SAVEPOINT x;",
            "PREPARE TRANSACTION 'x';", "SET\nTRANSACTION READ ONLY;",
            "SELECT 1;\nBEGIN;\nSELECT 2;\nCOMMIT;",
        ):
            with self.subTest(control=control):
                with self.assertRaisesRegex(RuntimeError, "transaction control"):
                    postgres.postgres_joined_step(control)

    def test_postgres_folder_names_its_witness_and_leaves_the_transaction_to_prisma(self):
        postgres = self.load_generator("postgres")
        body = 'CREATE TABLE "AccountPluginIntent" (\n    "id" TEXT\n);\n'
        self.assertEqual(
            postgres.postgres_witness("20261220000200_v03_consolidated_contract", body),
            f"-- happier:postgres-rollback-witness AccountPluginIntent\n{body}",
        )
        with self.assertRaisesRegex(RuntimeError, "rollback witness"):
            postgres.postgres_witness("20261220000200_v03_consolidated_contract", "SELECT 1;")

    def test_every_released_service_reaches_the_connected_account_map(self):
        root = str(GENERATOR.resolve().parents[3])
        for provider in ("postgres", "mysql"):
            generator = self.load_generator(provider)
            generator.CFG["overlay"] = root
            sql = generator.released_rows()
            for service in ("openai-codex", "openai", "anthropic", "claude-subscription", "gemini", "github", "bitbucket", "antigravity"):
                self.assertIn(f"'{service}'", sql)

    def test_sqlite_leaves_out_the_mention_rewrite_an_older_sqlite_cannot_read(self):
        step = "20261019120000_discussion_typed_account_mentions"
        authored = 'UPDATE "DiscussionMessage" SET "content" = (SELECT json_group_array(value ORDER BY key));\n'
        sqlite, postgres = self.load_generator("sqlite"), self.load_generator("postgres")
        self.assertNotIn("DiscussionMessage", sqlite.upgraded_step(step, authored))
        self.assertEqual(postgres.upgraded_step(step, authored), authored)


if __name__ == "__main__":
    unittest.main()
