using Microsoft.AspNetCore.Http;
using PhoneBox.Agent;
using Xunit;

public sealed class WorkAlertStoreTests : IDisposable
{
    private readonly string folder = Directory.CreateTempSubdirectory("phonebox-read-").FullName;
    private string FilePath => Path.Combine(folder, "test.work-alerts.json");
    public void Dispose() => Directory.Delete(folder, true);

    [Fact]
    public void AnOfflineFirstDismissalCanReachTheSameComputerAfterRestart()
    {
        var scope = new WorkAlertStore(FilePath).Snapshot.Scope;
        var next = new WorkAlertStore(FilePath);
        Assert.Equal(200, next.Apply(scope, "1", null, out var saved));
        Assert.Equal(["1"], saved.Read);
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(FilePath));
    }

    [Fact]
    public void DeltasSurviveRestartAndUndoDoesNotRemoveOtherDeviceChanges()
    {
        var a = new WorkAlertStore(FilePath);
        var scope = a.Snapshot.Scope;
        Assert.Equal(200, a.Apply(scope, "-x6z,123", null, out var first));
        Assert.Equal(200, a.Apply(scope, "123", null, out var repeat));
        Assert.Same(first, repeat);
        Assert.Equal(200, a.Apply(scope, "7y", "-x6z", out var second));
        Assert.True(second.Version > first.Version);
        Assert.Equal(["-x6z", "123"], first.Read);
        var restored = new WorkAlertStore(FilePath).Snapshot;
        Assert.Equal(scope, restored.Scope);
        Assert.Equal(second.Version, restored.Version);
        Assert.Equal(["123","7y"], restored.Read);
    }

    [Fact]
    public async Task IndependentDismissalsMergeAndStorageStaysBounded()
    {
        var store = new WorkAlertStore(FilePath);
        var scope = store.Snapshot.Scope;
        await Task.WhenAll(Enumerable.Range(1, 10).Select(i => Task.Run(() =>
            Assert.Equal(200, store.Apply(scope, i.ToString(), null, out _)))));
        Assert.Equal(10, store.Snapshot.Read.Length);
        var recent = Enumerable.Range(100, WorkAlertStore.Capacity).Select(i => i.ToString()).ToArray();
        Assert.Equal(200, store.Apply(scope, string.Join(",", recent), null, out var after));
        Assert.Equal(recent, after.Read);
        Assert.Equal(400, store.Apply(scope, string.Join(",", recent) + ",last", null, out _));
    }

    [Theory]
    [InlineData("not-an-alert")]
    [InlineData("1,2,")]
    [InlineData("x/0")]
    [InlineData("-")]
    [InlineData("abcdefgh")]
    [InlineData("a\n")]
    [InlineData("")]
    [InlineData(null)]
    public void InvalidIdentifiersAreNeverSaved(string? value)
    {
        var store = new WorkAlertStore(FilePath);
        Assert.Equal(400, store.Apply(store.Snapshot.Scope, value, null, out _));
        Assert.Equal(400, store.Apply(store.Snapshot.Scope, "valid", "valid", out _));
        Assert.Equal(409, store.Apply("another", "a", null, out _));
        Assert.Empty(store.Snapshot.Read);
        var restored = new WorkAlertStore(FilePath).Snapshot;
        Assert.Equal(0, restored.Version);
        Assert.Empty(restored.Read);
    }

    [Fact]
    public void UnwritableFileDoesNotPretendItWasShared()
    {
        File.WriteAllText(FilePath, "{");
        var store = new WorkAlertStore(FilePath);
        Directory.CreateDirectory(FilePath + ".tmp");
        Assert.Equal(503, store.Apply(store.Snapshot.Scope, "abc", null, out _));
        Assert.Empty(store.Snapshot.Read);
        Assert.Equal("{", File.ReadAllText(FilePath));
    }

    [Fact]
    public void RouteWorksThroughBothPairedTransports()
    {
        PathString endpoint = "/api/work/alerts";
        Assert.True(Lan.AllowedOverLan(endpoint));
        Assert.True(UsbLink.Allowed("POST", endpoint));
    }
}
