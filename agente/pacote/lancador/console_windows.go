package main

import (
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

// No Windows o .exe é um programa de janela (montado com -H windowsgui): não abre
// terminal nenhum. O que o agente escreve vai para o agente.log, e os avisos
// aparecem numa caixa de mensagem.

var (
	user32     = syscall.NewLazyDLL("user32.dll")
	messageBox = user32.NewProc("MessageBoxW")
)

const (
	mbOK          = 0x00000000
	mbIconError   = 0x00000010
	mbIconInfo    = 0x00000040
	mbSetForegrnd = 0x00010000
	createNoWin   = 0x08000000
)

func showMessage(title, text string, isError bool) {
	t, _ := syscall.UTF16PtrFromString(title)
	m, _ := syscall.UTF16PtrFromString(text)
	flags := uintptr(mbOK | mbSetForegrnd)
	if isError {
		flags |= mbIconError
	} else {
		flags |= mbIconInfo
	}
	messageBox.Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), flags)
}

// O Node.js do agente roda sem janela de console
func hideChildWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWin}
}

func nodePath(appDir string) string {
	return filepath.Join(appDir, "node", "node.exe")
}
