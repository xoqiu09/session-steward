package steward

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestMakeGoBuildUsesLightweightTag(t *testing.T) {
	for _, tool := range []string{"git", "make"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is required: %v", tool, err)
		}
	}
	makefile, err := filepath.Abs("Makefile")
	if err != nil {
		t.Fatal(err)
	}
	// Any leaked Git writes must land in disposable test data.
	caller := t.TempDir()
	callerGitDir := filepath.Join(caller, "caller.git")
	t.Setenv("GIT_DIR", callerGitDir)
	t.Setenv("GIT_WORK_TREE", caller)
	t.Setenv("GIT_INDEX_FILE", filepath.Join(caller, "caller.index"))
	repo := t.TempDir()
	var env []string
	for _, value := range os.Environ() {
		name, _, _ := strings.Cut(value, "=")
		if strings.HasPrefix(name, "GIT_") || name == "BUILD_COMMIT" || name == "MAKEFLAGS" {
			continue
		}
		env = append(env, value)
	}
	env = append(env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1")
	for _, args := range [][]string{
		{"init", "-q", "--template="},
		{"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture", "--allow-empty"},
		{"tag", "v0.0.1"},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		cmd.Env = env
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, output)
		}
	}
	if _, err := os.Lstat(callerGitDir); !os.IsNotExist(err) {
		t.Fatalf("fixture setup should leave the inherited GIT_DIR absent, got stat error %v", err)
	}
	cmd := exec.Command("make", "-f", makefile, "-n", "go")
	cmd.Dir = repo
	cmd.Env = env
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("make -n go: %v\n%s", err, output)
	}
	if !strings.Contains(string(output), `-ldflags "-X main.BuildCommit=v0.0.1"`) {
		t.Fatalf("expected go build to use the lightweight tag v0.0.1, got:\n%s", output)
	}
}
