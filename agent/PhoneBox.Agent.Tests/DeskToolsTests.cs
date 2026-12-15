using PhoneBox.Agent;
using Xunit;

public class DeskToolsTests
{
    [Fact]
    public void OnlyAnEnabledOrcaPanelWithTheBellCanOpenAlertPullRequests()
    {
        var request = new Microsoft.AspNetCore.Http.DefaultHttpContext().Request;
        var widget = new WidgetConfig { Type = "orca-sessions" };
        var page = new PageConfig { Enabled = true, Widgets = [widget] };
        var config = new AgentConfig { Pages = [page] };
        Assert.False(DeskTools.HasAlertBell(config, request));
        widget.Set("homeAlerts", true);
        Assert.True(DeskTools.HasAlertBell(config, request));
        page.Enabled = false;
        Assert.False(DeskTools.HasAlertBell(config, request));
    }

    [Fact]
    public void RepoSummaryCountsChangesWithoutPaths()
    {
        const string status = "# branch.head feature/a\n# branch.ab +2 -3\n1 M. private\n2 R. renamed\n? notes\nu UU conflict\n! hidden\n";
        Assert.Equal(new DeskTools.Repo("feature/a", 4, 2, 3, 42), DeskTools.Parse(status, 42));
        Assert.Null(DeskTools.Parse("# branch.head main\n", null).Ahead);
    }

    [Fact]
    public void CalendarRequiresAnActualReportDate()
    {
        Assert.Throws<InvalidDataException>(() => DeskTools.ParseCalendar("{ \"Information\": \"rate limit\" }"));
        var list = DeskTools.ParseCalendar("name,symbol,reportDate\n\"A, B\",ABC,2026-12-17\nOther,DEF,TBD");
        Assert.Equal(("ABC", new DateOnly(2026, 12, 17)), Assert.Single(list));
    }

    [Theory]
    [InlineData("Room 1 https://us02.zoom.us/j/12", true)]
    [InlineData("https://meet.google.com/abc-defg-xyz", true)]
    [InlineData("https://zoom.us.example.org/j/12", false)]
    [InlineData("https://bad.example@zoom.us/j/12", false)]
    [InlineData("http://zoom.us/j/12", false)]
    [InlineData("https://teams.microsoft.com:8000/meeting", false)]
    public void MeetingRequiresKnownHttpsHost(string input, bool accepted)
        => Assert.Equal(accepted, DeskTools.MeetingLink(input) != null);
}
