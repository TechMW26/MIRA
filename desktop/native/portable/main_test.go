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
