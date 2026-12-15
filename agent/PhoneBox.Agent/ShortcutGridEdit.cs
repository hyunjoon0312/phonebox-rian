namespace PhoneBox.Agent;

/// <summary>Build a draft for desktop Settings. Only the normal versioned settings save commits it.</summary>
internal static class ShortcutGridEdit
{
    internal sealed record Draft(string? App, string? Url, string? Label);

    internal static Shortcut? Create(Draft draft, Func<string, AppEntry?> resolve, bool mac)
    {
        switch (draft)
        {
            case { App: string app, Url: null, Label: null } when mac:
                if (resolve(app) is not { } entry || entry.Id != app || !Path.IsPathFullyQualified(entry.Path)
                    || !entry.Path.EndsWith(".app", StringComparison.OrdinalIgnoreCase)) return null;
                return new Shortcut { Cmd = entry.Path, Label = entry.Name, Icon = "🖥️", Color = "#467cb0" };
            case { Url: string url, App: null }:
                if (url.Length > 1500 || url.Any(char.IsControl) || url.Contains('\\') ||
                    !Uri.TryCreate(url, UriKind.Absolute, out var site) || site.Scheme != Uri.UriSchemeHttps ||
                    !site.IsDefaultPort || site.UserInfo.Length != 0 || !RadioLogoCache.IsSafePublicUri(site) ||
                    draft.Label is { Length: > 60 } || draft.Label?.Any(char.IsControl) == true) return null;
                return new Shortcut { Cmd = site.AbsoluteUri, Label = string.IsNullOrWhiteSpace(draft.Label) ? site.IdnHost : draft.Label.Trim(),
                    Icon = "🌐", Color = "#168379", SiteIcon = true };
            default: return null;
        }
    }
}
