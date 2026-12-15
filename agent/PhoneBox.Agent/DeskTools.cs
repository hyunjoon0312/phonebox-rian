using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.VisualBasic.FileIO;

namespace PhoneBox.Agent;

// The paired device supplies a widget key or a snapshot reference. Paths, links and output
// are resolved on the desktop, never accepted from the panel.
internal static class DeskTools
{
    internal static bool Has(AgentConfig c, HttpRequest r, string type) =>
        c.PagesFor(r.Headers["X-PhoneBox-Device"].ToString()).Where(p => p.Enabled)
            .SelectMany(p => p.Widgets ?? []).Any(w => w.Type == type ||
                StackWidgets.Children(w).Any(x => x.Enabled && x.Type == type));

    // The integrated bell can open the same verified PRs as a standalone alerts widget.
    internal static bool HasAlertBell(AgentConfig c, HttpRequest r) =>
        c.PagesFor(r.Headers["X-PhoneBox-Device"].ToString()).Where(p => p.Enabled)
            .SelectMany(p => p.Widgets ?? []).Any(w => w.Type == "orca-sessions" && w.Bool("homeAlerts") == true);

    public static void Map(WebApplication app, int port)
    {
        app.MapGet("/api/desk/ping", () => Results.Json(new { host = Environment.MachineName, at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }));
        app.MapGet("/api/desk/git", async (ConfigStore cfg, HttpRequest r, CancellationToken ct) =>
        {
            var c = cfg.Get();
            if (!Has(c, r, "git-tree")) return Results.NotFound();
            return Results.Json(await Tree(c.GitFolder, ct));
        });
        app.MapGet("/api/desk/market", async (ConfigStore cfg, HttpRequest r, CancellationToken ct) =>
        {
            var c = cfg.Get();
            if (!Has(c, r, "market-calendar")) return Results.NotFound();
            return Results.Json(await Earnings(c, cfg.Path, ct));
        });
        app.MapPost("/api/desk/recheck", (ConfigStore cfg, HttpRequest r, WebsiteMonitor sites) =>
            Has(cfg.Get(), r, "websites") ? Results.Json(new { ok = sites.RequestCheck() }) : Results.NotFound());
        app.MapPost("/api/desk/open", (ConfigStore cfg, HttpRequest r, CalendarMonitor cal, GitHubMonitor gh, PushStore push) =>
        {
            var c = cfg.Get();
            bool On(string type) => Has(c, r, type);
            var id = r.Query["id"].ToString();
            var kind = r.Query["kind"].ToString();
            string? target = null;
            if (kind == "git" && On("git-tree") && ValidFolder(c.GitFolder)) target = c.GitFolder;
            if (kind == "market" && On("market-calendar")) target = "https://www.nyse.com/markets/hours-calendars";
            if (kind == "earnings" && On("market-calendar") && Regex.IsMatch(id, @"\A[A-Z0-9.-]{1,12}\z") &&
                c.Stocks.Any(s => StockService.NormalizeCode(s) == "us" + id.ToLowerInvariant()))
                target = "https://www.nasdaq.com/market-activity/stocks/" + id.ToLowerInvariant() + "/earnings";
            if (kind == "meeting" && On("agenda"))
                target = cal.Snapshot().Events.FirstOrDefault(x => x.LinkId == id && x.CanJoin)?.Meeting;
            if (kind == "pr" && (On("github") || On("work-alert") || HasAlertBell(c, r)) && gh.Snapshot() is { Error: null } snap &&
                snap.ReviewRequests.Concat(snap.MyPrs).Any(p => p.Repo + "#" + p.Number == id &&
                    Regex.IsMatch(p.Repo, @"\A[\w.-]+/[\w.-]+\z") && p.Number > 0))
                target = "https://github.com/" + id.Replace("#", "/pull/");
            if (kind == "log" && (On("task-runner") || On("work-alert")) && Regex.IsMatch(id, @"\A[\w-][\w.-]*\z") && c.Controls.Actions.Any(a => a.Enabled && a.Id == id && a.Kind == "task"))
                target = $"http://127.0.0.1:{port}/api/controls/task-output/" + Uri.EscapeDataString(id);
            if (kind == "notification" && On("inbox") && id.Split(':') is [var number, var stamp] &&
                long.TryParse(number, out var seq) && seq > 0 && long.TryParse(stamp, out var at) &&
                push.Since(seq - 1).FirstOrDefault(x => x.Seq == seq && x.At == at && x.Kind == "notify" && x.Reaches(r.Headers["X-PhoneBox-Device"].ToString()))?.Data is { ValueKind: System.Text.Json.JsonValueKind.Object } data &&
                data.TryGetProperty("url", out var url) && url.ValueKind == System.Text.Json.JsonValueKind.String &&
                Uri.TryCreate(url.GetString(), UriKind.Absolute, out var link) && link.Scheme == "https" && link.UserInfo.Length == 0)
                target = link.AbsoluteUri;
            if (target == null || !OperatingSystem.IsMacOS()) return Results.NotFound();
            try
            {
                using var process = Process.Start(new ProcessStartInfo("/usr/bin/open") { ArgumentList = { target }, UseShellExecute = false });
                return Results.Json(new { ok = process != null });
            }
            catch { return Results.Json(new { ok = false }); }
        });
    }

    internal static string? MeetingLink(string? s)
    {
        if (string.IsNullOrEmpty(s)) return null;
        foreach (Match m in Regex.Matches(s, @"https://[^\s<>""\\]+", RegexOptions.IgnoreCase))
        {
            if (!Uri.TryCreate(m.Value, UriKind.Absolute, out var u) || u.UserInfo.Length > 0 || !u.IsDefaultPort) continue;
            var host = u.IdnHost.ToLowerInvariant();
            if (host is "meet.google.com" or "teams.microsoft.com" or "teams.live.com" or "zoom.us" ||
                host.EndsWith(".zoom.us", StringComparison.Ordinal) || host.EndsWith(".webex.com", StringComparison.Ordinal)) return u.AbsoluteUri;
        }
        return null;
    }

    internal sealed record Repo(string Branch, int Changes, int? Ahead, int? Behind, long? Fetched);
    internal static Repo Parse(string status, long? fetched)
    {
        var branch = ""; int? ahead = null, behind = null; var changes = 0;
        foreach (var line in status.Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            if (line.StartsWith("# branch.head ")) branch = line[14..].Trim();
            if (line.StartsWith("# branch.ab ") && line.Split(' ') is [_, _, var a, var b] &&
                int.TryParse(a, out var plus) && int.TryParse(b, out var minus)) { ahead = plus; behind = -minus; }
            if (line[0] is '1' or '2' or '?' or 'u') changes++;
        }
        return new(branch, changes, ahead, behind, fetched);
    }
    private static bool ValidFolder(string? root) => !string.IsNullOrWhiteSpace(root) && Path.IsPathFullyQualified(root)
        && Directory.Exists(root) && (Directory.Exists(Path.Combine(root, ".git")) || File.Exists(Path.Combine(root, ".git")));
    private static readonly SemaphoreSlim GitGate = new(1);
    internal static async Task<object> Tree(string? root, CancellationToken ct)
    {
        if (!ValidFolder(root)) return new { error = "folder" };
        if (!await GitGate.WaitAsync(0, ct)) return new { error = "busy" };
        try
        {
            var info = new ProcessStartInfo("/usr/bin/git")
            {
                WorkingDirectory = root!, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true,
                ArgumentList = { "--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "--ahead-behind", "--untracked-files=all", "--ignore-submodules=all" }
            };
            info.Environment["GIT_TERMINAL_PROMPT"] = "0";
            info.Environment["GIT_NO_LAZY_FETCH"] = "1";
            using var p = Process.Start(info)!;
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(5000);
            try
            {
                var data = p.StandardOutput.ReadToEndAsync(deadline.Token);
                var err = p.StandardError.ReadToEndAsync(deadline.Token);
                await p.WaitForExitAsync(deadline.Token);
                await err;
                if (p.ExitCode != 0) return new { error = "git" };
                var fetch = Path.Combine(root!, ".git", "FETCH_HEAD");
                return Parse(await data, File.Exists(fetch) ? new DateTimeOffset(File.GetLastWriteTimeUtc(fetch)).ToUnixTimeMilliseconds() : null);
            }
            catch (OperationCanceledException) { if (!p.HasExited) p.Kill(true); throw; }
        }
        catch { return new { error = "git" }; }
        finally { GitGate.Release(); }
    }

    // Download the calendar every twelve hours. The watchlist never enters the provider request.
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(12) };
    private static readonly SemaphoreSlim Gate = new(1);
    private static List<(string Symbol, DateOnly Day)> rows = [];
    private static DateTimeOffset checkedAt, retry;
    internal static List<(string Symbol, DateOnly Day)> ParseCalendar(string csv)
    {
        using var parser = new TextFieldParser(new StringReader(csv));
        parser.SetDelimiters(",");
        var header = parser.ReadFields() ?? [];
        int symbol = Array.IndexOf(header, "symbol"), date = Array.IndexOf(header, "reportDate");
        if (symbol < 0 || date < 0) throw new InvalidDataException();
        List<(string, DateOnly)> list = [];
        while (!parser.EndOfData && parser.ReadFields() is { } row)
            if (row.Length > Math.Max(symbol, date) && DateOnly.TryParseExact(row[date], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
                list.Add((row[symbol], day));
        return list.Count > 0 ? list : throw new InvalidDataException();
    }
    private static async Task<object> Earnings(AgentConfig cfg, string path, CancellationToken ct)
    {
        var watch = cfg.Stocks.Select(StockService.NormalizeCode).Where(s => s?.StartsWith("us") == true).Select(s => s![2..].ToUpperInvariant()).ToHashSet();
        if (watch.Count == 0) return new { error = "watch" };
        var file = Path.Combine(Path.GetDirectoryName(path)!, "alphavantage.key");
        if (!File.Exists(file)) return new { error = "key" };
        await Gate.WaitAsync(ct);
        try
        {
            var now = DateTimeOffset.UtcNow;
            if (now >= retry && now >= checkedAt.AddHours(12))
            {
                retry = now.AddMinutes(30);
                var key = (await File.ReadAllTextAsync(file, ct)).Trim();
                if (!Regex.IsMatch(key, @"\A[a-zA-Z0-9]{4,128}\z")) return new { error = "key" };
                var csv = await Client.GetStringAsync("https://www.alphavantage.co/query?function=EARNINGS_CALENDAR&horizon=3month&apikey=" + key, ct);
                rows = ParseCalendar(csv);
                checkedAt = now;
            }
            if (now >= checkedAt.AddHours(12)) return new { error = "feed" };
            var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeBySystemTimeZoneId(now, "America/New_York").DateTime);
            return new { updated = checkedAt.ToUnixTimeMilliseconds(), events = rows.Where(x => watch.Contains(x.Symbol) && x.Day >= today)
                .OrderBy(x => x.Day).DistinctBy(x => x.Symbol).Select(x => new { symbol = x.Symbol, day = x.Day }).ToArray() };
        }
        catch { return new { error = "feed" }; }
        finally { Gate.Release(); }
    }
}
