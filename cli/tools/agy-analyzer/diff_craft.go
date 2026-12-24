package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

func readJSONMap(path string) map[string]any {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var m map[string]any
	if json.Unmarshal(b, &m) != nil {
		return nil
	}
	return m
}

func readLines(path string) []string {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var out []string
	for _, ln := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if ln != "" {
			out = append(out, ln)
		}
	}
	return out
}

func setDiff(oldList, newList []string) (added, removed []string) {
	om := make(map[string]bool, len(oldList))
	nm := make(map[string]bool, len(newList))
	for _, s := range oldList {
		om[s] = true
	}
	for _, s := range newList {
		nm[s] = true
	}
	added = make([]string, 0)
	removed = make([]string, 0)
	for s := range nm {
		if !om[s] {
			added = append(added, s)
		}
	}
	for s := range om {
		if !nm[s] {
			removed = append(removed, s)
		}
	}
	sort.Strings(added)
	sort.Strings(removed)
	return added, removed
}

func jsonFloat(m map[string]any, key string) float64 {
	if m == nil {
		return 0
	}
	if v, ok := m[key].(float64); ok {
		return v
	}
	return 0
}

func runDiff(oldDir, newDir, outOverride string) error {
	oldInfo := readJSONMap(filepath.Join(oldDir, "bin", "agy-info.json"))
	newInfo := readJSONMap(filepath.Join(newDir, "bin", "agy-info.json"))
	oldPkg := readJSONMap(filepath.Join(oldDir, "metadata", "jetski-packages.json"))
	newPkg := readJSONMap(filepath.Join(newDir, "metadata", "jetski-packages.json"))
	oldSvc := readJSONMap(filepath.Join(oldDir, "metadata", "proto-services.json"))
	newSvc := readJSONMap(filepath.Join(newDir, "metadata", "proto-services.json"))
	oldProto := readJSONMap(filepath.Join(oldDir, "metadata", "recovered-protos.json"))
	newProto := readJSONMap(filepath.Join(newDir, "metadata", "recovered-protos.json"))
	oldGT := readJSONMap(filepath.Join(oldDir, "metadata", "recovered-gotypes.json"))
	newGT := readJSONMap(filepath.Join(newDir, "metadata", "recovered-gotypes.json"))
	oldCG := readJSONMap(filepath.Join(oldDir, "metadata", "callgraph-summary.json"))
	newCG := readJSONMap(filepath.Join(newDir, "metadata", "callgraph-summary.json"))
	oldCLI := readJSONMap(filepath.Join(oldDir, "metadata", "cli-commands.json"))
	newCLI := readJSONMap(filepath.Join(newDir, "metadata", "cli-commands.json"))
	oldMan := readJSONMap(filepath.Join(oldDir, "metadata", "embedded-manifest.json"))
	newMan := readJSONMap(filepath.Join(newDir, "metadata", "embedded-manifest.json"))
	oldMachO := readJSONMap(filepath.Join(oldDir, "metadata", "macho-segments.json"))
	newMachO := readJSONMap(filepath.Join(newDir, "metadata", "macho-segments.json"))

	oldFiles := readLines(filepath.Join(oldDir, "metadata", "jetski-files.txt"))
	newFiles := readLines(filepath.Join(newDir, "metadata", "jetski-files.txt"))
	addedFiles, removedFiles := setDiff(oldFiles, newFiles)

	extractNames := func(m map[string]any, arrKey, itemKey string) []string {
		if m == nil {
			return nil
		}
		arr, _ := m[arrKey].([]any)
		var out []string
		for _, it := range arr {
			if im, ok := it.(map[string]any); ok {
				if s, ok2 := im[itemKey].(string); ok2 {
					out = append(out, s)
				}
			}
		}
		return out
	}

	addedPkgs, removedPkgs := setDiff(
		extractNames(oldPkg, "packages", "package"),
		extractNames(newPkg, "packages", "package"),
	)
	addedSvcs, removedSvcs := setDiff(
		extractNames(oldSvc, "services", "full_name"),
		extractNames(newSvc, "services", "full_name"),
	)
	addedProtos, removedProtos := setDiff(
		extractNames(oldProto, "protos", "proto_path"),
		extractNames(newProto, "protos", "proto_path"),
	)

	mapKeys := func(m map[string]any, key string) []string {
		if m == nil {
			return nil
		}
		sub, _ := m[key].(map[string]any)
		out := make([]string, 0, len(sub))
		for k := range sub {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}
	addedCLI, removedCLI := setDiff(mapKeys(oldCLI, "subcommands"), mapKeys(newCLI, "subcommands"))

	segSizes := func(m map[string]any) map[string]float64 {
		res := make(map[string]float64)
		if m == nil {
			return res
		}
		arr, _ := m["segments"].([]any)
		for _, it := range arr {
			if im, ok := it.(map[string]any); ok {
				nm, _ := im["segname"].(string)
				res[nm] = jsonFloat(im, "filesize")
			}
		}
		return res
	}
	oldSeg := segSizes(oldMachO)
	newSeg := segSizes(newMachO)
	segDiff := make(map[string]any)
	for k, nv := range newSeg {
		ov := oldSeg[k]
		segDiff[k] = map[string]any{"old_bytes": int64(ov), "new_bytes": int64(nv), "delta_bytes": int64(nv - ov)}
	}

	embeddedDiff := make(map[string]any)
	for _, cat := range []string{"embed_fs", "zips", "targz"} {
		oldSub, _ := oldMan[cat].(map[string]any)
		newSub, _ := newMan[cat].(map[string]any)
		catDiff := make(map[string]any)
		seen := make(map[string]bool)
		for k := range oldSub {
			seen[k] = true
		}
		for k := range newSub {
			seen[k] = true
		}
		for k := range seen {
			om, _ := oldSub[k].(map[string]any)
			nm, _ := newSub[k].(map[string]any)
			of := int(jsonFloat(om, "files"))
			nf := int(jsonFloat(nm, "files"))
			catDiff[k] = map[string]any{"old_files": of, "new_files": nf, "delta_files": nf - of}
		}
		embeddedDiff[cat] = catDiff
	}

	oldPSum, _ := oldProto["summary"].(map[string]any)
	newPSum, _ := newProto["summary"].(map[string]any)
	oldGTSum, _ := oldGT["summary"].(map[string]any)
	newGTSum, _ := newGT["summary"].(map[string]any)
	oldCGStat, _ := oldCG["stats"].(map[string]any)
	newCGStat, _ := newCG["stats"].(map[string]any)

	oldSize := int64(jsonFloat(oldInfo, "size_bytes"))
	newSize := int64(jsonFloat(newInfo, "size_bytes"))

	metric := func(o, n float64) map[string]any {
		return map[string]any{"old": int64(o), "new": int64(n), "delta": int64(n - o)}
	}

	diffDoc := map[string]any{
		"from_version": oldInfo["version"],
		"to_version":   newInfo["version"],
		"from_sha256":  oldInfo["sha256"],
		"to_sha256":    newInfo["sha256"],
		"binary_size":  map[string]any{"old_bytes": oldSize, "new_bytes": newSize, "delta_bytes": newSize - oldSize},
		"segments":     segDiff,
		"metrics": map[string]any{
			"total_go_files":      metric(jsonFloat(oldPkg, "total_go_files"), jsonFloat(newPkg, "total_go_files")),
			"jetski_files":        metric(jsonFloat(oldPkg, "jetski_file_count"), jsonFloat(newPkg, "jetski_file_count")),
			"cli_files":           metric(jsonFloat(oldPkg, "cli_file_count"), jsonFloat(newPkg, "cli_file_count")),
			"jetski_funcs":        metric(jsonFloat(oldPkg, "jetski_func_count"), jsonFloat(newPkg, "jetski_func_count")),
			"jetski_packages":     metric(jsonFloat(oldPkg, "package_count"), jsonFloat(newPkg, "package_count")),
			"proto_services":      metric(jsonFloat(oldSvc, "service_count"), jsonFloat(newSvc, "service_count")),
			"recovered_protos":    metric(jsonFloat(oldPSum, "total_protos"), jsonFloat(newPSum, "total_protos")),
			"gotypes_total":       metric(jsonFloat(oldGTSum, "total_types"), jsonFloat(newGTSum, "total_types")),
			"gotypes_files":       metric(jsonFloat(oldGTSum, "go_files_written"), jsonFloat(newGTSum, "go_files_written")),
			"callgraph_nodes":     metric(jsonFloat(oldCGStat, "nodes"), jsonFloat(newCGStat, "nodes")),
			"callgraph_edges":     metric(jsonFloat(oldCGStat, "unique_edges"), jsonFloat(newCGStat, "unique_edges")),
			"cli_subcommands":     metric(float64(len(mapKeys(oldCLI, "subcommands"))), float64(len(mapKeys(newCLI, "subcommands")))),
		},
		"embedded_diff":    embeddedDiff,
		"packages":         map[string]any{"added_count": len(addedPkgs), "removed_count": len(removedPkgs), "added": addedPkgs, "removed": removedPkgs},
		"rpc_services":     map[string]any{"added_count": len(addedSvcs), "removed_count": len(removedSvcs), "added": addedSvcs, "removed": removedSvcs},
		"recovered_protos": map[string]any{"added_count": len(addedProtos), "removed_count": len(removedProtos), "added": addedProtos, "removed": removedProtos},
		"cli_subcommands":  map[string]any{"added": addedCLI, "removed": removedCLI},
		"jetski_files":     map[string]any{"added_count": len(addedFiles), "removed_count": len(removedFiles), "added": addedFiles, "removed": removedFiles},
	}

	outPath := outOverride
	if outPath == "" {
		outPath = filepath.Join(newDir, "metadata", "diff-1.5.10-to-1.6.4.json")
	}
	if err := writeJSONFile(outPath, diffDoc); err != nil {
		return err
	}
	sb, _ := json.MarshalIndent(diffDoc["metrics"], "", "  ")
	fmt.Printf("wrote %s\n%s\n", outPath, string(sb))
	return nil
}

func runCraftReport(cliRoot, outOverride string) error {
	load := func(p string) map[string]any {
		return readJSONMap(p)
	}
	otoolL := load("/tmp/craft_otool_L.json")
	otooll := load("/tmp/craft_otool_l.json")
	nmOut := load("/tmp/craft_nm.json")
	jsMap := load("/tmp/craft_js_app_map.json")

	report := map[string]any{
		"tool":                "craft_anything",
		"version":             "0.8.0",
		"implementation":      "pure-cheng",
		"target_binary":       DefaultBinary,
		"target_version":      "1.6.4",
		"target_size_bytes":   315470000,
		"target_sha256":       "13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926",
		"allow_listed_tools": map[string]any{
			"native_objdump_run_otool_L": otoolL,
			"native_objdump_run_otool_l": otooll,
			"native_objdump_run_nm_n":    nmOut,
			"js_app_map_web_bundle":      jsMap,
		},
		"bugs_and_gaps_observed": []string{
			"Tool IDs native_otool_run, native_strings_run, and native_nm_run are not registered in craft_anything 0.8.0; native_objdump_run is the actual wrapper tool.",
			"native_objdump_run with tool='strings' fails with 'tool_not_allowed: strings' even though its tool description advertises objdump/nm/otool/strings.",
			"Built-in file-reading tools (apple_macho_show, native_go_binary_show, native_layout_show, native_library_calls_list, native_strings_find, core_target_triage) all return file_error 'Failed reading file: /Users/mac/.local/bin/agy' on the 315,470,000-byte (301 MiB) binary.",
		},
	}
	outPath := outOverride
	if outPath == "" {
		outPath = filepath.Join(cliRoot, "metadata", "craft-anything-agy-1.6.4.json")
	}
	if err := writeJSONFile(outPath, report); err != nil {
		return err
	}
	fmt.Printf("wrote %s\n", outPath)
	return nil
}
