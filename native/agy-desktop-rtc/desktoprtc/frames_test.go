package desktoprtc

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"testing"
	"time"
)

func encodeFrame(t *testing.T, hdr frameHeader, payload []byte) []byte {
	t.Helper()
	hb, err := json.Marshal(hdr)
	if err != nil {
		t.Fatalf("marshal header: %v", err)
	}
	var buf bytes.Buffer
	buf.Write(frameMagic)
	_ = binary.Write(&buf, binary.BigEndian, uint32(len(hb)))
	buf.Write(hb)
	_ = binary.Write(&buf, binary.BigEndian, uint32(len(payload)))
	buf.Write(payload)
	return buf.Bytes()
}

func intPtr(v int) *int { return &v }

func TestRecordReaderValidAndResync(t *testing.T) {
	var stream bytes.Buffer
	// Leading garbage including partial magic 'A', "AG", "AGY".
	stream.Write([]byte("junk A AG AGY "))
	// Valid frame 1.
	stream.Write(encodeFrame(t, frameHeader{
		SessionID: "0123456789abcdef0123456789abcdef",
		Slot:      intPtr(2),
		TsMs:      1000,
		Key:       true,
	}, []byte{0x00, 0x00, 0x00, 0x01, 0x67}))
	// Garbage between frames + malformed AGYF record (zero header len).
	stream.Write([]byte("noise"))
	stream.Write(frameMagic)
	_ = binary.Write(&stream, binary.BigEndian, uint32(0))
	// Malformed AGYF record (invalid JSON).
	stream.Write(frameMagic)
	_ = binary.Write(&stream, binary.BigEndian, uint32(3))
	stream.Write([]byte("{x!"))
	_ = binary.Write(&stream, binary.BigEndian, uint32(0))
	// Malformed AGYF record (missing slot).
	badHdr := []byte(`{"session_id":"0123456789abcdef0123456789abcdef"}`)
	stream.Write(frameMagic)
	_ = binary.Write(&stream, binary.BigEndian, uint32(len(badHdr)))
	stream.Write(badHdr)
	_ = binary.Write(&stream, binary.BigEndian, uint32(0))
	// Malformed AGYF record (header len > maxHeaderLen).
	stream.Write(frameMagic)
	_ = binary.Write(&stream, binary.BigEndian, uint32(maxHeaderLen+1))
	// Malformed AGYF record (payload len > maxPayloadLen).
	okHdr := []byte(`{"session_id":"0123456789abcdef0123456789abcdef","slot":0}`)
	stream.Write(frameMagic)
	_ = binary.Write(&stream, binary.BigEndian, uint32(len(okHdr)))
	stream.Write(okHdr)
	_ = binary.Write(&stream, binary.BigEndian, uint32(maxPayloadLen+1))
	// Valid frame 2.
	stream.Write(encodeFrame(t, frameHeader{
		SessionID: "fedcba9876543210fedcba9876543210",
		Slot:      intPtr(0),
		TsMs:      1033,
		Key:       false,
	}, []byte{0xaa, 0xbb, 0xcc}))

	rr := newRecordReader(&stream)

	rec1, err := rr.next()
	if err != nil {
		t.Fatalf("rec1 err: %v", err)
	}
	if rec1.hdr.SessionID != "0123456789abcdef0123456789abcdef" || *rec1.hdr.Slot != 2 || rec1.hdr.TsMs != 1000 || !rec1.hdr.Key {
		t.Fatalf("unexpected rec1 hdr: %+v", rec1.hdr)
	}
	if !bytes.Equal(rec1.payload, []byte{0x00, 0x00, 0x00, 0x01, 0x67}) {
		t.Fatalf("unexpected rec1 payload: %x", rec1.payload)
	}

	rec2, err := rr.next()
	if err != nil {
		t.Fatalf("rec2 err: %v", err)
	}
	if rec2.hdr.SessionID != "fedcba9876543210fedcba9876543210" || *rec2.hdr.Slot != 0 || rec2.hdr.TsMs != 1033 || rec2.hdr.Key {
		t.Fatalf("unexpected rec2 hdr: %+v", rec2.hdr)
	}
	if !bytes.Equal(rec2.payload, []byte{0xaa, 0xbb, 0xcc}) {
		t.Fatalf("unexpected rec2 payload: %x", rec2.payload)
	}

	if _, err := rr.next(); !errors.Is(err, io.EOF) {
		t.Fatalf("expected EOF, got %v", err)
	}
}

func TestRecordReaderTruncatedReturnsUnexpectedEOF(t *testing.T) {
	// Magic present, truncated header length.
	rr := newRecordReader(bytes.NewReader(append(append([]byte{}, frameMagic...), 0x00, 0x01)))
	if _, err := rr.next(); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("expected ErrUnexpectedEOF for truncated len, got %v", err)
	}

	// Valid header len, truncated header bytes.
	var buf bytes.Buffer
	buf.Write(frameMagic)
	_ = binary.Write(&buf, binary.BigEndian, uint32(64))
	buf.WriteString(`{"session_id":"abc"}`)
	rr2 := newRecordReader(&buf)
	if _, err := rr2.next(); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("expected ErrUnexpectedEOF for truncated header, got %v", err)
	}
}

func TestClampDuration(t *testing.T) {
	if got := clampDuration(0); got != time.Millisecond {
		t.Fatalf("clampDuration(0) = %v, want 1ms", got)
	}
	if got := clampDuration(-5 * time.Millisecond); got != time.Millisecond {
		t.Fatalf("clampDuration(-5ms) = %v, want 1ms", got)
	}
	if got := clampDuration(33 * time.Millisecond); got != 33*time.Millisecond {
		t.Fatalf("clampDuration(33ms) = %v, want 33ms", got)
	}
	if got := clampDuration(5 * time.Second); got != time.Second {
		t.Fatalf("clampDuration(5s) = %v, want 1s", got)
	}
}
