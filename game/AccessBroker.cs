using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// Loaded only on the game server. Loopback IPC is authenticated in both directions.
// No shared-room password, launcher token, or signing private key is read here.
internal static class AccessBroker
{
#if SELF_HOST
    // Emitted by the local server build only. No client artifact contains this path.
    private static readonly string Folder = Encoding.UTF8.GetString(Convert.FromBase64String(HostBinding.Encoded));
#else
    // Standalone verification does not have a server binding. No implicit fallback directory.
    private static readonly string Folder = null;
#endif
    private static readonly Regex Name = new Regex(@"\Azg2\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}\z");
    private static readonly Regex Proof = new Regex(@"\A[0-9]{10}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{86}\z");

    internal static string Fingerprint(byte[] certificateBytes)
    {
        using (var sha = SHA256.Create())
            return Convert.ToBase64String(sha.ComputeHash(certificateBytes)).TrimEnd('=').Replace('+','-').Replace('/','_');
    }

    internal static void Heartbeat() { Exchange("ping", Folder); }

    internal static bool Authorize(string name, string password, out string certificate)
    {
        certificate = null;
        if (name == null || password == null || !Name.IsMatch(name) || !Proof.IsMatch(password)) return false;
        if (!Exchange("entry " + name + " " + password, Folder)) return false;
        certificate = password.Split('.')[1];
        return true;
    }

    private static string Mac(byte[] key, string body)
    {
        using (var hmac = new HMACSHA256(key))
            return Convert.ToBase64String(hmac.ComputeHash(Encoding.ASCII.GetBytes(body)));
    }

    private static byte[] Read(string folder, string name, int max)
    {
        var f = new FileInfo(Path.Combine(folder, name));
        if (f.Length > max || (f.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
            throw new InvalidDataException();
        return File.ReadAllBytes(f.FullName);
    }

    internal static bool Exchange(string request, string folder)
    {
        byte[] key = null;
        try
        {
            if ((File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0) return false;
            key = Read(folder, "broker.key", 32);
            int port;
            if (key.Length != 32 || !int.TryParse(Encoding.ASCII.GetString(Read(folder, "broker.port", 5)), out port)
                || port < 1024 || port > 65535) return false;
            var bytes = new byte[16];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            var nonce = BitConverter.ToString(bytes).Replace("-", "");
            var body = nonce + " " + request;
            var packet = Encoding.ASCII.GetBytes(body + " " + Mac(key, "request:" + body) + "\n");
            using (var client = new TcpClient(AddressFamily.InterNetwork))
            {
                client.SendTimeout = 1800;
                client.ReceiveTimeout = 1800;
                client.NoDelay = true;
                var connect = client.BeginConnect(IPAddress.Loopback,port,null,null);
                using (var wait = connect.AsyncWaitHandle)
                {
                    if (!wait.WaitOne(1800)) return false;
                    client.EndConnect(connect);
                }
                using (var stream = client.GetStream())
                {
                    stream.Write(packet,0,packet.Length);
                    var answer = new byte[100];
                    int used = 0;
                    while (used < answer.Length)
                    {
                        int n = stream.Read(answer,used,answer.Length - used);
                        if (n <= 0) return false;
                        used += n;
                        if (answer[used-1] == 10) break;
                    }
                    var result = nonce + " ok";
                    var expected = Encoding.ASCII.GetBytes(result + " " + Mac(key, "response:" + body + " " + result) + "\n");
                    if (used != expected.Length) return false;
                    int diff = 0;
                    for (int i = 0; i < used; i++) diff |= answer[i] ^ expected[i];
                    return diff == 0;
                }
            }
        }
        catch { return false; }
        finally { if (key != null) Array.Clear(key,0,key.Length); }
    }
}
