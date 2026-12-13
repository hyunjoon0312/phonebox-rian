using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

public sealed class ShortcutGridEditTests : IDisposable
{
    private readonly string path = Path.Combine(Path.GetTempPath(), $"phonebox-grid-{Guid.NewGuid():N}.json");
    private readonly ConfigStore store;
    public ShortcutGridEditTests()
    {
        File.WriteAllText(path, """
        {"shortcuts":[{"id":"a","cmd":"builtin:mute","label":"A"},{"id":"b","cmd":"builtin:lock","label":"B"}],
        "pages":[{"id":"p","title":"Test","widgets":[
          {"id":"grid","type":"shortcuts","options":{"columns":3,"grouped":true,"ids":["a"]}},
          {"id":"stack","type":"stack","options":{"widgets":[{"type":"shortcuts","id":"card","options":{"columns":3}}]}},
          {"id":"other","type":"clock"}]}]}
        """);
        store = new ConfigStore(path);
    }
    public void Dispose() { File.Delete(path); File.Delete(path + ".bak"); }
    private ShortcutGridEdit.Result Save(string items, string widget = "grid", long? version = null) =>
        ShortcutGridEdit.Apply(store, "", "p", widget, version ?? store.Version, items, 4,
            id => id == "app" ? new AppEntry("app", "Example", "/Applications/Example.app") : null, true);

    [Fact]
    public void ReorderAndCreateAtomically()
    {
        var before = store.Version;
        var result = Save("""[{"id":"b"},{"url":"https://example.com/docs","label":"Docs"},{"app":"app"},{"id":"a"}]""");
        Assert.Equal(200, result.Status);
        var saved = store.Get();
        Assert.Equal(4, saved.Shortcuts.Count);
        var grid = saved.Pages.First().Widgets!.First();
        Assert.True(grid.Bool("grouped"));
        Assert.Equal(4, grid.Int("columns"));
        Assert.Equal(new[]{"b",saved.Shortcuts[2].Id,saved.Shortcuts[3].Id,"a"},grid.Opt("ids")!.Value.Deserialize<string[]>());
        Assert.Equal("https://example.com/docs", saved.Shortcuts[2].Cmd);
        Assert.True(saved.Shortcuts[2].SiteIcon);
        Assert.Equal("/Applications/Example.app", saved.Shortcuts[3].Cmd);
        Assert.Null(saved.Shortcuts[3].Args);
        Assert.Equal(409, Save("[]", version:before).Status);
        Assert.Equal(200, Save("[]").Status);
        Assert.True(store.Get().Pages.First().Widgets!.First().Bool("emptyGrid"));
        Assert.Equal(4,store.Get().Shortcuts.Count);
    }

    [Theory]
    [InlineData("""[{"url":"http://example.com"}]""")]
    [InlineData("""[{"url":"https://localhost/"}]""")]
    [InlineData("""[{"url":"https://user@example.org"}]""")]
    [InlineData("""[{"url":"file:///tmp/demo"}]""")]
    [InlineData("""[{"url":"https://example.com"},{"app":"/Applications/Example.app"}]""")]
    [InlineData("""[{"id":"b","cmd":"custom"}]""")]
    [InlineData("""[{"id":"b"},{"id":"b"}]""")]
    [InlineData("""[{"id":"unknown"}]""")]
    [InlineData("""[{"app":"app","url":"https://example.com"}]""")]
    public void InvalidEntriesLeaveConfigAlone(string json)
    {
        var before = File.ReadAllText(path);
        Assert.Equal(400, Save(json).Status);
        Assert.Equal(before,File.ReadAllText(path));
        Assert.Equal(2,store.Get().Shortcuts.Count);
    }

    [Fact]
    public void OnlyTheNamedGridChanges()
    {
        Assert.Equal(404, Save("[]","other").Status);
        Assert.Equal(200, Save("""[{"id":"b"}]""","stack:card").Status);
        var page = store.Get().Pages.First();
        Assert.Equal(3,page.Widgets![0].Int("columns"));
        Assert.Equal("b",StackWidgets.Children(page.Widgets[1])[0].Options!["ids"][0].GetString());
    }
}
