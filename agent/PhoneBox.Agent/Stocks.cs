using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

public sealed record StockQuote(
    string Code, string Name, double Price, double PrevClose,
    double Change, double ChangePct, string Market, string Time, string? EnglishName = null,
    string? Session = null, bool Trading = false, double? RegularPrice = null, int? DelayMinutes = null,
    string Source = "Tencent");

/// <summary>On-demand, shared watchlist quotes. Respect the feed's polling interval;
/// a failed fetch serves the last good answer with a flag.</summary>
public sealed partial class StockService(ConfigStore config, ILogger<StockService> log)
{
    private const int TimeoutMs = 6000;

    static StockService()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        Http.DefaultRequestHeaders.UserAgent.ParseAdd("PhoneBox/0.11");
    }

    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly HttpClient _http = Http;
    private Dictionary<string, StockQuote> _cache = [];
    private long _nextPoll;
    private long _updatedAt;
    private string? _error;
    private string _symbolsKey = "";

    private static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false })
        { Timeout = TimeSpan.FromMilliseconds(TimeoutMs), MaxResponseContentBufferSize = 2 * 1024 * 1024 };

    internal StockService(ConfigStore config, ILogger<StockService> log, HttpClient http) : this(config, log)
        => _http = http;

    [GeneratedRegex(@"v_(\w+)=""([^""]*)""")]
    private static partial Regex LineRe();

    [GeneratedRegex(@"\A(?:(?:sh|sz|bj)[0-9]{6}|hk[0-9]{5}|kr[0-9]{6}|us[a-z][a-z0-9]{0,7})\z", RegexOptions.CultureInvariant)]
    private static partial Regex CodePattern();

    internal static string? NormalizeCode(string? code)
    {
        var value = code?.Trim().ToLowerInvariant();
        return value is not null && CodePattern().IsMatch(value) ? value : null;
    }

    /// <summary>Quotes for the watchlist saved on the agent.</summary>
    public async Task<(List<StockQuote> Quotes, long Updated, string? Error)> SnapshotAsync()
    {
        await _gate.WaitAsync();
        try
        {
            var list = config.Get().Stocks.ToArray();
            var key = string.Join(",", list);
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (key != _symbolsKey || now >= _nextPoll)
            {
                if (key != _symbolsKey) _marketPoll.Clear();
                foreach (var stale in _cache.Keys.Except(list).ToList()) _cache.Remove(stale);
                var batches = await Task.WhenAll(list.GroupBy(c => c[..2] switch
                {
                    "us" => "worldstock", "kr" => "domestic", _ => "legacy"
                }).Select(g => FetchBatchAsync(g.Key, g.ToArray())));
                var next = batches.SelectMany(b => b.Quotes).ToDictionary(q => q.Code);
                foreach (var (code, q) in next) _cache[code] = q;
                lock (_minuteGate)
                {
                    foreach (var code in _overnight.Keys.Except(list).ToList()) _overnight.Remove(code);
                    foreach (var (code, q) in next)
                    {
                        if (q.Session != "overnight") { _overnight.Remove(code); continue; }
                        if (!_overnight.TryGetValue(code, out var series))
                            _overnight[code] = series = new OvernightSeries();
                        series.Add(q);
                    }
                }
                _error = next.Count == list.Length ? null : next.Count == 0 ? "no quotes" : "incomplete quotes";
                if (_error == null) _updatedAt = now;
                _symbolsKey = key;
                _nextPoll = now + batches.Select(b => b.Interval).DefaultIfEmpty(5000).Min();
            }
            return (list.Select(c => _cache.GetValueOrDefault(c)).OfType<StockQuote>().ToList(), _updatedAt, _error);
        }
        finally { _gate.Release(); }
    }

    private async Task<List<StockQuote>> LegacyQuotesAsync(string[] symbols)
    {
        var url = "https://qt.gtimg.cn/q=" + string.Join(",", symbols.Select(Sanitize));
        var bytes = await _http.GetByteArrayAsync(url);
        var text = Encoding.GetEncoding("GB18030").GetString(bytes);
        var quotes = new Dictionary<string, StockQuote>();
        foreach (Match m in LineRe().Matches(text))
        {
            var q = Parse(m.Groups[1].Value, m.Groups[2].Value.Split('~'));
            if (q is not null && symbols.Contains(q.Code, StringComparer.Ordinal)) quotes[q.Code] = q;
        }
        return quotes.Values.ToList();
    }

    /// <summary>Intraday minute prices ("分时图") for one symbol, as [hhmm, price] pairs,
    /// plus the previous close (the 0% baseline). Served through the agent so the phone
    /// never talks to the quote feed itself.</summary>
    public Task<MinuteResult> MinutesAsync(string code)
    {
        var selected = NormalizeCode(code);
        var watchlist = config.Get().Stocks;
        if (selected is null || !watchlist.Contains(selected, StringComparer.Ordinal))
            return Task.FromResult(new MinuteResult(null, 0, "", 0, "code not in watchlist"));
        lock (_minuteGate)
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            foreach (var stale in _minutes.Keys.Except(watchlist).ToList()) _minutes.Remove(stale);
            if (_overnight.TryGetValue(selected, out var series))
                return Task.FromResult(series.Snapshot());
            if (_minutes.TryGetValue(selected, out var cached) && now - cached.Attempted < 30_000)
                return cached.Request;
            var previous = cached.Request is { IsCompletedSuccessfully: true } request ? request.Result : null;
            var fetch = FetchMinutesAsync(selected, previous, now);
            _minutes[selected] = (now, fetch);
            return fetch;
        }
    }

    public sealed record MinuteResult(List<object[]>? Points, double PrevClose, string Date, long Updated, string? Error);
    // The US minute provider stops at the end of after-hours. During overnight
    // trading only plot trades observed by this agent. The exchange session spans
    // midnight. Store the first trade and one close per minute, in memory only.
    internal sealed class OvernightSeries
    {
        private readonly List<object[]> _points = [];
        private DateTimeOffset _last;
        private double _close;
        public void Add(StockQuote quote)
        {
            if (!DateTimeOffset.TryParse(quote.Time, out var time) || time <= _last) return;
            if (_points.Count > 0 && time.AddHours(-12).Date != _last.AddHours(-12).Date)
                _points.Clear();
            string stamp = time.ToString("HHmm", CultureInfo.InvariantCulture);
            if (_points.Count > 1 && (string)_points[^1][0] == stamp) _points.RemoveAt(_points.Count - 1);
            _points.Add([stamp, quote.Price]);
            _last = time;
            _close = quote.PrevClose;
        }
        public MinuteResult Snapshot() => new([.. _points], _close,
            _last.ToString("yyyyMMdd", CultureInfo.InvariantCulture), _last.ToUnixTimeMilliseconds(), null);
    }
    private readonly Dictionary<string, OvernightSeries> _overnight = [];
    private readonly Lock _minuteGate = new();
    private readonly Dictionary<string, (long Attempted, Task<MinuteResult> Request)> _minutes = [];

    private async Task<MinuteResult> FetchMinutesAsync(string code, MinuteResult? previous, long now)
    {
        try
        {
            if (code.StartsWith("kr", StringComparison.Ordinal))
                return await DomesticMinutesAsync(code, now);
            if (code.StartsWith("us", StringComparison.Ordinal))
            {
                try { return await ExtendedMinutesAsync(code, now); }
                catch (Exception ex) { log.LogDebug("Extended chart unavailable: {Error}", ex.GetType().Name); }
            }
            // The general endpoint returns only the most recent minute for US symbols.
            // Both feeds include the qt block with the previous close.
            var marketPath = code.StartsWith("us", StringComparison.Ordinal) ? "UsMinute" : "minute";
            var symbol = Sanitize(code);
            var url = $"https://proxy.finance.qq.com/ifzqgtimg/appstock/app/{marketPath}/query?code={symbol}";
            var json = await _http.GetStringAsync(url);
            using var doc = System.Text.Json.JsonDocument.Parse(json);
            var node = doc.RootElement.GetProperty("data").GetProperty(symbol);
            var root = node.GetProperty("data");
            var date = root.TryGetProperty("date", out var dt) ? dt.GetString() ?? "" : "";
            var pts = new List<object[]>();
            foreach (var row in root.GetProperty("data").EnumerateArray())
            {
                // each row: "hhmm price volume amount"
                var parts = row.GetString()?.Split(' ') ?? [];
                if (parts.Length >= 2 && double.TryParse(parts[1], System.Globalization.NumberStyles.Float,
                        System.Globalization.CultureInfo.InvariantCulture, out var p) && double.IsFinite(p) && p > 0)
                    pts.Add([parts[0], p]);
            }
            if (pts.Count == 0) throw new InvalidDataException("No usable minute prices");
            double prev = 0;
            if (node.TryGetProperty("qt", out var qt) &&
                qt.TryGetProperty(symbol, out var qa) && qa.GetArrayLength() > 4 &&
                double.TryParse(qa[4].GetString(), System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out var pv) && double.IsFinite(pv) && pv > 0)
                prev = pv;
            return new MinuteResult(pts, prev, date, now, null);
        }
        catch (Exception ex)
        {
            log.LogDebug("stock minutes fetch failed: {Error}", ex.GetType().Name);
            return previous?.Points is not null ? previous with { Error = "stale" } : new(null, 0, "", 0, "fetch failed");
        }
    }

    private static string Sanitize(string code) =>
        // the feed expects lowercase exchange prefixes and a plain symbol
        code.StartsWith("us") ? "us" + code[2..].ToUpperInvariant() : code;

    private static StockQuote? Parse(string code, string[] f)
    {
        // fields: 1 name, 3 price, 4 prev close, 31 change, 32 change %, 30 quote time (A-shares)
        var normalized = NormalizeCode(code);
        if (normalized is null || f.Length < 34) return null;
        try
        {
            var name = f[1].Trim();
            var price = ParseD(f[3]);
            var prev = ParseD(f[4]);
            if (price <= 0) return null;
            var change = ParseD(f[31]);
            var pct = ParseD(f[32]);
            var market = normalized[..2] switch { "hk" => "HK", "us" => "US", _ => "A" };
            var englishName = market is "HK" or "US" && f.Length > 46 ? f[46].Trim() : "";
            return new StockQuote(normalized, name, price, prev, change, pct, market, f[30],
                englishName.Length > 0 ? englishName : null);
        }
        catch { return null; }
    }

    private static double ParseD(string s) =>
        double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) ? v : 0;
}
