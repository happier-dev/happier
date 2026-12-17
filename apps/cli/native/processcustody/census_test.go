package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

func TestNativeIdentityOnlyIncludesReaderAncestors(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		t.Skip("native census platform")
	}
	opts, err := parseCensusOptions([]string{"--scope=all", "--pids=" + fmt.Sprint(os.Getpid()), "--include-ancestors=true", "--identity-only=true"}, os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := readNativeProcessCensus(opts)
	if err != nil {
		t.Fatal(err)
	}
	seen := make(map[int]bool)
	for _, row := range snapshot.Rows {
		seen[row.Pid] = true
		if row.Start.StartTimeMs <= 0 || row.Principal == nil {
			t.Fatalf("identity unavailable: %+v", row)
		}
		if row.Memory != nil || row.CpuTimeUs != nil || len(row.Argv) > 0 || row.ExecutablePath != "" || row.OwnerTag != "" || row.Cwd != "" {
			t.Fatalf("identity read enriched private fields: %+v", row)
		}
	}
	if !seen[os.Getpid()] || os.Getppid() > 1 && !seen[os.Getppid()] {
		t.Fatalf("reader ancestry missing: %+v", snapshot.Rows)
	}
}

func TestWindowsCensusUnlinksReusedParentPID(t *testing.T) {
	const sameMillisecond = 133_754_041_400_980_000
	root, child, shell, replaced, absent := 0, 40, 41, 42, 99
	rows := []censusRow{
		{Pid: child, Ppid: &shell, windowsCreationTicks: sameMillisecond + 3},
		{Pid: shell, Ppid: &replaced, windowsCreationTicks: sameMillisecond + 1},
		{Pid: replaced, Ppid: &shell, windowsCreationTicks: sameMillisecond + 2},
		{Pid: 43, Ppid: &absent, windowsCreationTicks: sameMillisecond},
	}
	rejectReusedWindowsParents(rows)
	for i, expected := range []int{shell, root, shell, absent} {
		if rows[i].Ppid == nil || *rows[i].Ppid != expected {
			t.Fatalf("PID %d did not retain verified parent %d: %+v", rows[i].Pid, expected, rows[i])
		}
	}
}

func TestNativeCensusMetricsProjection(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		t.Skip("native census platform")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	child, stopChild := startCensusFixture(t, executable)
	childPID := child.Process.Pid
	args := []string{fmt.Sprintf("--pids=%d", childPID), fmt.Sprintf("--caller-pid=%d", os.Getpid())}
	fullOpts, err := parseCensusOptions(append(args, "--scope=all"), os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	full, err := readNativeProcessCensus(fullOpts)
	if err != nil {
		t.Fatal(err)
	}
	fullByPID := map[int]censusRow{}
	for _, row := range full.Rows {
		fullByPID[row.Pid] = row
	}
	fullChild := fullByPID[childPID]
	if len(fullChild.Argv) == 0 || fullChild.ExecutablePath == "" ||
		fullChild.Ppid == nil || *fullChild.Ppid != os.Getpid() || fullChild.Name == "" {
		t.Fatalf("full census lost the live child details: %+v", fullChild)
	}
	for _, projection := range []struct{ fields, scope string }{
		{"memory,cpuTimeUs", "all"},
		{"memory", "all"},
		{"cpuTimeUs", "all"},
		{"memory,cpuTimeUs", "own_principal"},
	} {
		t.Run(projection.scope+"/"+projection.fields, func(t *testing.T) {
			opts, err := parseCensusOptions(append(args, "--scope="+projection.scope, "--fields="+projection.fields), os.Getpid())
			if err != nil {
				t.Fatal(err)
			}
			snapshot, err := readNativeProcessCensus(opts)
			if err != nil {
				t.Fatal(err)
			}
			if err := validateCensusPresence(snapshot, opts); err != nil {
				t.Fatal(err)
			}
			if len(snapshot.Rows) != 2 || len(snapshot.JobObservations) != 0 || len(snapshot.Partial) != 0 {
				t.Fatalf("metric read lost the child or witness, or added unrelated facts: %+v", snapshot)
			}
			for _, row := range snapshot.Rows {
				baseline, ok := fullByPID[row.Pid]
				if !ok || row.Start != baseline.Start || !reflect.DeepEqual(row.Principal, baseline.Principal) ||
					row.Name != baseline.Name || !reflect.DeepEqual(row.Ppid, baseline.Ppid) {
					t.Fatalf("metric projection changed identity: full=%+v metrics=%+v", baseline, row)
				}
				if (row.Memory != nil) != strings.Contains(projection.fields, "memory") ||
					(row.CpuTimeUs != nil) != strings.Contains(projection.fields, "cpuTimeUs") {
					t.Fatalf("metric projection lost a requested counter: %+v", row)
				}
				if row.Memory != nil && (baseline.Memory == nil || row.Memory.Kind != baseline.Memory.Kind) {
					t.Fatalf("metric projection changed memory accounting: full=%+v metrics=%+v", baseline.Memory, row.Memory)
				}
				if row.CpuTimeUs != nil && (baseline.CpuTimeUs == nil || *row.CpuTimeUs < *baseline.CpuTimeUs) {
					t.Fatalf("cumulative CPU regressed for the same birth: full=%+v metrics=%+v", baseline, row)
				}
				if len(row.Argv) != 0 || row.CommandLine != "" || row.ExecutablePath != "" || row.Cwd != "" ||
					row.OwnerTag != "" || len(row.OwnershipEnvironment) != 0 || len(row.Jobs) != 0 {
					t.Fatalf("metric projection enriched unrelated details: %+v", row)
				}
			}
		})
	}
	t.Run("foreign process agrees with inventory", func(t *testing.T) {
		var foreignPID int
		if runtime.GOOS == "darwin" {
			if os.Geteuid() == 0 {
				t.Skip("foreign-PID attribution requires a non-root helper")
			}
			foreignPID = 1
		} else {
			value := os.Getenv("HAPPIER_TEST_CENSUS_SERVICE_PID")
			if value == "" {
				t.Skip("set HAPPIER_TEST_CENSUS_SERVICE_PID to the PID of a running foreign Windows service")
			}
			var err error
			foreignPID, err = strconv.Atoi(value)
			if err != nil || foreignPID <= 0 {
				t.Fatalf("invalid service PID %q", value)
			}
		}
		args := []string{fmt.Sprintf("--pids=%d", foreignPID), "--scope=all", "--fields=memory,cpuTimeUs"}
		if runtime.GOOS == "darwin" {
			opts, err := parseCensusOptions(args, os.Getpid())
			if err != nil {
				t.Fatal(err)
			}
			targeted, err := readNativeProcessCensus(opts)
			if err != nil {
				t.Fatal(err)
			}
			if len(targeted.Rows) != 1 || targeted.Rows[0].Pid != os.Getpid() || !reflect.DeepEqual(targeted.Partial, []censusPartial{
				{Pid: foreignPID, Missing: []string{"start", "principal", "memory", "cpuTimeUs"}},
			}) {
				t.Fatalf("targeted foreign PID should retain a partial observation and the reader witness: %+v", targeted)
			}
			args = append(args, "--allow-inventory-fallback=true")
		}
		var inventoryRow, metricRow *censusRow
		var inventoryPartial, metricPartial []string
		for _, inventory := range []bool{true, false} {
			flags := args
			if inventory {
				flags = append(flags, "--include-ancestors=true")
			}
			opts, err := parseCensusOptions(flags, os.Getpid())
			if err != nil {
				t.Fatal(err)
			}
			result, err := readNativeProcessCensus(opts)
			if err != nil {
				t.Fatal(err)
			}
			for _, row := range result.Rows {
				if row.Pid == foreignPID {
					if inventory {
						inventoryRow = &row
					} else {
						metricRow = &row
					}
				}
			}
			for _, partial := range result.Partial {
				if partial.Pid == foreignPID {
					if inventory {
						inventoryPartial = partial.Missing
					} else {
						metricPartial = partial.Missing
					}
				}
			}
		}
		if inventoryRow == nil && len(inventoryPartial) == 0 {
			t.Fatalf("fixture foreign PID %d was absent from inventory", foreignPID)
		}
		if runtime.GOOS == "darwin" && (inventoryRow == nil || inventoryRow.Principal == nil ||
			inventoryRow.Principal.Value == strconv.Itoa(os.Geteuid()) || inventoryRow.Name == "") {
			t.Fatalf("PID 1 did not supply foreign identity: %+v", inventoryRow)
		}
		if (inventoryRow == nil) != (metricRow == nil) || !reflect.DeepEqual(inventoryPartial, metricPartial) {
			t.Fatalf("foreign PID coverage changed: full=%+v/%v metrics=%+v/%v", inventoryRow, inventoryPartial, metricRow, metricPartial)
		}
		if inventoryRow != nil && (inventoryRow.Start != metricRow.Start || inventoryRow.Name != metricRow.Name ||
			!reflect.DeepEqual(inventoryRow.Principal, metricRow.Principal) || !reflect.DeepEqual(inventoryRow.Ppid, metricRow.Ppid)) {
			t.Fatalf("foreign PID identity changed: full=%+v metrics=%+v", inventoryRow, metricRow)
		}
		t.Logf("foreign PID %d inventory/metrics parity: row=%t partial=%v", foreignPID, inventoryRow != nil, inventoryPartial)
	})

	if err := stopChild(); err != nil {
		t.Fatal(err)
	}
	afterOpts, err := parseCensusOptions(append(args, "--scope=all", "--fields=memory,cpuTimeUs"), os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	after, err := readNativeProcessCensus(afterOpts)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range after.Rows {
		if row.Pid == childPID && row.Start == fullChild.Start {
			t.Fatalf("reaped process generation still measured: %+v", row)
		}
	}
	for _, partial := range after.Partial {
		if partial.Pid == childPID {
			t.Fatalf("reaped process reported as unreadable: %+v", partial)
		}
	}
}

func startCensusFixture(t *testing.T, executable string) (*exec.Cmd, func() error) {
	t.Helper()
	child := exec.Command(executable, "-test.run=^TestNativeCensusMetricsFixtureProcess$", "--", "census-fixture-child")
	stdin, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	stopChild := func() error {
		if child.ProcessState != nil {
			return nil
		}
		_ = stdin.Close()
		return child.Wait()
	}
	t.Cleanup(func() {
		if err := stopChild(); err != nil {
			t.Errorf("fixture child failed: %v", err)
		}
	})
	if line, err := bufio.NewReader(stdout).ReadString('\n'); err != nil || line != "ready\n" {
		t.Fatalf("fixture child did not become ready: %q %v", line, err)
	}
	return child, stopChild
}

func TestNativeCensusMetricsFixtureProcess(t *testing.T) {
	if os.Args[len(os.Args)-1] != "census-fixture-child" {
		return
	}
	fmt.Fprintln(os.Stdout, "ready")
	if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
		t.Fatal(err)
	}
}

func TestCensusFilterIncludesReaderAndCaller(t *testing.T) {
	opts, err := parseCensusOptions([]string{"--scope=own_principal", "--pids=42,43", "--caller-pid=99"}, 100)
	if err != nil || !reflect.DeepEqual(opts.Pids, map[int]bool{42: true, 43: true, 99: true, 100: true}) || opts.CallerPid != 99 || opts.Scope != "own_principal" {
		t.Fatalf("pid-filtered census must retain both self-presence witnesses: %+v %v", opts, err)
	}
	for _, args := range [][]string{{"--pids=0"}, {"--pids=42,no"}, {"--caller-pid=-1"}, {"--scope=everything"}, {"--fields=memory,unknown"}, {"--unknown"}} {
		if _, err := parseCensusOptions(args, 100); err == nil {
			t.Fatalf("accepted malformed options %v", args)
		}
	}
}

func TestCensusFieldSelectionKeepsFullAndIdentityNeighbors(t *testing.T) {
	for _, test := range []struct {
		args         []string
		memory, argv bool
	}{
		{nil, true, true},
		{[]string{"--fields=memory,cpuTimeUs"}, true, false},
		{[]string{"--fields="}, false, false},
		{[]string{"--identity-only=true"}, false, false},
	} {
		opts, err := parseCensusOptions(test.args, 100)
		if err != nil || opts.wants("memory") != test.memory || opts.wants("argv") != test.argv {
			t.Fatalf("field projection changed for %v: %+v %v", test.args, opts, err)
		}
	}
}

func TestCensusSessionLeaderComesFromOsNotReparentedTree(t *testing.T) {
	ppid, pgid := 1, 42
	row := censusRow{Pid: 43, Ppid: &ppid, Pgid: &pgid}
	// Fixture of getsid(43): the login-session leader differs from the
	// reparented process's parent and process group. Neither is a fallback.
	missing := applyCensusSessionId(&row, 17, nil)
	if row.SessionId == nil || *row.SessionId != 17 || len(missing) != 0 {
		t.Fatalf("session leader was inferred from the tree: %+v missing=%v", row, missing)
	}
	for _, response := range []struct {
		sid int
		err error
	}{{0, errors.New("permission denied")}, {0, nil}} {
		row := censusRow{Pid: 43, Ppid: &ppid, Pgid: &pgid}
		missing := applyCensusSessionId(&row, response.sid, response.err)
		if row.SessionId != nil || !reflect.DeepEqual(missing, []string{"sessionId"}) {
			t.Fatalf("unreadable session ID was invented: %+v missing=%v", row, missing)
		}
	}
}

func TestCensusUnreadableJobMembershipIsPartialForSelectedRows(t *testing.T) {
	snapshot := newCensusSnapshot()
	snapshot.Rows = []censusRow{{Pid: 42}, {Pid: 43}}
	applyCensusJobMembership(&snapshot, "job", []int{42}, errors.New("access denied"))
	if len(snapshot.Partial) != 2 || snapshot.Partial[0].Pid != 42 || snapshot.Partial[1].Pid != 43 || !reflect.DeepEqual(snapshot.Partial[0].Missing, []string{"jobs"}) || len(snapshot.Rows[0].Jobs) != 0 {
		t.Fatalf("unreadable jobs must not imply no membership: %+v", snapshot)
	}
	applyCensusJobMembership(&snapshot, "job", []int{42}, nil)
	if !reflect.DeepEqual(snapshot.Rows[0].Jobs, []string{"job"}) || len(snapshot.Rows[1].Jobs) != 0 {
		t.Fatalf("job membership leaked to a nonmember: %+v", snapshot.Rows)
	}
}

func TestDarwinProcargsPreservesArgumentsAndOnlyOwnershipEnvironment(t *testing.T) {
	buffer := make([]byte, 4)
	binary.LittleEndian.PutUint32(buffer, 3)
	buffer = append(buffer, []byte("/Users/测试/bin/tool\x00\x00\x00tool\x00\x00arg with spaces café\x00HAPPIER_PROCESS_OWNER=v1.scope.session.id\x00HAPPIER_HOME_DIR= /Users/测试 \x00SECRET_TOKEN=must-not-survive\x00PATH=/bin\x00")...)
	exe, argv, tag, env, err := decodeDarwinProcargs(buffer)
	if err != nil || exe != "/Users/测试/bin/tool" || !reflect.DeepEqual(argv, []string{"tool", "", "arg with spaces café"}) || tag != "v1.scope.session.id" || !reflect.DeepEqual(env, map[string]string{"HAPPIER_HOME_DIR": "/Users/测试"}) {
		t.Fatalf("incorrect native argv/environment reduction: exe=%q argv=%q tag=%q env=%v err=%v", exe, argv, tag, env, err)
	}
	for _, raw := range [][]byte{nil, {3, 0, 0, 0}, append([]byte{2, 0, 0, 0}, []byte("/bin/tool\x00\x00tool\x00")...)} {
		if _, _, _, _, err := decodeDarwinProcargs(raw); err == nil {
			t.Fatalf("accepted truncated procargs %v", raw)
		}
	}
}

func TestCensusCpuTimeConvertsBeforeExceedingJavascriptNanosecondPrecision(t *testing.T) {
	got, err := censusMicroseconds(9_007_199_254_740_991, 9_007_199_254_740_991, 1000)
	if err != nil || got != 18_014_398_509_481 {
		t.Fatalf("CPU counter precision lost: %d %v", got, err)
	}
	got, err = censusMicroseconds(^uint64(0), ^uint64(0), 10000)
	if err != nil || got != 3_689_348_814_741_910 {
		t.Fatalf("overflow before unit conversion: %d %v", got, err)
	}
	if _, err := censusMicroseconds(^uint64(0), ^uint64(0), 1000); err == nil {
		t.Fatal("unsafe JSON CPU time must remain unavailable")
	}
}

func TestCensusCpuTimeUsesPlatformTimebase(t *testing.T) {
	got, err := censusTimebaseMicroseconds(24_000_001, 11, 24_000_000)
	if err != nil || got != 1_000_000 {
		t.Fatalf("ARM Mach ticks must use the platform frequency: %d %v", got, err)
	}
	got, err = censusTimebaseMicroseconds(^uint64(0), ^uint64(0), 24_000_000_000)
	if err != nil || got != 1_537_228_672_809_129 {
		t.Fatalf("timebase conversion overflowed before division: %d %v", got, err)
	}
	if _, err := censusTimebaseMicroseconds(1, 1, 0); err == nil {
		t.Fatal("unknown native timebase must remain unavailable")
	}
}
