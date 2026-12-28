using System;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

// A routing hint for explicitly trusted, on-link networks. The device gate
// still authenticates every join. No discovery, broadcasts to arbitrary IPs,
// persistent cache, or fallback to an unverified room.
internal static class TrustedLan
{
    [DllImport("iphlpapi.dll")]
    private static extern int GetBestInterface(uint destination, out uint index);

    [DllImport("iphlpapi.dll")]
    private static extern int SendARP(uint destination, uint source, [Out] byte[] result, ref uint length);

    private static int checking;

    internal static bool IsPrivate(IPAddress address)
    {
        if (address == null || address.AddressFamily != AddressFamily.InterNetwork) return false;
        var b = address.GetAddressBytes();
        return b[0] == 10 || b[0] == 172 && b[1] >= 16 && b[1] <= 31 ||
            b[0] == 192 && b[1] == 168;
    }

    internal static bool OnLink(IPAddress source, IPAddress mask, IPAddress target)
    {
        if (!IsPrivate(source) || !IsPrivate(target) || mask == null ||
            mask.AddressFamily != AddressFamily.InterNetwork) return false;
        var local = source.GetAddressBytes();
        var peer = target.GetAddressBytes();
        var bits = mask.GetAddressBytes();
        bool network = true, broadcast = true, hostBit = false;
        int prefix = 0;
        for (int i = 0; i < 4; ++i)
        {
            if (((local[i] ^ peer[i]) & bits[i]) != 0) return false;
            if ((peer[i] & ~bits[i]) != 0) network = false;
            if ((peer[i] | bits[i]) != 255) broadcast = false;
            for (int bit = 128; bit != 0; bit >>= 1)
            {
                if ((bits[i] & bit) == 0) hostBit = true;
                else if (hostBit) return false;
                else ++prefix;
            }
        }
        return prefix >= 8 && !network && !broadcast;
    }

    internal static bool Matches(byte[] address, string expected)
    {
        if (address == null || address.Length != 6 || (address[0] & 1) != 0 ||
            Array.TrueForAll(address, value => value == 0)) return false;
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(address)).Replace("-", "") == expected;
    }

    private static bool Reachable(IPEndPoint target, string expected)
    {
        if (!IsPrivate(target.Address)) return false;
        uint index;
        var destination = BitConverter.ToUInt32(target.Address.GetAddressBytes(), 0);
        if (GetBestInterface(destination, out index) != 0) return false;
        foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (adapter.OperationalStatus != OperationalStatus.Up ||
                (adapter.NetworkInterfaceType != NetworkInterfaceType.Ethernet &&
                 adapter.NetworkInterfaceType != NetworkInterfaceType.Wireless80211)) continue;
            var properties = adapter.GetIPProperties();
            var ipv4 = properties.GetIPv4Properties();
            if (ipv4 == null || ipv4.Index != index) continue;
            foreach (var unicast in properties.UnicastAddresses)
            {
                var local = unicast.Address;
                if (!IsPrivate(local) || !OnLink(local, unicast.IPv4Mask, target.Address)) continue;
                var bytes = new byte[6];
                uint size = (uint)bytes.Length;
                if (SendARP(destination, BitConverter.ToUInt32(local.GetAddressBytes(), 0),
                            bytes, ref size) != 0 || size != 6 || !Matches(bytes, expected)) return false;
                return PortOpen(local, target);
            }
        }
        return false;
    }

    // Connect only to the owner's game endpoint. No application data is sent.
    internal static bool PortOpen(IPAddress local, IPEndPoint target)
    {
        using (var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp))
        {
            socket.Bind(new IPEndPoint(local, 0));
            // Never dispose an asynchronous wait handle while Mono's I/O
            // completion callback can still signal it.
            socket.Blocking = false;
            try { socket.Connect(target); return socket.Connected; }
            catch (SocketException e)
            {
                if (e.SocketErrorCode != SocketError.WouldBlock && e.SocketErrorCode != SocketError.InProgress &&
                    e.SocketErrorCode != SocketError.AlreadyInProgress) return false;
            }
            return socket.Poll(250000, SelectMode.SelectWrite) &&
                (int)socket.GetSocketOption(SocketOptionLevel.Socket, SocketOptionName.Error) == 0;
        }
    }

    // SendARP can take seconds on a different network. Bound the wait on
    // the game's thread, allow one outstanding probe, discard late answers.
    internal static bool Probe(Func<bool> check)
    {
        if (Interlocked.CompareExchange(ref checking, 1, 0) != 0) return false;
        Task<bool> task;
        try
        {
            task = Task.Factory.StartNew(delegate
            {
                try { return check(); }
                catch { return false; }
                finally { Interlocked.Exchange(ref checking, 0); }
            }, CancellationToken.None, TaskCreationOptions.None, TaskScheduler.Default);
        }
        catch { Interlocked.Exchange(ref checking, 0); return false; }
        return task.Wait(450) && task.Result;
    }

    internal static IPEndPoint Select(string address, int port, string expected)
    {
        IPAddress ip;
        if (port <= 0 || port > 65535 || !IPAddress.TryParse(address, out ip) ||
            ip.ToString() != address || !IsPrivate(ip) || string.IsNullOrEmpty(expected)) return null;
        var target = new IPEndPoint(ip, port);
        return Probe(() => Reachable(target, expected)) ? target : null;
    }
}
