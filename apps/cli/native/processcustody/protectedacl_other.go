//go:build !windows

package main

import "fmt"

func windowsProtectedACLCommand(args []string) error {
	return fmt.Errorf("windows-protected-acl is only available on Windows")
}

func windowsProtectACLCommand(args []string) error {
	return fmt.Errorf("windows-protect-acl is only available on Windows")
}
