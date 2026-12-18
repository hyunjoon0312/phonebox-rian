using System.Text.Json;
using PhoneBox.Agent;
using Xunit;

namespace PhoneBox.Agent.Tests;

/// <summary>Per-device screen protection overrides (Settings › Phones): an OLED phone can dim and shift pixels while an
/// LCD tablet connected to the same agent stays at full brightness.</summary>
public sealed class DeviceDisplayOverrideTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("phonebox-device-oled-").FullName;
    public void Dispose() { try { Directory.Delete(_dir, true); } catch { } }

    private AgentConfig Load(string json)
    {
        var path = Path.Combine(_dir, $"config-{Guid.NewGuid():N}.json");
        File.WriteAllText(path, json);
        return new ConfigStore(path).Get();
    }

    private static (int IdleDimMin, bool PixelShift, string Standby) PublicDisplay(AgentConfig c, string? device, bool standbyForPhone = false)
    {
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(c.ToPublic(device, standbyForPhone: standbyForPhone), ConfigStore.WriteOpts));
        var d = doc.RootElement.GetProperty("display");
        return (
            d.GetProperty("idleDimMin").GetInt32(),
            d.GetProperty("pixelShift").GetBoolean(),
            d.GetProperty("standby").GetString() ?? "off"
        );
    }

    [Fact]
    public void DevicePagesKeepTheirGridAndActionsAcrossSaves()
    {
        var c = Load("""
        { "display":{"homePage":"home"}, "pages":[{"id":"home","widgets":[{"id":"v","type":"volume","w":2,"h":2}]}],
          "phones":[{"id":"tablet","compactVolume":true,"layout":{"cols":14,"rows":8,
            "pages":[{"id":"home","sourceId":"home","widgets":[
              {"type":"volume","w":2,"h":1,"x":12,"y":7},{"type":"stocks","w":2,"h":1,"options":{"mode":"slide"}},
              {"type":"command","id":"test","options":{"commandUnix":"private-script"}}]}]}},
            {"id":"phone","layout":{"cols":12,"rows":6,"pages":[{"id":"home","widgets":[{"type":"volume","w":2,"h":2}]}]}}]}
        """);
        c = Load(JsonSerializer.Serialize(c, ConfigStore.WriteOpts));
        Assert.Equal(3, c.AllPages().Select(p => p.Id).Distinct().Count());
        var tablet = c.PagesFor("tablet").Single();
        Assert.Equal(tablet.Id, c.HomePageFor("tablet"));
        Assert.Equal(2, c.PagesFor(null).Single().Widgets![0].H);
        Assert.Equal(2, c.PagesFor("phone").Single().Widgets![0].H);
        Assert.Equal(1, tablet.Widgets![0].H);
        Assert.Equal(1, tablet.Widgets[1].H);
        Assert.Equal(12, tablet.Widgets[0].X);
        Assert.Equal(7, tablet.Widgets[0].Y);
        Assert.NotNull(PanelWidgets.Find(c, "tablet", tablet.Id + "/test", "command"));
        Assert.Null(PanelWidgets.Find(c, "phone", tablet.Id + "/test", "command"));
        var raw = JsonSerializer.Serialize(c.ToPublic("tablet"), ConfigStore.WriteOpts);
        Assert.DoesNotContain("private-script", raw);
        using var doc = JsonDocument.Parse(raw);
        Assert.Equal(14, doc.RootElement.GetProperty("layoutGrid").GetProperty("cols").GetInt32());
        Assert.Single(doc.RootElement.GetProperty("pages").EnumerateArray());
    }

    [Fact]
    public void EmptyDeviceLayoutUsesSharedPagesAndGridBoundsAreSafe()
    {
        var c = Load("""
        {"pages":[{"id":"shared"}],"phones":[{"id":"a","layout":{"pages":[null]}},
          {"id":"b","layout":{"rows":100,"cols":0,"pages":[{"id":"b","widgets":[
            {"type":"stocks","w":2,"h":1,"options":{"mode":"list"}}]}]}}]}
        """);
        Assert.Null(c.Phones[0].Layout);
        Assert.Null(c.HomePageFor("b"));
        Assert.Equal("shared", c.PagesFor("a").Single().Id);
        Assert.Equal(18, c.Phones[1].Layout!.Rows);
        Assert.Equal(6, c.Phones[1].Layout!.Cols);
        Assert.Equal(2, c.PagesFor("b").Single().Widgets![0].H);
    }

    [Fact]
    public void CompactStocksOnlyShortensSelectedDevicesSquareSlides()
    {
        var cfg = Load("""
            {"phones":[{"id":"pad","compactStocks":true}],"pages":[{"id":"home","widgets":[
              {"id":"s","type":"stocks","w":2,"h":2,"options":{"mode":"slide"}},
              {"id":"l","type":"stocks","x":2,"w":2,"h":2,"options":{"mode":"list"}},
              {"id":"b","type":"stocks","x":4,"w":5,"h":4,"options":{"mode":"slide"}},
              {"id":"v","type":"volume","x":9,"w":2,"h":2}
            ]}]}
            """);
        int[] Heights(string id) => JsonSerializer.SerializeToElement(cfg.ToPublic(id), ConfigStore.WriteOpts)
            .GetProperty("pages")[0].GetProperty("widgets").EnumerateArray().Select(w => w.GetProperty("h").GetInt32()).ToArray();
        Assert.Equal(new[] { 1, 2, 4, 2 }, Heights("pad"));
        Assert.Equal(new[] { 2, 2, 4, 2 }, Heights("other"));
    }

    [Fact]
    public void CompactVolumeOnlyShortensSquareVolumeTilesForTheSelectedDevice()
    {
        var cfg = Load("""
            {
              "phones": [{ "id": "tablet", "compactVolume": true }, { "id": "phone" }],
              "pages": [{ "id": "desk", "widgets": [
                { "id": "main", "type": "volume", "x": 5, "y": 3, "w": 2, "h": 2 },
                { "id": "other", "type": "volume", "x": 0, "y": 0, "w": 2, "h": 3 },
                { "id": "clock", "type": "clock", "x": 2, "y": 0, "w": 2, "h": 2 }
              ] }]
            }
            """);
        JsonElement Widgets(string? id) =>
            JsonSerializer.SerializeToElement(cfg.ToPublic(id), ConfigStore.WriteOpts)
                .GetProperty("pages")[0].GetProperty("widgets");

        var tablet = Widgets("tablet");
        Assert.Equal(1, tablet[0].GetProperty("h").GetInt32());
        Assert.Equal(2, tablet[0].GetProperty("w").GetInt32());
        Assert.Equal(5, tablet[0].GetProperty("x").GetInt32());
        Assert.Equal(3, tablet[0].GetProperty("y").GetInt32());
        foreach (var id in new[] { "phone", "unknown", null })
        {
            var original = Widgets(id);
            Assert.Equal(2, original[0].GetProperty("h").GetInt32());
            Assert.Equal(original[1].GetRawText(), tablet[1].GetRawText());
            Assert.Equal(original[2].GetRawText(), tablet[2].GetRawText());
        }
        Assert.Equal(2, cfg.Pages[0].Widgets![0].H);
        Assert.Equal(64, tablet[0].GetProperty("appearance").GetProperty("sliderFill").GetInt32());
        Assert.Null(cfg.Pages[0].Widgets![0].Appearance);
        cfg.Display.Appearance = new() { SliderFill = 0 };
        Assert.False(Widgets("tablet")[0].TryGetProperty("appearance", out _));
        cfg.Pages[0].Widgets![0].Appearance = new() { SliderFill = 42 };
        Assert.Equal(42, Widgets("tablet")[0].GetProperty("appearance").GetProperty("sliderFill").GetInt32());
    }

    [Fact]
    public void PerDeviceIdleDimAndPixelShiftOverrideGlobalSettingsWithoutMutatingThem()
    {
        var c = Load("""
            {
              "display": { "idleDimMin": 0, "pixelShift": false },
              "phones": [
                { "id": "oled-phone", "name": "OLED Phone", "idleDimMin": 2, "pixelShift": true },
                { "id": "lcd-tablet", "name": "LCD Tablet" }
              ]
            }
            """);

        Assert.Equal((2, true, "off"), PublicDisplay(c, "oled-phone"));
        Assert.Equal((0, false, "off"), PublicDisplay(c, "lcd-tablet"));
        Assert.Equal((0, false, "off"), PublicDisplay(c, "unknown"));
        Assert.Equal((0, false, "off"), PublicDisplay(c, null));

        // The shared global DisplayConfig must remain unchanged.
        Assert.Equal(0, c.Display.IdleDimMin);
        Assert.False(c.Display.PixelShift);
    }

    [Fact]
    public void ADeviceCanDisableIdleDimAndPixelShiftWhenGlobalProtectionIsOn()
    {
        var c = Load("""
            {
              "display": { "idleDimMin": 5, "pixelShift": true },
              "phones": [
                { "id": "oled-phone", "name": "OLED Phone" },
                { "id": "lcd-tablet", "name": "LCD Tablet", "idleDimMin": 0, "pixelShift": false }
              ]
            }
            """);

        Assert.Equal((5, true, "off"), PublicDisplay(c, "oled-phone"));
        Assert.Equal((0, false, "off"), PublicDisplay(c, "lcd-tablet"));
    }

    [Fact]
    public void PerDeviceIdleDimIsClampedAndNullOverridesStayOmitted()
    {
        var c = Load("""
            {
              "phones": [
                { "id": "low", "idleDimMin": -10 },
                { "id": "high", "idleDimMin": 99999 },
                { "id": "inherit" }
              ]
            }
            """);

        Assert.Equal(0, c.Phones.Single(p => p.Id == "low").IdleDimMin);
        Assert.Equal(1440, c.Phones.Single(p => p.Id == "high").IdleDimMin);
        Assert.Null(c.Phones.Single(p => p.Id == "inherit").IdleDimMin);
        Assert.Null(c.Phones.Single(p => p.Id == "inherit").PixelShift);

        using var saved = JsonDocument.Parse(JsonSerializer.Serialize(c.Phones.Single(p => p.Id == "inherit"), ConfigStore.WriteOpts));
        Assert.False(saved.RootElement.TryGetProperty("idleDimMin", out _));
        Assert.False(saved.RootElement.TryGetProperty("pixelShift", out _));
    }

    [Fact]
    public void PerDeviceOverridesCombineCleanlyWithStandbyFiltering()
    {
        var c = Load("""
            {
              "deviceSerial": "ABC123",
              "display": { "standby": "data", "idleDimMin": 0, "pixelShift": false },
              "phones": [
                { "id": "oled-phone", "idleDimMin": 3, "pixelShift": true }
              ]
            }
            """);

        // Unselected / Wi-Fi device gets standby cleared to "off" while keeping its own OLED overrides.
        Assert.Equal((3, true, "off"), PublicDisplay(c, "oled-phone", standbyForPhone: false));
        // Selected USB device keeps standby "data" AND its own OLED overrides.
        Assert.Equal((3, true, "data"), PublicDisplay(c, "oled-phone", standbyForPhone: true));
    }
}
