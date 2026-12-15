using System.Text.Json;

namespace PhoneBox.Agent;

/// <summary>Per-computer read markers for the panel inbox. No titles, paths, session IDs or messages.</summary>
public sealed class WorkAlertStore
{
    public sealed record State(string Scope, long Version, string[] Read);
    public const int Capacity = 256;
    private readonly string path;
    private readonly object gate = new();
    private State state;
    public State Snapshot => Volatile.Read(ref state);

    public WorkAlertStore(string path)
    {
        this.path = path;
        state = new(Guid.NewGuid().ToString("N"), 0, []);
        try
        {
            // A panel can queue its first dismissal just as the agent goes
            // offline. Retain its destination even if we restart before the POST.
            if (!File.Exists(path)) Save(state);
            else if (new FileInfo(path).Length <= 16384 &&
                JsonSerializer.Deserialize<State>(File.ReadAllText(path)) is { Read: { Length: <= Capacity } } saved &&
                Guid.TryParseExact(saved.Scope, "N", out _) && saved.Version is >= 0 and < 9007199254740991 &&
                saved.Read.All(IsMarker))
                state = saved;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            // A damaged history must not prevent the agent starting or hide an alert.
        }
    }

    private bool Save(State next)
    {
        var temp = path + ".tmp";
        try
        {
            AppPaths.WriteAllTextPrivate(temp, JsonSerializer.Serialize(next));
            File.Move(temp, path, overwrite: true);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    // Match the signed base-36 digests used by older panels, including negative values.
    private static bool IsMarker(string? s)
    {
        if (string.IsNullOrEmpty(s)) return false;
        var digits = s.AsSpan(s[0] == '-' ? 1 : 0);
        return digits.Length is > 0 and <= 7 && !digits.ContainsAnyExcept("0123456789abcdefghijklmnopqrstuvwxyz");
    }

    // Each request carries changes only. Concurrent panels never overwrite each other's unrelated reads.
    public int Apply(string scope, string? read, string? unread, out State result)
    {
        lock (gate)
        {
            result = state;
            if (scope != state.Scope) return 409;
            var add = read?.Split(',') ?? [];
            var remove = unread?.Split(',') ?? [];
            if (add.Length + remove.Length is 0 or > Capacity || !add.All(IsMarker) || !remove.All(IsMarker)
                || add.Intersect(remove).Any()) return 400;
            var markers = state.Read.Except(remove).Union(add).TakeLast(Capacity).ToArray();
            if (markers.SequenceEqual(state.Read)) return 200;
            var next = state with { Version = state.Version + 1, Read = markers };
            if (!Save(next)) return 503;
            Volatile.Write(ref state, next);
            result = next;
        }
        StateSignal.Poke();
        return 200;
    }
}
