//go:build windows

package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/user"
	"testing"
	"time"

	winio "github.com/Microsoft/go-winio"
)

func TestSecurePipeListenerUsesUserOnlyDACLAndWitnessesExactClientPID(t *testing.T) {
	current, err := user.Current()
	if err != nil || current.Uid == "" {
		t.Fatalf("resolve current user SID: %v", err)
	}
	config := securePipeListenerConfig(current.Uid)
	expectedDescriptor := fmt.Sprintf("D:P(A;;GA;;;%s)", current.Uid)
	if config.SecurityDescriptor != expectedDescriptor {
		t.Fatalf("unexpected security descriptor %q", config.SecurityDescriptor)
	}
	pipeName := fmt.Sprintf(`\\.\pipe\happier-workspace-sync-test-%d-%d`, os.Getpid(), time.Now().UnixNano())
	listener, err := winio.ListenPipe(pipeName, config)
	if err != nil {
		t.Fatalf("listen on secured pipe: %v", err)
	}
	defer listener.Close()
	accepted := make(chan net.Conn, 1)
	acceptErrors := make(chan error, 1)
	go func() {
		connection, acceptErr := listener.Accept()
		if acceptErr != nil {
			acceptErrors <- acceptErr
			return
		}
		accepted <- connection
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	client, err := winio.DialPipeContext(ctx, pipeName)
	if err != nil {
		t.Fatalf("dial secured pipe: %v", err)
	}
	defer client.Close()
	clientDescriptor, ok := client.(fileDescriptor)
	if !ok {
		t.Fatal("pipe client did not expose its native handle")
	}
	serverPID, err := namedPipeServerSameUserPid(clientDescriptor.Fd())
	if err != nil || serverPID != os.Getpid() {
		t.Fatalf("same-user server PID = %d, want %d: %v", serverPID, os.Getpid(), err)
	}
	var server net.Conn
	select {
	case server = <-accepted:
	case acceptErr := <-acceptErrors:
		t.Fatalf("accept secured pipe: %v", acceptErr)
	case <-ctx.Done():
		t.Fatal("accept secured pipe timed out")
	}
	defer server.Close()
	descriptor, ok := server.(fileDescriptor)
	if !ok {
		t.Fatal("secured pipe did not expose its native handle")
	}
	clientPID, err := namedPipeClientPid(descriptor.Fd())
	if err != nil {
		t.Fatalf("witness client PID: %v", err)
	}
	if clientPID != os.Getpid() {
		t.Fatalf("client PID = %d, want %d", clientPID, os.Getpid())
	}
}

func TestTerminalRelayForwardsDeclineBeforePeerExits(t *testing.T) {
	current, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf(`\\.\pipe\happier-session-target-lent-test-%d`, os.Getpid())
	pipe, err := winio.ListenPipe(name, securePipeListenerConfig(current.Uid))
	if err != nil {
		t.Fatal(err)
	}
	defer pipe.Close()
	tcp, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	secret := make([]byte, securePipeRelaySecretBytes)
	go func() {
		if connection, acceptErr := pipe.Accept(); acceptErr == nil {
			serveSecurePipeConnection(connection, tcp.Addr().String(), secret, true)
		}
	}()

	deadline := time.Now().Add(5 * time.Second)
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	borrower, err := winio.DialPipeContext(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	defer borrower.Close()
	if err := tcp.SetDeadline(deadline); err != nil {
		t.Fatal(err)
	}
	lender, err := tcp.AcceptTCP()
	if err != nil {
		t.Fatal(err)
	}
	defer lender.Close()
	if err := lender.SetReadDeadline(deadline); err != nil {
		t.Fatal(err)
	}
	preamble := make([]byte, len(securePipeRelayMagic)+4+securePipeRelayNonceBytes+32)
	if _, err := io.ReadFull(lender, preamble); err != nil {
		t.Fatalf("read connected peer witness: %v", err)
	}

	// The borrower closes without sending acceptance, but its process remains alive.
	if err := borrower.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := lender.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("declined offer must end without waiting for the peer process: %v", err)
	}
}
