package main

import (
	"flag"
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	cmd := os.Args[1]
	args := os.Args[2:]

	var err error
	switch cmd {
	case "extract":
		fs := flag.NewFlagSet("extract", flag.ExitOnError)
		input := fs.String("input", DefaultBinary, "Path to agy Mach-O binary")
		out := fs.String("out", DefaultCliRoot, "Target cli/ directory")
		fs.Parse(args)
		err = runExtract(*input, *out)
	case "recover-protos":
		fs := flag.NewFlagSet("recover-protos", flag.ExitOnError)
		binary := fs.String("binary", DefaultBinary, "Path to agy Mach-O binary")
		cliRoot := fs.String("cli-root", DefaultCliRoot, "Target cli/ directory")
		verbose := fs.Bool("verbose", false, "Verbose output")
		fs.Parse(args)
		err = runRecoverProtos(*binary, *cliRoot, *verbose)
	case "recover-gotypes":
		fs := flag.NewFlagSet("recover-gotypes", flag.ExitOnError)
		binary := fs.String("binary", DefaultBinary, "Path to agy Mach-O binary")
		cliRoot := fs.String("cli-root", DefaultCliRoot, "Target cli/ directory")
		stats := fs.Bool("stats", false, "Scan and print statistics only")
		dump := fs.String("dump", "", "Dump matching structs/interfaces")
		allPkgs := fs.Bool("all-packages", false, "Emit Go files for all packages")
		fs.Parse(args)
		err = runRecoverGoTypes(*binary, *cliRoot, *stats, *dump, *allPkgs)
	case "callgraph":
		fs := flag.NewFlagSet("callgraph", flag.ExitOnError)
		binary := fs.String("binary", DefaultBinary, "Path to agy Mach-O binary")
		cliRoot := fs.String("cli-root", DefaultCliRoot, "Target cli/ directory")
		out := fs.String("out", "", "Override callgraph output path")
		fs.Parse(args)
		err = runCallgraph(*binary, *cliRoot, *out)
	case "decompile":
		fs := flag.NewFlagSet("decompile", flag.ExitOnError)
		binary := fs.String("binary", DefaultBinary, "Path to agy Mach-O binary")
		cliRoot := fs.String("cli-root", DefaultCliRoot, "Target cli/ directory")
		limit := fs.Int("limit", 3, "Max functions to dump")
		pseudoOnly := fs.Bool("pseudo-only", false, "Omit raw asm column")
		fs.Parse(args)
		if fs.NArg() < 1 {
			fmt.Fprintln(os.Stderr, "usage: agy-analyzer decompile [--binary P] [--cli-root D] [--limit N] [--pseudo-only] <sym|0xVA>")
			os.Exit(2)
		}
		err = runDecompile(*binary, *cliRoot, fs.Arg(0), *limit, *pseudoOnly)
	case "diff":
		fs := flag.NewFlagSet("diff", flag.ExitOnError)
		oldDir := fs.String("old", "/tmp/agy_1510_snap", "Old version snapshot directory")
		newDir := fs.String("new", DefaultCliRoot, "New version cli/ directory")
		out := fs.String("out", "", "Output JSON path (default: <new>/metadata/diff-1.5.10-to-1.6.4.json)")
		fs.Parse(args)
		err = runDiff(*oldDir, *newDir, *out)
	case "craft-report":
		fs := flag.NewFlagSet("craft-report", flag.ExitOnError)
		cliRoot := fs.String("cli-root", DefaultCliRoot, "Target cli/ directory")
		out := fs.String("out", "", "Output JSON path (default: <cli-root>/metadata/craft-anything-agy-1.6.4.json)")
		fs.Parse(args)
		err = runCraftReport(*cliRoot, *out)
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR (%s): %v\n", cmd, err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "Usage: agy-analyzer <extract|recover-protos|recover-gotypes|callgraph|decompile|diff|craft-report> [flags]")
}
