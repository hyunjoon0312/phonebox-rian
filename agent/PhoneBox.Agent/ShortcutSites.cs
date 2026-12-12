using Microsoft.Extensions.Caching.Memory;

namespace PhoneBox.Agent;

/// <summary>Read only standard icon paths for explicitly enabled web shortcuts. Never forward a page URL.</summary>
internal static class ShortcutSites
{
    private static readonly RadioLogoCache Images = new();
    private static readonly MemoryCache Cache = new(new MemoryCacheOptions { SizeLimit = 64 });
    private static readonly SemaphoreSlim[] Locks = Enumerable.Range(0, 8).Select(_ => new SemaphoreSlim(1, 1)).ToArray();

    internal static Uri? Origin(Shortcut shortcut)
    {
        if (!shortcut.SiteIcon || !Uri.TryCreate(shortcut.Cmd, UriKind.Absolute, out var uri) ||
            !uri.IsDefaultPort || uri.UserInfo.Length != 0 || !RadioLogoCache.IsSafePublicUri(uri)) return null;
        return new UriBuilder(Uri.UriSchemeHttps, uri.IdnHost).Uri;
    }

    internal static async Task<(byte[] Bytes, string ContentType)?> PictureAsync(Uri origin, RadioLogoCache? source = null)
    {
        var gate = Locks[(uint)origin.GetHashCode() % Locks.Length];
        await gate.WaitAsync();
        try
        {
            if (Cache.TryGetValue(origin, out (byte[], string)? cached)) return cached;
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            (byte[] Bytes, string Mime)? picture = null;
            try
            {
                foreach (var path in new[] { "apple-touch-icon.png", "favicon.ico", "favicon.png" })
                {
                    picture = await (source ?? Images).DownloadRasterAsync(new Uri(origin, path), timeout.Token);
                    if (picture != null) break;
                }
            }
            catch (OperationCanceledException) { }
            Cache.Set(origin, picture, new MemoryCacheEntryOptions
            {
                Size = 1, AbsoluteExpirationRelativeToNow = picture == null ? TimeSpan.FromMinutes(10) : TimeSpan.FromDays(1)
            });
            return picture;
        }
        finally { gate.Release(); }
    }
}
