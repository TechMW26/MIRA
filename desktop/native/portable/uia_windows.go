package main

import (
	"encoding/hex"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unsafe"
)

// These ABI slots correspond to the interfaces in Microsoft's UIAutomationClient.h.
// Only read-only discovery methods are exposed. All input still uses the guarded Win32 path.
const (
	releaseObject         = 2
	elementFromHandle     = 6
	focusedElement        = 8
	controlViewWalker     = 14
	createCacheRequest    = 20
	setConnectionTimeout  = 61
	setTransactionTimeout = 63

	firstChildBuildCache  = 10
	nextSiblingBuildCache = 12
	addCacheProperty      = 3

	getRuntimeID        = 4
	currentProcessID    = 20
	currentName         = 23
	currentAutomationID = 29
	currentIsPassword   = 35
	cachedProcessID     = 52
	cachedControlType   = 53
	cachedHasFocus      = 58
	cachedIsEnabled     = 60
	cachedIsPassword    = 67
	cachedIsOffscreen   = 70
	cachedBounds        = 75
)

var (
	ole            = syscall.NewLazyDLL(filepath.Join(systemDir, "ole32.dll"))
	oleAut         = syscall.NewLazyDLL(filepath.Join(systemDir, "oleaut32.dll"))
	clsAutomation  = syscall.GUID{Data1: 0xe22ad333, Data2: 0xb25f, Data3: 0x460c, Data4: [8]byte{0x83, 0xd0, 0x05, 0x81, 0x10, 0x73, 0x95, 0xc9}}
	iidAutomation2 = syscall.GUID{Data1: 0x34723aff, Data2: 0x0c9d, Data3: 0x49d0, Data4: [8]byte{0x98, 0x96, 0x7a, 0xb5, 0x2d, 0xf8, 0xcd, 0x8a}}
)

type uiaObject struct{ vtable *[85]uintptr }

//go:uintptrescapes
func (o *uiaObject) call(slot int, args ...uintptr) bool {
	if o == nil {
		return false
	}
	argv := append([]uintptr{uintptr(unsafe.Pointer(o))}, args...)
	hr, _, _ := syscall.SyscallN(o.vtable[slot], argv...)
	return int32(hr) >= 0
}
func (o *uiaObject) release() {
	if o != nil {
		o.call(releaseObject)
	}
}
func (o *uiaObject) number(slot int) (int32, bool) {
	var n int32
	ok := o.call(slot, uintptr(unsafe.Pointer(&n)))
	return n, ok
}
func (o *uiaObject) text(slot int) string {
	var value *uint16
	if !o.call(slot, uintptr(unsafe.Pointer(&value))) || value == nil {
		return ""
	}
	defer oleAut.NewProc("SysFreeString").Call(uintptr(unsafe.Pointer(value)))
	length, _, _ := oleAut.NewProc("SysStringLen").Call(uintptr(unsafe.Pointer(value)))
	if length > 100 {
		length = 100
	}
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, syscall.UTF16ToString(unsafe.Slice(value, int(length))))
}

// Runtime IDs identify the same accessible control across two recent reads.
// They remain opaque to the planner and are only meaningful in the same window.
func (o *uiaObject) runtimeID() string {
	var array unsafe.Pointer
	if !o.call(getRuntimeID, uintptr(unsafe.Pointer(&array))) || array == nil {
		return ""
	}
	ptr := uintptr(array)
	defer oleAut.NewProc("SafeArrayDestroy").Call(ptr)
	dim, _, _ := oleAut.NewProc("SafeArrayGetDim").Call(ptr)
	size, _, _ := oleAut.NewProc("SafeArrayGetElemsize").Call(ptr)
	if dim != 1 || size != 4 {
		return ""
	}
	var first, last int32
	hr, _, _ := oleAut.NewProc("SafeArrayGetLBound").Call(ptr, 1, uintptr(unsafe.Pointer(&first)))
	if int32(hr) < 0 {
		return ""
	}
	hr, _, _ = oleAut.NewProc("SafeArrayGetUBound").Call(ptr, 1, uintptr(unsafe.Pointer(&last)))
	n := int64(last) - int64(first) + 1
	if int32(hr) < 0 || n <= 0 || n > 32 {
		return ""
	}
	var data *byte
	hr, _, _ = oleAut.NewProc("SafeArrayAccessData").Call(ptr, uintptr(unsafe.Pointer(&data)))
	if int32(hr) < 0 {
		return ""
	}
	defer oleAut.NewProc("SafeArrayUnaccessData").Call(ptr)
	if data == nil {
		return ""
	}
	return hex.EncodeToString(unsafe.Slice(data, int(n)*4))
}

var uiaRoles = map[int32]string{50000: "Button", 50002: "CheckBox", 50003: "ComboBox", 50004: "TextField", 50005: "Hyperlink", 50007: "ListItem", 50011: "MenuItem", 50013: "RadioButton", 50015: "Slider", 50016: "Spinner", 50019: "TabItem", 50024: "TreeItem"}

type uiaClient struct{ automation, walker, cache *uiaObject }

func openUIA() *uiaClient {
	var u uiaClient
	hr, _, _ := ole.NewProc("CoCreateInstance").Call(uintptr(unsafe.Pointer(&clsAutomation)), 0, 1, uintptr(unsafe.Pointer(&iidAutomation2)), uintptr(unsafe.Pointer(&u.automation)))
	if int32(hr) < 0 || u.automation == nil {
		return nil
	}
	if u.automation.call(setConnectionTimeout, 250) && u.automation.call(setTransactionTimeout, 250) &&
		u.automation.call(controlViewWalker, uintptr(unsafe.Pointer(&u.walker))) && u.walker != nil &&
		u.automation.call(createCacheRequest, uintptr(unsafe.Pointer(&u.cache))) && u.cache != nil {
		// Element-only cache, no Value/Text pattern, name, or document content.
		for _, property := range []uintptr{30001, 30002, 30003, 30008, 30010, 30019, 30022} {
			if !u.cache.call(addCacheProperty, property) {
				u.close()
				return nil
			}
		}
		return &u
	}
	u.close()
	return nil
}
func (u *uiaClient) close() { u.cache.release(); u.walker.release(); u.automation.release() }

// The active top-level window and the keyboard-focus HWND can differ. Anchor
// the focus to this window, and honor classic Win32 password edit controls
// even if an application's accessibility provider omits its password flag.
func safeNativeFocus(s state) bool {
	handle, err := strconv.ParseUint(s.ID, 10, 64)
	if err != nil || handle == 0 {
		return false
	}
	thread, _, _ := user.NewProc("GetWindowThreadProcessId").Call(uintptr(handle), 0)
	if thread == 0 {
		return false
	}
	var gui struct {
		size, flags                                   uint32
		active, focus, capture, menu, moveSize, caret uintptr
		caretRect                                     [4]int32
	}
	gui.size = uint32(unsafe.Sizeof(gui))
	ok, _, _ := user.NewProc("GetGUIThreadInfo").Call(thread, uintptr(unsafe.Pointer(&gui)))
	if ok == 0 || gui.focus == 0 {
		return false
	}
	root, _, _ := user.NewProc("GetAncestor").Call(gui.focus, 2)
	if root != uintptr(handle) {
		return false
	}
	var class [256]uint16
	n, _, _ := user.NewProc("GetClassNameW").Call(gui.focus, uintptr(unsafe.Pointer(&class[0])), uintptr(len(class)))
	if n == 0 {
		return false
	}
	name := strings.ToLower(syscall.UTF16ToString(class[:n]))
	if name == "edit" || strings.HasPrefix(name, "richedit") || strings.HasPrefix(name, "windowsforms10.edit.") {
		style, _, _ := user.NewProc("GetWindowLongW").Call(gui.focus, ^uintptr(15)) // GWL_STYLE=-16
		if style&0x20 != 0 {
			return false
		} // ES_PASSWORD
	}
	return true
}

func (u *uiaClient) inspectableFocus(s state, expected string) bool {
	if !safeNativeFocus(s) {
		return false
	}
	var focus *uiaObject
	if !u.automation.call(focusedElement, uintptr(unsafe.Pointer(&focus))) || focus == nil {
		return false
	}
	defer focus.release()
	pid, ok := focus.number(currentProcessID)
	if !ok || uint32(pid) != s.PID {
		return false
	}
	password, ok := focus.number(currentIsPassword)
	return ok && password == 0 && (expected == "" || focus.runtimeID() == expected)
}
func (u *uiaClient) next(slot int, node *uiaObject) *uiaObject {
	var out *uiaObject
	if !u.walker.call(slot, uintptr(unsafe.Pointer(node)), uintptr(unsafe.Pointer(u.cache)), uintptr(unsafe.Pointer(&out))) {
		return nil
	}
	return out
}
func (u *uiaClient) read(s state, deadline time.Time) []controlElement {
	handle, err := strconv.ParseUint(s.ID, 10, 64)
	if err != nil || handle == 0 {
		return nil
	}
	var root *uiaObject
	if !u.automation.call(elementFromHandle, uintptr(handle), uintptr(unsafe.Pointer(&root))) || root == nil {
		return nil
	}
	defer root.release()
	pid, ok := root.number(currentProcessID)
	if !ok || uint32(pid) != s.PID {
		return nil
	}
	rootPassword, ok := root.number(currentIsPassword)
	if !ok || rootPassword != 0 {
		return nil
	}
	var found []controlElement
	visited := 0
	var children func(*uiaObject, int)
	children = func(parent *uiaObject, depth int) {
		if depth >= 10 || visited >= 100 || len(found) >= 48 || time.Now().After(deadline) {
			return
		}
		node := u.next(firstChildBuildCache, parent)
		for node != nil {
			visited++
			target, descend := readUIAElement(node, s)
			if target != nil {
				found = append(found, *target)
			}
			if descend {
				children(node, depth+1)
			}
			if visited >= 100 || len(found) >= 48 || time.Now().After(deadline) {
				node.release()
				return
			}
			sibling := u.next(nextSiblingBuildCache, node)
			node.release()
			node = sibling
		}
	}
	children(root, 0)
	return found
}
func readUIAElement(node *uiaObject, s state) (*controlElement, bool) {
	pid, ok := node.number(cachedProcessID)
	if !ok || uint32(pid) != s.PID {
		return nil, false
	}
	password, ok := node.number(cachedIsPassword)
	if !ok || password != 0 {
		return nil, false
	}
	off, ok := node.number(cachedIsOffscreen)
	if !ok || off != 0 {
		return nil, false
	}
	enabled, ok := node.number(cachedIsEnabled)
	if !ok || enabled == 0 {
		return nil, false
	}
	typ, ok := node.number(cachedControlType)
	if !ok {
		return nil, false
	}
	role := uiaRoles[typ]
	if role == "" {
		return nil, true
	}
	var rect struct{ left, top, right, bottom int32 }
	if !node.call(cachedBounds, uintptr(unsafe.Pointer(&rect))) {
		return nil, true
	}
	left, top := max(s.Frame.X, int(rect.left)), max(s.Frame.Y, int(rect.top))
	right, bottom := min(s.Frame.X+s.Frame.Width, int(rect.right)), min(s.Frame.Y+s.Frame.Height, int(rect.bottom))
	if right <= left || bottom <= top || !onWindow(s.ID, left+(right-left)/2, top+(bottom-top)/2) {
		return nil, true
	}
	slot := currentName
	if role == "TextField" || role == "ComboBox" || role == "Spinner" {
		slot = currentAutomationID
	}
	focus, _ := node.number(cachedHasFocus)
	return &controlElement{Role: role, Label: node.text(slot), RuntimeID: node.runtimeID(), Frame: frame{point{left, top}, right - left, bottom - top}, Focused: focus != 0}, role == "TreeItem" || role == "TabItem" || role == "ListItem"
}

type uiaRead struct {
	targets []controlElement
	safe    bool
}
type uiaRequest struct {
	s             state
	withElements  bool
	expectedFocus string
	deadline      time.Time
	reply         chan uiaRead
}

var startUIA sync.Once
var uiaRequests = make(chan uiaRequest)

// UIA providers run in other application processes. Isolate blocking calls on one
// MTA thread so a hung provider cannot stall the IPC reader or multiply workers.
func runUIA() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := ole.NewProc("CoInitializeEx").Call(0, 0)
	ready := int32(hr) >= 0
	if ready {
		defer ole.NewProc("CoUninitialize").Call()
	}
	var client *uiaClient
	for job := range uiaRequests {
		var out uiaRead
		if ready && client == nil {
			client = openUIA()
		}
		current, err := (windowsDesktop{}).foreground() // set physical DPI awareness on the COM thread too
		if client != nil && err == nil && current.window == job.s.window && !time.Now().After(job.deadline) && client.inspectableFocus(job.s, job.expectedFocus) {
			if job.withElements {
				out.targets = client.read(job.s, job.deadline.Add(-300*time.Millisecond))
				out.safe = client.inspectableFocus(job.s, job.expectedFocus)
			} else {
				out.safe = true
			}
		}
		job.reply <- out
	}
}
func inspectUIA(s state, withElements bool, expectedFocus string) uiaRead {
	startUIA.Do(func() { go runUIA() })
	budget := 1200 * time.Millisecond
	if !withElements {
		budget = 600 * time.Millisecond
	}
	job := uiaRequest{s, withElements, expectedFocus, time.Now().Add(budget), make(chan uiaRead, 1)}
	timer := time.NewTimer(budget)
	defer timer.Stop()
	select {
	case uiaRequests <- job:
	case <-timer.C:
		return uiaRead{}
	}
	select {
	case res := <-job.reply:
		return res
	case <-timer.C:
		return uiaRead{}
	}
}
func (windowsDesktop) elements(s state) ([]controlElement, bool) {
	out := inspectUIA(s, true, "")
	return out.targets, !out.safe
}
