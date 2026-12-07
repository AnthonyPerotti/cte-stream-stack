//go:build !windows

// Fora do Windows (só para testar o lançador no servidor): os avisos vão para o terminal
package main

import (
	"fmt"
	"os/exec"
	"path/filepath"
)

func showMessage(title, text string, isError bool) {
	fmt.Printf("[%s] %s\n", title, text)
}

func hideChildWindow(*exec.Cmd) {}

func nodePath(appDir string) string {
	return filepath.Join(appDir, "node", "node")
}
