package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type cgEdgeKey struct {
	caller int
	callee int // >= 0: func index; < 0: encoded stub/unresolved
	isStub bool
	target uint64
}

func runCallgraph(binaryPath, cliRoot, outOverride string) error {
	t0 := time.Now()
	img, err := OpenMachO(binaryPath)
	if err != nil {
		return err
	}
	pcl, err := ParsePclntab(img)
	if err != nil {
		return err
	}
	n := int(pcl.Header.NFunc)
	scope := make([]bool, n)
	scopeCount := 0
	for i := 0; i < n; i++ {
		if isJetskiName(pcl.Name(i)) {
			scope[i] = true
			scopeCount++
		}
	}
	textLo := pcl.TextVA
	textHi := pcl.TextVA + pcl.TextSize
	stubSec, hasStubs := img.Sections["__TEXT.__stubs"]

	type edgeCount struct{ bl, tail int }
	edges := make(map[cgEdgeKey]*edgeCount, 200000)
	unresTargets := make(map[uint64]int)
	var callSites, resolved, unresolved int
	var scanned uint64

	for ci := 0; ci < n; ci++ {
		if !scope[ci] {
			continue
		}
		lo, hi := pcl.EntryVA[ci], pcl.EntryVA[ci+1]
		if lo < textLo || hi > textHi || hi <= lo {
			continue
		}
		foff := pcl.TextOff + (lo - textLo)
		span := hi - lo
		scanned += span
		code := img.Data[foff : foff+span]
		for off := uint64(0); off+4 <= span; off += 4 {
			insn := binary.LittleEndian.Uint32(code[off:])
			top := insn & 0xfc000000
			if top != 0x94000000 && top != 0x14000000 {
				continue
			}
			imm := int64(insn & 0x03ffffff)
			if imm&0x02000000 != 0 {
				imm -= 0x04000000
			}
			target := uint64(int64(lo+off) + imm*4)
			ti, ok := pcl.IndexOfEntry(target)
			if top == 0x94000000 { // bl
				callSites++
				var k cgEdgeKey
				if ok {
					k = cgEdgeKey{caller: ci, callee: ti}
					resolved++
				} else if hasStubs && target >= stubSec.vmAddrU && target < stubSec.vmAddrU+stubSec.Size {
					k = cgEdgeKey{caller: ci, callee: -1, isStub: true, target: target}
				} else {
					k = cgEdgeKey{caller: ci, callee: -2, target: target}
					unresolved++
					unresTargets[target]++
				}
				ec := edges[k]
				if ec == nil {
					ec = &edgeCount{}
					edges[k] = ec
				}
				ec.bl++
			} else if ok && ti != ci { // tail-call b to another func entry
				k := cgEdgeKey{caller: ci, callee: ti}
				ec := edges[k]
				if ec == nil {
					ec = &edgeCount{}
					edges[k] = ec
				}
				ec.tail++
			}
		}
	}

	// Build nodes and packages tables
	type nodeKey struct {
		funcIdx int
		kind    byte // 'f' func, 's' stub, 'u' unres
		va      uint64
	}
	nodeIDs := make(map[nodeKey]int, 80000)
	var nodesOut [][5]any
	var nodeScope []byte
	var nodePkgID []int
	var nodeShort []string
	var pkgs []string
	pkgIDs := make(map[string]int)

	getNodeID := func(nk nodeKey) int {
		if id, ok := nodeIDs[nk]; ok {
			return id
		}
		var pkg, short string
		var va, sz uint64
		var sf byte
		if nk.kind == 's' {
			pkg = "<stubs>"
			short = fmt.Sprintf("0x%x", nk.va)
			va = nk.va
			sf = 'x'
		} else if nk.kind == 'u' {
			pkg = "<unresolved>"
			short = fmt.Sprintf("0x%x", nk.va)
			va = nk.va
			sf = 'x'
		} else {
			full := pcl.Name(nk.funcIdx)
			pkg, short = splitFuncName(full)
			if short == "" {
				pkg, short = "", full
			}
			va = pcl.EntryVA[nk.funcIdx]
			sz = pcl.Size(nk.funcIdx)
			if scope[nk.funcIdx] {
				sf = 'j'
			} else {
				sf = 'x'
			}
		}
		pid, ok := pkgIDs[pkg]
		if !ok {
			pid = len(pkgs)
			pkgIDs[pkg] = pid
			pkgs = append(pkgs, pkg)
		}
		nid := len(nodesOut)
		nodeIDs[nk] = nid
		nodesOut = append(nodesOut, [5]any{pid, short, va, sz, string(sf)})
		nodeScope = append(nodeScope, sf)
		nodePkgID = append(nodePkgID, pid)
		nodeShort = append(nodeShort, short)
		return nid
	}

	keys := make([]cgEdgeKey, 0, len(edges))
	for k := range edges {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].caller != keys[j].caller {
			return keys[i].caller < keys[j].caller
		}
		if keys[i].callee != keys[j].callee {
			return keys[i].callee < keys[j].callee
		}
		return keys[i].target < keys[j].target
	})

	edgeList := make([][]int, 0, len(keys))
	fanOut := make(map[int]int)
	fanIn := make(map[int]int)
	type peKey struct{ a, b int }
	pkgEdges := make(map[peKey]int)
	j2j, j2x := 0, 0

	for _, k := range keys {
		ec := edges[k]
		a := getNodeID(nodeKey{funcIdx: k.caller, kind: 'f'})
		var bk nodeKey
		if k.callee >= 0 {
			bk = nodeKey{funcIdx: k.callee, kind: 'f'}
		} else if k.isStub {
			bk = nodeKey{kind: 's', va: k.target}
		} else {
			bk = nodeKey{kind: 'u', va: k.target}
		}
		b := getNodeID(bk)
		if ec.bl > 0 && ec.tail > 0 {
			edgeList = append(edgeList, []int{a, b, ec.bl, ec.tail})
		} else if ec.bl > 0 {
			edgeList = append(edgeList, []int{a, b, ec.bl})
		} else if ec.tail > 0 {
			edgeList = append(edgeList, []int{a, b, 0, ec.tail})
		} else {
			continue
		}
		cnt := ec.bl + ec.tail
		fanOut[a] += 1
		fanIn[b] += 1
		pkgEdges[peKey{nodePkgID[a], nodePkgID[b]}] += cnt
		if nodeScope[b] == 'j' {
			j2j++
		} else {
			j2x++
		}
	}

	fullName := func(nid int) string {
		pkg := pkgs[nodePkgID[nid]]
		sh := nodeShort[nid]
		if pkg != "" && sh != "" && !strings.HasPrefix(pkg, "<") {
			return pkg + "." + sh
		}
		return pkg + sh
	}
	topFan := func(m map[int]int, k int) [][2]any {
		type kv struct{ id, c int }
		arr := make([]kv, 0, len(m))
		for id, c := range m {
			arr = append(arr, kv{id, c})
		}
		sort.Slice(arr, func(i, j int) bool {
			if arr[i].c != arr[j].c {
				return arr[i].c > arr[j].c
			}
			return arr[i].id < arr[j].id
		})
		if len(arr) > k {
			arr = arr[:k]
		}
		out := make([][2]any, len(arr))
		for i, kv := range arr {
			out[i] = [2]any{fullName(kv.id), kv.c}
		}
		return out
	}

	type peOut struct {
		From  string `json:"from"`
		To    string `json:"to"`
		Calls int    `json:"calls"`
	}
	peList := make([]peOut, 0, len(pkgEdges))
	for k, c := range pkgEdges {
		peList = append(peList, peOut{From: pkgs[k.a], To: pkgs[k.b], Calls: c})
	}
	sort.Slice(peList, func(i, j int) bool {
		if peList[i].Calls != peList[j].Calls {
			return peList[i].Calls > peList[j].Calls
		}
		if peList[i].From != peList[j].From {
			return peList[i].From < peList[j].From
		}
		return peList[i].To < peList[j].To
	})

	pkgSummary := make(map[string]map[string]int, len(pkgs))
	for nid := range nodesOut {
		pname := pkgs[nodePkgID[nid]]
		s := pkgSummary[pname]
		if s == nil {
			s = map[string]int{"nodes": 0, "out_edges": 0, "in_edges": 0}
			pkgSummary[pname] = s
		}
		s["nodes"]++
		s["out_edges"] += fanOut[nid]
		s["in_edges"] += fanIn[nid]
	}

	type ut struct {
		va uint64
		c  int
	}
	var utList []ut
	for va, c := range unresTargets {
		utList = append(utList, ut{va, c})
	}
	sort.Slice(utList, func(i, j int) bool {
		if utList[i].c != utList[j].c {
			return utList[i].c > utList[j].c
		}
		return utList[i].va < utList[j].va
	})
	if len(utList) > 20 {
		utList = utList[:20]
	}
	unresJSON := make([][2]any, len(utList))
	for i, u := range utList {
		unresJSON[i] = [2]any{fmt.Sprintf("0x%x", u.va), u.c}
	}

	stats := map[string]any{
		"binary_functions_total":   n,
		"scope_functions_jetski":   scopeCount,
		"scanned_code_bytes":       scanned,
		"call_sites_bl":            callSites,
		"call_sites_resolved":      resolved,
		"call_sites_unresolved":    unresolved,
		"unique_edges":             len(edgeList),
		"edges_jetski_to_jetski":   j2j,
		"edges_jetski_to_external": j2x,
		"nodes":                    len(nodesOut),
		"packages":                 len(pkgs),
		"build_seconds":            float64(int(time.Since(t0).Seconds()*100)) / 100,
	}

	outPath := outOverride
	if outPath == "" {
		outPath = filepath.Join(cliRoot, "metadata", "callgraph-summary.json")
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return err
	}
	var buf bytes.Buffer
	w := func(s string) { buf.WriteString(s) }
	writeCompact := func(v any) {
		b, _ := json.Marshal(v)
		buf.Write(b)
	}
	w("{\n")
	w(`"schema":1,` + "\n")
	w(`"generator":"cli/tools/agy-analyzer callgraph",` + "\n")
	w(`"binary":`)
	writeCompact(map[string]any{"path": binaryPath, "size": len(img.Data), "nfunc": n, "text_va": fmt.Sprintf("0x%x", pcl.TextVA)})
	w(",\n")
	w(`"scope":"callers = functions whose name contains 'jetski' or 'antigravity'; callees = any function (runtime/stdlib/3rd-party included)",` + "\n")
	w(`"format":{"packages":"package import path table (index = pkg id)","nodes":"[pkg_id, short_name, va, size, scope('j' jetski | 'x' external)]","edges":"[caller_node, callee_node, bl_call_sites, tail_branches?]"},` + "\n")
	w(`"stats":`)
	writeCompact(stats)
	w(",\n")
	w(`"top_fan_out":`)
	writeCompact(topFan(fanOut, 40))
	w(",\n")
	w(`"top_fan_in":`)
	writeCompact(topFan(fanIn, 40))
	w(",\n")
	w(`"package_edges":`)
	writeCompact(peList)
	w(",\n")
	w(`"package_summary":`)
	writeCompact(pkgSummary)
	w(",\n")
	w(`"unresolved_targets":`)
	writeCompact(unresJSON)
	w(",\n")
	w("\"packages\":[\n")
	for i, p := range pkgs {
		writeCompact(p)
		if i+1 < len(pkgs) {
			w(",\n")
		}
	}
	w("\n],\n\"nodes\":[\n")
	for i, nd := range nodesOut {
		writeCompact(nd)
		if i+1 < len(nodesOut) {
			w(",\n")
		}
	}
	w("\n],\n\"edges\":[\n")
	for i, e := range edgeList {
		writeCompact(e)
		if i+1 < len(edgeList) {
			w(",\n")
		}
	}
	w("\n]\n}\n")

	if err := os.WriteFile(outPath, buf.Bytes(), 0o644); err != nil {
		return err
	}
	fmt.Printf("wrote %s (%.1f MB): %d nodes, %d edges, %d bl sites (%d resolved, %d unresolved), %d jetski functions\n",
		outPath, float64(buf.Len())/1e6, len(nodesOut), len(edgeList), callSites, resolved, unresolved, scopeCount)
	return nil
}

// ---------------------------------------------------------------------------
// decompile <sym|0xVA> using /usr/bin/objdump + gopclntab line/string/call annotation
// ---------------------------------------------------------------------------

var reObjInsn = regexp.MustCompile(`^\s*([0-9a-f]+):\s+([0-9a-f]{8})\s+(\S+)\s*(.*)$`)
var reHex = regexp.MustCompile(`0x([0-9a-f]+)`)

func runDecompile(binaryPath, cliRoot, query string, limit int, pseudoOnly bool) error {
	img, err := OpenMachO(binaryPath)
	if err != nil {
		return err
	}
	pcl, err := ParsePclntab(img)
	if err != nil {
		return err
	}
	var hits []int
	q := strings.TrimSpace(query)
	if strings.HasPrefix(q, "0x") || strings.HasPrefix(q, "0X") {
		if va, err := strconv.ParseUint(q[2:], 16, 64); err == nil {
			if idx, ok := pcl.IndexContaining(va); ok {
				hits = []int{idx}
			}
		}
	} else {
		ql := strings.ToLower(q)
		type match struct {
			exact, cs, j, idx int
		}
		var ms []match
		for i := 0; i < int(pcl.Header.NFunc); i++ {
			nm := pcl.Name(i)
			cs := -1
			if strings.Contains(nm, q) {
				cs = 0
			} else if strings.Contains(strings.ToLower(nm), ql) {
				cs = 1
			} else {
				continue
			}
			ex := 1
			if nm == q || strings.HasSuffix(nm, "."+q) {
				ex = 0
			}
			jj := 1
			if isJetskiName(nm) {
				jj = 0
			}
			ms = append(ms, match{ex, cs, jj, i})
		}
		sort.Slice(ms, func(i, j int) bool {
			if ms[i].exact != ms[j].exact {
				return ms[i].exact < ms[j].exact
			}
			if ms[i].cs != ms[j].cs {
				return ms[i].cs < ms[j].cs
			}
			if ms[i].j != ms[j].j {
				return ms[i].j < ms[j].j
			}
			return ms[i].idx < ms[j].idx
		})
		for _, m := range ms {
			hits = append(hits, m.idx)
		}
	}
	if len(hits) == 0 {
		return fmt.Errorf("no function matches %q", query)
	}
	fmt.Printf("# agy-analyzer decompile  binary=%s  funcs=%d  text=0x%x  types=[0x%x,0x%x)  gofunc=0x%x\n",
		binaryPath, pcl.Header.NFunc, pcl.TextVA, pcl.TypesVA, pcl.EtypesVA, pcl.GoFuncVA)
	fmt.Printf("# %d function(s) match %q; dumping %d\n", len(hits), query, minInt(limit, len(hits)))
	for i := 0; i < len(hits) && i < limit; i++ {
		fidx := hits[i]
		lo, hi := pcl.EntryVA[fidx], pcl.EntryVA[fidx+1]
		sz := pcl.Size(fidx)
		r := pcl.Raw(fidx)
		fmt.Println(strings.Repeat("=", 96))
		fmt.Printf("FUNC   %s\n", pcl.Name(fidx))
		fmt.Printf("VA     0x%x..0x%x   size=%d B\n", lo, hi, sz)
		fmt.Printf("SOURCE %s:%d\n", pcl.FuncFile(fidx), r.StartLine)
		fmt.Println(strings.Repeat("=", 96))

		cmd := exec.Command("/usr/bin/objdump", "-d",
			fmt.Sprintf("--start-address=0x%x", lo),
			fmt.Sprintf("--stop-address=0x%x", hi), binaryPath)
		out, err := cmd.Output()
		if err != nil {
			return fmt.Errorf("objdump failed: %w", err)
		}
		regs := make(map[string]uint64)
		for _, line := range strings.Split(string(out), "\n") {
			m := reObjInsn.FindStringSubmatch(line)
			if m == nil {
				continue
			}
			va, _ := strconv.ParseUint(m[1], 16, 64)
			if va < lo || va >= hi {
				continue
			}
			mn, rest := m[3], m[4]
			if idx := strings.IndexByte(rest, '<'); idx >= 0 {
				rest = strings.TrimSpace(rest[:idx])
			}
			note := ""
			ops := strings.Split(rest, ",")
			for j := range ops {
				ops[j] = strings.TrimSpace(ops[j])
			}
			if mn == "adrp" && len(ops) == 2 {
				if hm := reHex.FindStringSubmatch(ops[1]); hm != nil {
					pg, _ := strconv.ParseUint(hm[1], 16, 64)
					regs[ops[0]] = pg
				}
			} else if mn == "add" && len(ops) == 3 && strings.HasPrefix(ops[2], "#") {
				if pg, ok := regs[ops[1]]; ok {
					if imm, err := strconv.ParseUint(strings.TrimPrefix(ops[2], "#"), 0, 64); err == nil {
						tva := pg + imm
						regs[ops[0]] = tva
						if sec := img.SectionOfVA(tva); sec == "__TEXT.__rodata" {
							if raw, ok2 := img.ReadVA(tva, 48); ok2 {
								end := 0
								for end < len(raw) && raw[end] >= 0x20 && raw[end] < 0x7f {
									end++
								}
								if end > 0 {
									note = fmt.Sprintf("// string~ %q", string(raw[:end]))
								}
							}
						} else if sec != "" {
							note = fmt.Sprintf("// %s@0x%x", sec, tva)
						}
					}
				}
			} else if (mn == "bl" || mn == "b") && len(ops) >= 1 {
				if hm := reHex.FindStringSubmatch(ops[0]); hm != nil {
					tgt, _ := strconv.ParseUint(hm[1], 16, 64)
					if ti, ok := pcl.IndexOfEntry(tgt); ok {
						note = fmt.Sprintf("// -> %s", pcl.Name(ti))
					} else if tgt < lo || tgt >= hi {
						note = fmt.Sprintf("// -> 0x%x", tgt)
					}
				}
			}
			if pseudoOnly {
				if note != "" {
					fmt.Printf("  0x%x  %s\n", va, note)
				}
			} else if note != "" {
				fmt.Printf("  0x%x  %-7s %-36s %s\n", va, mn, rest, note)
			} else {
				fmt.Printf("  0x%x  %-7s %s\n", va, mn, rest)
			}
		}
	}
	return nil
}
