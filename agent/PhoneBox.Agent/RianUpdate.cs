using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PhoneBox.Agent;

// Rian ships one universal Mac kit. Its signed list binds both the tag and the
// individual assets, including the unversioned ZIP. Never fall back to an
// upstream unsigned update when this feed is selected.
internal static class RianUpdate
{
    internal const string Repository = "hyunjoon0312/phonebox-rian";
    internal const string Kit = "PhoneBox-Rian-Mac-Mobile.zip";
    internal static bool Physical(string serial) => !serial.StartsWith("emulator-", StringComparison.OrdinalIgnoreCase);
    internal static bool IsFeed(string repo) => string.Equals(repo.Trim().TrimEnd('/'), Repository, StringComparison.OrdinalIgnoreCase);

    internal static UpdateService.Release Select(JsonElement release, string rid)
    {
        var tag = release.GetProperty("tag_name").GetString() ?? "";
        if (!Regex.IsMatch(tag, @"\Arian-v[0-9]+\.[0-9]+\.[0-9]+\z") ||
            !Version.TryParse(tag[6..], out var parsed) || parsed.ToString() != tag[6..])
            throw new InvalidDataException("Invalid Rian release version.");
        var version = parsed.ToString();
        var assets = release.GetProperty("assets").EnumerateArray()
            .ToDictionary(a => a.GetProperty("name").GetString()!, a => a.GetProperty("browser_download_url").GetString());
        string Require(string name)
        {
            var url = $"https://github.com/{Repository}/releases/download/{tag}/{name}";
            if (assets.GetValueOrDefault(name) != url) throw new InvalidDataException($"Missing Rian release file: {name}");
            return url;
        }
        return new(version, $"https://github.com/{Repository}/releases/tag/{tag}",
            Require($"PhoneBox-Rian-{version}.apk"), rid is "osx-arm64" or "osx-x64" ? Require(Kit) : null,
            Require("SHA256SUMS.txt"), Signature: Require("SHA256SUMS.sig"));
    }

    internal static string Verify(string version, byte[] data, byte[] signature, string asset, RSA key)
    {
        if (!key.VerifyData(data, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
            throw new InvalidDataException("Invalid Rian release signature.");
        var manifest = Encoding.UTF8.GetString(data);
        if (!manifest.StartsWith($"# rian-v{version}\n", StringComparison.Ordinal))
            throw new InvalidDataException("The signed version does not match the release.");
        return UpdateService.ExpectedSha256(manifest, asset)
            ?? throw new InvalidDataException($"Missing signed checksum for {asset}.");
    }

    internal static RSA PublicKey()
    {
        using var reader = new StreamReader(AppPaths.Resource("rian-update-public.pem")!);
        var key = RSA.Create();
        key.ImportFromPem(reader.ReadToEnd());
        return key;
    }

    internal static string Marker(string folder, string version) => Path.Combine(folder, $"rian-{version}.pending");

    // The installer boots out the original launch agent, so it must run in a separate job.
    // Leave the marker behind on rollback to prevent a restart loop on a bad release.
    internal static async Task StartAsync(string zip, string folder, string version, CancellationToken ct)
    {
        if (!OperatingSystem.IsMacOS()) throw new PlatformNotSupportedException();
        var stage = Path.Combine(folder, "rian-stage-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var marker = Marker(folder, version);
        try
        {
            ZipFile.ExtractToDirectory(zip, stage);
            var kit = Path.Combine(stage, Path.GetFileNameWithoutExtension(Kit));
            var script = Path.Combine(kit, "background.sh");
            if (!File.Exists(script)) throw new InvalidDataException("The Mac installer is missing.");
            foreach (var arch in new[] { "arm64", "x86_64" })
                File.SetUnixFileMode(Path.Combine(kit, "Mac", arch, "PhoneBoxAgent"),
                    UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            var log = Path.Combine(folder, $"rian-{version}.log");
            var start = new ProcessStartInfo("/bin/launchctl");
            // launchctl submit keeps a job alive even after exit 0. Remove it from
            // outside the staged script so a missing or failed script is also one-shot.
            var job = "net.oxog.phonebox.update." + Guid.NewGuid().ToString("N");
            foreach (var arg in new[] { "submit", "-l", job, "-o", log, "-e", log, "--", "/bin/bash", "-c",
                "/bin/bash \"$1\" \"$2\"; exec /bin/launchctl remove \"$0\"", job, script, version })
                start.ArgumentList.Add(arg);
            File.Delete(Path.ChangeExtension(marker, ".failed"));
            await File.WriteAllTextAsync(marker, version, ct);
            var result = await ToolProcess.RunAsync(start, TimeSpan.FromSeconds(15), ct);
            if (result.ExitCode != 0) throw new IOException("Could not start the Mac installer: " + result.Error.Trim());
        }
        catch
        {
            Directory.Delete(stage, true);
            throw;
        }
    }
}
