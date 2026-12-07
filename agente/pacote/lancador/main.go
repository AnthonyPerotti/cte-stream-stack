// Lançador do CTE Agente: é o "CTE Agente.exe" do pendrive.
//
// Traz dentro de si o agente inteiro (Node.js portátil, o programa, o FFmpeg,
// o Tailscale embutido e a chave). Ao abrir:
//
//  1. na primeira vez (ou quando o .exe é atualizado), extrai tudo para a
//     pasta "cte-agente-dados" ao lado do .exe, no próprio pendrive;
//  2. abre o agente, que abre a janela do CTE Stream. Fechar a janela encerra tudo.
//
// No Windows não abre terminal: é um programa de janela (-H windowsgui). O que o
// agente escreve vai para cte-agente-dados/agente.log; erros aparecem numa caixa
// de mensagem. Nada é instalado nem gravado no PC: tudo fica no pendrive.
package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
)

//go:embed app.zip
var appZip []byte

//go:embed versao.txt
var versao string

const dataDirName = "cte-agente-dados"

func fatal(msg string, err error) {
	text := "Não foi possível abrir o CTE Agente:\n\n" + msg
	if err != nil {
		text += "\n\n(" + err.Error() + ")"
	}
	showMessage("CTE Agente", text, true)
	os.Exit(1)
}

// Extrai o agente se a pasta não existe ou é de outra versão do .exe
func prepare(appDir string) error {
	versionFile := filepath.Join(appDir, "versao.txt")
	if b, err := os.ReadFile(versionFile); err == nil && strings.TrimSpace(string(b)) == strings.TrimSpace(versao) {
		return nil
	}
	if err := os.RemoveAll(appDir); err != nil {
		return fmt.Errorf("não consegui limpar a versão anterior: %w", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(appZip), int64(len(appZip)))
	if err != nil {
		return err
	}
	for _, f := range zr.File {
		dest := filepath.Join(appDir, filepath.FromSlash(f.Name))
		if !strings.HasPrefix(dest, filepath.Clean(appDir)+string(os.PathSeparator)) {
			continue // caminho fora da pasta: ignora
		}
		if f.FileInfo().IsDir() {
			os.MkdirAll(dest, 0o755)
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		src, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, f.Mode()|0o600)
		if err != nil {
			src.Close()
			return err
		}
		_, err = io.Copy(out, src)
		src.Close()
		if cerr := out.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
	}
	// Por último: se a extração for interrompida, recomeça na próxima vez
	return os.WriteFile(versionFile, []byte(versao), 0o644)
}

func main() {
	exe, err := os.Executable()
	if err != nil {
		fatal("não achei a pasta do programa", err)
	}
	exe, _ = filepath.EvalSymlinks(exe)
	exeDir := filepath.Dir(exe)
	dataDir := filepath.Join(exeDir, dataDirName)
	appDir := filepath.Join(dataDir, "app")

	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		fatal("não consegui gravar no pendrive (está protegido contra gravação?)", err)
	}
	if err := prepare(appDir); err != nil {
		fatal("não consegui preparar os arquivos no pendrive", err)
	}

	logPath := filepath.Join(dataDir, "agente.log")
	logFile, _ := os.Create(logPath)
	if logFile != nil {
		fmt.Fprintln(logFile, "CTE Agente "+strings.TrimSpace(versao))
	}

	cmd := exec.Command(nodePath(appDir), filepath.Join(appDir, "src", "server.js"))
	cmd.Dir = appDir
	cmd.Env = append(os.Environ(),
		"CTE_AGENT_DIR="+dataDir,
		"CTE_EXE_DIR="+exeDir,
	)
	hideChildWindow(cmd)
	// A entrada fica aberta enquanto o lançador vive; fechá-la pede ao agente
	// que encerre (sai do Tailscale direito)
	stdin, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		fatal("não consegui iniciar o agente", err)
	}

	// Pedido para encerrar (console fechado, desligamento): o lançador espera o
	// agente fechar, para ele sair do Tailscale direito. No Windows o próprio
	// sistema avisa o agente; fora dele, repassa o aviso.
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() {
		for s := range sig {
			if runtime.GOOS != "windows" {
				cmd.Process.Signal(s)
			}
		}
	}()

	// Saída do agente no agente.log (e no terminal, fora do Windows)
	sc := bufio.NewScanner(out)
	for sc.Scan() {
		line := sc.Text()
		if runtime.GOOS != "windows" {
			fmt.Println(line)
		}
		if logFile != nil {
			fmt.Fprintln(logFile, line)
		}
		// Sem Edge nem Chrome: o site abriu no navegador padrão e não há janela
		// própria para fechar. Esta caixa é o jeito de encerrar o agente.
		if strings.Contains(line, "Mantenha esta janela aberta") {
			go func() {
				showMessage("CTE Agente", "O CTE Agente está aberto e o CTE Stream abriu no navegador "+
					"(http://127.0.0.1:3739).\n\nClique em OK para encerrar o CTE Agente.", false)
				stdin.Close()
			}()
		}
	}
	err = cmd.Wait()
	if logFile != nil {
		logFile.Close()
	}
	if err != nil {
		showMessage("CTE Agente", "O CTE Agente parou com erro.\n\nDetalhes em:\n"+logPath, true)
		os.Exit(1)
	}
}
