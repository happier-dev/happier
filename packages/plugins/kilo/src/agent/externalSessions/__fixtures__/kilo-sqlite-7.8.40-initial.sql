-- Captured with the official Kilo CLI 7.8.40 binary, two loopback model turns (second via --session).
-- Only scratch workspace paths were normalized. Tables and rows below are vendor-written.
CREATE TABLE `project` (
          `id` text PRIMARY KEY,
          `worktree` text NOT NULL,
          `vcs` text,
          `name` text,
          `icon_url` text,
          `icon_url_override` text,
          `icon_color` text,
          `time_created` integer NOT NULL,
          `time_updated` integer NOT NULL,
          `time_initialized` integer,
          `sandboxes` text NOT NULL,
          `commands` text
        );
INSERT INTO "project" VALUES('global','/',NULL,NULL,NULL,NULL,NULL,1796806837530,1796806837530,NULL,'[]',NULL);
CREATE TABLE `session` (
          `id` text PRIMARY KEY,
          `project_id` text NOT NULL,
          `workspace_id` text,
          `parent_id` text,
          `slug` text NOT NULL,
          `directory` text NOT NULL,
          `path` text,
          `title` text NOT NULL,
          `version` text NOT NULL,
          `share_url` text,
          `summary_additions` integer,
          `summary_deletions` integer,
          `summary_files` integer,
          `summary_diffs` text,
          `metadata` text,
          `cost` real DEFAULT 0 NOT NULL,
          `tokens_input` integer DEFAULT 0 NOT NULL,
          `tokens_output` integer DEFAULT 0 NOT NULL,
          `tokens_reasoning` integer DEFAULT 0 NOT NULL,
          `tokens_cache_read` integer DEFAULT 0 NOT NULL,
          `tokens_cache_write` integer DEFAULT 0 NOT NULL,
          `revert` text,
          `permission` text,
          `agent` text,
          `model` text,
          `time_created` integer NOT NULL,
          `time_updated` integer NOT NULL,
          `time_compacting` integer,
          `time_archived` integer,
          CONSTRAINT `fk_session_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE
        );
INSERT INTO "session" VALUES('ses_da5f778d7ffeY78pSEnmak0e6L','global',NULL,NULL,'playful-mountain','/capture/workspace','tmp/cap-extsess-kilo.wngbjV/workspace','New session - 2026-12-09T09:00:38.057Z','7.8.40',NULL,0,0,0,NULL,NULL,0.0,0,0,0,0,0,NULL,'[{"permission":"question","pattern":"*","action":"deny"},{"permission":"suggest","pattern":"*","action":"deny"},{"permission":"plan_enter","pattern":"*","action":"deny"},{"permission":"plan_exit","pattern":"*","action":"deny"}]','code','{"id":"capture","providerID":"capture","variant":"default"}',1796806838057,1796806843461,NULL,NULL);
CREATE TABLE `message` (
          `id` text PRIMARY KEY,
          `session_id` text NOT NULL,
          `time_created` integer NOT NULL,
          `time_updated` integer NOT NULL,
          `data` text NOT NULL,
          CONSTRAINT `fk_message_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
        );
INSERT INTO "message" VALUES('msg_25a0897bb001ciG1ApHokzCacp','ses_da5f778d7ffeY78pSEnmak0e6L',1796806842299,1796806843466,'{"role":"user","time":{"created":1796806842299},"agent":"code","model":{"providerID":"capture","modelID":"capture"},"summary":{"diffs":[]}}');
INSERT INTO "message" VALUES('msg_25a089b61001VFpncqpZq9AdAP','ses_da5f778d7ffeY78pSEnmak0e6L',1796806843233,1796806843424,'{"parentID":"msg_25a0897bb001ciG1ApHokzCacp","role":"assistant","mode":"code","agent":"code","path":{"cwd":"/capture/workspace","root":"/"},"cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"write":0,"read":0}},"modelID":"capture","providerID":"capture","time":{"created":1796806843233,"completed":1796806843423},"finish":"stop"}');
CREATE TABLE `part` (
          `id` text PRIMARY KEY,
          `message_id` text NOT NULL,
          `session_id` text NOT NULL,
          `time_created` integer NOT NULL,
          `time_updated` integer NOT NULL,
          `data` text NOT NULL,
          CONSTRAINT `fk_part_message_id_message_id_fk` FOREIGN KEY (`message_id`) REFERENCES `message`(`id`) ON DELETE CASCADE
        );
INSERT INTO "part" VALUES('prt_25a0897d60016Dx3mFyJcXTToA','msg_25a0897bb001ciG1ApHokzCacp','ses_da5f778d7ffeY78pSEnmak0e6L',1796806842331,1796806842333,'{"type":"text","text":"\"Reader capture question 1.\""}');
INSERT INTO "part" VALUES('prt_25a089c0b001Qh92NjrFgJ1gSY','msg_25a089b61001VFpncqpZq9AdAP','ses_da5f778d7ffeY78pSEnmak0e6L',1796806843403,1796806843404,'{"type":"step-start","time":{"start":1796806843399}}');
INSERT INTO "part" VALUES('prt_25a089c0e001RQbiq2bN076Sfv','msg_25a089b61001VFpncqpZq9AdAP','ses_da5f778d7ffeY78pSEnmak0e6L',1796806843406,1796806843410,'{"type":"text","text":"Reader capture reply 1.","time":{"start":1796806843406,"end":1796806843409}}');
INSERT INTO "part" VALUES('prt_25a089c19001Hf1lqbZ1NoWfcR','msg_25a089b61001VFpncqpZq9AdAP','ses_da5f778d7ffeY78pSEnmak0e6L',1796806843417,1796806843418,'{"reason":"stop","type":"step-finish","time":{"start":1796806843399,"end":1796806843416,"elapsed":17},"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"write":0,"read":0}},"cost":0}');
