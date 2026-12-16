package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

type windowsDesktop struct{}

func init() { backend = windowsDesktop{} }

var systemDir = filepath.Join(os.Getenv("SystemRoot"), "System32")
var user = syscall.NewLazyDLL(filepath.Join(systemDir, "user32.dll"))
var kernel = syscall.NewLazyDLL(filepath.Join(systemDir, "kernel32.dll"))
var shell = syscall.NewLazyDLL(filepath.Join(systemDir, "shell32.dll"))

func processName(pid uint32) (string, error) {
	handle, err := syscall.OpenProcess(0x1000, false, pid) // PROCESS_QUERY_LIMITED_INFORMATION
	if err != nil {
		return "", err
	}
	defer syscall.CloseHandle(handle)
	var path [32768]uint16
	length := uint32(len(path))
	ok, _, _ := kernel.NewProc("QueryFullProcessImageNameW").Call(uintptr(handle), 0, uintptr(unsafe.Pointer(&path[0])), uintptr(unsafe.Pointer(&length)))
	if ok == 0 || length == 0 {
		return "", unavailable
	}
	return filepath.Base(syscall.UTF16ToString(path[:length])), nil
}
func processID(handle uintptr) uint32 {
	var pid uint32
	user.NewProc("GetWindowThreadProcessId").Call(handle, uintptr(unsafe.Pointer(&pid)))
	return pid
}
func (windowsDesktop) foreground() (state, error) {
	// Per-monitor physical coordinates must match Electron's converted points.
	dpi := user.NewProc("SetThreadDpiAwarenessContext")
	if dpi.Find() != nil {
		return state{}, unavailable
	}
	if previous, _, _ := dpi.Call(^uintptr(3)); previous == 0 {
		return state{}, unavailable
	} // PER_MONITOR_AWARE_V2
	desk, _, _ := user.NewProc("OpenInputDesktop").Call(0, 0, 1) // DESKTOP_READOBJECTS
	if desk == 0 {
		return state{}, unavailable
	}
	defer user.NewProc("CloseDesktop").Call(desk)
	var name [256]uint16
	var needed uint32
	ok, _, _ := user.NewProc("GetUserObjectInformationW").Call(desk, 2, uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Sizeof(name)), uintptr(unsafe.Pointer(&needed)))
	if ok == 0 || !strings.EqualFold(syscall.UTF16ToString(name[:]), "Default") {
		return state{}, unavailable
	}
	handle, _, _ := user.NewProc("GetForegroundWindow").Call()
	if handle == 0 {
		return state{}, unavailable
	}
	pid := processID(handle)
	app, err := processName(pid)
	if err != nil {
		return state{}, err
	}
	var rect struct{ left, top, right, bottom int32 }
	ok, _, _ = user.NewProc("GetWindowRect").Call(handle, uintptr(unsafe.Pointer(&rect)))
	if ok == 0 {
		return state{}, unavailable
	}
	f := frame{point{int(rect.left), int(rect.top)}, int(rect.right - rect.left), int(rect.bottom - rect.top)}
	s := state{window: window{pid, strconv.FormatUint(uint64(handle), 10), f}, App: app}
	s.Protected = credentialProcess(app)
	var last struct{ size, ticks uint32 }
	last.size = uint32(unsafe.Sizeof(last))
	ok, _, _ = user.NewProc("GetLastInputInfo").Call(uintptr(unsafe.Pointer(&last)))
	if ok == 0 {
		return state{}, unavailable
	}
	ticks, _, _ := kernel.NewProc("GetTickCount64").Call()
	seconds := float64(uint32(ticks)-last.ticks) / 1000 // Windows supplies a wrapping DWORD.
	s.Idle = &seconds
	return s, nil
}

func credentialProcess(app string) bool {
	switch strings.ToLower(app) {
	case "credentialuibroker.exe", "consent.exe", "logonui.exe", "winlogon.exe":
		return true
	}
	return false
}

func (d windowsDesktop) restoreSelectedWindow(target restoreSelection) result {
	refused := result{NotExecuted: true, Message: "The selected window or MIRA's foreground ownership changed."}
	owner, err := d.foreground() // Verifies the unlocked default input desktop.
	if err != nil || !target.belongsToOwner(owner, uint32(os.Getppid())) {
		return refused
	}
	id, err := strconv.ParseUint(target.WindowID, 10, 64)
	if err != nil || id == 0 || strconv.FormatUint(id, 10) != target.WindowID {
		return refused
	}
	hwnd := uintptr(id)
	app, err := processName(target.PID)
	if err != nil || app != target.App || protected.MatchString(app) || credentialProcess(app) {
		return refused
	}
	root, _, _ := user.NewProc("GetAncestor").Call(hwnd, 2) // GA_ROOT
	visible, _, _ := user.NewProc("IsWindowVisible").Call(hwnd)
	enabled, _, _ := user.NewProc("IsWindowEnabled").Call(hwnd)
	iconic, _, _ := user.NewProc("IsIconic").Call(hwnd)
	fg, _, _ := user.NewProc("GetForegroundWindow").Call()
	if root != hwnd || visible == 0 || enabled == 0 || iconic != 0 || strconv.FormatUint(uint64(fg), 10) != owner.ID ||
		processID(fg) != owner.PID || processID(hwnd) != target.PID {
		return refused
	}
	// One normal foreground request. Never synthesize Alt, attach input threads,
	// launch an app or use a same-name window if Windows rejects activation.
	ok, _, _ := user.NewProc("SetForegroundWindow").Call(hwnd)
	if ok == 0 {
		return result{Message: "Windows declined activation of the selected window."}
	}
	for i := 0; i < 25; i++ {
		current, err := d.foreground()
		if err == nil {
			if current.ID == target.WindowID && current.PID == target.PID && current.App == target.App && !current.Protected {
				return result{Success: true}
			}
			if current.ID != owner.ID || current.PID != owner.PID {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	return result{Message: "The selected window did not become foreground."}
}

// INPUT has an eight-byte prefix and a 32-byte aligned union on both supported Windows architectures.
type inputEvent struct {
	kind, pad uint32
	data      [4]uint64
}
type keyboardInput struct {
	vk, scan     uint16
	flags, ticks uint32
	extra        uintptr
}
type mouseInput struct {
	dx, dy             int32
	data, flags, ticks uint32
	extra              uintptr
}

func keyEvent(key, scan uint16, flags uint32) inputEvent {
	event := inputEvent{kind: 1}
	*(*keyboardInput)(unsafe.Pointer(&event.data[0])) = keyboardInput{vk: key, scan: scan, flags: flags}
	return event
}
func mouseEvent(flags, data uint32) inputEvent {
	event := inputEvent{}
	*(*mouseInput)(unsafe.Pointer(&event.data[0])) = mouseInput{flags: flags, data: data}
	return event
}
func send(events ...inputEvent) error {
	if len(events) == 0 {
		return nil
	}
	n, _, _ := user.NewProc("SendInput").Call(uintptr(len(events)), uintptr(unsafe.Pointer(&events[0])), unsafe.Sizeof(events[0]))
	if n != uintptr(len(events)) {
		return unavailable
	}
	return nil
}

var keys = map[string]uint16{"space": 0x20, "Return": 0x0d, "Tab": 9, "Escape": 0x1b, "BackSpace": 8, "Up": 0x26, "Down": 0x28, "Left": 0x25, "Right": 0x27, "ctrl": 0x11, "alt": 0x12, "shift": 0x10, "super": 0x5b}

func sendKeys(names []string) error {
	events := make([]inputEvent, 0, len(names)*2)
	for _, k := range names {
		vk, ok := keys[k]
		if !ok && len(k) == 1 {
			vk = uint16(strings.ToUpper(k)[0])
			ok = true
		}
		if !ok {
			return unavailable
		}
		events = append(events, keyEvent(vk, 0, 0))
	}
	for i := len(events) - 1; i >= 0; i-- {
		up := events[i]
		(*keyboardInput)(unsafe.Pointer(&up.data[0])).flags = 2
		events = append(events, up)
	}
	return send(events...)
}
func onWindow(id string, x, y int) bool {
	packed := uint64(uint32(x)) | uint64(uint32(y))<<32
	at, _, _ := user.NewProc("WindowFromPoint").Call(uintptr(packed))
	root, _, _ := user.NewProc("GetAncestor").Call(at, 2) // GA_ROOT
	return root != 0 && strconv.FormatUint(uint64(root), 10) == id
}
func move(x, y int) error {
	ok, _, _ := user.NewProc("SetCursorPos").Call(uintptr(int32(x)), uintptr(int32(y)))
	if ok == 0 {
		return unavailable
	}
	return nil
}
func screenMetric(index uintptr) int {
	value, _, _ := user.NewProc("GetSystemMetrics").Call(index)
	return int(int32(value))
}
func (windowsDesktop) perform(r request, s state) error {
	if r.Type == "open_app" {
		return focusInstalled(r.Name)
	}
	// Check the focused control immediately before sending keyboard data. A
	// focus change within the same window can otherwise move a write into a password field.
	if r.Type == "type" || r.Type == "key" {
		if len(r.ExpectedFocus) > 256 || !inspectUIA(s, false, r.ExpectedFocus).safe {
			return withheld
		}
		current, err := (windowsDesktop{}).foreground()
		if err != nil || current.window != s.window {
			return withheld
		}
	}
	// Held modifiers can turn literal text or clicks into a different action.
	for _, vk := range []uintptr{0x10, 0x11, 0x12, 0x5b, 0x5c, 1, 2} {
		if pressed, _, _ := user.NewProc("GetAsyncKeyState").Call(vk); pressed&0x8000 != 0 {
			return unavailable
		}
	}
	switch r.Type {
	case "key":
		return sendKeys(shortcuts[r.Key])
	case "type":
		units := utf16.Encode([]rune(*r.Text))
		events := make([]inputEvent, 0, len(units)*2)
		for _, unit := range units {
			events = append(events, keyEvent(0, unit, 4), keyEvent(0, unit, 6))
		}
		return send(events...)
	case "scroll":
		var cursor struct{ x, y int32 }
		ok, _, _ := user.NewProc("GetCursorPos").Call(uintptr(unsafe.Pointer(&cursor)))
		if ok == 0 || !onWindow(s.ID, int(cursor.x), int(cursor.y)) {
			return unavailable
		}
		return send(mouseEvent(0x0800, uint32(-*r.Amount*120)))
	case "click", "drag":
		if !onWindow(s.ID, *r.X, *r.Y) || (r.Type == "drag" && !onWindow(s.ID, *r.ToX, *r.ToY)) {
			return unavailable
		}
		if err := move(*r.X, *r.Y); err != nil {
			return err
		}
		if r.Type == "click" {
			return send(mouseEvent(2, 0), mouseEvent(4, 0))
		}
		left, top, width, height := screenMetric(76), screenMetric(77), screenMetric(78), screenMetric(79)
		if width < 2 || height < 2 {
			return unavailable
		}
		dest := mouseEvent(0x0001|0x8000|0x4000, 0) // MOVE | ABSOLUTE | VIRTUALDESK
		mouse := (*mouseInput)(unsafe.Pointer(&dest.data[0]))
		mouse.dx = int32(int64(*r.ToX-left) * 65535 / int64(width-1))
		mouse.dy = int32(int64(*r.ToY-top) * 65535 / int64(height-1))
		return send(mouseEvent(2, 0), dest, mouseEvent(4, 0))
	}
	return unavailable
}

// Keep the native callback for the worker's lifetime. EnumWindows runs synchronously on the single IPC thread.
var targetProcess string
var matchedWindow uintptr
var findWindow = syscall.NewCallback(func(hwnd, ignored uintptr) uintptr {
	visible, _, _ := user.NewProc("IsWindowVisible").Call(hwnd)
	if visible == 0 {
		return 1
	}
	name, err := processName(processID(hwnd))
	if err == nil && strings.EqualFold(strings.TrimSuffix(strings.ToLower(name), ".exe"), targetProcess) {
		matchedWindow = hwnd
		return 0
	}
	return 1
})

func focusInstalled(name string) error {
	targetProcess = strings.TrimSuffix(strings.ToLower(name), ".exe")
	switch targetProcess {
	case "google chrome":
		targetProcess = "chrome"
	case "microsoft edge":
		targetProcess = "msedge"
	case "paint":
		targetProcess = "mspaint"
	case "calculator":
		targetProcess = "calculatorapp"
	}
	matchedWindow = 0
	user.NewProc("EnumWindows").Call(findWindow, 0)
	if matchedWindow != 0 {
		iconic, _, _ := user.NewProc("IsIconic").Call(matchedWindow)
		if iconic != 0 {
			user.NewProc("ShowWindowAsync").Call(matchedWindow, 9)
		}
		ok, _, _ := user.NewProc("SetForegroundWindow").Call(matchedWindow)
		if ok == 0 {
			return unavailable
		}
		return nil
	}
	// Talio's installed-app lookup. The command is constant; the requested name is only compared as data.
	const catalog = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $a=@(Get-StartApps -ErrorAction Stop | Where-Object {$_.Name -ieq $env:MIRA_APP_NAME}); if($a.Count -eq 0){exit 2}; if($a.Count -ne 1){exit 3}; [Console]::Write($a[0].AppID)`
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	powershell := filepath.Join(systemDir, "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.CommandContext(ctx, powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", catalog)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Env = []string{"SystemRoot=" + os.Getenv("SystemRoot"), "PATH=" + systemDir, "MIRA_APP_NAME=" + name,
		"PSModulePath=" + filepath.Join(filepath.Dir(powershell), "Modules")}
	for _, k := range []string{"LOCALAPPDATA", "APPDATA", "USERPROFILE", "ProgramFiles", "ProgramData", "TEMP", "TMP"} {
		if value, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+value)
		}
	}
	data, err := cmd.Output()
	if err != nil {
		if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == 2 {
			return missingApp
		}
		return unavailable
	}
	id := strings.TrimSpace(string(data))
	if len(id) == 0 || len(id) > 512 || strings.ContainsAny(id, "\r\n\x00:/") || strings.Contains(id, "..") {
		return unavailable
	}
	resource, err := syscall.UTF16PtrFromString(`shell:AppsFolder\` + id)
	if err != nil {
		return unavailable
	}
	rc, _, _ := shell.NewProc("ShellExecuteW").Call(0, 0, uintptr(unsafe.Pointer(resource)), 0, 0, 1)
	if rc <= 32 {
		return unavailable
	}
	return nil
}
