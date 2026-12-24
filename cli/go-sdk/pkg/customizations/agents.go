package customizations

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// AgentInfo describes a discovered built-in or custom agent definition.
type AgentInfo struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"`
	Path        string `json:"path,omitempty"`
}

// DiscoverAgents scans each directory recursively for *.md agent definitions and parses YAML frontmatter.
// Missing directories are skipped without error.
func DiscoverAgents(dirs ...string) ([]AgentInfo, error) {
	var agents []AgentInfo
	seen := make(map[string]bool)

	for _, root := range dirs {
		if strings.TrimSpace(root) == "" {
			continue
		}
		if _, err := os.Stat(root); os.IsNotExist(err) {
			continue
		}

		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if d.IsDir() || !strings.HasSuffix(strings.ToLower(d.Name()), ".md") {
				return nil
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return fmt.Errorf("customizations: read %s: %w", path, err)
			}
			fm, _ := parseFrontmatter(string(data))
			name := strings.TrimSpace(fm["name"])
			if name == "" {
				name = strings.TrimSuffix(d.Name(), filepath.Ext(d.Name()))
			}
			if seen[name] {
				return nil
			}
			seen[name] = true
			agents = append(agents, AgentInfo{
				Name:        name,
				Description: strings.TrimSpace(fm["description"]),
				Source:      "custom",
				Path:        path,
			})
			return nil
		})
		if err != nil {
			return nil, fmt.Errorf("customizations: walk agents %s: %w", root, err)
		}
	}

	sort.Slice(agents, func(i, j int) bool {
		return agents[i].Name < agents[j].Name
	})
	return agents, nil
}
