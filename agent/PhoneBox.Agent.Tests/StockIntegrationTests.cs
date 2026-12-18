using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using PhoneBox.Agent;
using Xunit;

public sealed class StockIntegrationTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("phonebox-markets-").FullName;

    [Fact]
    public void NormalizesTheWatchlist()
    {
        var path = Path.Combine(_root, "config.json");
        File.WriteAllText(path, """
            {"stocks":[" SH000001 ","sh000001","HK00700","usAAPL","hk5","usMicrosoft","sh123456?"]}
            """);
        var cfg = new ConfigStore(path).Get();

        Assert.Equal(["sh000001", "hk00700", "usaapl"], cfg.Stocks);
    }

    [Fact]
    public async Task ChartRequestsOutsideTheWatchlistDoNotReachTheFeed()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        var stocks = new StockService(store, NullLogger<StockService>.Instance);
        var rejected = await stocks.MinutesAsync("sh000001");
        Assert.Null(rejected.Points);
        Assert.Equal("code not in watchlist", rejected.Error);
    }

    [Fact]
    public async Task PartialRefreshRetainsPreviousQuoteAndRejectsInvalidPrices()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        Assert.Null(store.Save("""{"stocks":["sh000001","hk00700"]}"""));
        using var feed = new QuoteFeed();
        using var http = new HttpClient(feed);
        var stocks = new StockService(store, NullLogger<StockService>.Instance, http);

        feed.Body = Quote("sh000001", "3375.21") + Quote("hk00700", "410.8");
        var first = await stocks.SnapshotAsync();
        Assert.Equal(2, first.Quotes.Count);
        Assert.Null(first.Error);

        Assert.Null(store.Save("""{"stocks":["sh000001","hk00700","usaapl"]}"""));
        feed.Body = Quote("sh000001", "3377.25") + Quote("usAAPL", "0");
        var partial = await stocks.SnapshotAsync();
        Assert.Equal("incomplete quotes", partial.Error);
        Assert.Equal(first.Updated, partial.Updated);
        Assert.Collection(partial.Quotes,
            quote => Assert.Equal(3377.25, quote.Price),
            quote => Assert.Equal(first.Quotes[1], quote));
    }

    [Fact]
    public async Task QuotesCarryEnglishNamesForUsAndHongKongSymbols()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        Assert.Null(store.Save("""{"stocks":["usaapl","hk00700","sh000001"]}"""));
        using var feed = new QuoteFeed
        {
            Body = Quote("usAAPL", "355.58", "苹果", "Apple Inc.")
                + Quote("hk00700", "352.4", "腾讯控股", "TENCENT")
                + Quote("sh000001", "3375.21", "上证指数")
        };
        using var http = new HttpClient(feed);
        var stocks = new StockService(store, NullLogger<StockService>.Instance, http);

        var snapshot = await stocks.SnapshotAsync();

        Assert.Collection(snapshot.Quotes,
            quote =>
            {
                Assert.Equal("苹果", quote.Name);
                Assert.Equal("Apple Inc.", quote.EnglishName);
            },
            quote =>
            {
                Assert.Equal("腾讯控股", quote.Name);
                Assert.Equal("TENCENT", quote.EnglishName);
            },
            quote =>
            {
                Assert.Equal("上证指数", quote.Name);
                Assert.Null(quote.EnglishName);
            });
    }

    private static string Quote(string code, string price, string? name = null, string? englishName = null)
    {
        var fields = new string[47];
        fields[1] = name ?? code;
        fields[3] = price;
        fields[45] = "123456.78"; // market value, never a fallback share price
        if (englishName is not null) fields[46] = englishName;
        return $"v_{code}=\"{string.Join('~', fields)}\";\n";
    }

    [Fact]
    public async Task MinuteDataDropsInvalidPricesAndRejectsAnEmptySeries()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        Assert.Null(store.Save("""{"stocks":["sh000001","hk00700"]}"""));
        using var feed = new QuoteFeed
        {
            Body = """
                {"data":{
                  "sh000001":{"data":{"date":"20261125","data":["0930 0 0 0","0931 -1 0 0","0932 3375.21 0 0"]}},
                  "hk00700":{"data":{"date":"20261125","data":["0930 0 0 0"]}}
                }}
                """
        };
        using var http = new HttpClient(feed);
        var stocks = new StockService(store, NullLogger<StockService>.Instance, http);

        var minutes = await stocks.MinutesAsync("sh000001");
        Assert.Null(minutes.Error);
        Assert.Equal(new object[] { "0932", 3375.21 }, Assert.Single(minutes.Points!));
        var unavailable = await stocks.MinutesAsync("hk00700");
        Assert.Null(unavailable.Points);
        Assert.NotNull(unavailable.Error);
    }

    [Fact]
    public async Task UsChartUsesTheFullSessionFeedWithTheProviderTickerCasing()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        Assert.Null(store.Save("""{"stocks":["usnvda"]}"""));
        using var feed = new QuoteFeed
        {
            Reply = uri => uri.PathAndQuery.EndsWith("/UsMinute/query?code=usNVDA", StringComparison.Ordinal)
                ? """{"data":{"usNVDA":{"data":{"date":"20261209","data":["0930 130.92 19150526","0931 131.10 20000000"]},"qt":{"usNVDA":["200","NVIDIA","NVDA","131.10","130.14"]}}}}"""
                : """{"data":{"usNVDA":{"data":{"date":"","data":["0931 131.10 20000000"]}}}}"""
        };
        using var http = new HttpClient(feed);
        var stocks = new StockService(store, NullLogger<StockService>.Instance, http);

        var minutes = await stocks.MinutesAsync("usnvda");

        Assert.Null(minutes.Error);
        Assert.Collection(minutes.Points!,
            point => Assert.Equal(new object[] { "0930", 130.92 }, point),
            point => Assert.Equal(new object[] { "0931", 131.10 }, point));
        Assert.Equal("20261209", minutes.Date);
        Assert.Equal(130.14, minutes.PrevClose);
    }

    [Theory]
    [InlineData("OVERNIGHT", "2026-12-10T21:12:00-05:00", "106", "overnight", 106)]
    [InlineData("OVERNIGHT", "2026-12-11T01:01:00-05:00", "104", "overnight", 104)]
    [InlineData("OVERNIGHT", "2026-12-10T01:01:00-05:00", "102", "regular", 100)]
    [InlineData("UNKNOWN", "2026-12-10T21:12:00-05:00", "106", "regular", 100)]
    [InlineData("AFTER_MARKET", "2026-12-10T19:59:00-05:00", "105", "post", 105)]
    [InlineData("PRE_MARKET", "2026-12-11T08:12:00-05:00", "103", "pre", 103)]
    [InlineData("PRE_MARKET", "2026-12-10T08:12:00-05:00", "103", "regular", 100)]
    [InlineData("AFTER_MARKET", "2026-12-10T19:59:00-05:00", "0", "regular", 100)]
    public void ChoosesOnlyValidNewerExtendedTrades(string type, string at, string price, string session, double expected)
    {
        using var doc = System.Text.Json.JsonDocument.Parse($$"""
            {"stockExchangeType":{"nationType":"USA","delayTime":15},"symbolCode":"AAPL","closePrice":"100",
             "localTradedAt":"2026-12-10T16:00:00-05:00","marketStatus":"CLOSE",
             "overMarketPriceInfo":{"overMarketStatus":"OPEN","tradingSessionType":"{{type}}",
             "localTradedAt":"{{at}}","overPrice":"{{price}}","fluctuationsRatio":"3.4"}
            }
            """);
        var quote = Assert.IsType<StockQuote>(StockService.ParseMarketQuote(doc.RootElement));
        Assert.Equal(session, quote.Session);
        Assert.Equal(expected, quote.Price);
        Assert.Equal(100d, quote.RegularPrice);
        Assert.Equal(15, quote.DelayMinutes);
        Assert.Equal(session != "regular", quote.Trading);
        if (quote.Trading) Assert.Equal(3.4, quote.ChangePct);
    }

    [Fact]
    public async Task SearchMapsOnlySupportedUniqueSymbols()
    {
        using var feed = new QuoteFeed { Body = """
            {"result":{"items":[{"code":"AAPL","typeCode":"NASDAQ"},{"code":"AAPL","typeCode":"NASDAQ"},
              {"code":"005930","typeCode":"KOSPI"},{"code":"BAD?","typeCode":"NYSE"},{"code":"ZZ","typeCode":"OTHER"}]}}
            """ };
        using var http = new HttpClient(feed);
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        var stocks = new StockService(store, NullLogger<StockService>.Instance, http);
        var matches = await stocks.SearchAsync("애플", CancellationToken.None);
        Assert.Equal(["usaapl", "kr005930"], matches.Select(x => x.Code));
    }

    [Fact]
    public async Task UsFundUsesItsExchangeSuffixForExtendedHours()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        Assert.Null(store.Save("""{"stocks":["usfund"]}"""));
        using var feed = new QuoteFeed
        {
            Reply = url => url.AbsolutePath.EndsWith("FUND,FUND.O,FUND.K", StringComparison.Ordinal)
                ? """
                  {"datas":[{"stockExchangeType":{"nationType":"USA"},"symbolCode":"FUND","closePrice":"101",
                    "localTradedAt":"2026-12-10T16:00:00-05:00","overMarketPriceInfo":{"tradingSessionType":"AFTER_MARKET",
                    "localTradedAt":"2026-12-10T18:12:00-05:00","overPrice":"102","overMarketStatus":"CLOSE"}}]}
                  """
                : "{}"
        };
        using var http = new HttpClient(feed);
        var quote = Assert.Single((await new StockService(store, NullLogger<StockService>.Instance, http).SnapshotAsync()).Quotes);
        Assert.Equal("post", quote.Session);
        Assert.Equal(102, quote.Price);
        Assert.False(quote.Trading);
    }

    [Fact]
    public void OvernightSeriesKeepsOneSessionAcrossMidnightAndRejectsOutOfOrderTrades()
    {
        var series = new StockService.OvernightSeries();
        void Trade(string at, double price) => series.Add(new("usdemo", "Demo", price, 100, price - 100,
            price - 100, "US", $"2026-12-{at}-05:00", Session: "overnight"));
        Trade("10T23:59:07", 100);
        Trade("11T00:01:02", 101);
        var first = series.Snapshot();
        Trade("11T00:01:40", 102);
        Trade("11T00:01:15", 103);
        Assert.Equal(101d, first.Points![1][1]);
        var current = series.Snapshot();
        Assert.Equal(2, current.Points!.Count);
        Assert.Equal(102d, current.Points[1][1]);
        Trade("11T20:01:40", 105);
        Assert.Equal(105d, Assert.Single(series.Snapshot().Points!)[1]);
    }

    [Fact]
    public async Task OvernightSlideUsesObservedPricesInsteadOfPreviousAfterHoursChart()
    {
        var store = new ConfigStore(Path.Combine(_root, "config.json"));
        Assert.Null(store.Save("""{"stocks":["usdemo"]}"""));
        using var feed = new QuoteFeed { Body = """
            {"datas":[{"stockExchangeType":{"nationType":"USA"},"symbolCode":"DEMO","closePrice":"100",
            "localTradedAt":"2026-12-10T16:00:00-05:00","overMarketPriceInfo":{"tradingSessionType":"OVERNIGHT",
            "localTradedAt":"2026-12-10T21:12:00-05:00","overPrice":"99","overMarketStatus":"OPEN",
            "compareToPreviousClosePrice":"-1","fluctuationsRatio":"-1"}}]}
            """ };
        using var http = new HttpClient(feed);
        var service = new StockService(store, NullLogger<StockService>.Instance, http);
        var quote = Assert.Single((await service.SnapshotAsync()).Quotes);
        Assert.Equal("overnight", quote.Session);
        Assert.Equal(-1, quote.ChangePct);
        var chart = await service.MinutesAsync("usdemo");
        Assert.Equal(100, chart.PrevClose);
        Assert.Equal(99d, Assert.Single(chart.Points!)[1]);
        Assert.Null((await service.MinutesAsync("usother")).Points);
    }

    private sealed class QuoteFeed : HttpMessageHandler
    {
        public string Body { get; set; } = "";
        public Func<Uri, string>? Reply { get; set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel) =>
            Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new ByteArrayContent(Encoding.GetEncoding("GB18030").GetBytes(Reply?.Invoke(request.RequestUri!) ?? Body)) });
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);
}
