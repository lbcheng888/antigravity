package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	kBool = 1 + iota
	kInt
	kInt8
	kInt16
	kInt32
	kInt64
	kUint
	kUint8
	kUint16
	kUint32
	kUint64
	kUintptr
	kFloat32
	kFloat64
	kComplex64
	kComplex128
	kArray
	kChan
	kFunc
	kInterface
	kMap
	kPtr
	kSlice
	kString
	kStruct
	kUnsafePtr
)

var gtKindNames = map[int]string{
	1: "bool", 2: "int", 3: "int8", 4: "int16", 5: "int32", 6: "int64",
	7: "uint", 8: "uint8", 9: "uint16", 10: "uint32", 11: "uint64", 12: "uintptr",
	13: "float32", 14: "float64", 15: "complex64", 16: "complex128",
	17: "array", 18: "chan", 19: "func", 20: "interface", 21: "map", 22: "ptr",
	23: "slice", 24: "string", 25: "struct", 26: "unsafe.Pointer",
}

var gtKindSize = map[int]uint64{
	1: 1, 2: 8, 3: 1, 4: 2, 5: 4, 6: 8, 7: 8, 8: 1, 9: 2, 10: 4, 11: 8, 12: 8,
	13: 4, 14: 8, 15: 8, 16: 16, 18: 8, 19: 8, 20: 16, 21: 8, 22: 8, 23: 24,
	24: 16, 26: 8,
}

var gtPayloadEnd = map[int]int{
	kPtr: 56, kSlice: 56, kArray: 72, kChan: 64, kFunc: 56, kStruct: 80, kInterface: 80,
}

var gtMapPayloadCands = []int{136, 112, 88}

const (
	tflagUncommon   = 0x1
	tflagExtraStar  = 0x2
	tflagNamed      = 0x4
	nameExported    = 0x1
	nameHasTag      = 0x2
	nameHasPkgPath  = 0x4
	nameEmbedded    = 0x8
)

var gtCompositePrefixes = []string{
	"*", "[", "map[", "chan ", "chan<-", "<-chan", "func(", "func ", "struct {",
	"struct{", "interface {", "interface{", "go:", "unsafe.Pointer", "map.group[", "map.",
}

var reGoIdent = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
var reNonIdent = regexp.MustCompile(`[^A-Za-z0-9_]`)
var rePkgRelPath = regexp.MustCompile(`[^A-Za-z0-9_./\-@+]`)

type abiName struct {
	flags    byte
	name     string
	tag      string
	pkgOff   int32
	exported bool
	embedded bool
}

type gtFieldRaw struct {
	nva, tva, off uint64
}

type gtIMethodRaw struct {
	noff, toff uint32
}

type gtMethodRaw struct {
	noff, mtyp, ifn, tfn int32
}

type gtUncommon struct {
	pkgPath string
	pkgOff  int32
	mcount  uint16
	xcount  uint16
	moff    uint32
	pos     int
	methods []gtMethodRaw
}

type gtType struct {
	off       int
	size      uint64
	ptrbytes  uint64
	hash      uint32
	tflag     uint8
	align     uint8
	falign    uint8
	kind      int
	equal     uint64
	gcdata    uint64
	str       string
	own       string
	ptrToThis uint32
	refs      []uint64
	elem      uint64
	sliceVA   uint64
	arrLen    uint64
	dir       uint64
	key       uint64
	inCount   uint16
	outCount  uint16
	variadic  bool
	params    []uint64
	pkgVA     uint64
	fieldsVA  uint64
	nfields   uint64
	fieldsRaw []gtFieldRaw
	nmethods  uint64
	imethRaw  []gtIMethodRaw
	uncommon  *gtUncommon

	pkgPath   string
	pkgName   string
	local     string
	ident     string
	altPkg    string
	anonymous bool
}

type goTypeTable struct {
	img    *MachOImage
	gtVA   uint64
	gtOff  uint64
	gtSize uint64
	gtEnd  uint64
	textVA uint64
	d      []byte
	types  map[int]*gtType
	names  map[uint64]*abiName
	rawC   int
	pruned int
	rounds int
	ovlaps int
}

func newGoTypeTable(img *MachOImage) (*goTypeTable, error) {
	gt, ok := img.Sections["__DATA_CONST.__go_type"]
	if !ok {
		return nil, errors.New("missing __DATA_CONST.__go_type section")
	}
	tx, ok := img.Sections["__TEXT.__text"]
	if !ok {
		return nil, errors.New("missing __TEXT.__text section")
	}
	off := uint64(gt.FileOff)
	if off+gt.Size > uint64(len(img.Data)) {
		return nil, errors.New("__go_type section out of bounds")
	}
	return &goTypeTable{
		img:    img,
		gtVA:   gt.vmAddrU,
		gtOff:  off,
		gtSize: gt.Size,
		gtEnd:  gt.vmAddrU + gt.Size,
		textVA: tx.vmAddrU,
		d:      img.Data[off : off+gt.Size],
		types:  make(map[int]*gtType),
		names:  make(map[uint64]*abiName),
	}, nil
}

func isPrintableStr(s string) bool {
	for _, r := range s {
		if !unicode.IsPrint(r) {
			return false
		}
	}
	return true
}

func gtDecodeName(buf []byte, i int) (*abiName, bool) {
	if i < 0 || i+2 >= len(buf) {
		return nil, false
	}
	flags := buf[i]
	if flags&0xf0 != 0 {
		return nil, false
	}
	n, j, ok := readUVarint(buf, uint64(i+1))
	if !ok || n > (1<<16) || j+n > uint64(len(buf)) {
		return nil, false
	}
	raw := buf[j : j+n]
	if !utf8.Valid(raw) {
		return nil, false
	}
	name := string(raw)
	j += n
	tag := ""
	if flags&nameHasTag != 0 {
		tn, nj, ok := readUVarint(buf, j)
		if !ok || tn > (1<<16) || nj+tn > uint64(len(buf)) {
			return nil, false
		}
		if !utf8.Valid(buf[nj : nj+tn]) {
			return nil, false
		}
		tag = string(buf[nj : nj+tn])
		j = nj + tn
	}
	var pkgOff int32
	if flags&nameHasPkgPath != 0 {
		if j+4 > uint64(len(buf)) {
			return nil, false
		}
		pkgOff = int32(binary.LittleEndian.Uint32(buf[j:]))
	}
	return &abiName{
		flags:    flags,
		name:     name,
		tag:      tag,
		pkgOff:   pkgOff,
		exported: flags&nameExported != 0,
		embedded: flags&nameEmbedded != 0,
	}, true
}

func (g *goTypeTable) nameAtVA(va uint64) *abiName {
	if va == 0 {
		return nil
	}
	if cached, ok := g.names[va]; ok {
		return cached
	}
	var res *abiName
	if va >= g.gtVA && va < g.gtEnd {
		if nm, ok := gtDecodeName(g.d, int(va-g.gtVA)); ok {
			res = nm
		}
	} else if off, ok := g.img.VAToOff(va); ok && off < uint64(len(g.img.Data)) {
		if nm, ok2 := gtDecodeName(g.img.Data, int(off)); ok2 {
			res = nm
		}
	}
	g.names[va] = res
	return res
}

func (g *goTypeTable) nameAtOff(off int64) *abiName {
	if off <= 0 || uint64(off) >= g.gtSize {
		return nil
	}
	return g.nameAtVA(g.gtVA + uint64(off))
}

func (g *goTypeTable) vaOK(va uint64) bool {
	return va >= g.gtVA && va < g.gtEnd && (va-g.gtVA)%8 == 0
}

func (g *goTypeTable) bufOff(va uint64, nbytes uint64) ([]byte, int, bool) {
	if va == 0 {
		return nil, 0, false
	}
	if va >= g.gtVA && va+nbytes <= g.gtEnd {
		return g.d, int(va - g.gtVA), true
	}
	off, ok := g.img.VAToOff(va)
	if !ok || off+nbytes > uint64(len(g.img.Data)) {
		return nil, 0, false
	}
	return g.img.Data, int(off), true
}

func (g *goTypeTable) parseUncommon(pos int) *gtUncommon {
	if pos < 0 || uint64(pos)+16 > g.gtSize {
		return nil
	}
	d := g.d
	pkgOff := int32(binary.LittleEndian.Uint32(d[pos:]))
	mcount := binary.LittleEndian.Uint16(d[pos+4:])
	xcount := binary.LittleEndian.Uint16(d[pos+6:])
	moff := binary.LittleEndian.Uint32(d[pos+8:])
	if xcount > mcount || mcount > 8000 {
		return nil
	}
	pkg := ""
	if pkgOff != 0 {
		nm := g.nameAtOff(int64(pkgOff))
		if nm == nil || nm.name == "" || !isPrintableStr(nm.name) {
			return nil
		}
		pkg = nm.name
	}
	var methods []gtMethodRaw
	if mcount > 0 {
		mpos := pos + int(moff)
		if moff == 0 || mpos < 0 || uint64(mpos)+uint64(mcount)*16 > g.gtSize {
			return nil
		}
		methods = make([]gtMethodRaw, mcount)
		for i := 0; i < int(mcount); i++ {
			b := d[mpos+i*16:]
			mr := gtMethodRaw{
				noff: int32(binary.LittleEndian.Uint32(b)),
				mtyp: int32(binary.LittleEndian.Uint32(b[4:])),
				ifn:  int32(binary.LittleEndian.Uint32(b[8:])),
				tfn:  int32(binary.LittleEndian.Uint32(b[12:])),
			}
			if g.nameAtOff(int64(mr.noff)) == nil {
				return nil
			}
			methods[i] = mr
		}
	}
	return &gtUncommon{pkgPath: pkg, pkgOff: pkgOff, mcount: mcount, xcount: xcount, moff: moff, pos: pos, methods: methods}
}

func isValidAlign(v uint8) bool {
	return v == 1 || v == 2 || v == 4 || v == 8 || v == 16 || v == 32 || v == 64
}

func hasCompositePrefix(s string) bool {
	for _, p := range gtCompositePrefixes {
		if strings.HasPrefix(s, p) {
			return true
		}
	}
	return false
}

func (g *goTypeTable) parseKind(t *gtType) bool {
	p := t.off
	k := t.kind
	d := g.d
	sz := int(g.gtSize)
	var refs []uint64
	switch k {
	case kPtr, kSlice:
		if p+56 > sz {
			return false
		}
		elem := binary.LittleEndian.Uint64(d[p+48:])
		if !g.vaOK(elem) {
			return false
		}
		t.elem = elem
		refs = append(refs, elem)
	case kArray:
		if p+72 > sz {
			return false
		}
		elem := binary.LittleEndian.Uint64(d[p+48:])
		sl := binary.LittleEndian.Uint64(d[p+56:])
		ln := binary.LittleEndian.Uint64(d[p+64:])
		if !g.vaOK(elem) || !g.vaOK(sl) || ln > (1<<40) {
			return false
		}
		t.elem, t.sliceVA, t.arrLen = elem, sl, ln
		refs = append(refs, elem, sl)
	case kChan:
		if p+64 > sz {
			return false
		}
		elem := binary.LittleEndian.Uint64(d[p+48:])
		dr := binary.LittleEndian.Uint64(d[p+56:])
		if !g.vaOK(elem) || dr < 1 || dr > 3 {
			return false
		}
		t.elem, t.dir = elem, dr
		refs = append(refs, elem)
	case kMap:
		if p+64 > sz {
			return false
		}
		key := binary.LittleEndian.Uint64(d[p+48:])
		elem := binary.LittleEndian.Uint64(d[p+56:])
		if !g.vaOK(key) || !g.vaOK(elem) {
			return false
		}
		t.key, t.elem = key, elem
		refs = append(refs, key, elem)
	case kFunc:
		if p+56 > sz {
			return false
		}
		inc := binary.LittleEndian.Uint16(d[p+48:])
		outc := binary.LittleEndian.Uint16(d[p+50:])
		variadic := outc&0x8000 != 0
		outc &= 0x7fff
		if inc > 512 || outc > 512 {
			return false
		}
		t.inCount, t.outCount, t.variadic = inc, outc, variadic
	case kStruct:
		if p+80 > sz {
			return false
		}
		pkg := binary.LittleEndian.Uint64(d[p+48:])
		fdata := binary.LittleEndian.Uint64(d[p+56:])
		flen := binary.LittleEndian.Uint64(d[p+64:])
		fcap := binary.LittleEndian.Uint64(d[p+72:])
		if flen > fcap || flen > 20000 {
			return false
		}
		if pkg != 0 && g.nameAtVA(pkg) == nil {
			return false
		}
		t.pkgVA, t.fieldsVA, t.nfields = pkg, fdata, flen
		if flen > 0 {
			buf, base, ok := g.bufOff(fdata, flen*24)
			if !ok {
				return false
			}
			var last uint64
			fields := make([]gtFieldRaw, flen)
			for i := uint64(0); i < flen; i++ {
				fb := buf[base+int(i*24):]
				nva := binary.LittleEndian.Uint64(fb)
				tva := binary.LittleEndian.Uint64(fb[8:])
				off := binary.LittleEndian.Uint64(fb[16:])
				if !g.vaOK(tva) || off > t.size || off < last {
					return false
				}
				nm := g.nameAtVA(nva)
				if nm == nil || nm.name == "" {
					return false
				}
				last = off
				refs = append(refs, tva)
				fields[i] = gtFieldRaw{nva: nva, tva: tva, off: off}
			}
			t.fieldsRaw = fields
		}
	case kInterface:
		if p+80 > sz {
			return false
		}
		pkg := binary.LittleEndian.Uint64(d[p+48:])
		mdata := binary.LittleEndian.Uint64(d[p+56:])
		mlen := binary.LittleEndian.Uint64(d[p+64:])
		mcap := binary.LittleEndian.Uint64(d[p+72:])
		if mlen > mcap || mlen > 5000 {
			return false
		}
		if pkg != 0 && g.nameAtVA(pkg) == nil {
			return false
		}
		t.pkgVA, t.nmethods = pkg, mlen
		if mlen > 0 {
			buf, base, ok := g.bufOff(mdata, mlen*8)
			if !ok {
				return false
			}
			ims := make([]gtIMethodRaw, mlen)
			for i := uint64(0); i < mlen; i++ {
				mb := buf[base+int(i*8):]
				noff := binary.LittleEndian.Uint32(mb)
				toff := binary.LittleEndian.Uint32(mb[4:])
				if g.nameAtOff(int64(noff)) == nil || toff == 0 || uint64(toff) >= g.gtSize || toff%8 != 0 {
					return false
				}
				ims[i] = gtIMethodRaw{noff: noff, toff: toff}
				refs = append(refs, g.gtVA+uint64(toff))
			}
			t.imethRaw = ims
		}
	}

	if t.tflag&tflagUncommon != 0 {
		var un *gtUncommon
		if k == kMap {
			for _, end := range gtMapPayloadCands {
				if u := g.parseUncommon(p + end); u != nil {
					un = u
					break
				}
			}
		} else {
			end := gtPayloadEnd[k]
			if end == 0 {
				end = 48
			}
			un = g.parseUncommon(p + end)
		}
		if un == nil {
			return false
		}
		t.uncommon = un
	}
	if k == kFunc {
		base := p + 56
		if t.uncommon != nil {
			base += 16
		}
		n := int(t.inCount) + int(t.outCount)
		if base+8*n > sz {
			return false
		}
		params := make([]uint64, n)
		for i := 0; i < n; i++ {
			v := binary.LittleEndian.Uint64(d[base+8*i:])
			if !g.vaOK(v) {
				return false
			}
			params[i] = v
		}
		t.params = params
		refs = append(refs, params...)
	}
	t.refs = refs
	return true
}

func (g *goTypeTable) scan() {
	d := g.d
	sz := int(g.gtSize)
	cands := make(map[int]*gtType, 60000)
	for p := 0; p+48 <= sz; p += 8 {
		k := int(d[p+23] & 31)
		if k == 0 || k > 26 {
			continue
		}
		al, fa := d[p+21], d[p+22]
		if !isValidAlign(al) || !isValidAlign(fa) {
			continue
		}
		tf := d[p+20]
		if tf&0xc0 != 0 {
			continue
		}
		tsize := binary.LittleEndian.Uint64(d[p:])
		pb := binary.LittleEndian.Uint64(d[p+8:])
		hsh := binary.LittleEndian.Uint32(d[p+16:])
		eq := binary.LittleEndian.Uint64(d[p+24:])
		gc := binary.LittleEndian.Uint64(d[p+32:])
		strOff := int32(binary.LittleEndian.Uint32(d[p+40:]))
		ptt := binary.LittleEndian.Uint32(d[p+44:])
		if hsh == 0 || pb > tsize || strOff <= 0 || uint64(strOff)+4 >= g.gtSize {
			continue
		}
		if ptt != 0 && uint64(ptt) >= g.gtSize {
			continue
		}
		if fixed, ok := gtKindSize[k]; ok && tsize != fixed {
			continue
		}
		nm := g.nameAtOff(int64(strOff))
		if nm == nil || nm.name == "" || nm.flags&(nameHasTag|nameEmbedded) != 0 {
			continue
		}
		text := nm.name
		if !isPrintableStr(text) {
			continue
		}
		own := text
		if tf&tflagExtraStar != 0 {
			if !strings.HasPrefix(text, "*") {
				continue
			}
			own = text[1:]
		}
		if own == "" {
			continue
		}
		if tf&tflagNamed == 0 && !hasCompositePrefix(own) {
			continue
		}
		t := &gtType{
			off: p, size: tsize, ptrbytes: pb, hash: hsh, tflag: tf,
			align: al, falign: fa, kind: k, equal: eq, gcdata: gc,
			str: text, own: own, ptrToThis: ptt,
		}
		if !g.parseKind(t) {
			continue
		}
		cands[p] = t
	}
	g.rawC = len(cands)

	// Prune candidates referencing non-types
	changed := true
	for changed {
		changed = false
		g.rounds++
		for off, t := range cands {
			for _, ref := range t.refs {
				if _, ok := cands[int(ref-g.gtVA)]; !ok {
					delete(cands, off)
					g.pruned++
					changed = true
					break
				}
			}
		}
	}
	g.types = cands

	// Count overlaps
	offs := make([]int, 0, len(cands))
	for off := range cands {
		offs = append(offs, off)
	}
	sort.Ints(offs)
	prevEnd := 0
	for _, off := range offs {
		t := cands[off]
		if off < prevEnd {
			g.ovlaps++
		}
		pe := gtPayloadEnd[t.kind]
		if pe == 0 {
			pe = 48
		}
		if off+pe > prevEnd {
			prevEnd = off + pe
		}
	}
}

func (g *goTypeTable) typeAtVA(va uint64) *gtType {
	if va < g.gtVA || va >= g.gtEnd {
		return nil
	}
	return g.types[int(va-g.gtVA)]
}

func (g *goTypeTable) vaOf(t *gtType) uint64 { return g.gtVA + uint64(t.off) }

func (g *goTypeTable) pkgPathOf(t *gtType) string {
	if t.uncommon != nil && t.uncommon.pkgPath != "" {
		return t.uncommon.pkgPath
	}
	if (t.kind == kStruct || t.kind == kInterface) && t.pkgVA != 0 {
		if nm := g.nameAtVA(t.pkgVA); nm != nil && nm.name != "" {
			return nm.name
		}
	}
	return ""
}

func (g *goTypeTable) q(expr, ownPkg string) string {
	if ownPkg == "" {
		return expr
	}
	needle := ownPkg + "."
	if !strings.Contains(expr, needle) {
		return expr
	}
	var out strings.Builder
	i := 0
	for i < len(expr) {
		idx := strings.Index(expr[i:], needle)
		if idx < 0 {
			out.WriteString(expr[i:])
			break
		}
		pos := i + idx
		after := pos + len(needle)
		validBefore := pos == 0
		if !validBefore {
			prev := expr[pos-1]
			if !((prev >= 'a' && prev <= 'z') || (prev >= 'A' && prev <= 'Z') || (prev >= '0' && prev <= '9') || prev == '_' || prev == '.' || prev == '"' || prev == '/') {
				validBefore = true
			}
		}
		validAfter := after < len(expr) && ((expr[after] >= 'a' && expr[after] <= 'z') || (expr[after] >= 'A' && expr[after] <= 'Z') || expr[after] == '_')
		if validBefore && validAfter {
			out.WriteString(expr[i:pos])
			i = after
		} else {
			out.WriteString(expr[i : pos+1])
			i = pos + 1
		}
	}
	return out.String()
}

func (g *goTypeTable) funcSig(ft *gtType, ownPkg string) string {
	ins := make([]string, ft.inCount)
	for i := 0; i < int(ft.inCount); i++ {
		if t := g.typeAtVA(ft.params[i]); t != nil {
			ins[i] = g.q(t.own, ownPkg)
		} else {
			ins[i] = "?"
		}
	}
	if ft.variadic && len(ins) > 0 && strings.HasPrefix(ins[len(ins)-1], "[]") {
		ins[len(ins)-1] = "..." + ins[len(ins)-1][2:]
	}
	res := "(" + strings.Join(ins, ", ") + ")"
	outs := make([]string, ft.outCount)
	for i := 0; i < int(ft.outCount); i++ {
		if t := g.typeAtVA(ft.params[int(ft.inCount)+i]); t != nil {
			outs[i] = g.q(t.own, ownPkg)
		} else {
			outs[i] = "?"
		}
	}
	if len(outs) == 1 {
		res += " " + outs[0]
	} else if len(outs) > 1 {
		res += " (" + strings.Join(outs, ", ") + ")"
	}
	return res
}

func (g *goTypeTable) underlyingExpr(t *gtType, ownPkg string) string {
	elem := func(va uint64) string {
		if et := g.typeAtVA(va); et != nil {
			return g.q(et.own, ownPkg)
		}
		return "?"
	}
	switch t.kind {
	case kBool, kInt, kInt8, kInt16, kInt32, kInt64, kUint, kUint8, kUint16, kUint32, kUint64, kUintptr,
		kFloat32, kFloat64, kComplex64, kComplex128, kString, kUnsafePtr:
		return gtKindNames[t.kind]
	case kPtr:
		return "*" + elem(t.elem)
	case kSlice:
		return "[]" + elem(t.elem)
	case kArray:
		return fmt.Sprintf("[%d]%s", t.arrLen, elem(t.elem))
	case kMap:
		return fmt.Sprintf("map[%s]%s", elem(t.key), elem(t.elem))
	case kChan:
		pre := "chan "
		if t.dir == 1 {
			pre = "<-chan "
		} else if t.dir == 2 {
			pre = "chan<- "
		}
		return pre + elem(t.elem)
	case kFunc:
		return "func" + g.funcSig(t, ownPkg)
	case kStruct:
		return fmt.Sprintf("struct{ /* %d fields */ }", t.nfields)
	case kInterface:
		return fmt.Sprintf("interface{ /* %d methods */ }", t.nmethods)
	}
	return "?"
}

type gtFieldInfo struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	TypeVA   string `json:"type_va"`
	Offset   uint64 `json:"offset"`
	Size     any    `json:"size"`
	Tag      string `json:"tag,omitempty"`
	Embedded bool   `json:"embedded,omitempty"`
	exported bool
}

func (g *goTypeTable) fieldsOf(t *gtType) []gtFieldInfo {
	out := make([]gtFieldInfo, 0, len(t.fieldsRaw))
	for _, fr := range t.fieldsRaw {
		nm := g.nameAtVA(fr.nva)
		ft := g.typeAtVA(fr.tva)
		fi := gtFieldInfo{
			Name:   "?",
			Type:   "?",
			TypeVA: fmt.Sprintf("0x%x", fr.tva),
			Offset: fr.off,
		}
		if nm != nil {
			fi.Name = nm.name
			fi.Tag = nm.tag
			fi.Embedded = nm.embedded
			fi.exported = nm.exported
		}
		if ft != nil {
			fi.Type = ft.own
			fi.Size = ft.size
		}
		out = append(out, fi)
	}
	return out
}

type gtMethodInfo struct {
	Name   string  `json:"name"`
	Recv   string  `json:"recv,omitempty"`
	Sig    *string `json:"sig"`
	Ifn    *string `json:"ifn"`
	Tfn    *string `json:"tfn"`
	Symbol string  `json:"symbol,omitempty"`
	ifnVA  uint64
	tfnVA  uint64
}

func (g *goTypeTable) ifaceMethodsOf(t *gtType, ownPkg string) []map[string]any {
	out := make([]map[string]any, 0, len(t.imethRaw))
	for _, im := range t.imethRaw {
		nm := g.nameAtOff(int64(im.noff))
		ft := g.types[int(im.toff)]
		name := "?"
		if nm != nil {
			name = nm.name
		}
		sig := "?"
		if ft != nil && ft.kind == kFunc {
			sig = g.funcSig(ft, ownPkg)
		}
		out = append(out, map[string]any{"name": name, "sig": sig})
	}
	return out
}

func (g *goTypeTable) methodsOf(t *gtType, ownPkg string) []gtMethodInfo {
	if t.uncommon == nil {
		return nil
	}
	out := make([]gtMethodInfo, 0, len(t.uncommon.methods))
	for _, mr := range t.uncommon.methods {
		nm := g.nameAtOff(int64(mr.noff))
		var ft *gtType
		if mr.mtyp > 0 && uint64(mr.mtyp) < g.gtSize {
			ft = g.types[int(mr.mtyp)]
		}
		name := "?"
		if nm != nil {
			name = nm.name
		}
		mi := gtMethodInfo{Name: name}
		if ft != nil && ft.kind == kFunc {
			s := g.funcSig(ft, ownPkg)
			mi.Sig = &s
		}
		if mr.ifn >= 0 {
			mi.ifnVA = g.textVA + uint64(mr.ifn)
			s := fmt.Sprintf("0x%x", mi.ifnVA)
			mi.Ifn = &s
		}
		if mr.tfn >= 0 {
			mi.tfnVA = g.textVA + uint64(mr.tfn)
			s := fmt.Sprintf("0x%x", mi.tfnVA)
			mi.Tfn = &s
		}
		out = append(out, mi)
	}
	return out
}

func isTargetGoPkg(pkgPath string) bool {
	low := strings.ToLower(pkgPath)
	if strings.Contains(low, "jetski") || strings.Contains(low, "antigravity") {
		return true
	}
	for _, comp := range strings.Split(low, "/") {
		if comp == "exa" || strings.HasPrefix(comp, "exa_") || strings.HasPrefix(comp, "exa-") {
			return true
		}
	}
	return false
}

func splitNamedGoType(own string) (pkg, local string) {
	if strings.HasPrefix(own, "go:") {
		return "", own
	}
	i := strings.IndexByte(own, '.')
	if i < 0 {
		return "", own
	}
	return own[:i], own[i+1:]
}

func sanitizeGoIdent(name string, va uint64, dup bool) string {
	base := name
	if !reGoIdent.MatchString(base) {
		base = reNonIdent.ReplaceAllString(base, "_")
		if base == "" || !((base[0] >= 'a' && base[0] <= 'z') || (base[0] >= 'A' && base[0] <= 'Z') || base[0] == '_') {
			base = "_" + base
		}
		base += fmt.Sprintf("_G%06x", va&0xffffff)
	} else if dup {
		base += fmt.Sprintf("_%06x", va&0xffffff)
	}
	return base
}

func sanitizeGoPkgIdent(name string) string {
	n := reNonIdent.ReplaceAllString(name, "_")
	if n != "" && ((n[0] >= 'a' && n[0] <= 'z') || (n[0] >= 'A' && n[0] <= 'Z') || n[0] == '_') {
		return n
	}
	return "p_" + n
}

func loadJetskiFuncSyms(cliRoot string) map[uint64]string {
	syms := make(map[uint64]string)
	f, err := os.Open(filepath.Join(cliRoot, "metadata", "jetski-functions.jsonl"))
	if err != nil {
		return syms
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1024*1024), 4*1024*1024)
	for sc.Scan() {
		var rec struct {
			VMAddr string `json:"vmaddr"`
			Name   string `json:"name"`
		}
		if json.Unmarshal(sc.Bytes(), &rec) == nil {
			if va, err := strconv.ParseUint(strings.TrimPrefix(rec.VMAddr, "0x"), 16, 64); err == nil {
				syms[va] = rec.Name
			}
		}
	}
	return syms
}

func runRecoverGoTypes(binaryPath, cliRoot string, statsOnly bool, dumpNeedle string, allPkgs bool) error {
	t0 := time.Now()
	img, err := OpenMachO(binaryPath)
	if err != nil {
		return err
	}
	tbl, err := newGoTypeTable(img)
	if err != nil {
		return err
	}
	tbl.scan()
	fmt.Printf("[scan] %d types validated (raw candidates %d, pruned %d in %d rounds, overlaps %d) in %.1fs\n",
		len(tbl.types), tbl.rawC, tbl.pruned, tbl.rounds, tbl.ovlaps, time.Since(t0).Seconds())

	byKind := make(map[string]int)
	namedTotal := 0
	for _, t := range tbl.types {
		byKind[gtKindNames[t.kind]]++
		if t.tflag&tflagNamed != 0 {
			namedTotal++
		}
	}
	if statsOnly {
		b, _ := json.MarshalIndent(map[string]any{"by_kind": byKind}, "", "  ")
		fmt.Println(string(b))
		return nil
	}

	syms := loadJetskiFuncSyms(cliRoot)

	type pkgBucket struct {
		pkgPath string
		pkgName string
		types   []*gtType
		anon    []*gtType
		goFile  string
	}
	byPkg := make(map[string][]*gtType)
	anonByPkg := make(map[string][]*gtType)
	for _, t := range tbl.types {
		if t.tflag&tflagNamed == 0 {
			if (t.kind == kStruct || t.kind == kInterface) && t.pkgVA != 0 {
				if ap := tbl.pkgPathOf(t); ap != "" {
					va := tbl.vaOf(t)
					t.pkgPath = ap
					t.local = fmt.Sprintf("anon_%06x", va&0xffffff)
					t.ident = t.local
					t.anonymous = true
					anonByPkg[ap] = append(anonByPkg[ap], t)
				}
			}
			continue
		}
		pkg := tbl.pkgPathOf(t)
		pname, lname := splitNamedGoType(t.own)
		t.pkgPath, t.pkgName, t.local = pkg, pname, lname
		if (t.kind == kStruct || t.kind == kInterface) && t.pkgVA != 0 {
			if nm := tbl.nameAtVA(t.pkgVA); nm != nil && nm.name != pkg {
				t.altPkg = nm.name
			}
		}
		byPkg[pkg] = append(byPkg[pkg], t)
	}

	pkgs := make(map[string]*pkgBucket)
	for pkg, ts := range byPkg {
		nameFreq := make(map[string]int)
		localFreq := make(map[string]int)
		for _, t := range ts {
			if t.pkgName != "" {
				nameFreq[t.pkgName]++
			}
			localFreq[t.local]++
		}
		bestName, bestCnt := "", 0
		for k, v := range nameFreq {
			if v > bestCnt || (v == bestCnt && k < bestName) {
				bestName, bestCnt = k, v
			}
		}
		if bestName == "" {
			if slash := strings.LastIndexByte(pkg, '/'); slash >= 0 {
				bestName = pkg[slash+1:]
			} else {
				bestName = pkg
			}
			if bestName == "" {
				bestName = "builtin"
			}
		}
		sort.Slice(ts, func(i, j int) bool {
			if ts[i].local != ts[j].local {
				return ts[i].local < ts[j].local
			}
			return ts[i].off < ts[j].off
		})
		for _, t := range ts {
			t.ident = sanitizeGoIdent(t.local, tbl.vaOf(t), localFreq[t.local] > 1)
		}
		pkgs[pkg] = &pkgBucket{pkgPath: pkg, pkgName: bestName, types: ts}
	}
	for ap, ats := range anonByPkg {
		if _, ok := pkgs[ap]; !ok {
			pn := ap
			if slash := strings.LastIndexByte(ap, '/'); slash >= 0 {
				pn = ap[slash+1:]
			}
			pkgs[ap] = &pkgBucket{pkgPath: ap, pkgName: pn}
		}
		sort.Slice(ats, func(i, j int) bool { return ats[i].off < ats[j].off })
		pkgs[ap].anon = ats
	}

	if dumpNeedle != "" {
		shown := 0
		offs := make([]int, 0, len(tbl.types))
		for off := range tbl.types {
			offs = append(offs, off)
		}
		sort.Ints(offs)
		for _, off := range offs {
			t := tbl.types[off]
			if t.tflag&tflagNamed == 0 || (t.kind != kStruct && t.kind != kInterface) {
				continue
			}
			if !strings.Contains(t.own, dumpNeedle) && !strings.Contains(t.pkgPath, dumpNeedle) {
				continue
			}
			fmt.Printf("== %s @0x%x (off 0x%x) pkg=%s size=%d\n", t.own, tbl.vaOf(t), off, t.pkgPath, t.size)
			if t.kind == kStruct {
				for _, f := range tbl.fieldsOf(t) {
					fmt.Printf("   +0x%-4x %-28s %-40s %q\n", f.Offset, f.Name, f.Type, f.Tag)
				}
			} else {
				for _, m := range tbl.ifaceMethodsOf(t, "") {
					fmt.Printf("   %s%s\n", m["name"], m["sig"])
				}
			}
			shown++
			if shown >= 20 {
				break
			}
		}
		return nil
	}

	agyVer := "unknown"
	var info map[string]any
	if ib, err := os.ReadFile(filepath.Join(cliRoot, "bin", "agy-info.json")); err == nil {
		if json.Unmarshal(ib, &info) == nil {
			if v, ok := info["version"].(string); ok && v != "" {
				agyVer = v
			}
		}
	}

	findPtrType := func(t *gtType) *gtType {
		if t.ptrToThis == 0 {
			return nil
		}
		pt := tbl.types[int(t.ptrToThis)]
		if pt != nil && pt.kind == kPtr && pt.elem == tbl.vaOf(t) {
			return pt
		}
		return nil
	}

	methodSet := func(t *gtType, ownPkg string) []gtMethodInfo {
		ms := tbl.methodsOf(t, ownPkg)
		have := make(map[string]bool, len(ms))
		for i := range ms {
			ms[i].Recv = "value"
			have[ms[i].Name] = true
		}
		if pt := findPtrType(t); pt != nil {
			for _, pm := range tbl.methodsOf(pt, ownPkg) {
				if !have[pm.Name] {
					pm.Recv = "ptr"
					ms = append(ms, pm)
					have[pm.Name] = true
				}
			}
		}
		for i := range ms {
			if ms[i].tfnVA != 0 {
				ms[i].Symbol = syms[ms[i].tfnVA]
			}
			if ms[i].Symbol == "" && ms[i].ifnVA != 0 {
				ms[i].Symbol = syms[ms[i].ifnVA]
			}
		}
		return ms
	}

	emitType := func(t *gtType, pkgName string) string {
		va := tbl.vaOf(t)
		var lines []string
		lines = append(lines, fmt.Sprintf("// Binary VA: 0x%x | Size: %d B | Kind: %s | Align: %d | PtrBytes: %d | Hash: 0x%08x | Str: %s",
			va, t.size, gtKindNames[t.kind], t.align, t.ptrbytes, t.hash, t.own))
		if t.ident != t.local {
			lines = append(lines, fmt.Sprintf("// NOTE: identifier sanitised / disambiguated from reflected name %q", t.local))
		}
		switch t.kind {
		case kStruct:
			lines = append(lines, fmt.Sprintf("type %s struct {", t.ident))
			for _, f := range tbl.fieldsOf(t) {
				ty := tbl.q(f.Type, pkgName)
				tag := ""
				if f.Tag != "" {
					if strings.ContainsRune(f.Tag, '`') {
						jb, _ := json.Marshal(f.Tag)
						tag = " " + string(jb)
					} else {
						tag = " `" + f.Tag + "`"
					}
				}
				szStr := "size=?"
				if f.Size != nil {
					szStr = fmt.Sprintf("size=%v", f.Size)
				}
				cmt := fmt.Sprintf("// offset=0x%x %s", f.Offset, szStr)
				if f.Embedded {
					lines = append(lines, fmt.Sprintf("\t%s%s %s (embedded)", ty, tag, cmt))
				} else {
					lines = append(lines, fmt.Sprintf("\t%s %s%s %s", f.Name, ty, tag, cmt))
				}
			}
			lines = append(lines, "}")
		case kInterface:
			lines = append(lines, fmt.Sprintf("type %s interface {", t.ident))
			for _, m := range tbl.ifaceMethodsOf(t, pkgName) {
				lines = append(lines, fmt.Sprintf("\t%s%s", m["name"], m["sig"]))
			}
			lines = append(lines, "}")
		default:
			lines = append(lines, fmt.Sprintf("type %s %s", t.ident, tbl.underlyingExpr(t, pkgName)))
		}
		ms := methodSet(t, pkgName)
		if len(ms) > 0 {
			lines = append(lines, fmt.Sprintf("// Recovered method set of %s (%d methods; Ifn/Tfn from UncommonType):", t.ident, len(ms)))
			for _, m := range ms {
				recv := "(" + t.ident + ")"
				if m.Recv == "ptr" {
					recv = "(*" + t.ident + ")"
				}
				sig := " /* signature pruned by linker (Mtyp=-1) */"
				if m.Sig != nil {
					sig = *m.Sig
				}
				ifnS, tfnS := "pruned", "pruned"
				if m.Ifn != nil {
					ifnS = *m.Ifn
				}
				if m.Tfn != nil {
					tfnS = *m.Tfn
				}
				symS := ""
				if m.Symbol != "" {
					short := m.Symbol
					if slash := strings.LastIndexByte(short, '/'); slash >= 0 {
						short = short[slash+1:]
					}
					symS = " | " + short
				}
				lines = append(lines, fmt.Sprintf("//   func %s %s%s  // Ifn=%s Tfn=%s%s", recv, m.Name, sig, ifnS, tfnS, symS))
			}
		}
		return strings.Join(lines, "\n") + "\n"
	}

	targetPkgNames := make([]string, 0)
	for p, b := range pkgs {
		isTgt := allPkgs || isTargetGoPkg(p)
		if !isTgt {
			for _, t := range b.types {
				if isTargetGoPkg(t.altPkg) {
					isTgt = true
					break
				}
			}
		}
		if isTgt {
			targetPkgNames = append(targetPkgNames, p)
		}
	}
	sort.Strings(targetPkgNames)

	outRoot := filepath.Join(cliRoot, "reconstructed", "go-types")
	_ = os.RemoveAll(outRoot)
	if err := os.MkdirAll(outRoot, 0o755); err != nil {
		return err
	}
	filesWritten := 0
	for _, pp := range targetPkgNames {
		b := pkgs[pp]
		if len(b.types) == 0 && len(b.anon) == 0 {
			continue
		}
		rel := pp
		if rel == "" {
			rel = "builtin"
		}
		rel = strings.Trim(rePkgRelPath.ReplaceAllString(rel, "_"), "/")
		dir := filepath.Join(outRoot, rel)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		nStruct, nIface := 0, 0
		for _, t := range b.types {
			if t.kind == kStruct {
				nStruct++
			} else if t.kind == kInterface {
				nIface++
			}
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("// Code generated by cli/tools/agy-analyzer from %s (v%s). DO NOT EDIT.\n", binaryPath, agyVer))
		sb.WriteString("//\n")
		sb.WriteString("// Reconstructed from __DATA_CONST.__go_type reflection data (abi.Type / UncommonType / abi.Name).\n")
		pkgDisp := b.pkgPath
		if pkgDisp == "" {
			pkgDisp = "(builtin)"
		}
		sb.WriteString(fmt.Sprintf("// Package path: %s\n", pkgDisp))
		sb.WriteString(fmt.Sprintf("// Types: %d  (structs=%d, interfaces=%d), anonymous struct/interface types: %d\n\n",
			len(b.types), nStruct, nIface, len(b.anon)))
		sb.WriteString(fmt.Sprintf("package %s\n\n", sanitizeGoPkgIdent(b.pkgName)))
		for _, t := range b.types {
			sb.WriteString(emitType(t, b.pkgName))
			sb.WriteByte('\n')
		}
		if len(b.anon) > 0 {
			sb.WriteString("// ---- Anonymous (unnamed) struct/interface types whose unexported members belong to this package ----\n")
			for _, t := range b.anon {
				sb.WriteString(fmt.Sprintf("// Str: %s\n", t.own))
				sb.WriteString(emitType(t, b.pkgName))
				sb.WriteByte('\n')
			}
		}
		if err := os.WriteFile(filepath.Join(dir, "types_recovered.go"), []byte(sb.String()), 0o644); err != nil {
			return err
		}
		b.goFile = "reconstructed/go-types/" + rel + "/types_recovered.go"
		filesWritten++
	}

	// Compact va_to_type map
	vaToType := make(map[string]map[string]any, len(tbl.types))
	for off, t := range tbl.types {
		e := map[string]any{"n": t.own, "k": gtKindNames[t.kind], "s": t.size}
		if t.tflag&tflagNamed != 0 {
			e["p"] = t.pkgPath
		} else if (t.kind == kPtr || t.kind == kSlice || t.kind == kArray || t.kind == kChan) && t.elem != 0 {
			e["e"] = fmt.Sprintf("0x%x", t.elem)
		}
		vaToType[fmt.Sprintf("0x%x", tbl.gtVA+uint64(off))] = e
	}

	packagesJSON := make(map[string]any, len(targetPkgNames))
	detail := make(map[string]any)
	typeIndex := make(map[string]string)
	totAnon, totStruct, totIface, totFields, totMethods, totNamedTarget := 0, 0, 0, 0, 0, 0
	symTotal, symMatch := 0, 0

	for _, pp := range targetPkgNames {
		b := pkgs[pp]
		all := make([]*gtType, 0, len(b.types)+len(b.anon))
		all = append(all, b.types...)
		all = append(all, b.anon...)
		entries := make([]map[string]any, 0, len(all))
		cnt := make(map[string]int)
		for _, t := range all {
			vaS := fmt.Sprintf("0x%x", tbl.vaOf(t))
			d := map[string]any{
				"va": vaS, "name": t.own, "ident": t.ident, "pkg_path": t.pkgPath,
				"kind": gtKindNames[t.kind], "size": t.size, "align": t.align,
				"ptrbytes": t.ptrbytes, "hash": fmt.Sprintf("0x%08x", t.hash), "tflag": t.tflag,
			}
			if t.anonymous {
				d["anonymous"] = true
				cnt["anonymous"]++
			} else {
				typeIndex[pp+"."+t.local] = vaS
			}
			if pt := findPtrType(t); pt != nil {
				d["ptr_type_va"] = fmt.Sprintf("0x%x", tbl.vaOf(pt))
			}
			cnt[gtKindNames[t.kind]]++
			nFields := 0
			nm := 0
			switch t.kind {
			case kStruct:
				fs := tbl.fieldsOf(t)
				d["fields"] = fs
				nFields = len(fs)
				cnt["fields"] += nFields
			case kInterface:
				im := tbl.ifaceMethodsOf(t, "")
				d["methods"] = im
				nm += len(im)
			default:
				d["underlying"] = tbl.underlyingExpr(t, "")
			}
			ms := methodSet(t, "")
			if len(ms) > 0 {
				d["method_set"] = ms
				nm += len(ms)
				for _, m := range ms {
					if m.Symbol != "" {
						symTotal++
						if strings.HasSuffix(m.Symbol, "."+m.Name) {
							symMatch++
						}
					}
				}
			}
			cnt["methods"] += nm
			detail[vaS] = d
			ent := map[string]any{"name": t.local, "ident": t.ident, "va": vaS, "kind": gtKindNames[t.kind], "size": t.size}
			if t.kind == kStruct {
				ent["fields"] = nFields
			}
			if nm > 0 {
				ent["methods"] = nm
			}
			if t.anonymous {
				ent["anonymous"] = true
			}
			entries = append(entries, ent)
		}
		totNamedTarget += len(b.types)
		totAnon += cnt["anonymous"]
		totStruct += cnt["struct"]
		totIface += cnt["interface"]
		totFields += cnt["fields"]
		totMethods += cnt["methods"]
		var gf any
		if b.goFile != "" {
			gf = b.goFile
		}
		packagesJSON[pp] = map[string]any{
			"pkg_name": b.pkgName, "go_file": gf, "type_count": len(b.types),
			"anonymous_count": len(b.anon), "counts": cnt, "types": entries,
		}
	}

	allPkgCounts := make(map[string]int, len(pkgs))
	for p, b := range pkgs {
		allPkgCounts[p] = len(b.types)
	}
	var goVer, binSHA any
	if info != nil {
		binSHA = info["sha256"]
		if gbi, ok := info["go_buildinfo"].(map[string]any); ok {
			goVer = gbi["go_version"]
		}
	}
	summary := map[string]any{
		"total_types":                       len(tbl.types),
		"by_kind":                           byKind,
		"named_types":                       namedTotal,
		"total_packages":                    len(pkgs),
		"target_packages":                   len(packagesJSON),
		"target_named_types":                totNamedTarget,
		"target_anonymous_types":            totAnon,
		"target_structs":                    totStruct,
		"target_interfaces":                 totIface,
		"target_other_named":                totNamedTarget - (totStruct + totIface - totAnon),
		"target_struct_fields":              totFields,
		"target_methods":                    totMethods,
		"go_files_written":                  filesWritten,
		"raw_candidates":                    tbl.rawC,
		"pruned_candidates":                 tbl.pruned,
		"overlapping_candidates":            tbl.ovlaps,
		"methods_resolved_to_jetski_symbol": symTotal,
		"methods_symbol_name_matches":       symMatch,
	}
	result := map[string]any{
		"meta": map[string]any{
			"generator":  "cli/tools/agy-analyzer recover-gotypes",
			"binary":     binaryPath,
			"version":    agyVer,
			"sha256":     binSHA,
			"go_version": goVer,
			"go_type_section": map[string]any{
				"vmaddr":     fmt.Sprintf("0x%x", tbl.gtVA),
				"fileoff":    tbl.gtOff,
				"size":       tbl.gtSize,
				"end_vmaddr": fmt.Sprintf("0x%x", tbl.gtEnd),
			},
			"text_vmaddr": fmt.Sprintf("0x%x", tbl.textVA),
		},
		"summary":             summary,
		"kind_counts":         byKind,
		"package_type_counts": allPkgCounts,
		"packages":            packagesJSON,
		"type_index":          typeIndex,
		"types":               detail,
		"va_to_type":          vaToType,
	}
	outJSON := filepath.Join(cliRoot, "metadata", "recovered-gotypes.json")
	jb, err := json.Marshal(result)
	if err != nil {
		return err
	}
	if err := os.WriteFile(outJSON, jb, 0o644); err != nil {
		return err
	}
	sb, _ := json.MarshalIndent(summary, "", "  ")
	fmt.Println(string(sb))
	fmt.Printf("[done] wrote %s (%.1f MB) and %d Go files in %.1fs\n", outJSON, float64(len(jb))/1e6, filesWritten, time.Since(t0).Seconds())
	return nil
}
