//go:build linux && !cgo

package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"runtime"
	"testing"

	"golang.org/x/sys/unix"
)

func TestDiskMeasureSetsBackgroundPriorityOnAllThreads(t *testing.T) {
	const child = "disk-measure-priority-child"
	if os.Args[len(os.Args)-1] != child {
		cmd := exec.Command(os.Args[0], "-test.run=^TestDiskMeasureSetsBackgroundPriorityOnAllThreads$", "--", child)
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("disk-measure priority check failed: %v\n%s", err, output)
		}
		return
	}

	// Run in a child because lowering priority is permanent for an unprivileged process.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	workerTID := make(chan int)
	release := make(chan struct{})
	defer close(release)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		workerTID <- unix.Gettid()
		<-release
	}()
	otherThread := <-workerTID

	request, err := json.Marshal(diskMeasureRequest{Paths: []string{t.TempDir()}})
	if err != nil {
		t.Fatal(err)
	}
	if err := diskMeasureCommand(nil, bytes.NewReader(request), io.Discard); err != nil {
		t.Fatal(err)
	}
	for _, tid := range []int{unix.Gettid(), otherThread} {
		priority, err := unix.Getpriority(unix.PRIO_PROCESS, tid)
		if err != nil || priority != 1 { // Linux returns 20 minus the nice value.
			t.Errorf("thread %d CPU priority = %d, %v; want nice +19", tid, priority, err)
		}
		priorityIO, _, errno := unix.Syscall(unix.SYS_IOPRIO_GET, 1, uintptr(tid), 0)
		if errno != 0 || priorityIO != 3<<13 {
			t.Errorf("thread %d I/O priority = %d, %v; want idle class", tid, priorityIO, errno)
		}
	}
}
