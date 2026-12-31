//go:build linux || darwin

package main

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestMain(m *testing.M) {
	// Re-executed fixtures run the test binary itself. Building peer tools
	// here would consume the child deadline and bypass cleanup on a hard exit.
	if os.Getenv("HAPPIER_TEST_DISK_COMMAND") != "" || os.Getenv("HAPPIER_TEST_DISK_MEMORY_ROOT") != "" ||
		os.Getenv("HAPPIER_SCOPE_EXIT_HOG") == "1" || os.Args[len(os.Args)-1] == "census-fixture-child" {
		os.Exit(m.Run())
	}
	os.Exit(runPeerIdentitySuite(m))
}

func TestPeerIdentitySuiteReleasesBuiltHelpers(t *testing.T) {
	const fixtureEnv = "HAPPIER_TEST_PEER_IDENTITY_SUITE_FIXTURE"
	const intentionalFailure = "intentional peer-identity suite failure"
	if outcome := os.Getenv(fixtureEnv); outcome != "" {
		dirs, err := filepath.Glob(filepath.Join(os.TempDir(), "processcustody-peeridentity-*"))
		if err != nil || len(dirs) != 1 {
			t.Fatalf("expected one owned helper directory during the suite, found %q (%v)", dirs, err)
		}
		for _, name := range []string{"happier-process-custody", "dialunix"} {
			if _, err := os.Stat(filepath.Join(dirs[0], name)); err != nil {
				t.Fatalf("suite did not build %s: %v", name, err)
			}
		}
		if outcome == "fail" {
			t.Fatal(intentionalFailure)
		}
		return
	}
	if runtime.GOOS == "darwin" && os.Getenv("HAPPIER_TEST_DARWIN_CUSTODY_BIN_DIR") != "" {
		t.Skip("the supplied-binary run does not build helpers")
	}

	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, outcome := range []string{"pass", "fail"} {
		t.Run(outcome, func(t *testing.T) {
			tmpDir := t.TempDir()
			cmd := exec.Command(executable, "-test.run=^TestPeerIdentitySuiteReleasesBuiltHelpers$")
			cmd.Env = append(os.Environ(), "TMPDIR="+tmpDir, fixtureEnv+"="+outcome)
			output, err := cmd.CombinedOutput()
			if outcome == "fail" {
				var exitError *exec.ExitError
				if !errors.As(err, &exitError) || exitError.ExitCode() != 1 || !bytes.Contains(output, []byte(intentionalFailure)) {
					t.Fatalf("expected the fixture to fail after building both helpers, got %v\n%s", err, output)
				}
			} else if err != nil {
				t.Fatalf("expected the fixture to pass, got %v\n%s", err, output)
			}
			entries, err := os.ReadDir(tmpDir)
			if err != nil {
				t.Fatal(err)
			}
			if len(entries) != 0 {
				t.Errorf("suite left temporary entries: %v", entries)
			}
		})
	}
}
