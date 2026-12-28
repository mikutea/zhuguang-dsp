using System;

// Linked only when the owner explicitly requests both transports.
// Direct selects the exact WebSocket constructed by this join.
public sealed partial class ZhuguangEntry
{
    static partial void ScopeLocal(bool active)
    {
        ZhuguangDirect.ScopeLocal(active ? GateSite.RouteId : null);
    }

    static partial void MatchLocal(Uri uri, ref bool allowed)
    {
        allowed = ZhuguangDirect.SelectedLocal(uri, GateSite.RouteId);
    }
}
