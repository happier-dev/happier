from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from uuid import UUID


DAY_MS = 86_400_000
SCRIPT = Path(__file__).with_name('cleanup.py')


class RunTranscriptDryRunTest(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.home = Path(fixture.name)
        self.maps = self.home / 'transcript-map-v1'
        self.maps.mkdir(mode=0o700)
        self.now_ms = time.time_ns() // 1_000_000

    def mapping(self, run, vendor, *, backend='codex', retained=False, age=8):
        row = dict(parentSessionId='parent-session', runId=f'run-{run}', backend=backend,
                   vendorSessionId=str(UUID(int=vendor)), completedAt=self.now_ms - age * DAY_MS,
                   retained=retained)
        identity = json.dumps([row['runId'], backend, row['vendorSessionId']], separators=(',', ':'))
        target = self.maps / (sha256(identity.encode()).hexdigest() + '.json')
        target.touch(mode=0o600, exist_ok=False)
        target.write_text(json.dumps(row))
        return target

    def transcript(self, vendor, *, age=8, archive=False):
        root = self.home / ('.codex/archived_sessions' if archive else '.codex/sessions/2000/01/01')
        root.mkdir(parents=True, exist_ok=True)
        path = root / f'rollout-2000-01-01T00-00-00-{UUID(int=vendor)}.jsonl'
        path.write_bytes(b'provider contents are not required\n')
        mtime = (self.now_ms - age * DAY_MS) * 1_000_000
        os.utime(path, ns=(mtime, mtime))
        return path

    def preview(self):
        process = subprocess.run(
            [sys.executable, '-B', str(SCRIPT), '--run-transcript-map', str(self.maps)],
            env={**os.environ, 'HOME': str(self.home)}, capture_output=True, text=True,
        )
        self.assertIn(process.returncode, (0, 1), process.stderr)
        return process.returncode, json.loads(process.stdout)

    def test_only_unique_idle_nonretained_ownership_reaches_protection_boundary(self):
        self.mapping(1, 101)
        possible = self.transcript(101)
        self.mapping(2, 102, retained=True)
        self.transcript(102)
        self.mapping(3, 103, age=6)
        self.transcript(103)
        self.mapping(4, 104)
        self.transcript(104, age=6)
        self.mapping(5, 105)
        self.mapping(5, 106, backend='claude')
        self.transcript(105)
        self.mapping(6, 107)
        self.mapping(7, 107)
        self.transcript(107)
        self.mapping(8, 108)
        self.transcript(108)
        self.transcript(108, archive=True)
        self.mapping(9, 109)
        self.transcript(110)
        self.mapping(10, 111)
        unsafe = self.transcript(111)
        os.link(unsafe, self.home / 'another-link')
        before = {p: p.stat() for p in self.home.rglob('*.jsonl')}

        code, result = self.preview()

        self.assertEqual(code, 0)
        self.assertEqual(result['status'], 'main_session_exclusion_unavailable')
        self.assertEqual(result['ownership_rows'], 11)
        codex = result['providers']['codex']
        self.assertEqual(codex['pending_main_session_exclusion'], {
            'count': 1, 'bytes': possible.stat().st_size,
            'allocated_bytes': possible.stat().st_blocks * 512,
        })
        self.assertEqual(codex['ambiguous_filename_count'], 4)
        self.assertEqual(codex['kept_protected']['count'], 1)
        self.assertEqual(codex['kept_recent']['count'], 2)
        self.assertEqual(result['eligible_count'], 0)
        self.assertEqual(result['expected_savings'], {'bytes': 0, 'allocated_bytes': 0})
        self.assertEqual({p: p.stat() for p in self.home.rglob('*.jsonl')}, before)

    def test_empty_ownership_does_not_scan_inaccessible_provider_storage(self):
        (self.home / '.codex').symlink_to(self.home / 'unavailable')
        code, result = self.preview()
        self.assertEqual(code, 0)
        self.assertEqual(result['status'], 'no_eligible_runs')
        self.assertEqual(result['ownership_rows'], 0)
        self.assertEqual(result['expected_savings'], {'bytes': 0, 'allocated_bytes': 0})

    def test_invalid_ownership_never_produces_a_partial_result(self):
        self.mapping(1, 101)
        self.transcript(101)
        invalid = self.mapping(2, 102)
        invalid.chmod(0o644)
        code, result = self.preview()
        self.assertEqual(code, 1)
        self.assertEqual(result['status'], 'invalid_run_transcript_map')
        self.assertEqual(result['eligible_count'], 0)


if __name__ == '__main__':
    unittest.main()
