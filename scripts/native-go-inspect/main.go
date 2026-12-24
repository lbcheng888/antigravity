package main

import (
	"bytes"
	"debug/macho"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
)

type PkgSummary struct {
	Package    string   `json:"package"`
	FuncCount  int      `json:"func_count"`
	CodeBytes  uint64   `json:"code_bytes"`
	SampleFns  []string `json:"sample_functions,omitempty"`
}

type PclnReport struct {
	Binary           string       `json:"binary"`
	Section          string       `json:"section"`
	SectionOffset    uint64       `json:"section_offset"`
	SectionSize      uint64       `json:"section_size"`
	Magic            string       `json:"magic"`
	MinLC            uint8        `json:"min_lc"`
	PtrSize          uint8        `json:"ptr_size"`
	NFunc            uint64       `json:"nfunc"`
	NFiles           uint64       `json:"nfiles"`
	TextStart        string       `json:"text_start"`
	TotalPackages    int          `json:"total_packages"`
	JetskiPackages   int          `json:"jetski_packages"`
	JetskiFuncs      int          `json:"jetski_funcs"`
	JetskiCodeBytes  uint64       `json:"jetski_code_bytes"`
	JetskiFileCount  int          `json:"jetski_file_count"`
	TopPackages      []PkgSummary `json:"top_packages"`
	AllJetskiPkgs    []PkgSummary `json:"all_jetski_packages"`
	AllNonStdPkgs    []PkgSummary `json:"all_non_std_packages,omitempty"`
	GoFilesJetski    []string     `json:"jetski_files,omitempty"`
	Segments         []SegInfo    `json:"segments"`
	LinkedDylibs     []string     `json:"linked_dylibs"`
}

type SegInfo struct {
	Name    string `json:"name"`
	VMAddr  string `json:"vmaddr"`
	VMSize  uint64 `json:"vmsize"`
	FileOff uint64 `json:"fileoff"`
	FileSz  uint64 `json:"filesize"`
}

func funcToPkg(name string) string {
	// Handle type methods like google3/a/b/c.(*T).Method or google3/a/b/c.Func
	// Also strip trailing closure / generics carefully.
	work := name
	if br := strings.IndexByte(work, '['); br >= 0 {
		work = work[:br]
	}
	slash := strings.LastIndexByte(work, '/')
	if slash < 0 {
		dot := strings.IndexByte(work, '.')
		if dot < 0 {
			return work
		}
		return work[:dot]
	}
	rest := work[slash+1:]
	dot := strings.IndexByte(rest, '.')
	if dot < 0 {
		return work
	}
	return work[:slash+1+dot]
}

func cstr(b []byte, off uint64) string {
	if off >= uint64(len(b)) {
		return ""
	}
	end := bytes.IndexByte(b[off:], 0)
	if end < 0 {
		return string(b[off:])
	}
	return string(b[off : off+uint64(end)])
}

func inspectBinary(path string, includeNonStd bool, includeJetskiFiles bool, filterPrefix string) (*PclnReport, error) {
	mf, err := macho.Open(path)
	if err != nil {
		return nil, fmt.Errorf("macho.Open: %w", err)
	}
	defer mf.Close()

	var segs []SegInfo
	for _, l := range mf.Loads {
		if s, ok := l.(*macho.Segment); ok {
			segs = append(segs, SegInfo{
				Name:    s.Name,
				VMAddr:  fmt.Sprintf("0x%x", s.Addr),
				VMSize:  s.Memsz,
				FileOff: s.Offset,
				FileSz:  s.Filesz,
			})
		}
	}
	dylibs, _ := mf.ImportedLibraries()

	var pclnSec *macho.Section
	for _, s := range mf.Sections {
		if s.Name == "__gopclntab" || s.Name == "__lrodata_gopcln" {
			pclnSec = s
			break
		}
	}
	if pclnSec == nil {
		return nil, fmt.Errorf("no gopclntab section found")
	}

	data, err := pclnSec.Data()
	if err != nil {
		return nil, fmt.Errorf("read section %s: %w", pclnSec.Name, err)
	}
	if len(data) < 64 {
		return nil, fmt.Errorf("gopclntab too short: %d", len(data))
	}

	magic := binary.LittleEndian.Uint32(data[0:4])
	if magic != 0xfffffff1 {
		return nil, fmt.Errorf("unsupported gopclntab magic: 0x%x", magic)
	}
	minLC := data[6]
	ptrSize := data[7]
	nfunc := binary.LittleEndian.Uint64(data[8:16])
	nfiles := binary.LittleEndian.Uint64(data[16:24])
	textStart := binary.LittleEndian.Uint64(data[24:32])
	funcnameOffset := binary.LittleEndian.Uint64(data[32:40])
	filetabOffset := binary.LittleEndian.Uint64(data[48:56])
	pctabOffset := binary.LittleEndian.Uint64(data[56:64])
	pclnOffset := binary.LittleEndian.Uint64(data[64:72])

	funcnameTab := data[funcnameOffset:]
	ftab := data[pclnOffset:]

	type pkgAgg struct {
		count  int
		bytes  uint64
		sample []string
	}
	pkgs := make(map[string]*pkgAgg)

	for i := uint64(0); i < nfunc; i++ {
		if (i+2)*8 > uint64(len(ftab)) {
			break
		}
		entryOff := binary.LittleEndian.Uint32(ftab[i*8 : i*8+4])
		funcOff := binary.LittleEndian.Uint32(ftab[i*8+4 : i*8+8])
		nextEntry := binary.LittleEndian.Uint32(ftab[(i+1)*8 : (i+1)*8+4])
		var sz uint64
		if nextEntry > entryOff {
			sz = uint64(nextEntry - entryOff)
		}
		if uint64(funcOff)+8 > uint64(len(ftab)) {
			continue
		}
		nameOff := int32(binary.LittleEndian.Uint32(ftab[funcOff+4 : funcOff+8]))
		if nameOff < 0 || uint64(nameOff) >= uint64(len(funcnameTab)) {
			continue
		}
		fnName := cstr(funcnameTab, uint64(nameOff))
		pkg := funcToPkg(fnName)
		agg := pkgs[pkg]
		if agg == nil {
			agg = &pkgAgg{}
			pkgs[pkg] = agg
		}
		agg.count++
		agg.bytes += sz
		if len(agg.sample) < 6 && (filterPrefix == "" || strings.Contains(pkg, filterPrefix)) {
			agg.sample = append(agg.sample, fnName)
		}
	}

	// Parse filetab (null-terminated strings)
	var jetskiFiles []string
	if filetabOffset < pctabOffset && pctabOffset <= uint64(len(data)) {
		ft := data[filetabOffset:pctabOffset]
		off := uint64(0)
		for off < uint64(len(ft)) {
			end := bytes.IndexByte(ft[off:], 0)
			if end < 0 {
				break
			}
			f := string(ft[off : off+uint64(end)])
			if strings.Contains(f, "third_party/jetski/") {
				jetskiFiles = append(jetskiFiles, f)
			}
			off += uint64(end) + 1
		}
	}
	sort.Strings(jetskiFiles)

	var allPkgs, jetskiPkgs, nonStdPkgs []PkgSummary
	var jetskiFuncs int
	var jetskiBytes uint64
	for p, agg := range pkgs {
		ps := PkgSummary{Package: p, FuncCount: agg.count, CodeBytes: agg.bytes}
		if filterPrefix == "" || strings.Contains(p, filterPrefix) {
			ps.SampleFns = agg.sample
		}
		allPkgs = append(allPkgs, ps)
		if strings.Contains(p, "third_party/jetski/") {
			jetskiPkgs = append(jetskiPkgs, ps)
			jetskiFuncs += agg.count
			jetskiBytes += agg.bytes
		}
		if includeNonStd && (strings.Contains(p, ".") || strings.HasPrefix(p, "google3/")) {
			nonStdPkgs = append(nonStdPkgs, ps)
		}
	}

	sortByCount := func(s []PkgSummary) {
		sort.Slice(s, func(i, j int) bool {
			if s[i].FuncCount != s[j].FuncCount {
				return s[i].FuncCount > s[j].FuncCount
			}
			return s[i].Package < s[j].Package
		})
	}
	sortByCount(allPkgs)
	sort.Slice(jetskiPkgs, func(i, j int) bool { return jetskiPkgs[i].Package < jetskiPkgs[j].Package })
	sortByCount(nonStdPkgs)

	topN := 40
	if len(allPkgs) < topN {
		topN = len(allPkgs)
	}
	rep := &PclnReport{
		Binary:          path,
		Section:         pclnSec.Seg + "." + pclnSec.Name,
		SectionOffset:   uint64(pclnSec.Offset),
		SectionSize:     pclnSec.Size,
		Magic:           fmt.Sprintf("0x%x", magic),
		MinLC:           minLC,
		PtrSize:         ptrSize,
		NFunc:           nfunc,
		NFiles:          nfiles,
		TextStart:       fmt.Sprintf("0x%x", textStart),
		TotalPackages:   len(pkgs),
		JetskiPackages:  len(jetskiPkgs),
		JetskiFuncs:     jetskiFuncs,
		JetskiCodeBytes: jetskiBytes,
		JetskiFileCount: len(jetskiFiles),
		TopPackages:     allPkgs[:topN],
		AllJetskiPkgs:   jetskiPkgs,
		Segments:        segs,
		LinkedDylibs:    dylibs,
	}
	if includeNonStd {
		rep.AllNonStdPkgs = nonStdPkgs
	}
	if includeJetskiFiles {
		rep.GoFilesJetski = jetskiFiles
	}
	return rep, nil
}

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintf(os.Stderr, "usage: native-go-inspect <binary> <out.json> [--nonstd] [--files] [--sample-prefix P]\n")
		os.Exit(2)
	}
	bin := os.Args[1]
	out := os.Args[2]
	nonStd := false
	files := false
	prefix := ""
	for i := 3; i < len(os.Args); i++ {
		switch os.Args[i] {
		case "--nonstd":
			nonStd = true
		case "--files":
			files = true
		case "--sample-prefix":
			if i+1 < len(os.Args) {
				i++
				prefix = os.Args[i]
			}
		}
	}
	rep, err := inspectBinary(bin, nonStd, files, prefix)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	b, err := json.MarshalIndent(rep, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "marshal: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(out, b, 0644); err != nil {
		fmt.Fprintf(os.Stderr, "write: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("ok %s: sec=%s nfunc=%d nfiles=%d pkgs=%d jetski_pkgs=%d jetski_funcs=%d jetski_files=%d out=%s (%d B)\n",
		bin, rep.Section, rep.NFunc, rep.NFiles, rep.TotalPackages, rep.JetskiPackages, rep.JetskiFuncs, rep.JetskiFileCount, out, len(b))
}
