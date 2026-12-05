//go:build !windows

// Fora do Windows (só para testar o lançador no servidor)
package main

import "path/filepath"

func hideConsole() { println("[lançador] console escondido") }
func showConsole() {}
func setTitle(string) {}

func nodePath(appDir string) string {
	return filepath.Join(appDir, "node", "node")
}
