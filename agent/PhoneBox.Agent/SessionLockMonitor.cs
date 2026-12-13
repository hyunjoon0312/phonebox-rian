using System.Runtime.InteropServices;

namespace PhoneBox.Agent;

/// <summary>Samples the current macOS console session. Only the explicit screen-off option sends ADB commands.</summary>
public sealed class SessionLockMonitor(ConfigStore cfg, AdbReverse adb, ILogger<SessionLockMonitor> log) : BackgroundService
{
    internal sealed record PanelSession(bool Locked, bool Active);
    private volatile PanelSession? _session;
    internal PanelSession? Snapshot => _session;

    // Share only an activity flag, never keys, coordinates, or an input timestamp.
    internal static PanelSession? ForPanel(bool? locked, double idleSeconds, bool screenOff) =>
        locked is null ? null : new(locked.Value && !screenOff, !locked.Value && idleSeconds is >= 0 and < 2);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var warned = false;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var screenOff = cfg.Get().Display.FollowComputerLock;
                if (OperatingSystem.IsMacOS())
                {
                    var previous = _session;
                    _session = ForPanel(MacSessionLock.IsLocked(), MacSessionLock.InputIdleSeconds(), screenOff);
                    if (previous?.Locked != _session?.Locked) StateSignal.Poke();
                }
                if (screenOff && OperatingSystem.IsMacOS())
                {
                    var available = await adb.SyncSessionAsync(ct);
                    if (!available && !warned)
                    {
                        log.LogWarning("Lock sync is unavailable; start the agent in the macOS GUI session");
                    }
                    warned = !available;
                }
                else
                {
                    await adb.ResetSessionAsync(ct);
                    warned = false;
                }
                // Push a lock transition immediately. Leave the ADB screen-off path at its original cadence.
                var interval = OperatingSystem.IsMacOS() && !screenOff ? (_session?.Locked == true ? 150 : 350) : 1000;
                await Task.Delay(interval, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception ex)
            {
                _session = null;
                log.LogWarning(ex, "Could not follow the macOS session lock");
                await Task.Delay(TimeSpan.FromSeconds(5), ct);
            }
        }
    }
}

/// <summary>Reads the caller's window-server session. An absent lock key means unlocked.</summary>
internal static class MacSessionLock
{
    // kCGEventSourceStateHIDSystemState, kCGAnyInputEventType. No event tap or polling subprocess.
    internal static double InputIdleSeconds() => CGEventSourceSecondsSinceLastEventType(1, uint.MaxValue);

    [DllImport("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")]
    private static extern double CGEventSourceSecondsSinceLastEventType(int state, uint eventType);

    // Display sleep alone does not lock accounts configured with a password delay.
    [DllImport("/System/Library/PrivateFrameworks/login.framework/login")]
    private static extern void SACLockScreenImmediate();

    internal static void RequestLock(Action keyboardFallback) =>
        RequestLock(SACLockScreenImmediate, keyboardFallback, IsLocked, Thread.Sleep);

    internal static void RequestLock(Action immediate, Action keyboardFallback, Func<bool?> locked, Action<int> delay)
    {
        if (locked() == true) return;
        try { immediate(); }
        catch (Exception e) when (e is EntryPointNotFoundException or DllNotFoundException)
        {
            keyboardFallback();
        }
        // Allow the WindowServer session dictionary to catch up. Never retry a late lock.
        for (var i = 0; i < 30; i++)
        {
            if (locked() == true) return;
            delay(50);
        }
        if (locked() != true) throw new InvalidOperationException("macOS did not confirm screen lock.");
    }

    public static bool? IsLocked()
    {
        if (!OperatingSystem.IsMacOS()) return null;
        var session = CGSessionCopyCurrentDictionary();
        if (session == IntPtr.Zero) return null;
        try
        {
            var onConsole = GetBoolean(session, "kCGSSessionOnConsoleKey");
            var locked = GetBoolean(session, "CGSSessionScreenIsLocked");
            return onConsole == false || locked == true;
        }
        finally { CFRelease(session); }
    }

    private static bool? GetBoolean(IntPtr dictionary, string name)
    {
        var key = CFStringCreateWithCString(IntPtr.Zero, name, 0x08000100); // UTF-8
        if (key == IntPtr.Zero) return null;
        try
        {
            var value = CFDictionaryGetValue(dictionary, key);
            return value == IntPtr.Zero || CFGetTypeID(value) != CFBooleanGetTypeID()
                ? null : CFBooleanGetValue(value) != 0;
        }
        finally { CFRelease(key); }
    }

    [DllImport("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")]
    private static extern IntPtr CGSessionCopyCurrentDictionary();
    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", CharSet = CharSet.Ansi)]
    private static extern IntPtr CFStringCreateWithCString(IntPtr allocator, string text, uint encoding);
    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern IntPtr CFDictionaryGetValue(IntPtr dictionary, IntPtr key);
    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern nint CFGetTypeID(IntPtr value);
    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern nint CFBooleanGetTypeID();
    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern byte CFBooleanGetValue(IntPtr value);
    [DllImport("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")]
    private static extern void CFRelease(IntPtr value);
}
