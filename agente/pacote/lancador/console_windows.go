package main

import (
	"path/filepath"
	"syscall"
	"unsafe"
)

var (
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	user32           = syscall.NewLazyDLL("user32.dll")
	getConsoleWindow = kernel32.NewProc("GetConsoleWindow")
	setConsoleTitle  = kernel32.NewProc("SetConsoleTitleW")
	showWindow       = user32.NewProc("ShowWindow")
)

const (
	swHide    = 0
	swRestore = 9
)

func consoleWindow() uintptr {
	h, _, _ := getConsoleWindow.Call()
	return h
}

func hideConsole() {
	if h := consoleWindow(); h != 0 {
		showWindow.Call(h, swHide)
	}
}

func showConsole() {
	if h := consoleWindow(); h != 0 {
		showWindow.Call(h, swRestore)
	}
}

func setTitle(t string) {
	p, err := syscall.UTF16PtrFromString(t)
	if err == nil {
		setConsoleTitle.Call(uintptr(unsafe.Pointer(p)))
	}
}

func nodePath(appDir string) string {
	return filepath.Join(appDir, "node", "node.exe")
}
