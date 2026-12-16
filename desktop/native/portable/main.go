package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"runtime"
	"strings"
	"unicode/utf8"
)

// The controller accepts only the same literal actions as the desktop bridge.
// Captures and model requests stay outside this process.
type point struct {
	X int `json:"x"`
	Y int `json:"y"`
}
type frame struct {
	point
	Width  int `json:"width"`
	Height int `json:"height"`
}
type window struct {
	PID   uint32 `json:"pid"`
	ID    string `json:"windowId"`
	Frame frame  `json:"frame"`
}
type state struct {
	window
	App            string   `json:"app"`
	Protected      bool     `json:"protected,omitempty"`
	PhysicalCenter point    `json:"physicalCenter"`
	Idle           *float64 `json:"keyIdleSeconds,omitempty"`
}
type request struct {
	Type          string  `json:"type"`
	Name          string  `json:"name"`
	Key           string  `json:"key"`
	Text          *string `json:"text"`
	Amount        *int    `json:"amount"`
	X             *int    `json:"x"`
	Y             *int    `json:"y"`
	ToX           *int    `json:"toX"`
	ToY           *int    `json:"toY"`
	Expected      *window `json:"expectedWindow"`
	ExpectedFocus string  `json:"expectedFocusedTarget"`
}

// Available only to a one-shot helper launched directly by the foreground Electron owner.
type restoreSelection struct {
	OwnerWindowID string `json:"ownerWindowId"`
	PID           uint32 `json:"pid"`
	WindowID      string `json:"windowId"`
	App           string `json:"app"`
}

func (target restoreSelection) belongsToOwner(owner state, parentPID uint32) bool {
	return parentPID != 0 && owner.PID == parentPID && !owner.Protected &&
		owner.ID != "" && owner.ID == target.OwnerWindowID && target.WindowID != "" && target.WindowID != owner.ID &&
		target.PID != 0 && target.PID != parentPID && target.App != ""
}

type selectionRestorer interface {
	restoreSelectedWindow(restoreSelection) result
}

type controlElement struct {
	Role      string `json:"role"`
	Label     string `json:"label"`
	Frame     frame  `json:"frame"`
	Focused   bool   `json:"focused"`
	RuntimeID string `json:"runtimeId,omitempty"`
}
type accessibilityObserver interface {
	elements(state) (targets []controlElement, privateFocus bool)
}
type result struct {
	*state
	Success      bool              `json:"success"`
	NotExecuted  bool              `json:"notExecuted,omitempty"`
	NotInstalled bool              `json:"notInstalled,omitempty"`
	Message      string            `json:"message,omitempty"`
	Elements     *[]controlElement `json:"elements,omitempty"`
}
type desktop interface {
	foreground() (state, error)
	perform(request, state) error
}

var backend desktop
var missingApp = errors.New("no matching installed app")
var unavailable = errors.New("session unavailable")
var withheld = errors.New("input withheld")
var appName = regexp.MustCompile(`^[\p{L}\p{N} ._-]{1,80}$`)
var protected = regexp.MustCompile(`(?i)terminal|powershell|command prompt|keychain|password|bitwarden|keepass|lastpass|system settings|^(cmd|conhost|openconsole|pwsh|regedit|mmc|wt|xterm|uxterm|urxvt|rxvt|konsole|alacritty|kitty|wezterm.*|mintty|st|foot|tilix|guake|yakuake|gnome-console|kgx|systemsettings[0-9]*)(\.exe)?$`)

// Both backends use this closed set. Key names from a request never become executable arguments.
var shortcuts = map[string][]string{
	"space": {"space"}, "enter": {"Return"}, "tab": {"Tab"}, "escape": {"Escape"}, "backspace": {"BackSpace"},
	"up": {"Up"}, "down": {"Down"}, "left": {"Left"}, "right": {"Right"},
	"select_all": {"ctrl", "a"}, "find": {"ctrl", "f"}, "copy": {"ctrl", "c"}, "paste": {"ctrl", "v"},
	"open_location": {"ctrl", "l"}, "app_switch": {"alt", "Tab"}, "app_search": {"super"},
	"browser_address": {"ctrl", "l"}, "new_tab": {"ctrl", "t"}, "close_tab": {"ctrl", "w"}, "refresh": {"ctrl", "r"},
	"save": {"ctrl", "s"}, "undo": {"ctrl", "z"}, "redo": {"ctrl", "shift", "z"},
}

func (f frame) contains(x, y *int) bool {
	return x != nil && y != nil && *x >= f.X && *x < f.X+f.Width && *y >= f.Y && *y < f.Y+f.Height
}
func (r request) valid(s state) bool {
	switch r.Type {
	case "open_app":
		return appName.MatchString(r.Name) && strings.TrimSpace(r.Name) != "" && !protected.MatchString(r.Name)
	case "click":
		return s.Frame.contains(r.X, r.Y)
	case "drag":
		return s.Frame.contains(r.X, r.Y) && s.Frame.contains(r.ToX, r.ToY)
	case "type":
		return r.Text != nil && utf8.RuneCountInString(*r.Text) <= 2000 && !strings.ContainsRune(*r.Text, 0)
	case "scroll":
		return r.Amount != nil && *r.Amount >= -10 && *r.Amount <= 10
	case "key":
		return shortcuts[r.Key] != nil
	}
	return false
}

func process(d desktop, data []byte, statusOnly bool) result {
	var r request
	if json.Unmarshal(data, &r) != nil || (statusOnly && r.Type != "status") || d == nil {
		return result{NotExecuted: true, Message: "Unsupported desktop operation."}
	}
	s, err := d.foreground()
	if err != nil || s.PID == 0 || s.ID == "" || s.App == "" || s.Frame.Width <= 0 || s.Frame.Height <= 0 {
		return result{NotExecuted: true, Message: "The foreground window could not be verified. Check that the local desktop is unlocked and its required utilities are available."}
	}
	s.PhysicalCenter = point{s.Frame.X + s.Frame.Width/2, s.Frame.Y + s.Frame.Height/2}
	s.Protected = s.Protected || protected.MatchString(s.App)
	if r.Type == "status" {
		return result{Success: true, state: &s}
	}
	if r.Type == "ui_elements" {
		observer, ok := d.(accessibilityObserver)
		if !ok || r.Expected == nil || *r.Expected != s.window {
			return result{NotExecuted: true, Message: "The requested accessibility window is unavailable."}
		}
		targets := []controlElement{}
		if !s.Protected {
			observed, private := observer.elements(s)
			s.Protected = private
			after, err := d.foreground()
			if err != nil || after.window != s.window || after.App != s.App {
				return result{NotExecuted: true, Message: "The foreground changed during accessibility observation."}
			}
			if !private && observed != nil {
				targets = observed
			}
		}
		return result{Success: true, state: &s, Elements: &targets}
	}
	if r.Expected != nil && *r.Expected != s.window || r.Type != "open_app" && (r.Expected == nil || s.Protected) || !r.valid(s) {
		return result{NotExecuted: true, Message: "Input was withheld. Verify the foreground application, window and action."}
	}
	err = d.perform(r, s)
	if errors.Is(err, withheld) {
		return result{NotExecuted: true, Message: "Input was withheld because the focused control could not be verified as safe."}
	}
	if errors.Is(err, missingApp) {
		return result{NotExecuted: true, NotInstalled: true, Message: "No matching installed application was found."}
	}
	if err != nil {
		return result{Message: "The desktop could not complete the input. Inspect the screen before trying another action."}
	}
	return result{Success: true}
}

func serve(d desktop, in io.Reader, out io.Writer) {
	const maxFrame = 10000
	input := bufio.NewReaderSize(in, maxFrame)
	output := json.NewEncoder(out)
	for {
		line, err := input.ReadSlice('\n')
		if err != nil || len(line) > maxFrame {
			return
		}
		if output.Encode(process(d, line, false)) != nil {
			return
		}
	}
}
func main() {
	runtime.LockOSThread()
	if len(os.Args) == 3 && os.Args[1] == "--restore-selected-window" {
		res := result{NotExecuted: true, Message: "Could not verify the selected Windows window."}
		var selected restoreSelection
		restorer, ok := backend.(selectionRestorer)
		if ok && len(os.Args[2]) <= 2048 && json.Unmarshal([]byte(os.Args[2]), &selected) == nil {
			res = restorer.restoreSelectedWindow(selected)
		}
		json.NewEncoder(os.Stdout).Encode(res)
		return
	}
	if len(os.Args) != 2 {
		return
	}
	if os.Args[1] == "--serve" {
		serve(backend, os.Stdin, os.Stdout)
		return
	}
	if len(os.Args[1]) <= 10000 {
		json.NewEncoder(os.Stdout).Encode(process(backend, []byte(os.Args[1]), true))
	}
}
