using PhoneBox.Agent;
using Xunit;

public sealed class ShortcutGridEditTests
{
    private static AppEntry? Resolve(string id) => id == "mail" ? new(id, "Mail", Path.GetFullPath("Mail.app")) : null;

    [Fact]
    public void ResolvesOnlyInstalledMacApps()
    {
        var draft = new ShortcutGridEdit.Draft("mail", null, null);
        var key = ShortcutGridEdit.Create(draft, Resolve, true);
        Assert.Equal(Path.GetFullPath("Mail.app"), key!.Cmd);
        Assert.Equal("Mail", key.Label);
        Assert.Null(ShortcutGridEdit.Create(draft, Resolve, false));
        Assert.Null(ShortcutGridEdit.Create(draft with { App = "/tmp/Other.app" }, Resolve, true));
        Assert.Null(ShortcutGridEdit.Create(draft with { Url = "https://example.org" }, Resolve, true));
        Assert.Null(ShortcutGridEdit.Create(draft, id => new(id, "Mail", "Mail.app"), true));
        Assert.Null(ShortcutGridEdit.Create(draft, id => new(id, "Mail", Path.GetFullPath("Mail.exe")), true));
    }

    [Fact]
    public void DefaultsToHostnameAndRequestsSiteIcon()
    {
        var draft = new ShortcutGridEdit.Draft(null, "https://example.org", null);
        var key = ShortcutGridEdit.Create(draft, Resolve, false);
        Assert.Equal("https://example.org/", key!.Cmd);
        Assert.Equal("example.org", key.Label);
        Assert.True(key.SiteIcon);
        Assert.Equal("Docs", ShortcutGridEdit.Create(draft with { Label = " Docs " }, Resolve, true)!.Label);
        Assert.Null(ShortcutGridEdit.Create(draft with { Label = new string('a', 61) }, Resolve, true));
    }

    [Theory]
    [InlineData("https://127.0.0.1")]
    [InlineData("https://localhost")]
    [InlineData("http://example.org")]
    [InlineData("https://example.org:8080")]
    [InlineData("https://user@example.org")]
    [InlineData("file:///tmp/test")]
    public void RejectsUnsupportedAddresses(string url) =>
        Assert.Null(ShortcutGridEdit.Create(new(null, url, null), Resolve, true));
}
