package desktoprtc

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"time"
)

const (
	maxHeaderLen     = 16 << 10 // 16 KiB
	maxPayloadLen    = 8 << 20  // 8 MiB
	mediaBufSize     = 256 << 10
	maxTrackKeys     = 384
	minSampleDur     = time.Millisecond
	maxSampleDur     = time.Second
	defaultSampleDur = 33 * time.Millisecond
)

var frameMagic = []byte("AGYF")

type frameHeader struct {
	SessionID string `json:"session_id"`
	Slot      *int   `json:"slot"`
	TsMs      int64  `json:"ts_ms"`
	Key       bool   `json:"key"`
}

type record struct {
	hdr     frameHeader
	payload []byte
}

type trackKey struct {
	session string
	slot    int
}

type recordReader struct {
	r *bufio.Reader
}

func newRecordReader(r io.Reader) *recordReader {
	br, ok := r.(*bufio.Reader)
	if !ok || br.Size() < mediaBufSize {
		br = bufio.NewReaderSize(r, mediaBufSize)
	}
	return &recordReader{r: br}
}

func (r *recordReader) sync() error {
	matched := 0
	for matched < len(frameMagic) {
		b, err := r.r.ReadByte()
		if err != nil {
			return err
		}
		if b == frameMagic[matched] {
			matched++
		} else if b == frameMagic[0] {
			matched = 1
		} else {
			matched = 0
		}
	}
	return nil
}

func (r *recordReader) next() (record, error) {
	for {
		if err := r.sync(); err != nil {
			return record{}, err
		}
		lenBuf, err := r.r.Peek(4)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return record{}, io.ErrUnexpectedEOF
			}
			return record{}, err
		}
		hdrLen := binary.BigEndian.Uint32(lenBuf)
		if hdrLen == 0 || hdrLen > maxHeaderLen {
			continue
		}
		totalPeek := int(hdrLen) + 8
		buf, err := r.r.Peek(totalPeek)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return record{}, io.ErrUnexpectedEOF
			}
			return record{}, err
		}
		var hdr frameHeader
		if err := json.Unmarshal(buf[4:4+hdrLen], &hdr); err != nil {
			continue
		}
		if hdr.SessionID == "" || hdr.Slot == nil {
			continue
		}
		payloadLen := binary.BigEndian.Uint32(buf[4+hdrLen : 8+hdrLen])
		if payloadLen > maxPayloadLen {
			continue
		}
		if _, err := r.r.Discard(totalPeek); err != nil {
			return record{}, err
		}
		payload := make([]byte, payloadLen)
		if _, err := io.ReadFull(r.r, payload); err != nil {
			return record{}, err
		}
		return record{hdr: hdr, payload: payload}, nil
	}
}

func clampDuration(d time.Duration) time.Duration {
	if d < minSampleDur {
		return minSampleDur
	}
	if d > maxSampleDur {
		return maxSampleDur
	}
	return d
}
