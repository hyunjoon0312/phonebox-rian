using PhoneBox.Agent;
using Xunit;

public sealed class MacPanelSessionTests
{
    [Theory]
    [InlineData("ersinkoc/phonebox", true)]
    [InlineData(" ErsinKoc/PhoneBox/ ", false)]
    [InlineData(" ", true)]
    public void MacAvoidsUpstreamReleasesThatDropSessionState(string repo, bool auto)
    {
        var updates = new UpdateConfig { Repo = repo, Auto = auto };
        updates.Normalize(isMac: true);
        Assert.Equal("hyunjoon0312/phonebox-rian", updates.Repo);
        Assert.False(updates.Auto);
    }

    [Theory]
    [InlineData("hyunjoon0312/phonebox-rian", true, true)]
    [InlineData("another/fork", true, false)]
    [InlineData("ersinkoc/phonebox", false, true)]
    public void RetainsOtherUpdateChoices(string repo, bool isMac, bool auto)
    {
        var updates = new UpdateConfig { Repo = repo, Auto = auto };
        updates.Normalize(isMac);
        Assert.Equal(repo, updates.Repo);
        Assert.Equal(auto, updates.Auto);
    }

    [Fact]
    public void MissingUpdateSettingsUsePlatformDefaults()
    {
        var config = ConfigStore.Normalize(new AgentConfig { Updates = null! });
        Assert.Equal(OperatingSystem.IsMacOS() ? "hyunjoon0312/phonebox-rian" : "ersinkoc/phonebox", config.Updates.Repo);
        Assert.Equal(!OperatingSystem.IsMacOS(), config.Updates.Auto);
    }

    [Theory]
    [InlineData(true, 0, false, true, false)]
    [InlineData(true, 100, true, false, false)]
    [InlineData(false, 0.1, false, false, true)]
    [InlineData(false, 1.9, true, false, true)]
    [InlineData(false, 2, false, false, false)]
    [InlineData(false, -1, false, false, false)]
    public void OnlyRecentUnlockedInputKeepsPage(bool locked, double seconds, bool screenOff, bool clock, bool active)
    {
        Assert.Equal(new SessionLockMonitor.PanelSession(clock, active),
            SessionLockMonitor.ForPanel(locked, seconds, screenOff));
    }

    [Fact]
    public void UnknownSessionDoesNotForceClock() =>
        Assert.Null(SessionLockMonitor.ForPanel(null, 0, false));

    [Fact]
    public void MacInputTimeIsAvailableWithoutReadingEvents()
    {
        if (OperatingSystem.IsMacOS()) Assert.True(MacSessionLock.InputIdleSeconds() >= 0);
    }
}
