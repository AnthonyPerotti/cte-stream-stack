// cte-tailnet: Tailscale embutido do CTE Agente.
//
// Entra na rede do Tailscale como um dispositivo efêmero (some sozinho quando
// o agente fecha), sem instalar nada no PC: nada de serviço, driver ou placa
// de rede virtual. Para cada porta pedida do servidor, abre uma porta em
// 127.0.0.1 que leva até ela pelo Tailscale.
//
// Uso (o agente faz isso sozinho):
//
//	TS_AUTHKEY=tskey-... cte-tailnet -server 100.x.y.z -ports 443,8189,8554
//
// Fala com o agente por linhas JSON na saída padrão:
//
//	{"event":"ready","ip":"100.a.b.c","forwards":{"443":51234,...}}
//	{"event":"error","message":"..."}
//
// Fecha sozinho quando a entrada padrão fecha (o agente foi encerrado).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/ipn/store/mem"
	"tailscale.com/tsnet"
)

func emit(v map[string]any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

const tempPrefix = "cte-agente-ts-"

// Pasta temporária desta execução (apagada ao sair)
var workDir string

func removeWorkDir() {
	if workDir != "" {
		os.RemoveAll(workDir)
	}
}

// Apaga pastas temporárias de execuções que não fecharam direito (as de um
// agente ainda aberto estão em uso e o Windows não deixa apagar)
func cleanupOld() {
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), tempPrefix+"*"))
	for _, m := range matches {
		if fi, err := os.Stat(m); err == nil && time.Since(fi.ModTime()) > time.Minute {
			os.RemoveAll(m)
		}
	}
}

func fail(msg string) {
	emit(map[string]any{"event": "error", "message": msg})
	removeWorkDir()
	os.Exit(1)
}

func defaultHostname() string {
	h, _ := os.Hostname()
	h = strings.ToLower(h)
	h = regexp.MustCompile(`[^a-z0-9-]+`).ReplaceAllString(h, "-")
	h = strings.Trim(h, "-")
	if h == "" {
		h = "pc"
	}
	return "cte-agente-" + h
}

func pipe(a, b net.Conn) {
	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) {
		io.Copy(dst, src)
		if c, ok := dst.(interface{ CloseWrite() error }); ok {
			c.CloseWrite()
		}
		done <- struct{}{}
	}
	go cp(a, b)
	go cp(b, a)
	<-done
	<-done
	a.Close()
	b.Close()
}

func main() {
	server := flag.String("server", "", "endereço do servidor no Tailscale (IP 100.x ou nome)")
	ports := flag.String("ports", "443,8189,8554", "portas do servidor a repassar")
	dir := flag.String("dir", "", "pasta de trabalho do Tailscale (vazio: pasta temporária, apagada ao sair)")
	hostname := flag.String("hostname", defaultHostname(), "nome do dispositivo no Tailscale")
	flag.Parse()

	authKey := strings.TrimSpace(os.Getenv("TS_AUTHKEY"))
	if authKey == "" {
		fail("chave do Tailscale não informada")
	}
	if *server == "" {
		fail("endereço do servidor não informado")
	}
	// O Tailscale grava registros sem parar na pasta de trabalho. No pendrive
	// isso corrompe arquivos (pendrive tirado com o programa aberto), então a
	// pasta é temporária, no PC, e é apagada ao sair. A identidade fica só na memória.
	if *dir == "" {
		cleanupOld()
		d, err := os.MkdirTemp("", tempPrefix)
		if err != nil {
			fail("não consegui criar a pasta temporária: " + err.Error())
		}
		workDir = d
		*dir = d
	} else if err := os.MkdirAll(*dir, 0o700); err != nil {
		fail("não consegui criar a pasta de trabalho: " + err.Error())
	}

	verbose := os.Getenv("CTE_TAILNET_DEBUG") != ""
	logf := func(format string, args ...any) {
		if verbose {
			log.Printf(format, args...)
		}
	}

	s := &tsnet.Server{
		Hostname:  *hostname,
		AuthKey:   authKey,
		Ephemeral: true,
		Dir:       *dir,
		Store:     new(mem.Store), // identidade só na memória: nada fica salvo
		Logf:      logf,
		UserLogf:  logf,
	}
	defer s.Close()

	// Ao encerrar, sai da rede na hora (o dispositivo efêmero some do painel
	// do Tailscale em vez de ficar "offline" por um tempo)
	var once sync.Once
	shutdown := func() {
		once.Do(func() {
			if lc, err := s.LocalClient(); err == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
				lc.Logout(ctx)
				cancel()
			}
			s.Close()
			removeWorkDir()
			os.Exit(0)
		})
	}

	// O agente fechou (entrada padrão fechada) ou pediu para encerrar
	go func() {
		io.Copy(io.Discard, os.Stdin)
		shutdown()
	}()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sig
		shutdown()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	st, err := s.Up(ctx)
	cancel()
	if err != nil {
		// Diz em que pé ficou (ex.: NeedsLogin = chave recusada) e os avisos do Tailscale
		msg := "não conectou ao Tailscale: " + err.Error()
		if lc, e := s.LocalClient(); e == nil {
			sctx, scancel := context.WithTimeout(context.Background(), 3*time.Second)
			if ss, e := lc.StatusWithoutPeers(sctx); e == nil {
				msg += " (estado: " + ss.BackendState
				if len(ss.Health) > 0 {
					msg += "; " + strings.Join(ss.Health, "; ")
				}
				msg += ")"
			}
			scancel()
		}
		fail(msg)
	}
	ip := ""
	for _, a := range st.TailscaleIPs {
		if a.Is4() {
			ip = a.String()
		}
	}

	forwards := map[string]int{}
	for _, p := range strings.Split(*ports, ",") {
		p = strings.TrimSpace(p)
		if _, err := strconv.Atoi(p); err != nil {
			fail("porta inválida: " + p)
		}
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			fail("não consegui abrir porta local: " + err.Error())
		}
		forwards[p] = ln.Addr().(*net.TCPAddr).Port
		target := net.JoinHostPort(*server, p)
		go func() {
			for {
				c, err := ln.Accept()
				if err != nil {
					return
				}
				go func() {
					dctx, dcancel := context.WithTimeout(context.Background(), 15*time.Second)
					defer dcancel()
					up, err := s.Dial(dctx, "tcp", target)
					if err != nil {
						logf("dial %s: %v", target, err)
						c.Close()
						return
					}
					pipe(c, up)
				}()
			}
		}()
	}

	emit(map[string]any{"event": "ready", "ip": ip, "hostname": *hostname, "forwards": forwards})
	select {}
}
