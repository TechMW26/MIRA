// Interactive acceptance fixture. Only these disposable windows receive test input.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class ControlFixture
{
    [DllImport("user32.dll")] private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static Form first, second;
    private static TextBox note, password, other;
    private static Button apply;
    private static int clicks;

    private static void Reply(object value)
    {
        Console.WriteLine(Json.Serialize(value));
        Console.Out.Flush();
    }

    private static object Bounds(Control c)
    {
        Rectangle b = c.RectangleToScreen(c.ClientRectangle);
        return new { x = b.X, y = b.Y, width = b.Width, height = b.Height };
    }

    private static void Report()
    {
        Reply(new {
            first = first.Handle.ToInt64().ToString(),
            second = second.IsHandleCreated ? second.Handle.ToInt64().ToString() : "",
            foreground = GetForegroundWindow().ToInt64().ToString(),
            note = note.Text, other = other.Text, clicks = clicks,
            noteBounds = Bounds(note), applyBounds = Bounds(apply),
            noteFocused = note.Focused, passwordFocused = password.Focused, dummyPasswordUnchanged = password.Text == "Test-only-private-value"
        });
    }

    private static Form Panel(string name)
    {
        return new Form {
            Text = name, ClientSize = new Size(460, 210), StartPosition = FormStartPosition.CenterScreen,
            AutoScaleMode = AutoScaleMode.None
        };
    }

    [STAThread]
    private static int Main()
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        if (!Environment.UserInteractive || System.Diagnostics.Process.GetCurrentProcess().SessionId == 0) {
            Reply(new { unavailable = "Windows needs an unlocked interactive input desktop." });
            return 77;
        }
        SetProcessDpiAwarenessContext(new IntPtr(-4)); // Per-monitor aware v2. Match the control helper.
        Application.EnableVisualStyles();
        first = Panel("MIRA control fixture");
        second = Panel("MIRA control fixture handoff");
        var label = new Label { Text = "Fixture note", Location = new Point(12, 12) };
        note = new TextBox { Name = "FixtureNote", AccessibleName = "Fixture note", Bounds = new Rectangle(12, 36, 414, 28) };
        password = new TextBox { Name = "FixtureExcluded", AccessibleName = "Fixture excluded password", Text = "Test-only-private-value", UseSystemPasswordChar = true, Bounds = new Rectangle(12, 82, 414, 28) };
        apply = new Button { Text = "Apply fixture change", Bounds = new Rectangle(12, 130, 180, 32) };
        apply.Click += delegate { clicks++; };
        first.Controls.AddRange(new Control[] { label, note, password, apply });
        other = new TextBox { Dock = DockStyle.Top };
        second.Controls.Add(other);
        first.Shown += delegate {
            first.Activate();
            apply.Focus();
            Report();
            var reader = new Thread(() => {
                string line;
                while ((line = Console.ReadLine()) != null) {
                    string command = line;
                    if (command == "exit") break;
                    first.Invoke((Action)(() => {
                        if (command == "shortcut" && GetForegroundWindow() == first.Handle) {
                            SendKeys.SendWait("^% ");
                        }
                        if (command == "handoff") { second.Show(); second.Activate(); other.Focus(); }
                        if (command == "password") { first.Activate(); password.Focus(); }
                        Report();
                    }));
                }
                first.BeginInvoke((Action)(() => { second.Close(); first.Close(); }));
            });
            reader.IsBackground = true;
            reader.Start();
        };
        Application.Run(first);
        return 0;
    }
}
