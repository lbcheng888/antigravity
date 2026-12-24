package main

import (
	"bytes"
	"debug/macho"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
)

const (
	DefaultBinary  = "/Users/mac/.local/bin/agy"
	DefaultCliRoot = "/Users/mac/antigravity/cli"
)

type SectionInfo struct {
	SectName string `json:"sectname"`
	SegName  string `json:"segname"`
	VMAddr   string `json:"vmaddr"`
	Size     uint64 `json:"size"`
	FileOff  uint32 `json:"fileoff"`
	vmAddrU  uint64
}

type SegmentInfo struct {
	SegName   string        `json:"segname"`
	VMAddr    string        `json:"vmaddr"`
	VMAddrInt uint64        `json:"vmaddr_int"`
	VMSize    uint64        `json:"vmsize"`
	FileOff   uint64        `json:"fileoff"`
	FileSize  uint64        `json:"filesize"`
	Sections  []SectionInfo `json:"sections"`
}

type MachOLayout struct {
	Magic              string        `json:"magic"`
	CPUType            string        `json:"cputype"`
	FileType           uint32        `json:"filetype"`
	NCmds              uint32        `json:"ncmds"`
	Flags              string        `json:"flags"`
	TextSectionVMAddr  uint64        `json:"text_section_vmaddr"`
	Segments           []SegmentInfo `json:"segments"`
}

type MachOImage struct {
	Path     string
	Data     []byte
	Layout   MachOLayout
	Sections map[string]SectionInfo
	secList  []secSpan
	backed   []segSpan
}

type secSpan struct {
	lo, hi uint64
	name   string
	off    uint64
}

type segSpan struct {
	vmLo, vmHi uint64
	foLo, foHi uint64
}

func OpenMachO(path string) (*MachOImage, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	f, err := macho.NewFile(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("parse Mach-O %s: %w", path, err)
	}
	defer f.Close()

	if f.Magic != macho.Magic64 {
		return nil, fmt.Errorf("unexpected Mach-O magic: 0x%x", f.Magic)
	}

	layout := MachOLayout{
		Magic:    fmt.Sprintf("0x%x", f.Magic),
		CPUType:  fmt.Sprintf("0x%x", uint32(f.Cpu)),
		FileType: uint32(f.Type),
		NCmds:    f.Ncmd,
		Flags:    fmt.Sprintf("0x%x", f.Flags),
	}
	sections := make(map[string]SectionInfo)
	var secList []secSpan
	var backed []segSpan

	for _, load := range f.Loads {
		seg, ok := load.(*macho.Segment)
		if !ok {
			continue
		}
		si := SegmentInfo{
			SegName:   seg.Name,
			VMAddr:    fmt.Sprintf("0x%x", seg.Addr),
			VMAddrInt: seg.Addr,
			VMSize:    seg.Memsz,
			FileOff:   seg.Offset,
			FileSize:  seg.Filesz,
			Sections:  make([]SectionInfo, 0, seg.Nsect),
		}
		if seg.Filesz > 0 {
			backed = append(backed, segSpan{
				vmLo: seg.Addr,
				vmHi: seg.Addr + seg.Filesz,
				foLo: seg.Offset,
				foHi: seg.Offset + seg.Filesz,
			})
		}
		for _, s := range f.Sections {
			if s.Seg != seg.Name {
				continue
			}
			info := SectionInfo{
				SectName: s.Name,
				SegName:  s.Seg,
				VMAddr:   fmt.Sprintf("0x%x", s.Addr),
				Size:     s.Size,
				FileOff:  s.Offset,
				vmAddrU:  s.Addr,
			}
			if s.Seg == "__TEXT" && s.Name == "__text" {
				layout.TextSectionVMAddr = s.Addr
			}
			si.Sections = append(si.Sections, info)
			key := s.Seg + "." + s.Name
			sections[key] = info
			if s.Size > 0 {
				secList = append(secList, secSpan{
					lo:   s.Addr,
					hi:   s.Addr + s.Size,
					name: key,
					off:  uint64(s.Offset),
				})
			}
		}
		layout.Segments = append(layout.Segments, si)
	}
	sort.Slice(secList, func(i, j int) bool { return secList[i].lo < secList[j].lo })

	return &MachOImage{
		Path:     path,
		Data:     data,
		Layout:   layout,
		Sections: sections,
		secList:  secList,
		backed:   backed,
	}, nil
}

func (m *MachOImage) VAToOff(va uint64) (uint64, bool) {
	for _, s := range m.backed {
		if va >= s.vmLo && va < s.vmHi {
			return s.foLo + (va - s.vmLo), true
		}
	}
	return 0, false
}

func (m *MachOImage) OffToVA(off uint64) (uint64, bool) {
	for _, s := range m.backed {
		if off >= s.foLo && off < s.foHi {
			return s.vmLo + (off - s.foLo), true
		}
	}
	return 0, false
}

func (m *MachOImage) SectionOfVA(va uint64) string {
	idx := sort.Search(len(m.secList), func(i int) bool { return m.secList[i].hi > va })
	if idx < len(m.secList) && m.secList[idx].lo <= va && va < m.secList[idx].hi {
		return m.secList[idx].name
	}
	return ""
}

func (m *MachOImage) SectionOfOff(off uint64) string {
	va, ok := m.OffToVA(off)
	if !ok {
		return "?"
	}
	if name := m.SectionOfVA(va); name != "" {
		return name
	}
	return "?"
}

func (m *MachOImage) ReadVA(va uint64, n uint64) ([]byte, bool) {
	off, ok := m.VAToOff(va)
	if !ok || off+n > uint64(len(m.Data)) {
		return nil, false
	}
	return m.Data[off : off+n], true
}

func (m *MachOImage) U32VA(va uint64) (uint32, bool) {
	b, ok := m.ReadVA(va, 4)
	if !ok {
		return 0, false
	}
	return binary.LittleEndian.Uint32(b), true
}

func (m *MachOImage) U64VA(va uint64) (uint64, bool) {
	b, ok := m.ReadVA(va, 8)
	if !ok {
		return 0, false
	}
	return binary.LittleEndian.Uint64(b), true
}

// ---------------------------------------------------------------------------
// Go 1.20+ gopclntab reader (dynamic section lookup)
// ---------------------------------------------------------------------------

type PclnHeader struct {
	Offset  uint64 `json:"offset"`
	Magic   string `json:"magic"`
	MinLC   uint8  `json:"min_lc"`
	PtrSize uint8  `json:"ptr_size"`
	NFunc   uint64 `json:"nfunc"`
	NFiles  uint64 `json:"nfiles"`
}

type Pclntab struct {
	Img          *MachOImage
	Header       PclnHeader
	Base         uint64
	TextVA       uint64
	TextOff      uint64
	TextSize     uint64
	TextStart    uint64
	FuncNameBase uint64
	CUBase       uint64
	FiletabBase  uint64
	PctabBase    uint64
	FtabBase     uint64
	TypesVA      uint64
	EtypesVA     uint64
	GoFuncVA     uint64
	EntryVA      []uint64
	FuncPos      []uint64
	EndVA        uint64
	VAIndex      map[uint64]int
	names        []string
	nameLoaded   []bool
	fileCache    map[uint32]string
}

type RawFunc struct {
	EntryOff  uint32
	NameOff   int32
	Args      int32
	DeferRet  int32
	PCSP      int32
	PCFile    int32
	PCLn      int32
	NPCData   uint32
	CUIdx     uint32
	StartLine int32
}

func ParsePclntab(img *MachOImage) (*Pclntab, error) {
	data := img.Data
	var base uint64
	if sec, ok := img.Sections["__TEXT.__lrodata_gopcln"]; ok {
		base = uint64(sec.FileOff)
	} else {
		idx := bytes.Index(data, []byte{0xf1, 0xff, 0xff, 0xff, 0x00, 0x00})
		if idx < 0 {
			return nil, errors.New("Go 1.20+ gopclntab magic not found")
		}
		base = uint64(idx)
	}
	if base+72 > uint64(len(data)) {
		return nil, errors.New("gopclntab header truncated")
	}
	magic := binary.LittleEndian.Uint32(data[base:])
	if magic != 0xfffffff1 {
		return nil, fmt.Errorf("gopclntab magic mismatch at 0x%x: 0x%x", base, magic)
	}
	minLC := data[base+6]
	ptrSize := data[base+7]
	nfunc := binary.LittleEndian.Uint64(data[base+8:])
	nfiles := binary.LittleEndian.Uint64(data[base+16:])
	textStart := binary.LittleEndian.Uint64(data[base+24:])
	funcNameOff := binary.LittleEndian.Uint64(data[base+32:])
	cuOff := binary.LittleEndian.Uint64(data[base+40:])
	filetabOff := binary.LittleEndian.Uint64(data[base+48:])
	pctabOff := binary.LittleEndian.Uint64(data[base+56:])
	pclnOff := binary.LittleEndian.Uint64(data[base+64:])

	textSec, ok := img.Sections["__TEXT.__text"]
	if !ok {
		return nil, errors.New("missing __TEXT.__text section")
	}
	p := &Pclntab{
		Img: img,
		Header: PclnHeader{
			Offset:  base,
			Magic:   fmt.Sprintf("0x%x", magic),
			MinLC:   minLC,
			PtrSize: ptrSize,
			NFunc:   nfunc,
			NFiles:  nfiles,
		},
		Base:         base,
		TextVA:       textSec.vmAddrU,
		TextOff:      uint64(textSec.FileOff),
		TextSize:     textSec.Size,
		TextStart:    textStart + textSec.vmAddrU,
		FuncNameBase: base + funcNameOff,
		CUBase:       base + cuOff,
		FiletabBase:  base + filetabOff,
		PctabBase:    base + pctabOff,
		FtabBase:     base + pclnOff,
		EntryVA:      make([]uint64, nfunc+1),
		FuncPos:      make([]uint64, nfunc+1),
		VAIndex:      make(map[uint64]int, nfunc),
		names:        make([]string, nfunc),
		nameLoaded:   make([]bool, nfunc),
		fileCache:    make(map[uint32]string),
	}

	if int(nfunc) == 0 || p.FtabBase+(nfunc+1)*8 > uint64(len(data)) {
		return nil, errors.New("gopclntab ftab truncated")
	}
	for i := uint64(0); i <= nfunc; i++ {
		entryOff := binary.LittleEndian.Uint32(data[p.FtabBase+i*8:])
		funcOff := binary.LittleEndian.Uint32(data[p.FtabBase+i*8+4:])
		va := p.TextVA + uint64(entryOff)
		p.EntryVA[i] = va
		p.FuncPos[i] = p.FtabBase + uint64(funcOff)
		if i < nfunc {
			p.VAIndex[va] = int(i)
		}
	}
	p.EndVA = p.EntryVA[nfunc]

	// Dynamic moduledata discovery for types/etypes/gofunc bounds
	gtSec, hasGT := img.Sections["__DATA_CONST.__go_type"]
	gfSec, hasGF := img.Sections["__DATA_CONST.__go_func"]
	if mdSec, ok := img.Sections["__DATA.__go_module"]; ok && hasGT {
		mdOff := uint64(mdSec.FileOff)
		mdEnd := mdOff + mdSec.Size
		if mdEnd <= uint64(len(data)) {
			md := data[mdOff:mdEnd]
			// Scan moduledata for types_va pointing to __go_type start (handles layout shifts across Go versions)
			for off := 0; off+64 <= len(md); off += 8 {
				v := binary.LittleEndian.Uint64(md[off:])
				if v == gtSec.vmAddrU {
					p.TypesVA = v
					// Look ahead for etypes (byte length or absolute VA) and gofunc (== __go_func.vmAddrU)
					for k := 8; k <= 64 && off+k+8 <= len(md); k += 8 {
						w := binary.LittleEndian.Uint64(md[off+k:])
						if hasGF && w == gfSec.vmAddrU && p.GoFuncVA == 0 {
							p.GoFuncVA = w
						}
						if p.EtypesVA == 0 {
							if w > gtSec.vmAddrU && w <= gtSec.vmAddrU+gtSec.Size {
								p.EtypesVA = w
							} else if w > 0 && w <= gtSec.Size && w%8 == 0 && gtSec.vmAddrU+w <= gtSec.vmAddrU+gtSec.Size && k >= 16 && k <= 32 {
								p.EtypesVA = gtSec.vmAddrU + w
							}
						}
					}
					break
				}
			}
		}
	}
	if hasGT && (p.TypesVA < gtSec.vmAddrU || p.EtypesVA <= p.TypesVA || p.EtypesVA > gtSec.vmAddrU+gtSec.Size) {
		p.TypesVA = gtSec.vmAddrU
		p.EtypesVA = gtSec.vmAddrU + gtSec.Size
	}
	if hasGF && p.GoFuncVA == 0 {
		p.GoFuncVA = gfSec.vmAddrU
	}

	return p, nil
}

func (p *Pclntab) CStr(off uint64) string {
	data := p.Img.Data
	if off >= uint64(len(data)) {
		return ""
	}
	end := bytes.IndexByte(data[off:], 0)
	if end < 0 {
		return string(data[off:])
	}
	return string(data[off : off+uint64(end)])
}

func (p *Pclntab) Raw(i int) RawFunc {
	off := p.FuncPos[i]
	d := p.Img.Data
	return RawFunc{
		EntryOff:  binary.LittleEndian.Uint32(d[off:]),
		NameOff:   int32(binary.LittleEndian.Uint32(d[off+4:])),
		Args:      int32(binary.LittleEndian.Uint32(d[off+8:])),
		DeferRet:  int32(binary.LittleEndian.Uint32(d[off+12:])),
		PCSP:      int32(binary.LittleEndian.Uint32(d[off+16:])),
		PCFile:    int32(binary.LittleEndian.Uint32(d[off+20:])),
		PCLn:      int32(binary.LittleEndian.Uint32(d[off+24:])),
		NPCData:   binary.LittleEndian.Uint32(d[off+28:]),
		CUIdx:     binary.LittleEndian.Uint32(d[off+32:]),
		StartLine: int32(binary.LittleEndian.Uint32(d[off+36:])),
	}
}

func (p *Pclntab) Name(i int) string {
	if p.nameLoaded[i] {
		return p.names[i]
	}
	off := p.FuncPos[i]
	nameOff := int64(int32(binary.LittleEndian.Uint32(p.Img.Data[off+4:])))
	pos := int64(p.FuncNameBase) + nameOff
	var s string
	if pos >= 0 && uint64(pos) < uint64(len(p.Img.Data)) {
		s = p.CStr(uint64(pos))
	}
	p.names[i] = s
	p.nameLoaded[i] = true
	return s
}

func (p *Pclntab) Size(i int) uint64 {
	if p.EntryVA[i+1] > p.EntryVA[i] {
		return p.EntryVA[i+1] - p.EntryVA[i]
	}
	return 0
}

func (p *Pclntab) IndexOfEntry(va uint64) (int, bool) {
	i, ok := p.VAIndex[va]
	return i, ok
}

func (p *Pclntab) IndexContaining(va uint64) (int, bool) {
	n := int(p.Header.NFunc)
	if n == 0 || va < p.EntryVA[0] || va >= p.EndVA {
		return -1, false
	}
	idx := sort.Search(n, func(i int) bool { return p.EntryVA[i+1] > va })
	if idx < n {
		return idx, true
	}
	return -1, false
}

func readUVarint(buf []byte, pos uint64) (uint64, uint64, bool) {
	var v uint64
	var shift uint
	for {
		if pos >= uint64(len(buf)) {
			return 0, pos, false
		}
		b := buf[pos]
		pos++
		v |= uint64(b&0x7f) << shift
		if b < 0x80 {
			return v, pos, true
		}
		shift += 7
		if shift > 63 {
			return 0, pos, false
		}
	}
}

func readSVarint(buf []byte, pos uint64) (int64, uint64, bool) {
	uv, next, ok := readUVarint(buf, pos)
	if !ok {
		return 0, next, false
	}
	if uv&1 != 0 {
		return -int64(uv>>1) - 1, next, true
	}
	return int64(uv >> 1), next, true
}

func (p *Pclntab) FileByCU(cuIdx uint32, val int64) string {
	key := cuIdx + uint32(val)
	if s, ok := p.fileCache[key]; ok {
		return s
	}
	off := p.CUBase + uint64(key)*4
	if off+4 > uint64(len(p.Img.Data)) {
		return "<unknown>"
	}
	fileOff := binary.LittleEndian.Uint32(p.Img.Data[off:])
	s := p.CStr(p.FiletabBase + uint64(fileOff))
	p.fileCache[key] = s
	return s
}

func (p *Pclntab) FuncFile(i int) string {
	r := p.Raw(i)
	if r.PCFile < 0 || uint32(r.PCFile) == 0xffffffff {
		return "<unknown>"
	}
	pos := p.PctabBase + uint64(uint32(r.PCFile))
	dv, _, ok := readSVarint(p.Img.Data, pos)
	if !ok {
		return "<unknown>"
	}
	val := int64(-1) + dv
	if val < 0 {
		return "<unknown>"
	}
	return p.FileByCU(r.CUIdx, val)
}

func (p *Pclntab) AllFiles() []string {
	d := p.Img.Data
	if p.FiletabBase >= p.PctabBase || p.PctabBase > uint64(len(d)) {
		return nil
	}
	parts := bytes.Split(d[p.FiletabBase:p.PctabBase], []byte{0})
	out := make([]string, 0, len(parts))
	for _, b := range parts {
		if len(b) > 0 {
			out = append(out, string(b))
		}
	}
	return out
}

func (p *Pclntab) PCValueRanges(tabOff int32, entryVA uint64, limit int) []PCRange {
	if tabOff <= 0 {
		return nil
	}
	pos := p.PctabBase + uint64(uint32(tabOff))
	val := int64(-1)
	pc := entryVA
	first := true
	var out []PCRange
	d := p.Img.Data
	for len(out) < limit {
		uv, next, ok := readUVarint(d, pos)
		if !ok || (uv == 0 && !first) {
			break
		}
		pos = next
		first = false
		if uv&1 != 0 {
			val += ^int64(uv >> 1)
		} else {
			val += int64(uv >> 1)
		}
		pcd, next2, ok2 := readUVarint(d, pos)
		if !ok2 {
			break
		}
		pos = next2
		nxt := pc + pcd*uint64(p.Header.MinLC)
		out = append(out, PCRange{Start: pc, End: nxt, Val: val})
		pc = nxt
	}
	return out
}

type PCRange struct {
	Start uint64
	End   uint64
	Val   int64
}

func isJetskiName(name string) bool {
	return strings.Contains(name, "jetski") || strings.Contains(name, "antigravity")
}

func splitFuncName(name string) (pkg, short string) {
	base := name
	if idx := strings.IndexByte(base, '['); idx >= 0 {
		base = base[:idx]
	}
	slash := strings.LastIndexByte(base, '/')
	dot := strings.IndexByte(base[slash+1:], '.')
	if dot < 0 {
		return name, ""
	}
	pos := slash + 1 + dot
	return name[:pos], name[pos+1:]
}

func pkgFromFuncName(name string) string {
	pkg := name
	if idx := strings.IndexByte(pkg, '.'); idx >= 0 {
		pkg = pkg[:idx]
	}
	if idx := strings.IndexByte(pkg, '['); idx >= 0 {
		pkg = pkg[:idx]
	}
	return pkg
}
