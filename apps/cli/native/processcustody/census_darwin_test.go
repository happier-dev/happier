//go:build darwin

package main

import (
	"encoding/binary"
	"reflect"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"
)

func TestDarwinCensusKinfoFixtureKeepsPersistedWholeSeconds(t *testing.T) {
	var info unix.KinfoProc
	info.Proc.P_pid = 4242
	info.Proc.P_starttime = unix.Timeval{Sec: 1_754_041_400, Usec: 987654}
	info.Proc.P_stat = 4
	copy(info.Proc.P_comm[:], "tool")
	info.Eproc.Ppid = 100
	info.Eproc.Pgid = 4000
	info.Eproc.Tpgid = 4001
	info.Eproc.Ucred.Uid = 501
	row, err := decodeDarwinCensusKinfo(info, 1_754_041_500)
	if err != nil || row.Start.StartTimeMs != 1_754_041_400_000 || row.Start.Native != "darwin-proc:4242:1754041400:987654" || *row.Ppid != 100 || *row.Pgid != 4000 || *row.Tpgid != 4001 || row.Principal.Value != "501" || row.State != "stopped" {
		t.Fatalf("kinfo fixture decoded incorrectly: %+v %v", row, err)
	}
	info.Proc.P_starttime.Usec = 1_000_000
	if _, err := decodeDarwinCensusKinfo(info, 1_754_041_500); err == nil {
		t.Fatal("malformed native identity accepted")
	}
}

func TestDarwinMetricCensusUsesOnlyRequestedPIDsAndWitnesses(t *testing.T) {
	const (
		livePID, exitedPID, foreignPID, shortPID, callerPID, helperPID = 42, 43, 44, 45, 50, 51
		birthSecond, birthMicrosecond                                  = 1_754_041_400, 987654
		bsdSize, taskSize                                              = 136, 96 // XNU proc_bsdinfo and proc_taskinfo
	)
	pidReads := map[int]int{}
	fullReads := 0
	infos := make([]unix.KinfoProc, 0)
	for _, pid := range []int{livePID, foreignPID, callerPID, helperPID, 100} {
		var row unix.KinfoProc
		row.Proc.P_pid = int32(pid)
		row.Proc.P_starttime = unix.Timeval{Sec: birthSecond, Usec: birthMicrosecond}
		row.Proc.P_stat = 2
		copy(row.Proc.P_comm[:], "fixture-command-")
		row.Eproc.Ppid, row.Eproc.Ucred.Uid = 100, 501
		if pid == foreignPID {
			copy(row.Proc.P_comm[:], []byte("service\x00"))
			row.Eproc.Ucred.Uid = 0
		}
		if pid == 100 {
			row.Eproc.Ppid = 1
		}
		infos = append(infos, row)
	}
	calls := darwinCensusOS{
		sysctlProcesses: func(name string, _ ...int) ([]unix.KinfoProc, error) {
			fullReads++
			if name != "kern.proc.all" {
				t.Fatalf("unexpected process sysctl %q", name)
			}
			return infos, nil
		},
		sysctlUint64: func(name string, _ ...int) (uint64, error) {
			if name != "hw.tbfrequency" {
				t.Fatalf("unexpected uint64 sysctl %q", name)
			}
			return 24_000_000, nil
		},
		procInfo: func(call, pid, flavor int, buf []byte) (int, error) {
			if call == 9 { // PROC_PID_RUSAGE
				if pid == callerPID {
					binary.LittleEndian.PutUint64(buf[72:], 16384)
					return 0, nil
				}
				return 0, syscall.EPERM
			}
			if call != 2 || (flavor != 2 && flavor != 4) {
				t.Fatalf("unexpected proc_info call=%d pid=%d flavor=%d", call, pid, flavor)
			}
			if flavor == 2 { // PROC_PIDTASKALLINFO
				pidReads[pid]++
			}
			switch pid {
			case exitedPID:
				return 0, syscall.ESRCH
			case foreignPID:
				return 0, syscall.EPERM
			}
			task := buf
			if flavor == 2 {
				binary.LittleEndian.PutUint32(buf[4:], 2)
				binary.LittleEndian.PutUint32(buf[12:], uint32(pid))
				binary.LittleEndian.PutUint32(buf[16:], 100)
				binary.LittleEndian.PutUint32(buf[20:], 501)
				copy(buf[48:64], "fixture-command")
				if pid == helperPID {
					copy(buf[64:96], "altered-display-name")
				} else {
					copy(buf[64:96], "fixture-command-extended")
				}
				binary.LittleEndian.PutUint64(buf[120:], birthSecond)
				binary.LittleEndian.PutUint64(buf[128:], birthMicrosecond)
				task = buf[bsdSize:]
			}
			binary.LittleEndian.PutUint64(task[8:], 8192)
			binary.LittleEndian.PutUint64(task[16:], 24_000_000)
			if pid == shortPID && flavor == 2 {
				return len(buf) - 1, nil
			}
			return len(buf), nil
		},
		getsid:       func(int) (int, error) { return 100, nil },
		effectiveUID: 501,
	}
	args := []string{"--fields=memory,cpuTimeUs", "--caller-pid=50"}
	read := func(t *testing.T, extra ...string) censusSnapshot {
		t.Helper()
		opts, err := parseCensusOptions(append(append([]string{}, args...), extra...), helperPID)
		if err != nil {
			t.Fatal(err)
		}
		snapshot, err := readDarwinProcessCensus(opts, calls)
		if err != nil {
			t.Fatal(err)
		}
		return snapshot
	}
	control := read(t, "--scope=all", "--pids=42,44", "--identity-only=true", "--include-ancestors=true")
	if fullReads != 1 || len(control.Rows) != 5 || control.Rows[4].Pid != 100 {
		t.Fatalf("identity and ancestry control lost the host inventory: %+v", control)
	}

	t.Run("selected PIDs and witnesses without host enumeration", func(t *testing.T) {
		fullReads = 0
		clear(pidReads)
		snapshot := read(t, "--scope=all", "--pids=42,43,50,42")
		if fullReads != 0 {
			t.Fatalf("targeted metric census called kern.proc.all %d times", fullReads)
		}
		wantReads := map[int]int{livePID: 1, exitedPID: 1, callerPID: 1, helperPID: 1}
		if !reflect.DeepEqual(pidReads, wantReads) {
			t.Fatalf("PID acquisition must equal requested PIDs union both witnesses: %v", pidReads)
		}
		rows := map[int]censusRow{}
		for _, row := range snapshot.Rows {
			rows[row.Pid] = row
		}
		live := rows[livePID]
		if len(rows) != 3 || len(snapshot.Partial) != 0 || rows[callerPID].Pid != callerPID ||
			rows[helperPID].Name != "fixture-command" || live.Start != control.Rows[0].Start ||
			!reflect.DeepEqual(live.Principal, control.Rows[0].Principal) ||
			!reflect.DeepEqual(live.Ppid, control.Rows[0].Ppid) || live.Name != control.Rows[0].Name ||
			live.SessionId != nil || live.Memory == nil || *live.Memory != (censusMemory{Bytes: 8192, Kind: "rss"}) ||
			live.CpuTimeUs == nil || *live.CpuTimeUs != 1_000_000 {
			t.Fatalf("targeted metrics lost identity, counters or witnesses: %+v", snapshot)
		}
		if memory := rows[callerPID].Memory; memory == nil || *memory != (censusMemory{Bytes: 16384, Kind: "footprint"}) {
			t.Fatalf("own-principal footprint should take precedence over RSS: %+v", memory)
		}
	})

	t.Run("short combined read is partial without inventory", func(t *testing.T) {
		fullReads = 0
		clear(pidReads)
		snapshot := read(t, "--scope=all", "--pids=45")
		wantPartial := []censusPartial{{Pid: shortPID, Missing: []string{"start", "principal", "memory", "cpuTimeUs"}}}
		if fullReads != 0 || pidReads[shortPID] != 1 || len(snapshot.Rows) != 2 || !reflect.DeepEqual(snapshot.Partial, wantPartial) {
			t.Fatalf("short task read must keep both witnesses and mark only the short PID partial: %+v", snapshot)
		}
		for _, row := range snapshot.Rows {
			if row.Pid != callerPID && row.Pid != helperPID {
				t.Fatalf("short task read emitted a row: %+v", row)
			}
		}
	})

	t.Run("foreign permission stays targeted and preserves partial PID evidence", func(t *testing.T) {
		fullReads = 0
		clear(pidReads)
		snapshot := read(t, "--scope=all", "--pids=42,43,44")
		if fullReads != 0 {
			t.Fatalf("targeted foreign UID refusal called kern.proc.all %d times", fullReads)
		}
		wantReads := map[int]int{livePID: 1, exitedPID: 1, foreignPID: 1, callerPID: 1, helperPID: 1}
		wantPartial := []censusPartial{{Pid: foreignPID, Missing: []string{"start", "principal", "memory", "cpuTimeUs"}}}
		if !reflect.DeepEqual(pidReads, wantReads) || len(snapshot.Rows) != 3 || !reflect.DeepEqual(snapshot.Partial, wantPartial) {
			t.Fatalf("refusal must keep the readable PIDs and witnesses, and distinguish denial from exit: reads=%v snapshot=%+v", pidReads, snapshot)
		}
	})

	t.Run("foreign permission preserves inventory identity once with opt-in fallback", func(t *testing.T) {
		fullReads = 0
		clear(pidReads)
		snapshot := read(t, "--scope=all", "--pids=42,44", "--allow-inventory-fallback=true")
		if fullReads != 1 || pidReads[foreignPID] != 1 || len(snapshot.Rows) != 4 {
			t.Fatalf("expected one inventory answer after targeted EPERM: reads=%d pids=%v snapshot=%+v", fullReads, pidReads, snapshot)
		}
		foreign := snapshot.Rows[1]
		want := control.Rows[1]
		if foreign.Pid != foreignPID || foreign.Start != want.Start || foreign.Name != want.Name ||
			!reflect.DeepEqual(foreign.Principal, want.Principal) || foreign.Memory != nil || foreign.CpuTimeUs != nil ||
			!reflect.DeepEqual(snapshot.Partial, []censusPartial{{Pid: foreignPID, Missing: []string{"memory", "cpuTimeUs"}}}) {
			t.Fatalf("all scope lost known foreign identity or misreported its counters: %+v", snapshot)
		}
	})

	t.Run("foreign permission skips that PID in own scope", func(t *testing.T) {
		fullReads = 0
		clear(pidReads)
		snapshot := read(t, "--pids=42,44")
		if fullReads != 0 || pidReads[foreignPID] != 1 || len(snapshot.Rows) != 3 || len(snapshot.Partial) != 0 {
			t.Fatalf("own scope must skip only the denied PID: reads=%d pids=%v snapshot=%+v", fullReads, pidReads, snapshot)
		}
		for _, row := range snapshot.Rows {
			if row.Pid == foreignPID {
				t.Fatalf("foreign process in own scope: %+v", row)
			}
		}
	})
}
