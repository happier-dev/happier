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
	path, err := windows.UTF16PtrFromString(args[0])
	if err != nil {
		return err
	}
	handle, err := windows.CreateFile(path, windows.READ_CONTROL,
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
	return emit(map[string]any{
		"ownerSid": owner.String(), "protected": control&windows.SE_DACL_PROTECTED != 0,
		"reparsePoint": info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0, "rules": rules,
	})
}
