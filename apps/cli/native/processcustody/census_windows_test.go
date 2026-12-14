//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsCensusToolhelpAndFiletimeFixtures(t *testing.T) {
	var entry windows.ProcessEntry32
	entry.ProcessID, entry.ParentProcessID = 4242, 100
	copy(entry.ExeFile[:], windows.StringToUTF16("tool.exe"))
	row := censusWindowsToolhelpRow(entry)
	if row.Pid != 4242 || *row.Ppid != 100 || row.Name != "tool.exe" {
		t.Fatalf("incorrect Toolhelp projection: %+v", row)
	}
	const ticks uint64 = 116_444_736_000_000_000 + 1_754_041_400_987*10000 + 6543
	start, err := censusWindowsStart(windows.Filetime{LowDateTime: uint32(ticks & 0xffffffff), HighDateTime: uint32(ticks >> 32)})
	if err != nil || start.StartTimeMs != 1_754_041_400_987 {
		t.Fatalf("FILETIME identity changed persisted milliseconds: %+v %v", start, err)
	}
	if _, err := censusWindowsStart(windows.Filetime{}); err == nil {
		t.Fatal("zero FILETIME must not become an identity")
	}
}

func TestWindowsCensusJobCarrierDiscovery(t *testing.T) {
	rows := []censusRow{
		{Name: "happier-process-custody.exe", Argv: []string{"helper", "run", "--job=Local\\happier-real", "--", "tool", "--job=fake"}},
		{Name: "tool.exe", Argv: []string{"tool", "run", "--job=other"}},
	}
	if got := censusWindowsJobNames(rows); !reflect.DeepEqual(got, []string{"Local\\happier-real"}) {
		t.Fatalf("incorrect job discovery: %v", got)
	}
}

func TestWindowsMetricCensusUsesOnlyRequestedHandlesAndWitnesses(t *testing.T) {
	const (
		livePID, gonePID, deniedPID, partialPID, exitedPID, namelessPID = 42, 43, 44, 45, 46, 47
		callerPID, helperPID                                            = 50, 51
		snapshotHandle                                                  = windows.Handle(200)
	)
	args := []string{"--scope=all", "--fields=memory,cpuTimeUs",
		"--pids=42,43,44,45,46,47,50,42", "--caller-pid=50"}
	opts, err := parseCensusOptions(args, helperPID)
	if err != nil {
		t.Fatal(err)
	}
	sid, err := windows.StringToSid("S-1-5-21-1-2-3-1000")
	if err != nil {
		t.Fatal(err)
	}
	opens, closes := map[int]int{}, map[int]int{}
	openedTokens, closedTokens := map[windows.Token]int{}, map[windows.Token]int{}
	snapshots, iterations := 0, 0
	const creationTicks = uint64(116_444_736_000_000_000 + 1_754_041_400_987*10000 + 6543)
	creationTime := windows.Filetime{LowDateTime: uint32(creationTicks & 0xffffffff), HighDateTime: uint32(creationTicks >> 32)}
	calls := windowsCensusOS{
		snapshotProcesses: func(flags, pid uint32) (windows.Handle, error) {
			snapshots++
			if flags != windows.TH32CS_SNAPPROCESS || pid != 0 {
				t.Fatalf("unexpected Toolhelp snapshot: %d %d", flags, pid)
			}
			return snapshotHandle, nil
		},
		firstProcess: func(_ windows.Handle, entry *windows.ProcessEntry32) error {
			iterations++
			entry.ProcessID, entry.ParentProcessID = livePID, 1
			copy(entry.ExeFile[:], windows.StringToUTF16("tool.exe"))
			return nil
		},
		nextProcess: func(windows.Handle, *windows.ProcessEntry32) error {
			iterations++
			return windows.ERROR_NO_MORE_FILES
		},
		openProcess: func(access uint32, inherit bool, pid uint32) (windows.Handle, error) {
			opens[int(pid)]++
			if access != windows.PROCESS_QUERY_LIMITED_INFORMATION || inherit {
				t.Fatalf("unexpected rights for %d: %x inherit=%t", pid, access, inherit)
			}
			switch pid {
			case gonePID:
				return 0, windows.ERROR_INVALID_PARAMETER
			case deniedPID:
				return 0, windows.ERROR_ACCESS_DENIED
			}
			return windows.Handle(pid), nil
		},
		closeProcess: func(handle windows.Handle) error {
			closes[int(handle)]++
			return nil
		},
		getProcessTimes: func(handle windows.Handle, creation, exit, kernel, user *windows.Filetime) error {
			*creation, *kernel, *user = creationTime, windows.Filetime{LowDateTime: 50}, windows.Filetime{LowDateTime: 70}
			if handle == exitedPID {
				*exit = creationTime
			}
			return nil
		},
		openToken: func(handle windows.Handle, access uint32, token *windows.Token) error {
			if access != windows.TOKEN_QUERY {
				t.Fatalf("unexpected token rights %x", access)
			}
			*token = windows.Token(handle)
			openedTokens[*token]++
			return nil
		},
		tokenUser: func(windows.Token) (*windows.Tokenuser, error) {
			return &windows.Tokenuser{User: windows.SIDAndAttributes{Sid: sid}}, nil
		},
		closeToken: func(token windows.Token) error {
			closedTokens[token]++
			return nil
		},
		imagePath: func(handle windows.Handle, flags uint32) (string, error) {
			if flags != censusWindowsNativeImageName {
				t.Fatalf("unexpected image name flags %d", flags)
			}
			if handle == namelessPID {
				return "", windows.ERROR_ACCESS_DENIED
			}
			return `C:\tools\tool.exe`, nil
		},
		parentPID: func(windows.Handle) (int, error) { return 1, nil },
		getProcessMemory: func(handle windows.Handle, memory *censusWindowsMemoryCounters) bool {
			if handle == partialPID {
				return false
			}
			memory.PrivateUsage = 8192
			return true
		},
	}
	control, err := parseCensusOptions(append(args, "--include-ancestors=true"), helperPID)
	if err != nil {
		t.Fatal(err)
	}
	broad, err := readWindowsProcessCensus(control, calls)
	if err != nil || snapshots != 1 || iterations != 2 || len(broad.Rows) != 1 ||
		broad.Rows[0].Name != "tool.exe" || closes[int(snapshotHandle)] != 1 {
		t.Fatalf("discovery neighbor lost Toolhelp or its process facts: %+v %v", broad, err)
	}

	snapshots, iterations = 0, 0
	clear(opens)
	clear(closes)
	clear(openedTokens)
	clear(closedTokens)
	snapshot, err := readWindowsProcessCensus(opts, calls)
	if snapshots != 0 || iterations != 0 {
		t.Fatalf("targeted metric census created %d Toolhelp snapshots and made %d iteration calls", snapshots, iterations)
	}
	if err != nil {
		t.Fatal(err)
	}
	wantOpens := map[int]int{livePID: 1, gonePID: 1, deniedPID: 1, partialPID: 1, exitedPID: 1, namelessPID: 1, callerPID: 1, helperPID: 1}
	wantCloses := map[int]int{livePID: 1, partialPID: 1, exitedPID: 1, namelessPID: 1, callerPID: 1, helperPID: 1}
	if !reflect.DeepEqual(opens, wantOpens) || !reflect.DeepEqual(closes, wantCloses) ||
		!reflect.DeepEqual(openedTokens, closedTokens) {
		t.Fatalf("targeted census lost a witness or leaked a native handle: opens=%v closes=%v tokens=%v closedTokens=%v",
			opens, closes, openedTokens, closedTokens)
	}
	rows := map[int]censusRow{}
	for _, row := range snapshot.Rows {
		rows[row.Pid] = row
	}
	live, partial, nameless := rows[livePID], rows[partialPID], rows[namelessPID]
	if len(rows) != 5 || rows[callerPID].Pid != callerPID || rows[helperPID].Pid != helperPID ||
		live.Start != broad.Rows[0].Start || !reflect.DeepEqual(live.Principal, broad.Rows[0].Principal) ||
		live.Name != broad.Rows[0].Name || !reflect.DeepEqual(live.Ppid, broad.Rows[0].Ppid) ||
		live.Memory == nil || *live.Memory != (censusMemory{Bytes: 8192, Kind: "private"}) ||
		live.CpuTimeUs == nil || *live.CpuTimeUs != 12 ||
		partial.Start != live.Start || !reflect.DeepEqual(partial.Principal, live.Principal) ||
		partial.CpuTimeUs == nil || *partial.CpuTimeUs != 12 || partial.Memory != nil ||
		nameless.Name != "" || !reflect.DeepEqual(nameless.Ppid, live.Ppid) || nameless.Start != live.Start ||
		!reflect.DeepEqual(nameless.Principal, live.Principal) || !reflect.DeepEqual(nameless.CpuTimeUs, live.CpuTimeUs) ||
		!reflect.DeepEqual(nameless.Memory, live.Memory) {
		t.Fatalf("targeted metrics lost identity, counters, partial memory or witnesses: %+v", snapshot)
	}
	missing := map[int]map[string]bool{}
	for _, part := range snapshot.Partial {
		missing[part.Pid] = map[string]bool{}
		for _, field := range part.Missing {
			missing[part.Pid][field] = true
		}
	}
	if len(missing) != 3 || !missing[deniedPID]["start"] || !missing[deniedPID]["principal"] ||
		len(missing[partialPID]) != 1 || !missing[partialPID]["memory"] ||
		len(missing[namelessPID]) != 1 || !missing[namelessPID]["name"] {
		t.Fatalf("access denial and partial memory must stay distinct from confirmed exit or absence: %+v", snapshot.Partial)
	}
}

func TestWindowsMetricCensusMatchesRenamedExecutable(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	image, err := os.ReadFile(executable)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	original := filepath.Join(dir, "original-census-fixture.exe")
	if err := os.WriteFile(original, image, 0700); err != nil {
		t.Fatal(err)
	}
	child, _ := startCensusFixture(t, original)
	if err := os.Rename(original, filepath.Join(dir, "renamed-census-fixture.exe")); err != nil {
		t.Skipf("host refused renaming the running fixture: %v", err)
	}
	read := func(includeAncestors bool) censusRow {
		t.Helper()
		opts, err := parseCensusOptions([]string{fmt.Sprintf("--pids=%d", child.Process.Pid),
			"--fields=memory,cpuTimeUs", fmt.Sprintf("--include-ancestors=%t", includeAncestors)}, os.Getpid())
		if err != nil {
			t.Fatal(err)
		}
		snapshot, err := readNativeProcessCensus(opts)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range snapshot.Rows {
			if row.Pid == child.Process.Pid {
				return row
			}
		}
		t.Fatalf("running renamed fixture missing from census: %+v", snapshot)
		return censusRow{}
	}
	broad, targeted := read(true), read(false)
	if broad.Name == "" || targeted.Name != broad.Name || !reflect.DeepEqual(targeted.Ppid, broad.Ppid) {
		t.Fatalf("renamed image census diverged: Toolhelp=%q targeted=%q", broad.Name, targeted.Name)
	}
	t.Logf("renamed image keeps matching native name %q", targeted.Name)
}
