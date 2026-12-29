//go:build windows

package main

import (
	"bufio"
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"os"
	"os/user"
	"sync"

	winio "github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

type fileDescriptor interface {
	Fd() uintptr
}

type closeWriter interface {
	CloseWrite() error
}

func securePipeListenerConfig(userSID string) *winio.PipeConfig {
	return &winio.PipeConfig{
		SecurityDescriptor: fmt.Sprintf("D:P(A;;GA;;;%s)", userSID),
		// go-winio supports CloseWrite only for message-mode pipes. Both named-
		// pipe endpoints are go-winio, and the relay presents only an ordinary
		// byte stream to the TypeScript broker over loopback TCP.
		MessageMode:      true,
		InputBufferSize:  64 * 1024,
		OutputBufferSize: 64 * 1024,
	}
}

func readSecurePipeRelaySecret() ([]byte, error) {
	secret := make([]byte, securePipeRelaySecretBytes)
	_, err := io.ReadFull(os.Stdin, secret)
	if err != nil {
		return nil, fmt.Errorf("read secure pipe relay secret: %w", err)
	}
	return secret, nil
}

func securePipeRelayPreamble(secret []byte, peerPID int) ([]byte, error) {
	if len(secret) != securePipeRelaySecretBytes || peerPID < 1 || uint64(peerPID) > uint64(^uint32(0)) {
		return nil, fmt.Errorf("invalid secure pipe relay witness")
	}
	authenticated := make([]byte, len(securePipeRelayMagic)+4+securePipeRelayNonceBytes)
	copy(authenticated, securePipeRelayMagic)
	binary.BigEndian.PutUint32(authenticated[len(securePipeRelayMagic):], uint32(peerPID))
	if _, err := rand.Read(authenticated[len(securePipeRelayMagic)+4:]); err != nil {
		return nil, fmt.Errorf("create secure pipe relay nonce: %w", err)
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write(authenticated)
	return append(authenticated, mac.Sum(nil)...), nil
}

func relayPipeBytes(pipe net.Conn, loopback *net.TCPConn, peerProcess windows.Handle, peerPID int) {
	defer pipe.Close()
	defer loopback.Close()
	var copies sync.WaitGroup
	copies.Add(2)
	go func() {
		defer copies.Done()
		_, _ = io.Copy(pipe, loopback)
		if half, ok := pipe.(closeWriter); ok {
			_ = half.CloseWrite()
		}
	}()
	go func() {
		defer copies.Done()
		var source io.Reader = pipe
		var accepted bool
		if peerProcess != 0 {
			// The terminal borrower sends this first JSONL frame when it takes the offer.
			// A refused offer closes its pipe without an acceptance and can leave the host alive.
			expected := []byte(fmt.Sprintf("{\"type\":\"accepted\",\"pid\":%d}\n", peerPID))
			buffered := bufio.NewReader(pipe)
			frame, err := buffered.Peek(len(expected))
			accepted = err == nil && bytes.Equal(frame, expected)
			source = buffered
		}
		_, _ = io.Copy(loopback, source)
		if accepted {
			// The pipe can close before the borrower writes its exit receipt.
			_, _ = windows.WaitForSingleObject(peerProcess, windows.INFINITE)
		}
		_ = loopback.CloseWrite()
	}()
	copies.Wait()
}

func serveSecurePipeConnection(connection net.Conn, target string, secret []byte, waitForPeerExit bool) {
	descriptor, ok := connection.(fileDescriptor)
	if !ok {
		_ = connection.Close()
		return
	}
	peerPID, err := namedPipeClientPid(descriptor.Fd())
	if err != nil {
		_ = connection.Close()
		return
	}
	var peerProcess windows.Handle
	if waitForPeerExit {
		peerProcess, err = windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(peerPID))
		if err != nil {
			_ = connection.Close()
			return
		}
		defer windows.CloseHandle(peerProcess)
	}
	preamble, err := securePipeRelayPreamble(secret, peerPID)
	if err != nil {
		_ = connection.Close()
		return
	}
	loopbackConnection, err := net.Dial("tcp4", target)
	if err != nil {
		_ = connection.Close()
		return
	}
	loopback, ok := loopbackConnection.(*net.TCPConn)
	if !ok {
		_ = loopbackConnection.Close()
		_ = connection.Close()
		return
	}
	if _, err := loopback.Write(preamble); err != nil {
		_ = loopback.Close()
		_ = connection.Close()
		return
	}
	relayPipeBytes(connection, loopback, peerProcess, peerPID)
}

func securePipeRelayCommand(args []string) error {
	options, err := parseSecurePipeRelayOptions(args)
	if err != nil {
		return err
	}
	secret, err := readSecurePipeRelaySecret()
	if err != nil {
		return err
	}
	defer func() {
		for index := range secret {
			secret[index] = 0
		}
	}()
	current, err := user.Current()
	if err != nil {
		return fmt.Errorf("resolve current Windows user SID: %w", err)
	}
	if current.Uid == "" {
		return fmt.Errorf("resolve current Windows user SID: empty SID")
	}
	listener, err := winio.ListenPipe(options.pipeName, securePipeListenerConfig(current.Uid))
	if err != nil {
		return fmt.Errorf("listen on secured workspace-sync named pipe: %w", err)
	}
	defer listener.Close()
	// Stdin remains open after its fixed secret as the parent-lifetime signal.
	// Daemon exit closes the inherited pipe, which retires this listener and
	// every relay without a second supervision owner or durable state.
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = listener.Close()
	}()
	if err := emit(map[string]any{
		"t":        "secure-pipe-relay-ready",
		"pipeName": options.pipeName,
	}); err != nil {
		return err
	}
	target := fmt.Sprintf("127.0.0.1:%d", options.targetPort)
	for {
		connection, acceptErr := listener.Accept()
		if acceptErr != nil {
			return fmt.Errorf("accept secured workspace-sync named pipe: %w", acceptErr)
		}
		go serveSecurePipeConnection(connection, target, secret, options.waitForPeerExit)
	}
}
