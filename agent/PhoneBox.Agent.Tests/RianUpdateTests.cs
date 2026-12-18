using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using PhoneBox.Agent;
using System.Reflection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

[Collection("Approval request expiry")]
public class RianUpdateTests
{
    private const string Tag = "rian-v1.2.3";
    private const string Apk = "PhoneBox-Rian-1.2.3.apk";
    private static JsonElement Fixture(string tag = Tag, string skip = "", string source = RianUpdate.Repository) =>
        JsonSerializer.SerializeToElement(new
        {
            tag_name = tag,
            assets = new[] { RianUpdate.Kit, Apk, "SHA256SUMS.txt", "SHA256SUMS.sig", "PhoneBoxAgent-1.2.3-osx-arm64.zip" }
                .Where(n => n != skip).Select(name => new
                {
                    name, browser_download_url = $"https://github.com/{source}/releases/download/{tag}/{name}"
                })
        });

    [Theory]
    [InlineData("osx-arm64")]
    [InlineData("osx-x64")]
    public void UsesTheUniversalMacKitAndTheAndroidRelease(string rid)
    {
        var release = RianUpdate.Select(Fixture(), rid);
        Assert.Equal("1.2.3", release.Version);
        Assert.EndsWith(RianUpdate.Kit, release.AgentZip);
        Assert.EndsWith(Apk, release.Apk);
        Assert.EndsWith("SHA256SUMS.sig", release.Signature);
        Assert.Null(RianUpdate.Select(Fixture(), "win-x64").AgentZip);
        using var key = RianUpdate.PublicKey();
        Assert.True(key.KeySize >= 3072);
    }

    [Theory]
    [InlineData("v1.2.3")]
    [InlineData("rian-v1.2.3-test")]
    [InlineData("rian-v1.2.3/../")]
    [InlineData("rian-v01.2.3")]
    public void RejectsInvalidTags(string tag) =>
        Assert.Throws<InvalidDataException>(() => RianUpdate.Select(Fixture(tag), "osx-arm64"));

    [Fact]
    public void NoUnsignedFallback()
    {
        foreach (var file in new[] { "SHA256SUMS.sig", "SHA256SUMS.txt", Apk, RianUpdate.Kit })
            Assert.Throws<InvalidDataException>(() => RianUpdate.Select(Fixture(skip: file), "osx-x64"));
        Assert.Throws<InvalidDataException>(() => RianUpdate.Select(Fixture(source: "another/fork"), "osx-x64"));
    }

    [Fact]
    public void SignatureBindsTheVersionAndFileContents()
    {
        using var key = RSA.Create(2048);
        var hash = new string('a', 64);
        var bytes = Encoding.UTF8.GetBytes($"# {Tag}\n{hash}  {RianUpdate.Kit}\n");
        var sig = key.SignData(bytes, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        string Verify(string version, string asset) => RianUpdate.Verify(version, bytes, sig, asset, key);
        Assert.Equal(hash, Verify("1.2.3", RianUpdate.Kit));
        Assert.Throws<InvalidDataException>(() => Verify("1.2.4", RianUpdate.Kit));
        Assert.Throws<InvalidDataException>(() => Verify("1.2.3", Apk));
        bytes[15] ^= 1;
        Assert.Throws<InvalidDataException>(() => Verify("1.2.3", RianUpdate.Kit));
    }

    [Fact]
    public async Task ANewWifiPhoneCannotHideAnOlderUsbPhoneAndUnsignedDownloadsAreRejected()
    {
        if (!OperatingSystem.IsMacOS()) return;
        var tmp = Directory.CreateTempSubdirectory();
        var original = UpdateService.AppVersion;
        try
        {
            var exe = Path.Combine(tmp.FullName, "adb");
            await File.WriteAllTextAsync(exe, """
                #!/bin/sh
                case "$4" in
                  am) echo 0 ;;
                  dumpsys) echo 'versionName=1.0.0'; echo '  User 0: installed=true hidden=false' ;;
                  *) touch "$(dirname "$0")/unexpected" ;;
                esac
                """);
            File.SetUnixFileMode(exe, UnixFileMode.UserRead | UnixFileMode.UserExecute);
            var file = Path.Combine(tmp.FullName, "config.json");
            File.WriteAllText(file, JsonSerializer.Serialize(new { adbPath = exe, updates = new { repo = RianUpdate.Repository, auto = true } }));
            var cfg = new ConfigStore(file);
            var adb = new AdbReverse(cfg, NullLogger<AdbReverse>.Instance);
            typeof(AdbReverse).GetField("_devices", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(adb, new[] { "testUsb", "emulator-5554" });
            var svc = new UpdateService(cfg, adb, new UpdateChecksumTests.NoopLifetime(), NullLogger<UpdateService>.Instance)
                { DownloadsDir = tmp.FullName };
            typeof(UpdateService).GetField("_http", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(svc, new HttpClient(new UpdateChecksumTests.FakeReleaseHandler(Fixture().GetRawText(), [0], "unsigned")));
            UpdateService.AppVersion = "1.2.3";
            await svc.CheckAsync();
            Assert.Equal("1.0.0", svc.Status().AppVersion);
            Assert.True(svc.Status().AppUpdate);
            Assert.False(svc.Status(false).AppUpdate);
            await svc.ApplyAsync(automatic: true);
            Assert.Contains("signature", svc.Status().Error);
            Assert.False(File.Exists(Path.Combine(tmp.FullName, "unexpected")));
            Assert.False(File.Exists(Path.Combine(tmp.FullName, "PhoneBox-1.2.3.apk")));
        }
        finally
        {
            UpdateService.AppVersion = original;
            tmp.Delete(true);
        }
    }
}
