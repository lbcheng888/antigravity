//go:build !windows

package main

import (
	"errors"
	"io"
	"os"
)

func openMedia(cfg serveConfig) (io.ReadCloser, error) {
	defer clear(cfg.mediaPipeToken)
	if cfg.mediaPipe != "" || len(cfg.mediaPipeToken) != 0 || cfg.serverPID != 0 {
		return nil, errors.New("--media-pipe is only supported on Windows")
	}
	return os.NewFile(3, "media"), nil
}
