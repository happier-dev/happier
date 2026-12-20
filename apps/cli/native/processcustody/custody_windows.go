//go:build windows

// Windows Job Object custody. The one SVC09-owned containment primitive:
// the target is created suspended, assigned to a generation-unique named job
// before its primary thread runs, and only then resumed. Because the helper is
// the direct child of the host, stdin/stdout/stderr handles and the exact
// environment are inherited by the target untouched — there is no relay and no
// re-encoding anywhere on the path.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	kernel32                      = syscall.NewLazyDLL("kernel32.dll")
	procCreateJobObjectW          = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject   = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject  = kernel32.NewProc("AssignProcessToJobObject")
	procTerminateJobObject        = kernel32.NewProc("TerminateJobObject")
	procQueryInformationJobObject = kernel32.NewProc("QueryInformationJobObject")
	procOpenJobObjectW            = kernel32.NewProc("OpenJobObjectW")
	procCreateProcessW            = kernel32.NewProc("CreateProcessW")
	procResumeThread              = kernel32.NewProc("ResumeThread")
	procWaitForSingleObject       = kernel32.NewProc("WaitForSingleObject")
	procGetExitCodeProcess        = kernel32.NewProc("GetExitCodeProcess")
	procTerminateProcess          = kernel32.NewProc("TerminateProcess")
	procCloseHandle               = kernel32.NewProc("CloseHandle")
	procGetStdHandle              = kernel32.NewProc("GetStdHandle")
	procCreateIoCompletionPort    = kernel32.NewProc("CreateIoCompletionPort")
	procGetQueuedCompletionStatus = kernel32.NewProc("GetQueuedCompletionStatus")
	procCreateEventW              = kernel32.NewProc("CreateEventW")
	procOpenEventW                = kernel32.NewProc("OpenEventW")
	procSetEvent                  = kernel32.NewProc("SetEvent")
)

const (
	createSuspended                 = 0x00000004
	startfUseStdHandles             = 0x00000100
	jobObjectLimitKillOnJobClose    = 0x00002000
	jobObjectExtendedLimitInfoClass = 9
	jobObjectBasicAccountingClass   = 1
	jobObjectCompletionPortClass    = 7
	jobObjectMsgActiveProcessZero   = 4
	finiteJobCompletionKey          = 1
	eventModifyState                = 0x0002
	jobObjectTerminate              = 0x0008
	jobObjectQuery                  = 0x0004
	// (DWORD)-10/-11/-12: the Win32 STD_*_HANDLE pseudo-handle numbers.
	stdInputHandle     = ^uintptr(9)  // -10
	stdOutputHandle    = ^uintptr(10) // -11
	stdErrorHandle     = ^uintptr(11) // -12
	errorAlreadyExists = syscall.Errno(183)
	errorFileNotFound  = syscall.Errno(2)
	waitInfinite       = 0xFFFFFFFF
	waitFailed         = 0xFFFFFFFF
	waitObject0        = 0
	invalidHandleValue = ^uintptr(0)
)

type jobObjectBasicAccountingInformation struct {
	TotalUserTime             int64
	TotalKernelTime           int64
	ThisPeriodTotalUserTime   int64
	ThisPeriodTotalKernelTime int64
	TotalPageFaultCount       uint32
	TotalProcesses            uint32
	ActiveProcesses           uint32
	TotalTerminatedProcesses  uint32
}

type jobObjectAssociateCompletionPort struct {
	CompletionKey  uintptr
	CompletionPort uintptr
}

// One job-local wake primitive, not a custody registry. Microsoft documents
// that job completion notifications are not guaranteed. Explicit query/Stop
// therefore wakes this same event ONLY after observing an empty job; the
// retained carrier always queries the job again before returning its root code.
// https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_associate_completion_port
type finiteJobCompletion struct {
	port  uintptr
	event uintptr
}

func createFiniteJobCompletion(jobHandle uintptr, jobName string) (*finiteJobCompletion, error) {
	eventName, err := syscall.UTF16PtrFromString(jobName + "-finite-empty")
	if err != nil {
		return nil, err
	}
	event, _, callErr := procCreateEventW.Call(0, 0, 0, uintptr(unsafe.Pointer(eventName)))
	if event == 0 {
		return nil, fmt.Errorf("CreateEventW failed: %v", callErr)
	}
	if errnoOf(callErr) == errorAlreadyExists {
		procCloseHandle.Call(event)
		return nil, fmt.Errorf("finite custody event already exists")
	}
	port, _, callErr := procCreateIoCompletionPort.Call(invalidHandleValue, 0, 0, 1)
	if port == 0 {
		procCloseHandle.Call(event)
		return nil, fmt.Errorf("CreateIoCompletionPort failed: %v", callErr)
	}
	completion := &finiteJobCompletion{port: port, event: event}
	association := jobObjectAssociateCompletionPort{CompletionKey: finiteJobCompletionKey, CompletionPort: port}
	if result, _, callErr := procSetInformationJobObject.Call(jobHandle, jobObjectCompletionPortClass,
		uintptr(unsafe.Pointer(&association)), unsafe.Sizeof(association)); result == 0 {
		completion.close()
		return nil, fmt.Errorf("associate finite job completion port failed: %v", callErr)
	}
	// Drain lifecycle notifications throughout the target's lifetime, not only
	// after root exit; child creation must not accumulate an unread port queue.
	go completion.monitorNotifications()
	return completion, nil
}

func (completion *finiteJobCompletion) close() {
	procCloseHandle.Call(completion.port)
	procCloseHandle.Call(completion.event)
}

func (completion *finiteJobCompletion) monitorNotifications() {
	// Completion-port association belongs to an OS thread. Do not let the
	// Go scheduler reuse that association for a different port between reads.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	for {
		var message uint32
		var key, overlapped uintptr
		result, _, _ := procGetQueuedCompletionStatus.Call(completion.port,
			uintptr(unsafe.Pointer(&message)), uintptr(unsafe.Pointer(&key)),
			uintptr(unsafe.Pointer(&overlapped)), waitInfinite)
		if result == 0 {
			// Failed/missing notification is not an absence proof. The job
			// remains held and explicit query/Stop can still wake its event.
			return
		}
		if key == finiteJobCompletionKey && message == jobObjectMsgActiveProcessZero {
			procSetEvent.Call(completion.event)
		}
	}
}

func (completion *finiteJobCompletion) awaitEmpty(jobHandle uintptr) error {
	for {
		// Root exit can precede the first port read. This initial observation
		// closes that race; every subsequent wake is likewise only a hint.
		if members, err := jobMemberCount(jobHandle); err == nil && members == 0 {
			return nil
		}
		if result, _, callErr := procWaitForSingleObject.Call(completion.event, waitInfinite); result != waitObject0 {
			return fmt.Errorf("finite custody event wait failed: %v", callErr)
		}
	}
}

func notifyFiniteJobEmpty(jobName string) error {
	eventName, err := syscall.UTF16PtrFromString(jobName + "-finite-empty")
	if err != nil {
		return err
	}
	event, _, callErr := procOpenEventW.Call(eventModifyState, 0, uintptr(unsafe.Pointer(eventName)))
	if event == 0 {
		if errnoOf(callErr) == errorFileNotFound {
			return nil // Ordinary SVC09 run has no finite event.
		}
		return fmt.Errorf("OpenEventW failed: %v", callErr)
	}
	defer procCloseHandle.Call(event)
	if result, _, callErr := procSetEvent.Call(event); result == 0 {
		return fmt.Errorf("SetEvent failed: %v", callErr)
	}
	return nil
}

type jobObjectBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobObjectExtendedLimitInformation struct {
	BasicLimitInformation jobObjectBasicLimitInformation
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

type startupInfoW struct {
	Cb              uint32
	LpReserved      *uint16
	LpDesktop       *uint16
	LpTitle         *uint16
	DwX             uint32
	DwY             uint32
	DwXSize         uint32
	DwYSize         uint32
	DwXCountChars   uint32
	DwYFillChars    uint32
	DwFillAttribute uint32
	DwFlags         uint32
	WShowWindow     uint16
	CbReserved2     uint16
	LpReserved2     *byte
	HStdInput       uintptr
	HStdOutput      uintptr
	HStdError       uintptr
}

type processInformation struct {
	HProcess    uintptr
	HThread     uintptr
	DwProcessId uint32
	DwThreadId  uint32
}

// releaseInheritedStandardHandles closes only this custody helper's standard
// pipe endpoints after the target has inherited its own handles. Keeping the
// helper copies open while it waits would hide target half-close semantics:
// upstream writers would not observe a broken stdin pipe and readers would not
// observe stdout/stderr EOF until the helper itself exited.
func releaseInheritedStandardHandles(si startupInfoW) error {
	closed := make(map[uintptr]struct{}, 3)
	for _, handle := range []uintptr{si.HStdInput, si.HStdOutput, si.HStdError} {
		if handle == 0 || handle == invalidHandleValue {
			continue
		}
		if _, alreadyClosed := closed[handle]; alreadyClosed {
			continue
		}
		closed[handle] = struct{}{}
		if result, _, callErr := procCloseHandle.Call(handle); result == 0 {
			return fmt.Errorf("CloseHandle for inherited standard handle failed: %v", callErr)
		}
	}
	return nil
}

// errnoOf extracts the raw errno from a LazyProc.Call error. A nil error is
// Errno(0) for this purpose.
func errnoOf(callErr error) syscall.Errno {
	if callErr == nil {
		return 0
	}
	if errno, ok := callErr.(syscall.Errno); ok {
		return errno
	}
	return 0
}

// quoteWindowsArgument renders one argument with the MSVCRT command-line rule
// so the target's argv decoding recovers the exact original string. The host
// passes target arguments through its own argv, which already decoded the
// caller's command line losslessly; this is the lossless inverse.
func quoteWindowsArgument(value string) string {
	if value == "" {
		return `""`
	}
	needsQuoting := strings.ContainsAny(value, " \t\n\v\"")
	var builder strings.Builder
	if needsQuoting {
		builder.WriteByte('"')
	}
	backslashes := 0
	for _, char := range value {
		switch char {
		case '\\':
			backslashes++
		case '"':
			builder.WriteString(strings.Repeat(`\`, backslashes*2+1))
			builder.WriteByte('"')
			backslashes = 0
		default:
			builder.WriteString(strings.Repeat(`\`, backslashes))
			backslashes = 0
			builder.WriteRune(char)
		}
	}
	if needsQuoting {
		builder.WriteString(strings.Repeat(`\`, backslashes*2))
		builder.WriteByte('"')
	} else {
		builder.WriteString(strings.Repeat(`\`, backslashes))
	}
	return builder.String()
}

func windowsCommandLine(target []string, verbatimArguments bool) string {
	if !verbatimArguments {
		parts := make([]string, 0, len(target))
		for _, arg := range target {
			parts = append(parts, quoteWindowsArgument(arg))
		}
		return strings.Join(parts, " ")
	}
	// The existing Windows invocation owner uses verbatim arguments only for
	// cmd.exe shell shims. Preserve its already-escaped argument tail exactly;
	// quoting it again with the CRT rules changes cmd.exe's /s /c grammar.
	return quoteWindowsArgument(target[0]) + " " + strings.Join(target[1:], " ")
}

type processCustodyHandshake struct {
	Version int    `json:"v"`
	Pid     int    `json:"pid"`
	Job     string `json:"job"`
}

// writeHandshakeFile publishes the custody fact only after assignment: the
// file's existence is the single "job assigned and target resumed" marker the
// host polls for. A write-then-rename keeps a partial file from ever being
// observed as established custody.
func writeHandshakeFile(path string, pid int, job string) error {
	handshake, err := json.Marshal(processCustodyHandshake{Version: 1, Pid: pid, Job: job})
	if err != nil {
		return err
	}
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, append(handshake, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(temporary, path)
}

func parseRunArgs(args []string) (job string, handshakePath string, inheritedStdinArg string, verbatimArguments bool, waitForJobEmpty bool, target []string, err error) {
	parsingOptions := true
	for _, arg := range args {
		if parsingOptions && strings.HasPrefix(arg, "--job=") {
			job = strings.TrimPrefix(arg, "--job=")
			continue
		}
		if parsingOptions && strings.HasPrefix(arg, "--handshake=") {
			handshakePath = strings.TrimPrefix(arg, "--handshake=")
			continue
		}
		if parsingOptions && strings.HasPrefix(arg, "--target-inherited-stdin-arg=") {
			if inheritedStdinArg != "" {
				return "", "", "", false, false, nil, fmt.Errorf("run accepts one --target-inherited-stdin-arg")
			}
			inheritedStdinArg = strings.TrimPrefix(arg, "--target-inherited-stdin-arg=")
			if inheritedStdinArg == "" || strings.ContainsRune(inheritedStdinArg, '\x00') {
				return "", "", "", false, false, nil, fmt.Errorf("run requires a non-empty inherited stdin argument name")
			}
			continue
		}
		if parsingOptions && arg == "--target-windows-verbatim" {
			verbatimArguments = true
			continue
		}
		if parsingOptions && arg == "--wait-for-job-empty" {
			waitForJobEmpty = true
			continue
		}
		if parsingOptions && arg == "--" {
			parsingOptions = false
			continue
		}
		if parsingOptions {
			return "", "", "", false, false, nil, fmt.Errorf("run requires --job=<name> before --")
		}
		target = append(target, arg)
	}
	if job == "" || len(target) == 0 {
		return "", "", "", false, false, nil, fmt.Errorf("run requires --job=<name> and a target command after --")
	}
	return job, handshakePath, inheritedStdinArg, verbatimArguments, waitForJobEmpty, target, nil
}

func runCustodyCommand(args []string) error {
	job, handshakePath, inheritedStdinArg, verbatimArguments, waitForJobEmpty, target, err := parseRunArgs(args)
	if err != nil {
		usage()
		os.Exit(exitUsage)
	}
	jobNamePtr, err := syscall.UTF16PtrFromString(job)
	if err != nil {
		return err
	}

	jobHandle, _, callErr := procCreateJobObjectW.Call(0, uintptr(unsafe.Pointer(jobNamePtr)))
	if jobHandle == 0 {
		return fmt.Errorf("CreateJobObjectW failed: %v", callErr)
	}
	defer procCloseHandle.Call(jobHandle)
	if errnoOf(callErr) == errorAlreadyExists {
		// A reused name means this custody is not generation-unique. Fail
		// closed rather than sharing a containment with an unknown sibling.
		fmt.Fprintln(os.Stderr, "job name already exists; custody is not generation-unique")
		os.Exit(exitNotEstablished)
	}

	limits := jobObjectExtendedLimitInformation{}
	limits.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	if result, _, callErr := procSetInformationJobObject.Call(
		jobHandle,
		jobObjectExtendedLimitInfoClass,
		uintptr(unsafe.Pointer(&limits)),
		unsafe.Sizeof(limits),
	); result == 0 {
		return fmt.Errorf("SetInformationJobObject failed: %v", callErr)
	}
	var completion *finiteJobCompletion
	if waitForJobEmpty {
		// Associate while the job is inactive, before even the suspended
		// target exists, so early process transitions are already covered.
		completion, err = createFiniteJobCompletion(jobHandle, job)
		if err != nil {
			return err
		}
		defer completion.close()
	}

	si := startupInfoW{Cb: uint32(unsafe.Sizeof(startupInfoW{}))}
	si.DwFlags = startfUseStdHandles
	for index, pseudoHandle := range []uintptr{stdInputHandle, stdOutputHandle, stdErrorHandle} {
		handle, _, callErr := procGetStdHandle.Call(pseudoHandle)
		if handle == invalidHandleValue {
			return fmt.Errorf("GetStdHandle failed: %v", callErr)
		}
		switch index {
		case 0:
			si.HStdInput = handle
		case 1:
			si.HStdOutput = handle
		case 2:
			si.HStdError = handle
		}
	}
	if inheritedStdinArg != "" {
		target = append(target, inheritedStdinArg, strconv.FormatUint(uint64(si.HStdInput), 10))
	}
	commandLinePtr, err := syscall.UTF16PtrFromString(windowsCommandLine(target, verbatimArguments))
	if err != nil {
		return err
	}
	var pi processInformation
	if result, _, callErr := procCreateProcessW.Call(
		0,
		uintptr(unsafe.Pointer(commandLinePtr)),
		0,
		0,
		1, // inherit handles: the target receives the caller's exact stdio
		createSuspended,
		0, // inherit the helper environment: the caller's exact env
		0, // inherit the helper working directory: the caller's exact cwd
		uintptr(unsafe.Pointer(&si)),
		uintptr(unsafe.Pointer(&pi)),
	); result == 0 {
		return fmt.Errorf("CreateProcessW failed: %v", callErr)
	}
	defer func() {
		if pi.HThread != 0 {
			procCloseHandle.Call(pi.HThread)
		}
	}()
	defer func() {
		if pi.HProcess != 0 {
			procCloseHandle.Call(pi.HProcess)
		}
	}()

	// Assignment happens while the target is suspended: not one target
	// instruction can run outside the job. On failure the suspended target is
	// destroyed here, so no uncontained process can outlive this failure and
	// no handshake is ever published.
	if result, _, callErr := procAssignProcessToJobObject.Call(jobHandle, pi.HProcess); result == 0 {
		procTerminateProcess.Call(pi.HProcess, 1)
		fmt.Fprintf(os.Stderr, "AssignProcessToJobObject failed: %v; suspended target destroyed\n", callErr)
		os.Exit(exitNotEstablished)
	}

	if result, _, callErr := procResumeThread.Call(pi.HThread); result == waitFailed {
		// The target is assigned but could not be started. Terminate the job:
		// the suspended root dies and KILL_ON_JOB_CLOSE reaps every member.
		procTerminateJobObject.Call(jobHandle, 1)
		return fmt.Errorf("ResumeThread failed: %v", callErr)
	}

	// Publish establishment only after the target was both assigned and
	// successfully resumed. A pre-resume marker could let the host advertise a
	// process that can never execute when ResumeThread fails.
	if handshakePath != "" {
		if err := writeHandshakeFile(handshakePath, int(pi.DwProcessId), job); err != nil {
			procTerminateJobObject.Call(jobHandle, 1)
			return fmt.Errorf("handshake write failed: %w", err)
		}
	}

	// The target now owns its inherited stdio handles and custody establishment
	// (when requested) is durably published. Release the helper's redundant
	// endpoints before waiting so the target alone controls EOF/broken-pipe
	// behavior. All establishment failures above retain stderr diagnostics.
	if err := releaseInheritedStandardHandles(si); err != nil {
		procTerminateJobObject.Call(jobHandle, 1)
		return err
	}

	if result, _, callErr := procWaitForSingleObject.Call(pi.HProcess, waitInfinite); result != waitObject0 {
		return fmt.Errorf("WaitForSingleObject failed: %v", callErr)
	}
	var exitCode uint32
	if result, _, callErr := procGetExitCodeProcess.Call(pi.HProcess, uintptr(unsafe.Pointer(&exitCode))); result == 0 {
		return fmt.Errorf("GetExitCodeProcess failed: %v", callErr)
	}
	if completion != nil {
		// Keep the observed code, not an unnecessary terminated-root handle.
		// Active-process accounting may retain terminated-process references;
		// the whole-job wait must not itself keep such a reference alive.
		if result, _, callErr := procCloseHandle.Call(pi.HThread); result == 0 {
			return fmt.Errorf("close observed finite root thread failed: %v", callErr)
		}
		pi.HThread = 0
		if result, _, callErr := procCloseHandle.Call(pi.HProcess); result == 0 {
			return fmt.Errorf("close observed finite root handle failed: %v", callErr)
		}
		pi.HProcess = 0
		if err := completion.awaitEmpty(jobHandle); err != nil {
			return err
		}
	}
	// Ordinary SVC09 run still enforces root-exit cleanup. Finite run reaches
	// this point ONLY with positive whole-job absence; natural root exit never
	// closes its containment prematurely or kills a surviving descendant.
	procCloseHandle.Call(jobHandle)
	os.Exit(int(exitCode))
	return nil
}

// openJobByName opens a named job with the requested access. The boolean result
// distinguishes "absent" (the caller's proof of destruction) from a real failure.
func openJobByName(name string, access uint32) (uintptr, bool, error) {
	namePtr, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return 0, false, err
	}
	handle, _, callErr := procOpenJobObjectW.Call(
		uintptr(access),
		0,
		uintptr(unsafe.Pointer(namePtr)),
	)
	if handle == 0 {
		if errnoOf(callErr) == errorFileNotFound {
			return 0, false, nil
		}
		return 0, false, fmt.Errorf("OpenJobObjectW failed: %v", callErr)
	}
	return handle, true, nil
}

// jobMemberCount reads the kernel's active-process accounting, including nested
// jobs. It neither guesses from a root PID nor truncates a PID census.
func jobMemberCount(jobHandle uintptr) (int, error) {
	var accounting jobObjectBasicAccountingInformation
	var returnLength uint32
	result, _, callErr := procQueryInformationJobObject.Call(
		jobHandle,
		jobObjectBasicAccountingClass,
		uintptr(unsafe.Pointer(&accounting)),
		unsafe.Sizeof(accounting),
		uintptr(unsafe.Pointer(&returnLength)),
	)
	if result == 0 {
		return 0, fmt.Errorf("QueryInformationJobObject failed: %v", callErr)
	}
	if uintptr(returnLength) < unsafe.Sizeof(accounting) {
		return 0, fmt.Errorf("QueryInformationJobObject returned truncated accounting")
	}
	return int(accounting.ActiveProcesses), nil
}

func parseJobArgs(args []string) (job string, timeoutMs int, err error) {
	timeoutMs = 5000
	for _, arg := range args {
		switch {
		case strings.HasPrefix(arg, "--job="):
			job = strings.TrimPrefix(arg, "--job=")
		case strings.HasPrefix(arg, "--timeout-ms="):
			parsed, parseErr := strconv.Atoi(strings.TrimPrefix(arg, "--timeout-ms="))
			if parseErr != nil || parsed < 1 {
				return "", 0, fmt.Errorf("invalid --timeout-ms")
			}
			timeoutMs = parsed
		default:
			return "", 0, fmt.Errorf("unexpected argument %q", arg)
		}
	}
	if job == "" {
		return "", 0, fmt.Errorf("requires --job=<name>")
	}
	return job, timeoutMs, nil
}

func terminateCustodyJob(args []string) error {
	job, timeoutMs, err := parseJobArgs(args)
	if err != nil {
		usage()
		os.Exit(exitUsage)
	}
	jobHandle, exists, err := openJobByName(job, jobObjectTerminate|jobObjectQuery)
	if err != nil {
		return err
	}
	if !exists {
		// No such job object: with KILL_ON_JOB_CLOSE the job object is
		// destroyed only after every member is terminated, so absence here
		// is proof, not a guess.
		return emit(map[string]any{"state": "absent"})
	}
	defer procCloseHandle.Call(jobHandle)
	if result, _, callErr := procTerminateJobObject.Call(jobHandle, 1); result == 0 {
		return fmt.Errorf("TerminateJobObject failed: %v", callErr)
	}
	deadline := time.Now().UnixMilli() + int64(timeoutMs)
	for {
		members, err := jobMemberCount(jobHandle)
		if err != nil {
			return err
		}
		if members == 0 {
			if err := notifyFiniteJobEmpty(job); err != nil {
				return err
			}
			return emit(map[string]any{"state": "absent"})
		}
		if time.Now().UnixMilli() >= deadline {
			// The termination did not prove full membership absence inside
			// the deadline. Report it honestly; the caller retains custody.
			if err := emit(map[string]any{"state": "members-remaining", "members": members}); err != nil {
				return err
			}
			os.Exit(exitNotProven)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func queryCustodyJob(args []string) error {
	job, _, err := parseJobArgs(args)
	if err != nil {
		usage()
		os.Exit(exitUsage)
	}
	jobHandle, exists, err := openJobByName(job, jobObjectQuery)
	if err != nil {
		return err
	}
	if !exists {
		return emit(map[string]any{"state": "absent"})
	}
	defer procCloseHandle.Call(jobHandle)
	members, err := jobMemberCount(jobHandle)
	if err != nil {
		return err
	}
	if members == 0 {
		if err := notifyFiniteJobEmpty(job); err != nil {
			return err
		}
		// The job husk exists but no process remains in it.
		return emit(map[string]any{"state": "absent"})
	}
	return emit(map[string]any{"state": "live", "members": members})
}
