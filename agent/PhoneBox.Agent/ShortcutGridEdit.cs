using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace PhoneBox.Agent;

/// <summary>Edit a single visible grid. The panel cannot supply commands, paths, arguments or existing shortcut definitions.</summary>
internal static class ShortcutGridEdit
{
    internal sealed record Result(int Status, string? Version = null);
    private sealed record Key(string? Id, string? App, string? Url, string? Label);
    private static readonly JsonSerializerOptions Input = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    internal static Result Apply(ConfigStore store, string device, string pageId, string widgetId,
        long version, string items, int columns, Func<string, AppEntry?> resolve, bool mac)
    {
        if (columns is < 1 or > 8 || items.Length > 6500) return new(400);
        Key?[]? keys;
        try { keys = JsonSerializer.Deserialize<Key?[]>(items, Input); }
        catch (JsonException) { return new(400); }
        if (keys is null || keys.Length > 200) return new(400);

        var (current, liveVersion) = store.GetLive();
        if (version != liveVersion) return new(409);
        if (PanelWidgets.Find(current, device, pageId + "/" + widgetId, "shortcuts") is null) return new(404);
        var copy = JsonSerializer.Deserialize<AgentConfig>(JsonSerializer.Serialize(current, ConfigStore.WriteOpts), ConfigStore.WriteOpts)!;
        var page = copy.Pages.First(p => p.Id == pageId);
        if (page.Widgets is null) return new(404);
        var widget = page.Widgets.FirstOrDefault(w => w.Id == widgetId && w.Type == "shortcuts");
        var ids = new List<string>();
        var seen = new HashSet<string>();
        foreach (var key in keys)
        {
            switch (key)
            {
                case { Id: string id, App: null, Url: null, Label: null }:
                    if (!current.Shortcuts.Any(s => s.Id == id) || !seen.Add(id)) return new(400);
                    ids.Add(id);
                    continue;
                case { App: string app, Id: null, Url: null, Label: null } when mac:
                    if (resolve(app) is not { } entry || entry.Id != app || !Path.IsPathFullyQualified(entry.Path)
                        || !entry.Path.EndsWith(".app", StringComparison.OrdinalIgnoreCase) || !seen.Add("app:" + app)) return new(400);
                    Add(new Shortcut { Cmd = entry.Path, Label = entry.Name, Icon = "🖥️", Color = "#467cb0" });
                    break;
                case { Url: string url, Id: null, App: null }:
                    if (url.Length > 1500 || url.Any(char.IsControl) || url.Contains('\\') ||
                        !Uri.TryCreate(url, UriKind.Absolute, out var site) || site.Scheme != Uri.UriSchemeHttps ||
                        !site.IsDefaultPort || site.UserInfo.Length != 0 || !RadioLogoCache.IsSafePublicUri(site) ||
                        key.Label is { Length: > 60 } || key.Label?.Any(char.IsControl) == true || !seen.Add("web:" + site.AbsoluteUri)) return new(400);
                    Add(new Shortcut { Cmd = site.AbsoluteUri, Label = string.IsNullOrWhiteSpace(key.Label) ? site.IdnHost : key.Label.Trim(),
                        Icon = "🌐", Color = "#168379", SiteIcon = true });
                    break;
                default: return new(400);
            }
        }

        if (widget is not null) Update(widget);
        else
        {
            // Preserve the other stack cards and their private options, including fields absent from the panel copy.
            var parts = widgetId.Split(':', 2);
            if (parts.Length != 2 || page.Widgets.FirstOrDefault(w => w.Id == parts[0] && w.Type == "stack") is not { } stack ||
                stack.Opt("widgets") is not { } raw) return new(404);
            var text = raw.ValueKind == JsonValueKind.String;
            var cards = JsonNode.Parse(text ? raw.GetString()! : raw.GetRawText())!.AsArray();
            var card = cards.OfType<JsonObject>().FirstOrDefault(c => c["type"]?.ToString() == "shortcuts" &&
                (c["id"]?.ToString() ?? "card-" + cards.IndexOf(c)) == parts[1]);
            if (card is null) return new(404);
            var child = new WidgetConfig { Options = card["options"]?.Deserialize<Dictionary<string,JsonElement>>() };
            Update(child);
            card["options"] = JsonSerializer.SerializeToNode(child.Options);
            stack.Set("widgets", text ? cards.ToJsonString() : cards);
        }
        var error = store.Save(JsonSerializer.Serialize(copy, ConfigStore.WriteOpts), version, out var saved);
        return error == ConfigStore.Conflict ? new(409) : error is not null ? new(400) : new(200, saved.ToString(CultureInfo.InvariantCulture));

        void Add(Shortcut shortcut)
        {
            shortcut.Id = "grid-" + Guid.NewGuid().ToString("N");
            copy.Shortcuts.Add(shortcut);
            ids.Add(shortcut.Id);
        }

        void Update(WidgetConfig target)
        {
            // An untouched empty ids list means all. An explicitly emptied grid stays empty.
            var automatic = target.Opt("ids") is not { ValueKind: JsonValueKind.Array } a || a.GetArrayLength() == 0;
            if (automatic && target.Bool("emptyGrid") != true) target.Set("keepPins", true);
            target.Set("ids", ids);
            target.Set("emptyGrid", ids.Count == 0);
            target.Set("columns", columns);
        }
    }
}
