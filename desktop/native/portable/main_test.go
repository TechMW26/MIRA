package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type fakeDesktop struct {
	s            state
	inputs       []request
	performError error
	reads        int
}

func (d *fakeDesktop) foreground() (state, error) { d.reads++; return d.s, nil }
func (d *fakeDesktop) perform(r request, s state) error {
	d.inputs = append(d.inputs, r)
	return d.performError
}
func fixture() *fakeDesktop {
	return &fakeDesktop{s: state{window: window{7, "120", frame{point{10, 20}, 600, 400}}, App: "editor"}}
}

func TestProtocol(t *testing.T) {
	d := fixture()
	input := "{\"type\":\"status\"}\n" + `{"type":"type","text":"नमस्ते","expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}` + "\n"
	var out bytes.Buffer
	serve(d, strings.NewReader(input), &out)
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 || d.reads != 2 || len(d.inputs) != 1 || *d.inputs[0].Text != "नमस्ते" {
		t.Fatal("invalid protocol dispatch", out.String())
	}
	var observed struct {
		Success        bool
		PID            uint32
		Frame          frame
		PhysicalCenter point
	}
	if err := json.Unmarshal([]byte(lines[0]), &observed); err != nil || !observed.Success || observed.PID != 7 || observed.Frame != d.s.Frame || observed.PhysicalCenter != (point{310, 220}) {
		t.Fatal("foreground did not serialize", lines[0])
	}
	if lines[1] != "{\"success\":true}" {
		t.Fatal(lines[1])
	}
}

func TestPartialAndOversizedFrames(t *testing.T) {
	for _, input := range []string{`{"type":"open_app","name":"Notes"}`, strings.Repeat("x", 10000) + "\n{\"type\":\"status\"}\n"} {
		d := fixture()
		var out bytes.Buffer
		serve(d, strings.NewReader(input), &out)
		if out.Len() != 0 || d.reads != 0 || len(d.inputs) != 0 {
			t.Fatal("incomplete frame executed")
		}
	}
}
func TestOnlyStatusViaArgv(t *testing.T) {
	d := fixture()
	result := process(d, []byte(`{"type":"open_app","name":"Notes"}`), true)
	if result.Success || !result.NotExecuted || d.reads != 0 {
		t.Fatal("one-shot mode accepted an input")
	}
}
func TestRefusesStaleOrMissingWindowsAndUnrecognizedActions(t *testing.T) {
	d := fixture()
	for _, line := range []string{
		`{"type":"click","x":20,"y":40}`,
		`{"type":"key","key":"enter","expectedWindow":{"pid":7,"windowId":"121","frame":{"x":10,"y":20,"width":600,"height":400}}}`,
		`{"type":"click","x":610,"y":40,"expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}`,
		`{"type":"click","y":40,"expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}`,
		`{"type":"key","key":"ctrl+alt+t","expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}`,
		`{"type":"shell","text":"test"}`, `{"type":"lock"}`, `{"type":"open_app","name":"../test"}`,
		`{"type":"open_app","name":"Terminal"}`,
	} {
		r := process(d, []byte(line), false)
		if r.Success || !r.NotExecuted {
			t.Fatal("unsafe input", line)
		}
	}
	d.s.App = "cmd.exe"
	r := process(d, []byte(`{"type":"key","key":"enter","expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}`), false)
	if !r.NotExecuted || len(d.inputs) != 0 {
		t.Fatal("protected process received input")
	}
}
func TestUncertainActionIsNeverReplayed(t *testing.T) {
	d := fixture()
	d.performError = errors.New("private text")
	r := process(d, []byte(`{"type":"open_app","name":"Notes"}`), false)
	if len(d.inputs) != 1 || r.Success || r.NotExecuted || strings.Contains(r.Message, "private") {
		t.Fatal("uncertain input misclassified")
	}
}

type observedDesktop struct {
	*fakeDesktop
	observations int
	private      bool
	changeWindow bool
}

func (d *observedDesktop) elements(s state) ([]controlElement, bool) {
	d.observations++
	if d.changeWindow {
		d.s.ID = "second"
	}
	return []controlElement{{Role: "Button", Label: "Test fixture", Frame: s.Frame, RuntimeID: "0100"}}, d.private
}
func TestAccessibilityObservationIsReadOnlyAndWindowScoped(t *testing.T) {
	d := &observedDesktop{fakeDesktop: fixture()}
	observation := `{"type":"ui_elements","expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}`
	res := process(d, []byte(observation), false)
	if !res.Success || res.Elements == nil || len(*res.Elements) != 1 || res.PID != 7 || res.ID != "120" || len(d.inputs) != 0 {
		t.Fatalf("unexpected accessible observation: %+v", res)
	}
	for _, bad := range []string{`{"type":"ui_elements"}`, strings.Replace(observation, `"120"`, `"121"`, 1)} {
		if res := process(d, []byte(bad), false); res.Success || !res.NotExecuted || res.Elements != nil {
			t.Fatal("accepted missing/mismatched HWND")
		}
	}
	if d.observations != 1 {
		t.Fatal("traversed an unrelated accessibility tree")
	}
	d.private = true
	res = process(d, []byte(observation), false)
	if !res.Success || !res.Protected || res.Elements == nil || len(*res.Elements) != 0 {
		t.Fatal("sensitive controls returned")
	}
	d.private = false
	d.s.App = "cmd.exe"
	res = process(d, []byte(observation), false)
	if !res.Success || !res.Protected || res.Elements == nil || len(*res.Elements) != 0 || d.observations != 2 {
		t.Fatal("protected process traversed")
	}
	d.s.App = "editor"
	d.changeWindow = true
	if res := process(d, []byte(observation), false); res.Success || res.Elements != nil {
		t.Fatal("stale window contents returned")
	}
	if res := process(d, []byte(observation), true); res.Success {
		t.Fatal("one-shot mode exposed accessibility")
	}
}
func TestWithheldKeyDoesNotReportExecution(t *testing.T) {
	d := fixture()
	d.performError = withheld
	res := process(d, []byte(`{"type":"type","text":"test","expectedWindow":{"pid":7,"windowId":"120","frame":{"x":10,"y":20,"width":600,"height":400}}}`), false)
	if res.Success || !res.NotExecuted {
		t.Fatal("pre-input refusal labeled uncertain")
	}
}

func TestWindowHandoffRequiresCallingParentForeground(t *testing.T) {
	owner := state{window: window{PID: 123, ID: "456"}, App: "MIRA.exe"}
	target := restoreSelection{OwnerWindowID: "456", PID: 789, WindowID: "55", App: "Example.exe"}
	if !target.belongsToOwner(owner, 123) {
		t.Fatal("rejected matching foreground owner")
	}
	for _, mutate := range []func(*restoreSelection){
		func(r *restoreSelection) { r.OwnerWindowID = "7" },
		func(r *restoreSelection) { r.WindowID = "456" },
		func(r *restoreSelection) { r.WindowID = "" },
		func(r *restoreSelection) { r.PID = 123 },
		func(r *restoreSelection) { r.PID = 0 },
		func(r *restoreSelection) { r.App = "" },
	} {
		bad := target
		mutate(&bad)
		if bad.belongsToOwner(owner, 123) {
			t.Fatal("accepted mismatched handoff")
		}
	}
	if target.belongsToOwner(owner, 321) {
		t.Fatal("accepted unrelated caller")
	}
	owner.Protected = true
	if target.belongsToOwner(owner, 123) {
		t.Fatal("accepted protected foreground")
	}
	// A planner/renderer may never request the one-shot transfer as a native action.
	d := fixture()
	for _, statusOnly := range []bool{true, false} {
		got := process(d, []byte(`{"type":"restore_selected_window","ownerWindowId":"456","pid":789,"windowId":"55","app":"Example.exe"}`), statusOnly)
		if got.Success || !got.NotExecuted || len(d.inputs) != 0 {
			t.Fatal("restore exposed via the native action protocol")
		}
	}
}
