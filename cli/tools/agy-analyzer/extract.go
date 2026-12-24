package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type GoBuildInfo struct {
	Offset     int      `json:"offset"`
	RawStrings []string `json:"raw_strings"`
	GoVersion  string   `json:"go_version"`
	BuildFlags string   `json:"build_flags"`
}

type AgyInfo struct {
	BinaryPath      string      `json:"binary_path"`
	Version         string      `json:"version"`
	SizeBytes       int         `json:"size_bytes"`
	SHA256          string      `json:"sha256"`
	Format          string      `json:"format"`
	GoBuildInfo     GoBuildInfo `json:"go_buildinfo"`
	LinkedLibraries []string    `json:"linked_libraries"`
	NodeSEAPresent  bool        `json:"node_sea_present"`
	AppAsarPresent  bool        `json:"app_asar_present"`
}

type EmbedEntry struct {
	Kind string
	Name string
	DFO  uint64
	Size uint64
}

type EmbedTable struct {
	HeaderOffset uint64
	Entries      []EmbedEntry
}

type EmbedManifestEntry struct {
	HeaderOffset uint64 `json:"header_offset"`
	Entries      int    `json:"entries"`
	Files        int    `json:"files"`
	Dirs         int    `json:"dirs"`
	TotalBytes   int64  `json:"total_bytes"`
	TreeSHA256   string `json:"tree_sha256"`
}

type ZipManifestEntry struct {
	OffsetStart    int    `json:"offset_start"`
	OffsetEnd      int    `json:"offset_end"`
	ArchiveSize    int    `json:"archive_size"`
	ArchiveSHA256  string `json:"archive_sha256"`
	Files          int    `json:"files"`
	Dirs           int    `json:"dirs"`
	ExtractedBytes int64  `json:"extracted_bytes"`
}

type TarGzManifestEntry struct {
	OffsetStart      int    `json:"offset_start"`
	CompressedSize   int    `json:"compressed_size"`
	CompressedSHA256 string `json:"compressed_sha256"`
	TarSize          int64  `json:"tar_size"`
	Files            int    `json:"files"`
	Dirs             int    `json:"dirs"`
	Symlinks         int    `json:"symlinks"`
	ExtractedBytes   int64  `json:"extracted_bytes"`
}

type BlobManifestEntry struct {
	Proto  string `json:"proto,omitempty"`
	File   string `json:"file"`
	Offset int    `json:"offset"`
	Size   int    `json:"size"`
	SHA256 string `json:"sha256"`
}

type EmbeddedManifest struct {
	SourceBinary     string                        `json:"source_binary"`
	SourceSHA256     string                        `json:"source_sha256"`
	SourceSize       int                           `json:"source_size"`
	EmbedFS          map[string]EmbedManifestEntry `json:"embed_fs"`
	Zips             map[string]ZipManifestEntry   `json:"zips"`
	TarGz            map[string]TarGzManifestEntry `json:"targz"`
	Fonts            []BlobManifestEntry           `json:"fonts"`
	ProtoDescriptors []BlobManifestEntry           `json:"proto_descriptors"`
}

type CliSubcommandHelp struct {
	Help        string            `json:"help"`
	Subcommands map[string]string `json:"subcommands"`
}

type CliCommands struct {
	Version     string                       `json:"version"`
	RootHelp    string                       `json:"root_help"`
	Subcommands map[string]CliSubcommandHelp `json:"subcommands"`
}

type JetskiFuncRecord struct {
	Index      int    `json:"index"`
	VMAddr     string `json:"vmaddr"`
	TextOffset uint64 `json:"text_offset"`
	Size       uint64 `json:"size"`
	StartLine  int32  `json:"start_line"`
	File       string `json:"file"`
	Package    string `json:"package"`
	Name       string `json:"name"`
}

type JetskiPkgRecord struct {
	Package     string   `json:"package"`
	FuncCount   int      `json:"func_count"`
	FileCount   int      `json:"file_count"`
	CodeBytes   uint64   `json:"code_bytes"`
	Files       []string `json:"files"`
	SampleFuncs []string `json:"sample_funcs"`
}

type ProtoServiceRecord struct {
	Service     string   `json:"service"`
	FullName    string   `json:"full_name"`
	GoPackages  []string `json:"go_packages"`
	MethodCount int      `json:"method_count"`
	Methods     []string `json:"methods"`
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func runCmdCombined(name string, args ...string) string {
	cmd := exec.Command(name, args...)
	out, _ := cmd.CombinedOutput()
	return string(out)
}

func safeJoin(root, rel string) (string, error) {
	clean := filepath.Clean("/" + rel)
	clean = strings.TrimPrefix(clean, "/")
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	target := filepath.Join(absRoot, clean)
	if target != absRoot && !strings.HasPrefix(target, absRoot+string(os.PathSeparator)) {
		return "", fmt.Errorf("unsafe path traversal: %s", rel)
	}
	return target, nil
}

func writeJSONFile(path string, v any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	return os.WriteFile(path, b, 0o644)
}

func extractGoBuildInfo(data []byte) GoBuildInfo {
	marker := []byte("\xff Go buildinf:")
	idx := bytes.Index(data, marker)
	if idx < 0 {
		return GoBuildInfo{}
	}
	end := idx + 512
	if end > len(data) {
		end = len(data)
	}
	chunk := data[idx+16 : end]
	re := regexp.MustCompile(`[ -~]{4,}`)
	raw := re.FindAll(chunk, -1)
	decoded := make([]string, 0, len(raw))
	for _, r := range raw {
		decoded = append(decoded, string(r))
		if len(decoded) >= 10 {
			break
		}
	}
	bi := GoBuildInfo{Offset: idx, RawStrings: decoded}
	if len(decoded) > 0 {
		bi.GoVersion = decoded[0]
	}
	if len(decoded) > 1 {
		bi.BuildFlags = decoded[1]
	}
	return bi
}

func findEmbedFSTables(img *MachOImage) []EmbedTable {
	data := img.Data
	dataLen := uint64(len(data))
	var tables []EmbedTable

	checkEntry := func(pos uint64) (EmbedEntry, bool) {
		if pos+32 > dataLen {
			return EmbedEntry{}, false
		}
		nva := binary.LittleEndian.Uint64(data[pos:])
		nlen := binary.LittleEndian.Uint64(data[pos+8:])
		dva := binary.LittleEndian.Uint64(data[pos+16:])
		dlen := binary.LittleEndian.Uint64(data[pos+24:])
		if nlen < 1 || nlen > 300 || dlen > 50_000_000 {
			return EmbedEntry{}, false
		}
		nfo, ok := img.VAToOff(nva)
		if !ok || nfo+nlen > dataLen {
			return EmbedEntry{}, false
		}
		nb := data[nfo : nfo+nlen]
		for _, b := range nb {
			if b < 32 || b >= 127 {
				return EmbedEntry{}, false
			}
		}
		name := string(nb)
		if strings.HasSuffix(name, "/") {
			if dlen != 0 || dva != 0 {
				return EmbedEntry{}, false
			}
			return EmbedEntry{Kind: "dir", Name: name}, true
		}
		var dfo uint64
		if dlen > 0 {
			resolved, ok := img.VAToOff(dva)
			if !ok || resolved+dlen > dataLen {
				return EmbedEntry{}, false
			}
			dfo = resolved
		}
		return EmbedEntry{Kind: "file", Name: name, DFO: dfo, Size: dlen}, true
	}

	for _, seg := range img.Layout.Segments {
		if seg.SegName != "__DATA_CONST" && seg.SegName != "__DATA" {
			continue
		}
		pos := seg.FileOff
		segEnd := pos + seg.FileSize
		for pos+24+48 <= segEnd {
			targetVA, ok := img.OffToVA(pos + 24)
			ptr := binary.LittleEndian.Uint64(data[pos:])
			length := binary.LittleEndian.Uint64(data[pos+8:])
			capv := binary.LittleEndian.Uint64(data[pos+16:])
			if ok && ptr == targetVA && length == capv && length >= 1 && length <= 2000 && pos+24+length*48 <= segEnd {
				entries := make([]EmbedEntry, 0, length)
				valid := true
				for k := uint64(0); k < length; k++ {
					ent, ok2 := checkEntry(pos + 24 + k*48)
					if !ok2 {
						valid = false
						break
					}
					entries = append(entries, ent)
				}
				if valid {
					tables = append(tables, EmbedTable{HeaderOffset: pos, Entries: entries})
					pos += 24 + length*48
					continue
				}
			}
			pos += 8
		}
	}
	return tables
}

var reSanitize = regexp.MustCompile(`[^a-zA-Z0-9_-]`)

func classifyEmbedTable(entries []EmbedEntry) string {
	first := entries[0].Name
	if strings.HasPrefix(first, "google3/") {
		return "prompts"
	}
	if strings.HasPrefix(first, "metaschemas/") {
		return "metaschemas"
	}
	if strings.HasPrefix(first, "assets/") {
		return "assets"
	}
	if strings.HasSuffix(first, ".xml") && !strings.Contains(first, "/") {
		return "chroma-styles"
	}
	if strings.HasPrefix(first, "embedded/") {
		return "chroma-lexers"
	}
	return "embed_" + reSanitize.ReplaceAllString(first, "_")
}

func writeEmbedTable(data []byte, entries []EmbedEntry, targetDir string) (EmbedManifestEntry, error) {
	_ = os.RemoveAll(targetDir)
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return EmbedManifestEntry{}, err
	}
	h := sha256.New()
	var res EmbedManifestEntry
	res.Entries = len(entries)
	for _, ent := range entries {
		outPath, err := safeJoin(targetDir, ent.Name)
		if err != nil {
			return EmbedManifestEntry{}, err
		}
		if ent.Kind == "dir" {
			if err := os.MkdirAll(outPath, 0o755); err != nil {
				return EmbedManifestEntry{}, err
			}
			res.Dirs++
		} else {
			if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
				return EmbedManifestEntry{}, err
			}
			var blob []byte
			if ent.Size > 0 {
				blob = data[ent.DFO : ent.DFO+ent.Size]
			}
			if err := os.WriteFile(outPath, blob, 0o644); err != nil {
				return EmbedManifestEntry{}, err
			}
			res.Files++
			res.TotalBytes += int64(len(blob))
			h.Write([]byte(ent.Name))
			h.Write(blob)
		}
	}
	res.TreeSHA256 = hex.EncodeToString(h.Sum(nil))
	return res, nil
}

func extractZips(data []byte, extractedDir string) (map[string]ZipManifestEntry, error) {
	zips := make(map[string]ZipManifestEntry)
	sig := []byte{'P', 'K', 0x05, 0x06}
	off := 0
	for {
		idx := bytes.Index(data[off:], sig)
		if idx < 0 {
			break
		}
		epos := off + idx
		off = epos + 4
		if epos+22 > len(data) {
			continue
		}
		cdSize := int(binary.LittleEndian.Uint32(data[epos+12:]))
		cdOff := int(binary.LittleEndian.Uint32(data[epos+16:]))
		cmtLen := int(binary.LittleEndian.Uint16(data[epos+20:]))
		zipEnd := epos + 22 + cmtLen
		zipStart := epos - cdSize - cdOff
		if zipStart < 0 || zipEnd > len(data) || zipStart >= zipEnd {
			continue
		}
		blob := data[zipStart:zipEnd]
		zr, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
		if err != nil {
			continue
		}
		label := "tzdata"
		for _, f := range zr.File {
			if f.Name == "index.html" {
				label = "web-bundle"
				break
			}
		}
		targetDir := filepath.Join(extractedDir, label)
		_ = os.RemoveAll(targetDir)
		if err := os.MkdirAll(targetDir, 0o755); err != nil {
			return nil, err
		}
		var files, dirs int
		var extracted int64
		for _, f := range zr.File {
			outPath, err := safeJoin(targetDir, f.Name)
			if err != nil {
				return nil, err
			}
			if f.FileInfo().IsDir() {
				if err := os.MkdirAll(outPath, 0o755); err != nil {
					return nil, err
				}
				dirs++
				continue
			}
			if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
				return nil, err
			}
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			payload, err := io.ReadAll(rc)
			_ = rc.Close()
			if err != nil {
				return nil, err
			}
			if err := os.WriteFile(outPath, payload, 0o644); err != nil {
				return nil, err
			}
			files++
			extracted += int64(len(payload))
		}
		zips[label] = ZipManifestEntry{
			OffsetStart:    zipStart,
			OffsetEnd:      zipEnd,
			ArchiveSize:    len(blob),
			ArchiveSHA256:  sha256Hex(blob),
			Files:          files,
			Dirs:           dirs,
			ExtractedBytes: extracted,
		}
	}
	return zips, nil
}

// decompressGzipStream decompresses a single concatenated-disabled gzip member
// and returns (raw, consumedCompressedBytes, ok).
func decompressGzipStream(src []byte, maxOut int64) ([]byte, int, bool) {
	if len(src) < 18 || src[0] != 0x1f || src[1] != 0x8b || src[2] != 0x08 {
		return nil, 0, false
	}
	br := bytes.NewReader(src)
	gr, err := gzip.NewReader(br)
	if err != nil {
		return nil, 0, false
	}
	gr.Multistream(false)
	defer gr.Close()

	lr := io.LimitReader(gr, maxOut+1)
	out, err := io.ReadAll(lr)
	if err != nil {
		return nil, 0, false
	}
	if int64(len(out)) > maxOut {
		return nil, 0, false
	}
	consumed := len(src) - br.Len()
	return out, consumed, true
}

func extractTarGzBlob(rawTar []byte, gzOff, compLen int, compBlob []byte, targetDir string) (TarGzManifestEntry, error) {
	_ = os.RemoveAll(targetDir)
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return TarGzManifestEntry{}, err
	}
	absRoot, err := filepath.Abs(targetDir)
	if err != nil {
		return TarGzManifestEntry{}, err
	}
	tr := tar.NewReader(bytes.NewReader(rawTar))
	var files, dirs, symlinks int
	var extracted int64
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return TarGzManifestEntry{}, err
		}
		outPath, err := safeJoin(targetDir, hdr.Name)
		if err != nil {
			return TarGzManifestEntry{}, err
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(outPath, 0o755); err != nil {
				return TarGzManifestEntry{}, err
			}
			dirs++
		case tar.TypeSymlink:
			if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
				return TarGzManifestEntry{}, err
			}
			linkTarget := filepath.Clean(filepath.Join(filepath.Dir(outPath), hdr.Linkname))
			if linkTarget != absRoot && !strings.HasPrefix(linkTarget, absRoot+string(os.PathSeparator)) {
				return TarGzManifestEntry{}, fmt.Errorf("unsafe symlink in tar: %s -> %s", hdr.Name, hdr.Linkname)
			}
			_ = os.Remove(outPath)
			if err := os.Symlink(hdr.Linkname, outPath); err != nil {
				return TarGzManifestEntry{}, err
			}
			symlinks++
		case tar.TypeLink:
			if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
				return TarGzManifestEntry{}, err
			}
			linkSrc, err := safeJoin(targetDir, hdr.Linkname)
			if err != nil {
				return TarGzManifestEntry{}, err
			}
			_ = os.Remove(outPath)
			if err := os.Link(linkSrc, outPath); err != nil {
				return TarGzManifestEntry{}, err
			}
			files++
		case tar.TypeReg, tar.TypeRegA:
			if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
				return TarGzManifestEntry{}, err
			}
			payload, err := io.ReadAll(tr)
			if err != nil {
				return TarGzManifestEntry{}, err
			}
			mode := os.FileMode(0o644)
			if hdr.Mode&0o111 != 0 {
				mode = os.FileMode(hdr.Mode & 0o777)
			}
			if err := os.WriteFile(outPath, payload, mode); err != nil {
				return TarGzManifestEntry{}, err
			}
			files++
			extracted += int64(len(payload))
		}
	}
	return TarGzManifestEntry{
		OffsetStart:      gzOff,
		CompressedSize:   compLen,
		CompressedSHA256: sha256Hex(compBlob),
		TarSize:          int64(len(rawTar)),
		Files:            files,
		Dirs:             dirs,
		Symlinks:         symlinks,
		ExtractedBytes:   extracted,
	}, nil
}

// extractAllGzipPayloads scans __DATA_CONST.__rodata (or all data outside __text/__lrodata_gopcln)
// dynamically with zero hardcoded offsets.
func extractAllGzipPayloads(img *MachOImage, extractedDir string) (map[string]TarGzManifestEntry, []BlobManifestEntry, []BlobManifestEntry, error) {
	data := img.Data
	tars := make(map[string]TarGzManifestEntry)
	fonts := make([]BlobManifestEntry, 0)
	protos := make([]BlobManifestEntry, 0)

	fontsDir := filepath.Join(extractedDir, "fonts")
	protosDir := filepath.Join(extractedDir, "proto-descriptors")
	_ = os.RemoveAll(fontsDir)
	_ = os.RemoveAll(protosDir)
	if err := os.MkdirAll(fontsDir, 0o755); err != nil {
		return nil, nil, nil, err
	}
	if err := os.MkdirAll(protosDir, 0o755); err != nil {
		return nil, nil, nil, err
	}

	// Scan only non-code segments (__TEXT.__rodata, __DATA_CONST, __DATA) to avoid false positives & stay super fast.
	type scanRange struct{ lo, hi int }
	var ranges []scanRange
	for _, s := range img.Layout.Segments {
		if s.SegName == "__TEXT" {
			if ro, ok := img.Sections["__TEXT.__rodata"]; ok {
				ranges = append(ranges, scanRange{int(ro.FileOff), int(ro.FileOff) + int(ro.Size)})
			}
		} else if s.SegName == "__DATA_CONST" || s.SegName == "__DATA" {
			ranges = append(ranges, scanRange{int(s.FileOff), int(s.FileOff + s.FileSize)})
		}
	}
	sig := []byte{0x1f, 0x8b, 0x08}
	seenProto := make(map[string]bool)

	for _, rg := range ranges {
		pos := rg.lo
		if rg.hi > len(data) {
			rg.hi = len(data)
		}
		for pos < rg.hi {
			idx := bytes.Index(data[pos:rg.hi], sig)
			if idx < 0 {
				break
			}
			goff := pos + idx
			pos = goff + 3
			// Quick header check: FEXTRA/FNAME/etc flags byte must have reserved bits 5-7 == 0
			if goff+10 >= len(data) || data[goff+3]&0xe0 != 0 {
				continue
			}
			// Fast peek up to 64 bytes to classify
			br := bytes.NewReader(data[goff:minInt(len(data), goff+35_000_000)])
			gr, err := gzip.NewReader(br)
			if err != nil {
				continue
			}
			gr.Multistream(false)
			var head [64]byte
			hn, _ := io.ReadFull(gr, head[:])
			_ = gr.Close()
			if hn < 2 {
				continue
			}
			h := head[:hn]

			// tar.gz payloads (tsserver or python)
			if bytes.HasPrefix(h, []byte("lib/_tsserver.js")) || bytes.HasPrefix(h, []byte("python/")) {
				maxTar := int64(25_000_000)
				label := "tsserver"
				if bytes.HasPrefix(h, []byte("python/")) {
					maxTar = 120_000_000
					label = "python"
				}
				if _, exists := tars[label]; exists {
					continue
				}
				maxComp := minInt(len(data), goff+45_000_000)
				raw, compLen, ok := decompressGzipStream(data[goff:maxComp], maxTar)
				if !ok {
					continue
				}
				ent, err := extractTarGzBlob(raw, goff, compLen, data[goff:goff+compLen], filepath.Join(extractedDir, label))
				if err != nil {
					return nil, nil, nil, err
				}
				tars[label] = ent
				pos = goff + compLen
				continue
			}

			// FileDescriptorProto gzip blobs
			if hn >= 10 && h[0] == 0x0a && h[1] >= 2 && h[1] < 120 {
				nl := int(h[1])
				if 2+nl <= hn && bytes.HasSuffix(h[2:2+nl], []byte(".proto")) {
					pname := string(h[2 : 2+nl])
					if isASCIIProtoPath(pname) && !seenProto[pname] {
						raw, compLen, ok := decompressGzipStream(data[goff:minInt(len(data), goff+3_000_000)], 4_000_000)
						if ok && len(raw) >= 2+nl {
							pbRel := strings.TrimSuffix(pname, ".proto") + ".pb"
							outPath, err := safeJoin(protosDir, pbRel)
							if err == nil {
								_ = os.MkdirAll(filepath.Dir(outPath), 0o755)
								if os.WriteFile(outPath, raw, 0o644) == nil {
									seenProto[pname] = true
									protos = append(protos, BlobManifestEntry{
										Proto:  pname,
										File:   pbRel,
										Offset: goff,
										Size:   len(raw),
										SHA256: sha256Hex(raw),
									})
									pos = goff + compLen
									continue
								}
							}
						}
					}
				}
			}

			// TrueType / OpenType font
			if hn >= 4 && (bytes.Equal(h[:4], []byte{0x00, 0x01, 0x00, 0x00}) || bytes.Equal(h[:4], []byte("OTTO"))) {
				raw, compLen, ok := decompressGzipStream(data[goff:minInt(len(data), goff+5_000_000)], 10_000_000)
				if ok && len(raw) > 1000 {
					ext := ".ttf"
					if bytes.Equal(raw[:4], []byte("OTTO")) {
						ext = ".otf"
					}
					fname := fmt.Sprintf("font_%d_offset_%d%s", len(fonts)+1, goff, ext)
					if err := os.WriteFile(filepath.Join(fontsDir, fname), raw, 0o644); err != nil {
						return nil, nil, nil, err
					}
					fonts = append(fonts, BlobManifestEntry{
						File:   fname,
						Offset: goff,
						Size:   len(raw),
						SHA256: sha256Hex(raw),
					})
					pos = goff + compLen
					continue
				}
			}
		}
	}
	return tars, fonts, protos, nil
}

func isASCIIProtoPath(s string) bool {
	if !strings.HasSuffix(s, ".proto") || len(s) < 7 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
			c == '_' || c == '.' || c == '/' || c == '+' || c == '-' || c == '@'
		if !ok {
			return false
		}
	}
	return true
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func extractProtoServices(funcs []JetskiFuncRecord, data []byte) ([]ProtoServiceRecord, error) {
	reFull := regexp.MustCompile(`/([a-z][a-z0-9_.]+\.([A-Za-z0-9_]+Service))/`)
	fullNames := make(map[string]string)
	for _, m := range reFull.FindAllSubmatch(data, -1) {
		fullNames[string(m[2])] = string(m[1])
	}

	reProtoMsg := regexp.MustCompile(`^\(\*?([A-Za-z0-9_]+)\)\.(?:ProtoMessage|ProtoReflect)$`)
	reMethod := regexp.MustCompile(`^\(\*?(?:Unimplemented)?([A-Za-z0-9_]+?)(?:Client|Server|Handler)\)\.([A-Z][A-Za-z0-9_]+?)(?:-fm)?$`)
	reIface := regexp.MustCompile(`^([A-Za-z0-9_]+?)Handler\.([A-Z][A-Za-z0-9_]+?)-fm$`)

	type pkgSvc struct{ pkg, svc string }
	msgTypes := make(map[pkgSvc]bool)
	type cand struct {
		svc      string
		fullName string
		pkg      string
		methods  map[string]bool
	}
	cands := make(map[pkgSvc]*cand)

	for _, rec := range funcs {
		pkg := rec.Package
		if !strings.Contains(pkg, "_pb/") && !strings.HasSuffix(pkg, "_pb") &&
			!strings.HasSuffix(pkg, "_connect") && !strings.HasSuffix(pkg, "_grpc") &&
			!strings.HasSuffix(pkg, "_stdiorpc") {
			continue
		}
		shortFn := strings.TrimPrefix(rec.Name, pkg+".")
		if m := reProtoMsg.FindStringSubmatch(shortFn); m != nil {
			msgTypes[pkgSvc{pkg, m[1]}] = true
			continue
		}
		m := reMethod.FindStringSubmatch(shortFn)
		if m == nil {
			m = reIface.FindStringSubmatch(shortFn)
		}
		if m == nil {
			continue
		}
		rawSvc, method := m[1], m[2]
		if method == "SetMethodHandler" || strings.HasPrefix(method, "MustEmbed") {
			continue
		}
		svc := strings.ToUpper(rawSvc[:1]) + rawSvc[1:]
		k := pkgSvc{pkg, svc}
		c, ok := cands[k]
		if !ok {
			c = &cand{svc: svc, fullName: fullNames[svc], pkg: pkg, methods: make(map[string]bool)}
			cands[k] = c
		}
		c.methods[method] = true
	}

	type mergedEntry struct {
		svc      string
		fullName string
		pkgs     map[string]bool
		methods  map[string]bool
	}
	merged := make(map[string]*mergedEntry)
	for k, c := range cands {
		if msgTypes[k] {
			continue
		}
		isRPC := strings.HasSuffix(k.pkg, "_connect") || strings.HasSuffix(k.pkg, "_grpc") ||
			strings.HasSuffix(k.pkg, "_stdiorpc") || strings.HasSuffix(k.svc, "Service") || c.fullName != ""
		if !isRPC {
			continue
		}
		key := c.fullName
		if key == "" {
			prefix := k.pkg
			if slash := strings.LastIndexByte(prefix, '/'); slash >= 0 {
				prefix = prefix[:slash]
			}
			key = prefix + "." + c.svc
		}
		me, ok := merged[key]
		if !ok {
			fn := c.fullName
			if fn == "" {
				fn = key
			}
			me = &mergedEntry{svc: c.svc, fullName: fn, pkgs: make(map[string]bool), methods: make(map[string]bool)}
			merged[key] = me
		}
		me.pkgs[k.pkg] = true
		for m := range c.methods {
			me.methods[m] = true
		}
	}

	out := make([]ProtoServiceRecord, 0, len(merged))
	for _, me := range merged {
		pkgs := mapKeysSorted(me.pkgs)
		methods := mapKeysSorted(me.methods)
		out = append(out, ProtoServiceRecord{
			Service:     me.svc,
			FullName:    me.fullName,
			GoPackages:  pkgs,
			MethodCount: len(methods),
			Methods:     methods,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].MethodCount != out[j].MethodCount {
			return out[i].MethodCount > out[j].MethodCount
		}
		return out[i].FullName < out[j].FullName
	})
	return out, nil
}

func mapKeysSorted(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func captureCliCommands(binaryPath string) CliCommands {
	ver := strings.TrimSpace(runCmdCombined(binaryPath, "--version"))
	rootHelp := strings.TrimSpace(runCmdCombined(binaryPath, "--help"))

	// Dynamically discover subcommands from root help (skip auth/network execution commands!)
	skipHelp := map[string]bool{"help": true, "login": true, "logout": true}
	reSub := regexp.MustCompile(`^  ([a-z][a-z0-9-]+)\s{2,}`)
	subSet := make(map[string]bool)
	inSubs := false
	for _, line := range strings.Split(rootHelp, "\n") {
		if strings.HasPrefix(line, "Available subcommands:") {
			inSubs = true
			continue
		}
		if inSubs {
			if m := reSub.FindStringSubmatch(line); m != nil && !skipHelp[m[1]] {
				subSet[m[1]] = true
			}
		}
	}
	// Ensure canonical baseline subcommands are checked as well
	for _, s := range []string{"acp", "agent", "changelog", "install", "mcp", "mic-serve", "models", "plugin", "remote-control", "update"} {
		if !skipHelp[s] {
			subSet[s] = true
		}
	}
	nested := map[string][]string{
		"mcp":            {"add", "remove", "list", "enable", "disable"},
		"remote-control": {"start", "status", "stop"},
		"plugin":         {"install", "uninstall", "list", "enable", "disable", "validate"},
		"conversations":  {"list", "clean", "compact"},
		"server":         {"start", "status", "stop", "restart", "run"},
	}

	subs := make(map[string]CliSubcommandHelp)
	for _, cmd := range mapKeysSorted(subSet) {
		out := strings.TrimSpace(runCmdCombined(binaryPath, cmd, "--help"))
		entry := CliSubcommandHelp{Help: out, Subcommands: make(map[string]string)}
		for _, sub := range nested[cmd] {
			sout := strings.TrimSpace(runCmdCombined(binaryPath, cmd, sub, "--help"))
			entry.Subcommands[sub] = sout
		}
		subs[cmd] = entry
	}
	return CliCommands{Version: ver, RootHelp: rootHelp, Subcommands: subs}
}

func runExtract(binaryPath, cliRoot string) error {
	img, err := OpenMachO(binaryPath)
	if err != nil {
		return err
	}
	binSHA := sha256Hex(img.Data)
	buildInfo := extractGoBuildInfo(img.Data)

	otoolOut := runCmdCombined("otool", "-L", binaryPath)
	var linkedLibs []string
	for i, line := range strings.Split(otoolOut, "\n") {
		if i == 0 {
			continue
		}
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}
		if idx := strings.Index(t, " ("); idx >= 0 {
			t = t[:idx]
		}
		linkedLibs = append(linkedLibs, t)
	}

	cliCmds := captureCliCommands(binaryPath)

	metaDir := filepath.Join(cliRoot, "metadata")
	binDir := filepath.Join(cliRoot, "bin")
	extractedDir := filepath.Join(cliRoot, "extracted")
	// Clear stale extracted payloads from previous version first!
	_ = os.RemoveAll(extractedDir)
	for _, d := range []string{metaDir, binDir, extractedDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return err
		}
	}

	info := AgyInfo{
		BinaryPath:      binaryPath,
		Version:         cliCmds.Version,
		SizeBytes:       len(img.Data),
		SHA256:          binSHA,
		Format:          "Mach-O 64-bit executable arm64",
		GoBuildInfo:     buildInfo,
		LinkedLibraries: linkedLibs,
		NodeSEAPresent:  bytes.Contains(img.Data, []byte("NODE_SEA")),
		AppAsarPresent:  bytes.Contains(img.Data, []byte("app.asar")),
	}
	if err := writeJSONFile(filepath.Join(binDir, "agy-info.json"), info); err != nil {
		return err
	}
	if err := writeJSONFile(filepath.Join(metaDir, "macho-segments.json"), img.Layout); err != nil {
		return err
	}
	if err := writeJSONFile(filepath.Join(metaDir, "cli-commands.json"), cliCmds); err != nil {
		return err
	}

	// 2. embed.FS tables
	tables := findEmbedFSTables(img)
	embedManifest := make(map[string]EmbedManifestEntry)
	for _, tbl := range tables {
		label := classifyEmbedTable(tbl.Entries)
		ent, err := writeEmbedTable(img.Data, tbl.Entries, filepath.Join(extractedDir, label))
		if err != nil {
			return err
		}
		ent.HeaderOffset = tbl.HeaderOffset
		embedManifest[label] = ent
	}

	// 3. ZIP archives
	zipsManifest, err := extractZips(img.Data, extractedDir)
	if err != nil {
		return err
	}

	// 4. tar.gz + fonts + proto descriptors (dynamic scan, zero hardcoded offsets)
	tarsManifest, fonts, protoDescs, err := extractAllGzipPayloads(img, extractedDir)
	if err != nil {
		return err
	}

	// 5. gopclntab metadata
	pcl, err := ParsePclntab(img)
	if err != nil {
		return err
	}
	allFiles := pcl.AllFiles()
	jetskiFileSet := make(map[string]bool)
	cliFileSet := make(map[string]bool)
	for _, f := range allFiles {
		if strings.Contains(f, "jetski") || strings.Contains(f, "antigravity") {
			jetskiFileSet[f] = true
			if strings.Contains(f, "/cli") || strings.HasPrefix(f, "devtools/jetski/") {
				cliFileSet[f] = true
			}
		}
	}
	jetskiFiles := mapKeysSorted(jetskiFileSet)
	cliFiles := mapKeysSorted(cliFileSet)

	type pkgAccum struct {
		funcCount   int
		codeBytes   uint64
		files       map[string]bool
		sampleFuncs []string
	}
	pkgMap := make(map[string]*pkgAccum)
	jetskiFuncs := make([]JetskiFuncRecord, 0, 60000)

	nfunc := int(pcl.Header.NFunc)
	for i := 0; i < nfunc; i++ {
		name := pcl.Name(i)
		if !isJetskiName(name) {
			continue
		}
		r := pcl.Raw(i)
		fp := pcl.FuncFile(i)
		pkg := pkgFromFuncName(name)
		sz := pcl.Size(i)
		rec := JetskiFuncRecord{
			Index:      i,
			VMAddr:     fmt.Sprintf("0x%x", pcl.EntryVA[i]),
			TextOffset: uint64(r.EntryOff),
			Size:       sz,
			StartLine:  r.StartLine,
			File:       fp,
			Package:    pkg,
			Name:       name,
		}
		jetskiFuncs = append(jetskiFuncs, rec)
		pa, ok := pkgMap[pkg]
		if !ok {
			pa = &pkgAccum{files: make(map[string]bool)}
			pkgMap[pkg] = pa
		}
		pa.funcCount++
		pa.codeBytes += sz
		if fp != "<autogenerated>" && fp != "<unknown>" {
			pa.files[fp] = true
		}
		if len(pa.sampleFuncs) < 8 && !strings.HasSuffix(name, ".init") && !strings.Contains(name, ".func") {
			sf := name
			if dot := strings.IndexByte(name, '.'); dot >= 0 {
				sf = name[dot+1:]
			}
			pa.sampleFuncs = append(pa.sampleFuncs, sf)
		}
	}

	pkgs := make([]JetskiPkgRecord, 0, len(pkgMap))
	for p, pa := range pkgMap {
		pkgs = append(pkgs, JetskiPkgRecord{
			Package:     p,
			FuncCount:   pa.funcCount,
			FileCount:   len(pa.files),
			CodeBytes:   pa.codeBytes,
			Files:       mapKeysSorted(pa.files),
			SampleFuncs: pa.sampleFuncs,
		})
	}
	sort.Slice(pkgs, func(i, j int) bool {
		if pkgs[i].CodeBytes != pkgs[j].CodeBytes {
			return pkgs[i].CodeBytes > pkgs[j].CodeBytes
		}
		return pkgs[i].Package < pkgs[j].Package
	})

	_ = os.WriteFile(filepath.Join(metaDir, "go-files.txt"), []byte(strings.Join(allFiles, "\n")+"\n"), 0o644)
	_ = os.WriteFile(filepath.Join(metaDir, "jetski-files.txt"), []byte(strings.Join(jetskiFiles, "\n")+"\n"), 0o644)
	_ = os.WriteFile(filepath.Join(metaDir, "cli-files.txt"), []byte(strings.Join(cliFiles, "\n")+"\n"), 0o644)

	pkgReport := map[string]any{
		"header":            pcl.Header,
		"total_go_files":    len(allFiles),
		"jetski_file_count": len(jetskiFiles),
		"cli_file_count":    len(cliFiles),
		"jetski_func_count": len(jetskiFuncs),
		"package_count":     len(pkgs),
		"packages":          pkgs,
	}
	if err := writeJSONFile(filepath.Join(metaDir, "jetski-packages.json"), pkgReport); err != nil {
		return err
	}

	var jsonl bytes.Buffer
	for _, rec := range jetskiFuncs {
		b, _ := json.Marshal(rec)
		jsonl.Write(b)
		jsonl.WriteByte('\n')
	}
	if err := os.WriteFile(filepath.Join(metaDir, "jetski-functions.jsonl"), jsonl.Bytes(), 0o644); err != nil {
		return err
	}

	services, err := extractProtoServices(jetskiFuncs, img.Data)
	if err != nil {
		return err
	}
	if err := writeJSONFile(filepath.Join(metaDir, "proto-services.json"), map[string]any{
		"service_count": len(services),
		"services":      services,
	}); err != nil {
		return err
	}

	manifest := EmbeddedManifest{
		SourceBinary:     binaryPath,
		SourceSHA256:     binSHA,
		SourceSize:       len(img.Data),
		EmbedFS:          embedManifest,
		Zips:             zipsManifest,
		TarGz:            tarsManifest,
		Fonts:            fonts,
		ProtoDescriptors: protoDescs,
	}
	if err := writeJSONFile(filepath.Join(metaDir, "embedded-manifest.json"), manifest); err != nil {
		return err
	}

	embedCounts := make(map[string]int)
	for k, v := range embedManifest {
		embedCounts[k] = v.Files
	}
	zipCounts := make(map[string]int)
	for k, v := range zipsManifest {
		zipCounts[k] = v.Files
	}
	tarCounts := make(map[string]int)
	for k, v := range tarsManifest {
		tarCounts[k] = v.Files
	}
	summary := map[string]any{
		"version":           cliCmds.Version,
		"embed_fs_tables":   embedCounts,
		"zips":              zipCounts,
		"targz":             tarCounts,
		"fonts":             len(fonts),
		"proto_descriptors": len(protoDescs),
		"total_go_files":    len(allFiles),
		"jetski_files":      len(jetskiFiles),
		"cli_files":         len(cliFiles),
		"jetski_funcs":      len(jetskiFuncs),
		"jetski_packages":   len(pkgs),
		"proto_services":    len(services),
	}
	sb, _ := json.MarshalIndent(summary, "", "  ")
	fmt.Println(string(sb))
	return nil
}
