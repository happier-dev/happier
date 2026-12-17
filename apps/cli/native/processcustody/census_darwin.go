//go:build darwin

package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"strconv"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

// These are the public libproc structures/flavors from XNU proc_info.h and
// resource.h. __proc_info is libproc's syscall seam, so no cgo is needed.
// https://github.com/apple-oss-distributions/xnu/blob/main/libsyscall/wrappers/libproc/libproc.c
const (
	censusDarwinTaskAllInfo   = 2
	censusDarwinTaskInfo      = 4
	censusDarwinVnodePathInfo = 9
	censusDarwinTaskInfoSize  = 96
	censusDarwinBSDInfoSize   = 136
	censusDarwinRusageV0Size  = 96
	censusDarwinVnodeInfoSize = 152
	censusDarwinPathSize      = 1024
)

func censusDarwinProcInfo(callnum, pid, flavor int, buffer []byte) (int, error) {
	r, _, errno := syscall.Syscall6(unix.SYS_PROC_INFO, uintptr(callnum), uintptr(pid), uintptr(flavor), 0, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	if errno != 0 {
		return 0, errno
	}
	return int(r), nil
}

func decodeDarwinCensusKinfo(info unix.KinfoProc, nowSecond int64) (censusRow, error) {
	pid := int(info.Proc.P_pid)
	sec, usec := info.Proc.P_starttime.Sec, info.Proc.P_starttime.Usec
	ppid, pgid, tpgid := int(info.Eproc.Ppid), int(info.Eproc.Pgid), int(info.Eproc.Tpgid)
	name, _, ok := cutCensusCString(info.Proc.P_comm[:])
	if !ok {
		return censusRow{}, fmt.Errorf("unterminated kinfo_proc comm")
	}
	return darwinCensusIdentity(pid, ppid, pgid, tpgid, info.Eproc.Ucred.Uid, info.Proc.P_stat, sec, int64(usec), nowSecond, string(name))
}

func darwinCensusIdentity(pid, ppid, pgid, tpgid int, uid uint32, status int8, sec, usec, nowSecond int64, name string) (censusRow, error) {
	if pid <= 0 || sec <= 0 || sec > nowSecond || usec < 0 || usec >= 1_000_000 {
		return censusRow{}, fmt.Errorf("invalid Darwin process identity")
	}
	state := "other"
	switch status {
	case 1, 3:
		state = "sleeping"
	case 2:
		state = "running"
	case 4:
		state = "stopped"
	case 5:
		state = "zombie"
	}
	return censusRow{Pid: pid, Ppid: &ppid, Pgid: &pgid, Tpgid: &tpgid, Start: censusStart{StartTimeMs: sec * 1000, Native: fmt.Sprintf("darwin-proc:%d:%d:%d", pid, sec, usec)}, Principal: &censusPrincipal{Kind: "uid", Value: strconv.FormatUint(uint64(uid), 10)}, Name: name, State: state}, nil
}

type darwinCensusOS struct {
	sysctlProcesses func(string, ...int) ([]unix.KinfoProc, error)
	sysctlUint64    func(string, ...int) (uint64, error)
	procInfo        func(int, int, int, []byte) (int, error)
	getsid          func(int) (int, error)
	effectiveUID    int
}

func readNativeProcessCensus(opts censusOptions) (censusSnapshot, error) {
	return readDarwinProcessCensus(opts, darwinCensusOS{
		sysctlProcesses: unix.SysctlKinfoProcSlice,
		sysctlUint64:    unix.SysctlUint64,
		procInfo:        censusDarwinProcInfo,
		getsid:          unix.Getsid,
		effectiveUID:    os.Geteuid(),
	})
}

func decodeDarwinCensusTaskAllInfo(pid int, bsd []byte, nowSecond int64) (censusRow, error) {
	if int(binary.LittleEndian.Uint32(bsd[12:])) != pid {
		return censusRow{}, fmt.Errorf("unexpected PROC_PIDTASKALLINFO PID")
	}
	// kinfo_proc reports up to 16 bytes of p_comm. pbi_comm reserves a
	// terminator, so restore the last byte only while pbi_name agrees.
	comm, _, ok := cutCensusCString(bsd[48:64])
	if !ok {
		return censusRow{}, fmt.Errorf("unterminated PROC_PIDTASKALLINFO comm")
	}
	if len(comm) == 15 && bytes.Equal(comm, bsd[64:79]) && bsd[79] != 0 {
		comm = bsd[64:80]
	}
	return darwinCensusIdentity(pid,
		int(binary.LittleEndian.Uint32(bsd[16:])), int(int32(binary.LittleEndian.Uint32(bsd[100:]))),
		int(int32(binary.LittleEndian.Uint32(bsd[112:]))), binary.LittleEndian.Uint32(bsd[20:]),
		int8(binary.LittleEndian.Uint32(bsd[4:])), int64(binary.LittleEndian.Uint64(bsd[120:])),
		int64(binary.LittleEndian.Uint64(bsd[128:])), nowSecond, string(comm))
}

func (calls darwinCensusOS) timebaseFrequency(opts censusOptions) uint64 {
	// Mach absolute ticks are not necessarily nanoseconds.
	if opts.wants("cpuTimeUs") {
		frequency, _ := calls.sysctlUint64("hw.tbfrequency")
		return frequency
	}
	return 0
}

func applyDarwinCensusTask(row *censusRow, opts censusOptions, task []byte, frequency uint64, missing []string) []string {
	if opts.wants("memory") {
		row.Memory = &censusMemory{Bytes: binary.LittleEndian.Uint64(task[8:]), Kind: "rss"}
	}
	if opts.wants("cpuTimeUs") {
		cpu, err := censusTimebaseMicroseconds(binary.LittleEndian.Uint64(task[16:]), binary.LittleEndian.Uint64(task[24:]), frequency)
		if err != nil {
			return append(missing, "cpuTimeUs")
		}
		row.CpuTimeUs = &cpu
	}
	return missing
}

func (calls darwinCensusOS) footprint(pid int) *censusMemory {
	var rusage [censusDarwinRusageV0Size]byte
	if _, err := calls.procInfo(9, pid, 0, rusage[:]); err != nil {
		return nil
	}
	return &censusMemory{Bytes: binary.LittleEndian.Uint64(rusage[72:]), Kind: "footprint"}
}

func readDarwinMetricCensus(opts censusOptions, calls darwinCensusOS) (censusSnapshot, bool) {
	snapshot := newCensusSnapshot()
	ownUID := strconv.Itoa(calls.effectiveUID)
	frequency := calls.timebaseFrequency(opts)
	nowSecond := time.Now().Unix()
	for pid := range opts.Pids {
		if pid != int(int32(pid)) {
			continue
		}
		var buffer [censusDarwinBSDInfoSize + censusDarwinTaskInfoSize]byte
		n, err := calls.procInfo(2, pid, censusDarwinTaskAllInfo, buffer[:])
		switch {
		case errors.Is(err, syscall.ESRCH):
			continue
		case errors.Is(err, syscall.EPERM) && opts.Scope == "own_principal":
			continue
		case errors.Is(err, syscall.EPERM) && opts.AllowInventoryFallback:
			// The opted-in All view can use inventory for foreign birth and principal.
			return censusSnapshot{}, false
		case err != nil || n != len(buffer):
			snapshot.Partial = append(snapshot.Partial, censusPartial{Pid: pid, Missing: opts.missingMetricIdentity()})
			continue
		}
		row, err := decodeDarwinCensusTaskAllInfo(pid, buffer[:censusDarwinBSDInfoSize], nowSecond)
		if err != nil {
			snapshot.Partial = append(snapshot.Partial, censusPartial{Pid: pid, Missing: opts.missingMetricIdentity()})
			continue
		}
		own := row.Principal.Value == ownUID
		if opts.Scope == "own_principal" && !own {
			continue
		}
		missing := applyDarwinCensusTask(&row, opts, buffer[censusDarwinBSDInfoSize:], frequency, nil)
		if own && opts.wants("memory") {
			// A reuse between TASKALLINFO and this call can affect one
			// footprint sample. The next combined read observes the new birth.
			if footprint := calls.footprint(pid); footprint != nil {
				row.Memory = footprint
			}
		}
		snapshot.Rows = append(snapshot.Rows, row)
		if len(missing) > 0 {
			snapshot.Partial = append(snapshot.Partial, censusPartial{Pid: pid, Missing: missing})
		}
	}
	return snapshot, true
}

func readDarwinProcessCensus(opts censusOptions, calls darwinCensusOS) (censusSnapshot, error) {
	if opts.isTargetedMetrics() {
		if snapshot, handled := readDarwinMetricCensus(opts, calls); handled {
			return snapshot, nil
		}
	}
	snapshot := newCensusSnapshot()
	infos, err := calls.sysctlProcesses("kern.proc.all")
	if err != nil {
		return snapshot, err
	}
	parents := make(map[int]int, len(infos))
	for _, info := range infos {
		parents[int(info.Proc.P_pid)] = int(info.Eproc.Ppid)
	}
	includeCensusAncestors(opts, parents)
	ownUid := strconv.Itoa(calls.effectiveUID)
	frequency := calls.timebaseFrequency(opts)
	for _, info := range infos {
		pid := int(info.Proc.P_pid)
		if pid <= 0 || !censusWantsPid(opts, pid) {
			continue
		}
		row, err := decodeDarwinCensusKinfo(info, time.Now().Unix())
		if err != nil {
			snapshot.Partial = append(snapshot.Partial, censusPartial{Pid: pid, Missing: []string{"start"}})
			continue
		}
		own := row.Principal.Value == ownUid
		if opts.Scope == "own_principal" && !own {
			continue
		}
		if opts.IdentityOnly {
			snapshot.Rows = append(snapshot.Rows, row)
			continue
		}
		sid, sidErr := calls.getsid(pid)
		missing := applyCensusSessionId(&row, sid, sidErr)
		gone := false
		if opts.wants("memory") || opts.wants("cpuTimeUs") {
			task := make([]byte, censusDarwinTaskInfoSize)
			if n, err := calls.procInfo(2, pid, censusDarwinTaskInfo, task); err == nil && n == len(task) {
				missing = applyDarwinCensusTask(&row, opts, task, frequency, missing)
			} else {
				if errors.Is(err, syscall.ESRCH) {
					gone = true
				}
				for _, field := range []string{"memory", "cpuTimeUs"} {
					if opts.wants(field) {
						missing = append(missing, field)
					}
				}
			}
		}
		if own && !gone && opts.wants("memory") {
			if footprint := calls.footprint(pid); footprint != nil {
				row.Memory = footprint
				// Successful footprint satisfies memory even when TASKINFO failed.
				for i, field := range missing {
					if field == "memory" {
						missing = append(missing[:i], missing[i+1:]...)
						break
					}
				}
			}
		}
		if own && !gone && (opts.wants("executablePath") || opts.wants("argv") || opts.wants("ownershipEnvironment")) {
			args, err := sysctlBuffer([]uint32{ctlKern, 49, uint32(pid)}) // KERN_PROCARGS2
			if err == nil {
				var executable, tag string
				var argv []string
				var environment map[string]string
				executable, argv, tag, environment, err = decodeDarwinProcargs(args)
				if opts.wants("executablePath") {
					row.ExecutablePath = executable
				}
				if opts.wants("argv") {
					row.Argv = argv
				}
				if opts.wants("ownershipEnvironment") {
					row.OwnerTag, row.OwnershipEnvironment = tag, environment
				}
			}
			if err != nil {
				if errors.Is(err, syscall.ESRCH) {
					gone = true
				}
				for _, field := range []string{"executablePath", "argv", "ownershipEnvironment"} {
					if opts.wants(field) {
						missing = append(missing, field)
						if field == "ownershipEnvironment" {
							missing = append(missing, "ownerTag")
						}
					}
				}
			}
		}
		if own && !gone && opts.wants("cwd") {
			vnode := make([]byte, 2*(censusDarwinVnodeInfoSize+censusDarwinPathSize))
			if n, err := calls.procInfo(2, pid, censusDarwinVnodePathInfo, vnode); err == nil && n == len(vnode) {
				if cwd, _, ok := cutCensusCString(vnode[censusDarwinVnodeInfoSize : censusDarwinVnodeInfoSize+censusDarwinPathSize]); ok {
					row.Cwd = string(cwd)
				} else {
					missing = append(missing, "cwd")
				}
			} else {
				missing = append(missing, "cwd")
			}
		}
		if gone {
			continue
		}
		snapshot.Rows = append(snapshot.Rows, row)
		if len(missing) > 0 {
			snapshot.Partial = append(snapshot.Partial, censusPartial{Pid: pid, Missing: missing})
		}
	}
	return snapshot, nil
}
