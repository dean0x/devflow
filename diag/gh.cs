// gh.exe for the test machine: starts node with fake-gh.mjs and gives every argument and stream on.
using System; using System.Diagnostics; using System.Text;
class P {
  static string Q(string a) {
    if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return a;
    var b = new StringBuilder("\""); int s = 0;
    foreach (char c in a) { if (c == '\\') { s++; continue; } if (c == '"') { b.Append('\\', s * 2 + 1); } else b.Append('\\', s); s = 0; b.Append(c); }
    b.Append('\\', s * 2); return b.Append('"').ToString();
  }
  static int Main(string[] args) {
    var all = new StringBuilder(); foreach (var x in new[] { Environment.GetEnvironmentVariable("FAKE_GH_JS"), Environment.GetEnvironmentVariable("FAKE_GH_TABLE"), Environment.GetEnvironmentVariable("FAKE_GH_LOG") }) all.Append(Q(x)).Append(' ');
    foreach (var x in args) all.Append(Q(x)).Append(' ');
    var i = new ProcessStartInfo(Environment.GetEnvironmentVariable("FAKE_GH_NODE"), all.ToString()); i.UseShellExecute = false;
    var p = Process.Start(i); p.WaitForExit(); return p.ExitCode;
  }
}
