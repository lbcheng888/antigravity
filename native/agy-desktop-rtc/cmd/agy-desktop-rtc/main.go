package main

import (
	"context"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"

	"agy-desktop-rtc/desktoprtc"
)

const (
	usage                 = "usage: agy-desktop-rtc serve [--media-pipe <path>]"
	mediaPipeFlag         = "media-pipe"
	mediaPipeEnvToken     = "AGY_MEDIA_PIPE_TOKEN"
	mediaPipeEnvServerPID = "AGY_MEDIA_PIPE_SERVER_PID"
	windowsPipePrefix     = `\\.\pipe\`
	maxPipeNameLen        = 200
	mediaPipeTokenBytes   = 32
	mediaPipeTokenHexLen  = 64
)

var errUsage = errors.New("invalid usage")

type serveConfig struct {
	mediaPipe      string
	mediaPipeToken []byte
	serverPID      uint32
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr, os.LookupEnv))
}

func run(args []string, in io.Reader, out, errOut io.Writer, lookupEnv func(string) (string, bool)) int {
	cfg, err := parseConfig(args, lookupEnv)
	_ = syscall.Unsetenv(mediaPipeEnvToken)
	_ = syscall.Unsetenv(mediaPipeEnvServerPID)
	defer clear(cfg.mediaPipeToken)

	if err != nil {
		if !errors.Is(err, errUsage) {
			fmt.Fprintf(errOut, "agy-desktop-rtc: %v\n", err)
		}
		fmt.Fprintln(errOut, usage)
		return 2
	}

	logf := func(format string, args ...any) {
		fmt.Fprintf(errOut, format+"\n", args...)
	}

	media, err := openMedia(cfg)
	if err != nil {
		fmt.Fprintf(errOut, "agy-desktop-rtc: %v\n", err)
		return 1
	}
	if media != nil {
		defer media.Close()
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	srv := desktoprtc.New(out, desktoprtc.Options{Logf: logf})
	if err := srv.Serve(ctx, in, media); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintf(errOut, "agy-desktop-rtc: %v\n", err)
		return 1
	}
	return 0
}

func parseConfig(args []string, lookupEnv func(string) (string, bool)) (serveConfig, error) {
	if len(args) == 0 || args[0] != "serve" {
		return serveConfig{}, errUsage
	}

	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var pipe string
	fs.StringVar(&pipe, mediaPipeFlag, "", "Windows local named pipe path for media records")

	if err := fs.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return serveConfig{}, errUsage
		}
		return serveConfig{}, err
	}

	if rest := fs.Args(); len(rest) > 0 {
		return serveConfig{}, fmt.Errorf("unexpected positional argument %q", rest[0])
	}

	mediaPipeSet := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == mediaPipeFlag {
			mediaPipeSet = true
		}
	})

	tokStr, hasTok := lookupEnv(mediaPipeEnvToken)
	pidStr, hasPID := lookupEnv(mediaPipeEnvServerPID)

	if !mediaPipeSet {
		if hasTok {
			return serveConfig{}, fmt.Errorf("%s requires --media-pipe", mediaPipeEnvToken)
		}
		if hasPID {
			return serveConfig{}, fmt.Errorf("%s requires --media-pipe", mediaPipeEnvServerPID)
		}
		return serveConfig{}, nil
	}

	if err := validateWindowsPipePath(pipe); err != nil {
		return serveConfig{}, err
	}
	if !hasTok || tokStr == "" {
		return serveConfig{}, fmt.Errorf("%s is required with --media-pipe", mediaPipeEnvToken)
	}
	tok, err := parseMediaPipeToken(tokStr)
	if err != nil {
		clear(tok)
		return serveConfig{}, err
	}
	if !hasPID || pidStr == "" {
		clear(tok)
		return serveConfig{}, fmt.Errorf("%s is required with --media-pipe", mediaPipeEnvServerPID)
	}
	pid, err := parseMediaPipeServerPID(pidStr)
	if err != nil {
		clear(tok)
		return serveConfig{}, err
	}

	return serveConfig{
		mediaPipe:      pipe,
		mediaPipeToken: tok,
		serverPID:      pid,
	}, nil
}

func validateWindowsPipePath(path string) error {
	if !strings.HasPrefix(path, windowsPipePrefix) {
		return fmt.Errorf("invalid --media-pipe path: must start with %s", windowsPipePrefix)
	}
	name := path[len(windowsPipePrefix):]
	if name == "" {
		return errors.New("invalid --media-pipe path: pipe name must not be empty")
	}
	if len(name) > maxPipeNameLen {
		return fmt.Errorf("invalid --media-pipe path: pipe name exceeds %d characters", maxPipeNameLen)
	}
	if name == "." || name == ".." {
		return errors.New("invalid --media-pipe path: relative segment is not allowed")
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		isLower := c >= 'a' && c <= 'z'
		isUpper := c >= 'A' && c <= 'Z'
		isDigit := c >= '0' && c <= '9'
		if !isLower && !isUpper && !isDigit && c != '.' && c != '_' && c != '-' {
			return errors.New("invalid --media-pipe path: pipe name contains disallowed character")
		}
	}
	return nil
}

func parseMediaPipeToken(raw string) ([]byte, error) {
	if len(raw) != mediaPipeTokenHexLen {
		return nil, fmt.Errorf("invalid %s: must be exactly %d hex characters", mediaPipeEnvToken, mediaPipeTokenHexLen)
	}
	b, err := hex.DecodeString(raw)
	if err != nil || len(b) != mediaPipeTokenBytes {
		return nil, fmt.Errorf("invalid %s: must be exactly %d hex characters", mediaPipeEnvToken, mediaPipeTokenHexLen)
	}
	return b, nil
}

func parseMediaPipeServerPID(raw string) (uint32, error) {
	v, err := strconv.ParseUint(raw, 10, 32)
	if err != nil || v == 0 {
		return 0, fmt.Errorf("invalid %s: must be a positive 32-bit decimal integer", mediaPipeEnvServerPID)
	}
	return uint32(v), nil
}
