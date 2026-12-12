using PhoneBox.Agent;
using Xunit;

public sealed class ShortcutSitesTests
{
    [Theory]
    [InlineData("https://localhost/file")]
    [InlineData("https://10.0.0.1/home")]
    [InlineData("https://user@example.org/path")]
    [InlineData("https://example.org:9000/")]
    [InlineData("file:///example")]
    [InlineData("builtin:keys")]
    public void RejectsNonWebsiteTargets(string cmd) =>
        Assert.Null(ShortcutSites.Origin(new Shortcut { SiteIcon = true, Cmd = cmd }));

    [Fact]
    public async Task OnlyEnabledSitesRequestFixedPathsAndReuseAnIcon()
    {
        var shortcut = new Shortcut { Cmd = "http://example.org/private?query=one#anchor" };
        Assert.Null(ShortcutSites.Origin(shortcut));
        shortcut.SiteIcon = true;
        var origin = Assert.IsType<Uri>(ShortcutSites.Origin(shortcut));
        Assert.Equal("https://example.org/", origin.AbsoluteUri);
        using var feed = new Icons();
        using var http = new HttpClient(feed);
        using var source = new RadioLogoCache(http: http);
        for (int i = 0; i < 2; i++)
        {
            var result = await ShortcutSites.PictureAsync(origin, source);
            Assert.Equal("image/x-icon", result?.ContentType);
        }
        Assert.Equal(["https://example.org/apple-touch-icon.png", "https://example.org/favicon.ico"], feed.Paths);
    }

    private sealed class Icons : HttpMessageHandler
    {
        public List<string> Paths { get; } = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Paths.Add(request.RequestUri!.AbsoluteUri);
            var bytes = new byte[60];
            if (request.RequestUri.AbsolutePath == "/favicon.ico") bytes[2] = 1;
            return Task.FromResult(new HttpResponseMessage { Content = new ByteArrayContent(bytes) });
        }
    }
}
