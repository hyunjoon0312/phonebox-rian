using System.Globalization;
using System.Text.Json;

namespace PhoneBox.Agent;

public sealed partial class StockService
{
    public sealed record SearchRequest(string? Query);
    public sealed record SearchMatch(string Code, string Symbol, string Name, string Exchange);

    private static string Field(JsonElement obj, string key) =>
        obj.TryGetProperty(key, out var value) ? value.ToString().Trim() : "";

    public async Task<List<SearchMatch>> SearchAsync(string query, CancellationToken ct)
    {
        var uri = "https://m.stock.naver.com/front-api/search/autoComplete?target=stock&query=" + Uri.EscapeDataString(query);
        using var doc = JsonDocument.Parse(await _http.GetByteArrayAsync(uri, ct));
        var matches = new List<SearchMatch>();
        foreach (var item in doc.RootElement.GetProperty("result").GetProperty("items").EnumerateArray())
        {
            var symbol = Field(item, "code").ToUpperInvariant();
            var exchange = Field(item, "typeCode");
            var prefix = exchange switch
            {
                "NASDAQ" or "NYSE" or "AMEX" => "us",
                "KOSPI" or "KOSDAQ" => "kr",
                "HKEX" => "hk", "SHANGHAI" => "sh", "SHENZHEN" => "sz", _ => null
            };
            if (prefix == null || NormalizeCode(prefix + symbol) is not { } code || matches.Any(m => m.Code == code)) continue;
            matches.Add(new(code, symbol, Field(item, "name"), exchange));
            if (matches.Count == 12) break;
        }
        return matches;
    }

    // Each market can request a different cadence. An open market must not accelerate a closed one.
    private readonly Dictionary<string, long> _marketPoll = [];
    private async Task<(List<StockQuote> Quotes, int Interval)> FetchBatchAsync(string market, string[] symbols)
    {
        var key = string.Join(",", symbols);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (_marketPoll.TryGetValue(key, out var until) && until > now)
            return (symbols.Select(s => _cache.GetValueOrDefault(s)).OfType<StockQuote>().ToList(), (int)(until - now));
        var interval = market == "legacy" ? 15000 : 5000;
        List<StockQuote> quotes;
        try
        {
            if (market == "legacy") quotes = await LegacyQuotesAsync(symbols);
            else
            {
                // Existing US codes do not encode the listing exchange. Nasdaq uses .O and some NYSE Arca listings use .K.
                var tickers = symbols.Select(c => c[2..].ToUpperInvariant());
                if (market == "worldstock") tickers = tickers.SelectMany(t => new[] { t, t + ".O", t + ".K" });
                var url = $"https://polling.finance.naver.com/api/realtime/{market}/stock/{string.Join(",", tickers)}";
                using var doc = JsonDocument.Parse(await _http.GetByteArrayAsync(url));
                if (doc.RootElement.TryGetProperty("pollingInterval", out var hint) && hint.TryGetInt32(out var ms))
                    interval = Math.Clamp(ms, 5000, 120000);
                quotes = doc.RootElement.GetProperty("datas").EnumerateArray()
                    .Select(ParseMarketQuote).OfType<StockQuote>().Where(q => symbols.Contains(q.Code))
                    .DistinctBy(q => q.Code).ToList();
            }
        }
        catch (Exception ex)
        {
            log.LogDebug("Quote service unavailable: {Error}", ex.GetType().Name);
            quotes = [];
        }
        if (market == "worldstock" && quotes.Count == 0 && symbols.All(c => !_cache.ContainsKey(c)))
        {
            try { quotes = await LegacyQuotesAsync(symbols); }
            catch (Exception ex) { log.LogDebug("Regular quotes unavailable: {Error}", ex.GetType().Name); }
        }
        if (quotes.Count == symbols.Length) _marketPoll[key] = now + interval;
        return (quotes, interval);
    }

    internal static StockQuote? ParseMarketQuote(JsonElement row)
    {
        if (row.ValueKind != JsonValueKind.Object || !row.TryGetProperty("stockExchangeType", out var exchange)
            || exchange.ValueKind != JsonValueKind.Object) return null;
        var prefix = Field(exchange, "nationType") switch { "USA" => "us", "KOR" => "kr", _ => null };
        if (prefix == null || NormalizeCode(prefix + Field(row, "symbolCode")) is not { } code) return null;
        var regular = ParseD(Field(row, "closePrice").Replace(",", ""));
        if (regular <= 0 || !DateTimeOffset.TryParse(Field(row, "localTradedAt"), out var time)) return null;
        var session = "regular";
        var price = regular;
        var trading = Field(row, "marketStatus") == "OPEN";
        var selected = row;
        // Session status and offset come from the exchange, including holidays and DST.
        if (row.TryGetProperty("overMarketPriceInfo", out var over) && over.ValueKind == JsonValueKind.Object &&
            DateTimeOffset.TryParse(Field(over, "localTradedAt"), out var when) && when >= time &&
            ParseD(Field(over, "overPrice").Replace(",", "")) is > 0 and var extended &&
            (Field(over, "tradingSessionType") is "PRE_MARKET" or "AFTER_MARKET" ||
             prefix == "us" && Field(over, "tradingSessionType") == "OVERNIGHT"))
        {
            session = Field(over, "tradingSessionType") switch
            {
                "PRE_MARKET" => "pre", "AFTER_MARKET" => "post", _ => "overnight"
            };
            time = when;
            price = extended;
            trading = Field(over, "overMarketStatus") == "OPEN";
            selected = over;
        }
        var delta = ParseD(Field(selected, "compareToPreviousClosePrice").Replace(",", ""));
        var pct = ParseD(Field(selected, "fluctuationsRatio"));
        return new(code, Field(row, "stockName"), price, price - delta, delta, pct, prefix.ToUpperInvariant(),
            time.ToString("O", CultureInfo.InvariantCulture), Session: session, Trading: trading,
            RegularPrice: regular, DelayMinutes: int.TryParse(Field(exchange, "delayTime"), out var delay) ? delay : null, Source: "NAVER");
    }

    private async Task<MinuteResult> DomesticMinutesAsync(string code, long now)
    {
        var url = $"https://api.stock.naver.com/chart/domestic/item/{code[2..]}/minute?periodType=day";
        using var doc = JsonDocument.Parse(await _http.GetByteArrayAsync(url));
        var points = new List<object[]>();
        string date = "";
        foreach (var row in doc.RootElement.EnumerateArray())
        {
            var stamp = Field(row, "localDateTime");
            if (stamp.Length < 12 || ParseD(Field(row, "currentPrice")) is not (> 0 and var price)) continue;
            date = stamp[..8];
            points.Add([stamp[8..12], price]);
        }
        if (points.Count == 0) throw new InvalidDataException();
        return new(points, 0, date, now, null);
    }

    private async Task<MinuteResult> ExtendedMinutesAsync(string code, long now)
    {
        var url = $"https://query1.finance.yahoo.com/v8/finance/chart/{code[2..].ToUpperInvariant()}?interval=1m&range=1d&includePrePost=true";
        using var doc = JsonDocument.Parse(await _http.GetByteArrayAsync(url));
        var data = doc.RootElement.GetProperty("chart").GetProperty("result")[0];
        var meta = data.GetProperty("meta");
        var times = data.GetProperty("timestamp");
        var prices = data.GetProperty("indicators").GetProperty("quote")[0].GetProperty("close");
        var offset = TimeSpan.FromSeconds(meta.GetProperty("gmtoffset").GetInt32());
        var points = new List<object[]>();
        string date = "";
        for (var i = 0; i < Math.Min(times.GetArrayLength(), prices.GetArrayLength()); i++)
        {
            if (prices[i].ValueKind != JsonValueKind.Number || !prices[i].TryGetDouble(out var price) || !double.IsFinite(price) || price <= 0) continue;
            var stamp = DateTimeOffset.FromUnixTimeSeconds(times[i].GetInt64()).ToOffset(offset);
            date = stamp.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
            points.Add([stamp.ToString("HHmm", CultureInfo.InvariantCulture), price]);
        }
        if (points.Count < 2) throw new InvalidDataException();
        return new(points, ParseD(Field(meta, "chartPreviousClose")), date, now, null);
    }
}
