using PhoneBox.Agent;
using Xunit;

public sealed class MacPanelSessionTests
{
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
