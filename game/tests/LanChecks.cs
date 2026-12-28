using System;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Threading;

internal static class LanChecks
{
    private static void Require(bool ok, string what)
    {
        if (!ok) throw new Exception(what);
    }

    private static IPAddress V4(byte a, byte b, byte c, byte d)
    {
        return new IPAddress(new byte[] { a, b, c, d });
    }

    private static void Main()
    {
        var source = V4(10, 101, 17, 2);
        var host = V4(10, 101, 17, 21);
        var mask = V4(255, 255, 255, 0);
        Require(TrustedLan.IsPrivate(host) && TrustedLan.IsPrivate(V4(172, 16, 0, 1)) &&
                TrustedLan.IsPrivate(V4(172, 31, 255, 1)) && TrustedLan.IsPrivate(V4(192, 168, 0, 1)), "private");
        foreach (var ip in new[] { IPAddress.Loopback, IPAddress.IPv6Loopback, IPAddress.Any,
            V4(172, 15, 0, 1), V4(172, 32, 0, 1), V4(169, 254, 0, 1), V4(203, 0, 113, 8) })
            Require(!TrustedLan.IsPrivate(ip) && !TrustedLan.OnLink(source, mask, ip), "invalid destination");
        Require(TrustedLan.OnLink(source, mask, host), "local subnet");
        Require(!TrustedLan.OnLink(source, mask, V4(10, 101, 18, 21)) &&
                !TrustedLan.OnLink(source, mask, V4(10, 101, 17, 0)) &&
                !TrustedLan.OnLink(source, mask, V4(10, 101, 17, 255)) &&
                !TrustedLan.OnLink(source, V4(255, 0, 255, 0), host) &&
                !TrustedLan.OnLink(source, IPAddress.Any, host) &&
                !TrustedLan.OnLink(source, null, host), "off-link or ambiguous");
        var hardware = new byte[] { 2, 0, 0, 0, 0, 1 };
        using (var h = SHA256.Create())
        {
            var expected = BitConverter.ToString(h.ComputeHash(hardware)).Replace("-", "");
            Require(TrustedLan.Matches(hardware, expected), "same interface");
            hardware[5]++;
            Require(!TrustedLan.Matches(hardware, expected) && !TrustedLan.Matches(new byte[6], expected) &&
                    !TrustedLan.Matches(new byte[5], expected), "unknown interface");
        }
        Require(!TrustedLan.Probe(delegate { throw new PlatformNotSupportedException(); }), "unsupported API");
        Require(TrustedLan.Probe(() => !TrustedLan.Probe(() => true)), "one probe at a time");
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var peer = (IPEndPoint)listener.LocalEndpoint;
        try
        {
            Require(TrustedLan.Probe(() => TrustedLan.PortOpen(IPAddress.Loopback, peer)), "open port");
            using (var request = listener.AcceptTcpClient())
            {
                request.ReceiveTimeout = 1000;
                Require(request.GetStream().ReadByte() == -1, "credential-free probe");
            }
        }
        finally { listener.Stop(); }
        Require(!TrustedLan.Probe(() => TrustedLan.PortOpen(IPAddress.Loopback, peer)), "closed port");
        var release = new ManualResetEventSlim(false);
        try
        {
            Require(!TrustedLan.Probe(() => release.Wait(2500)), "late success must not change the route");
            Require(!TrustedLan.Probe(() => true), "no second probe until first exits");
        }
        finally { release.Set(); }
        Require(SpinWait.SpinUntil(() => TrustedLan.Probe(() => true), 2500), "recovery after timeout");
        release.Dispose();
        Console.WriteLine("PASS address, subnet, adapter, unsupported API, timeout, concurrency and loopback without credentials");
    }
}
