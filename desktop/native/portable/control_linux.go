package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type x11Desktop struct{}

func init() { backend = x11Desktop{} }

var localDisplay = regexp.MustCompile(`^:\d+(?:\.\d+)?$`)
var windowID = regexp.MustCompile(`^0x[0-9a-fA-F]+$`)
var localSession = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Commands and options are fixed by this package. Literal typed text travels over a pipe.
func utility(name, input string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/"+name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	for _, key := range []string{"HOME", "USER", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "LANG", "LC_CTYPE", "XDG_CURRENT_DESKTOP"} {
		if value, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	cmd.Stdin = strings.NewReader(input)
	data, err := cmd.Output()
	return strings.TrimSpace(string(data)), err
}
func fields(data string) map[string]string {
	result := make(map[string]string)
	for _, line := range strings.Split(data, "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			result[k] = v
		}
	}
	return result
}
func activeID() (string, error) {
	out, err := utility("xprop", "", "-root", "_NET_ACTIVE_WINDOW")
	parts := strings.Fields(out)
	if err != nil || len(parts) == 0 || !windowID.MatchString(parts[len(parts)-1]) {
		return "", unavailable
	}
	id := parts[len(parts)-1]
	value, err := strconv.ParseUint(id, 0, 32)
	if err != nil || value == 0 {
		return "", unavailable
	}
	return id, nil
}
func (x11Desktop) foreground() (state, error) {
	if os.Getenv("XDG_SESSION_TYPE") != "x11" || os.Getenv("WAYLAND_DISPLAY") != "" || !localDisplay.MatchString(os.Getenv("DISPLAY")) {
		return state{}, unavailable
	}
	session := os.Getenv("XDG_SESSION_ID")
	if session == "" {
		session = "self"
	}
	if !localSession.MatchString(session) {
		return state{}, unavailable
	}
	out, err := utility("loginctl", "", "show-session", session, "-p", "Type", "-p", "LockedHint", "-p", "Active", "-p", "Remote", "-p", "User", "-p", "Display")
	info := fields(out)
	if err != nil || info["Type"] != "x11" || info["LockedHint"] != "no" || info["Active"] != "yes" || info["Remote"] != "no" || info["User"] != strconv.Itoa(os.Getuid()) {
		return state{}, unavailable
	}
	if display := info["Display"]; display != "" && strings.TrimSuffix(display, ".0") != strings.TrimSuffix(os.Getenv("DISPLAY"), ".0") {
		return state{}, unavailable
	}
	id, err := activeID()
	if err != nil {
		return state{}, err
	}
	out, err = utility("xprop", "", "-id", id, "_NET_WM_PID")
	_, pidText, ok := strings.Cut(out, "=")
	if err != nil || !ok {
		return state{}, unavailable
	}
	pid, err := strconv.ParseUint(strings.TrimSpace(pidText), 10, 32)
	if err != nil || pid == 0 {
		return state{}, unavailable
	}
	process, err := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
	if err != nil {
		return state{}, unavailable
	}
	geometry, err := utility("xdotool", "", "getwindowgeometry", "--shell", id)
	if err != nil {
		return state{}, unavailable
	}
	values := fields(geometry)
	var f frame
	for key, destination := range map[string]*int{"X": &f.X, "Y": &f.Y, "WIDTH": &f.Width, "HEIGHT": &f.Height} {
		n, err := strconv.Atoi(values[key])
		if err != nil {
			return state{}, unavailable
		}
		*destination = n
	}
	return state{window: window{uint32(pid), id, f}, App: filepath.Base(process)}, nil
}
func focusInstalled(name string) error {
	windows, err := utility("wmctrl", "", "-lx")
	if err != nil {
		return err
	}
	for _, row := range strings.Split(windows, "\n") {
		items := strings.Fields(row)
		if len(items) < 4 || !windowID.MatchString(items[0]) {
			continue
		}
		for _, class := range strings.Split(items[2], ".") {
			if strings.EqualFold(class, name) {
				_, err = utility("wmctrl", "", "-ia", items[0])
				return err
			}
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	for _, dir := range []string{filepath.Join(home, ".local/share/applications"), "/usr/local/share/applications", "/usr/share/applications"} {
		files, _ := filepath.Glob(filepath.Join(dir, "*.desktop"))
		for _, file := range files {
			if matchesDesktopEntry(file, name) {
				_, err = utility("gio", "", "launch", file)
				return err
			}
		}
	}
	return missingApp
}
func matchesDesktopEntry(file, name string) bool {
	entry, err := os.Open(file)
	if err != nil {
		return false
	}
	defer entry.Close()
	scanner := bufio.NewScanner(entry)
	inSection, match, application := false, false, false
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "[") {
			inSection = line == "[Desktop Entry]"
			continue
		}
		if !inSection {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch k {
		case "Name":
			match = strings.EqualFold(v, name)
		case "Type":
			application = v == "Application"
		case "Terminal", "Hidden":
			if strings.EqualFold(v, "true") {
				return false
			}
		}
	}
	return scanner.Err() == nil && match && application
}
func onWindow(id string) bool {
	location, err := utility("xdotool", "", "getmouselocation", "--shell")
	if err != nil {
		return false
	}
	under, err := strconv.ParseUint(fields(location)["WINDOW"], 0, 32)
	expected, parseErr := strconv.ParseUint(id, 0, 32)
	return err == nil && parseErr == nil && under == expected
}
func (x11Desktop) perform(r request, s state) error {
	act := func(args ...string) error { _, err := utility("xdotool", "", args...); return err }
	move := func(x, y int) error { return act("mousemove", strconv.Itoa(x), strconv.Itoa(y)) }
	switch r.Type {
	case "open_app":
		return focusInstalled(r.Name)
	case "key":
		return act("key", "--clearmodifiers", strings.Join(shortcuts[r.Key], "+"))
	case "type":
		_, err := utility("xdotool", *r.Text, "type", "--clearmodifiers", "--delay", "0", "--file", "-")
		return err
	case "scroll":
		if !onWindow(s.ID) {
			return unavailable
		}
		button, count := "5", *r.Amount
		if count < 0 {
			button = "4"
			count = -count
		}
		if count == 0 {
			return nil
		}
		return act("click", "--repeat", strconv.Itoa(count), button)
	case "click", "drag":
		if r.Type == "drag" {
			if err := move(*r.ToX, *r.ToY); err != nil || !onWindow(s.ID) {
				return unavailable
			}
		}
		if err := move(*r.X, *r.Y); err != nil || !onWindow(s.ID) {
			return unavailable
		}
		if id, err := activeID(); err != nil || id != s.ID {
			return unavailable
		}
		if r.Type == "click" {
			return act("click", "1")
		}
		return act("mousedown", "1", "mousemove", strconv.Itoa(*r.ToX), strconv.Itoa(*r.ToY), "mouseup", "1")
	}
	return unavailable
}
