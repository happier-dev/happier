package main

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

func windowsProtectedACLCommand(args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("windows-protected-acl requires one path")
	}
	return inspectOrProtectWindowsACL(args[0], "")
}

func windowsProtectACLCommand(args []string) error {
	if len(args) != 2 || (args[1] != "directory" && args[1] != "file") {
		return fmt.Errorf("windows-protect-acl requires a path and kind (directory or file)")
	}
	return inspectOrProtectWindowsACL(args[0], args[1])
}

func inspectOrProtectWindowsACL(filePath, protectKind string) error {
	path, err := windows.UTF16PtrFromString(filePath)
	if err != nil {
		return err
	}
	access := uint32(windows.READ_CONTROL)
	if protectKind != "" {
		access |= windows.WRITE_OWNER | windows.WRITE_DAC
	}
	handle, err := windows.CreateFile(path, access,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)

	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return err
	}
	reparsePoint := info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
	var userSID string
	if protectKind != "" {
		if reparsePoint {
			return fmt.Errorf("cannot protect a reparse point")
		}
		isDirectory := info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0
		if isDirectory != (protectKind == "directory") {
			return fmt.Errorf("protected path does not match the requested kind")
		}
		tokenUser, err := windows.GetCurrentProcessToken().GetTokenUser()
		if err != nil {
			return err
		}
		userSID = tokenUser.User.Sid.String()
		if err := protectWindowsACL(handle, tokenUser.User.Sid, isDirectory); err != nil {
			return err
		}
	}
	descriptor, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	control, _, err := descriptor.Control()
	if err != nil {
		return err
	}
	owner, _, err := descriptor.Owner()
	if err != nil {
		return err
	}
	if owner == nil || !owner.IsValid() {
		return fmt.Errorf("invalid file owner SID")
	}
	dacl, _, err := descriptor.DACL()
	if err != nil {
		return err
	}
	if dacl == nil {
		return fmt.Errorf("file has a null DACL")
	}
	rules := make([]map[string]any, 0, dacl.AceCount)
	for index := uint32(0); index < uint32(dacl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, index, &ace); err != nil {
			return err
		}
		ruleType := "Deny"
		switch ace.Header.AceType {
		case windows.ACCESS_ALLOWED_ACE_TYPE:
			ruleType = "Allow"
		case windows.ACCESS_DENIED_ACE_TYPE:
		default:
			return fmt.Errorf("unsupported file ACE type %d", ace.Header.AceType)
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !sid.IsValid() {
			return fmt.Errorf("invalid ACE SID")
		}

		// FILE_ALL_ACCESS in the Windows SDK, including SYNCHRONIZE.
		const fileAllAccess = windows.STANDARD_RIGHTS_REQUIRED | windows.SYNCHRONIZE | 0x1ff
		rights := fmt.Sprintf("0x%x", ace.Mask)
		if ace.Mask == fileAllAccess {
			rights = "FullControl"
		}
		flags := ace.Header.AceFlags &^ windows.INHERITED_ACE
		appliesTo := fmt.Sprintf("0x%x", flags)
		switch flags {
		case 0:
			appliesTo = "None/None"
		case windows.CONTAINER_INHERIT_ACE | windows.OBJECT_INHERIT_ACE:
			appliesTo = "ContainerInherit, ObjectInherit/None"
		}
		rules = append(rules, map[string]any{
			"sid": sid.String(), "type": ruleType,
			"inherited": ace.Header.AceFlags&windows.INHERITED_ACE != 0,
			"rights":    rights, "appliesTo": appliesTo,
		})
	}
	snapshot := map[string]any{
		"ownerSid": owner.String(), "protected": control&windows.SE_DACL_PROTECTED != 0,
		"reparsePoint": reparsePoint, "rules": rules,
	}
	if userSID != "" {
		snapshot["userSid"] = userSID
	}
	return emit(snapshot)
}

func protectWindowsACL(handle windows.Handle, user *windows.SID, isDirectory bool) error {
	inheritance := ""
	if isDirectory {
		inheritance = "OICI"
	}
	sddl := fmt.Sprintf("D:P(A;%s;FA;;;%s)(A;%s;FA;;;S-1-5-18)", inheritance, user.String(), inheritance)
	descriptor, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return err
	}
	dacl, _, err := descriptor.DACL()
	if err != nil {
		return err
	}
	return windows.SetSecurityInfo(handle, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		user, nil, dacl, nil)
}
