using System;
using System.IO;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// Compiled against Unity's .NET Framework profile. CNG signs with the same
// non-exportable, current-user key the launcher proved to the control server.
internal static class ClientProof
{
    private const int Silent = 0x40;
    private static readonly Regex Reference = new Regex(@"\A([A-F0-9]{64})\.([a-zA-Z0-9_-]{43})\z");
    [DllImport("ncrypt.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern int NCryptOpenStorageProvider(out IntPtr provider, string name, int flags);
    [DllImport("ncrypt.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern int NCryptOpenKey(IntPtr provider, out IntPtr key, string name, int legacySpec, int flags);
    [DllImport("ncrypt.dll", ExactSpelling=true)]
    private static extern int NCryptSignHash(IntPtr key, IntPtr padding, byte[] digest, int digestLength,
        [Out] byte[] signature, int size, out int written, int flags);
    [DllImport("ncrypt.dll", ExactSpelling=true)]
    private static extern int NCryptFreeObject(IntPtr key);

    private static string Encode(byte[] bytes)
    {
        return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
    }

    private static string Sign(string slot, byte[] digest)
    {
        IntPtr provider = IntPtr.Zero, key = IntPtr.Zero;
        try
        {
            int used;
            var signature = new byte[64];
            if (NCryptOpenStorageProvider(out provider,"Microsoft Software Key Storage Provider",0) != 0 ||
                NCryptOpenKey(provider,out key,"Zhuguang.Entry.v1." + slot,0,Silent) != 0 ||
                NCryptSignHash(key,IntPtr.Zero,digest,digest.Length,signature,signature.Length,out used,Silent) != 0 ||
                used != signature.Length) throw new CryptographicException();
            return Encode(signature);
        }
        finally
        {
            if (key != IntPtr.Zero) NCryptFreeObject(key);
            if (provider != IntPtr.Zero) NCryptFreeObject(provider);
        }
    }

    internal static void Create(string folder, string origin, byte[] certificate, out string name, out string password)
    {
        var file = new FileInfo(Path.Combine(folder,"entry.ref"));
        if ((File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0 ||
            (file.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0 ||
            file.Length != 108 || certificate == null || certificate.Length == 0) throw new InvalidDataException();
        var m = Reference.Match(File.ReadAllText(file.FullName,Encoding.ASCII));
        if (!m.Success) throw new InvalidDataException();
        var random = new byte[16];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(random);
        name = "zg2." + m.Groups[2].Value + "." + Encode(random);
        var issued = ((DateTime.UtcNow.Ticks - 621355968000000000L) / TimeSpan.TicksPerSecond)
            .ToString(CultureInfo.InvariantCulture);
        using (var sha = SHA256.Create())
        {
            var player = Encode(sha.ComputeHash(certificate));
            var data = Encoding.UTF8.GetBytes("zhuguang-game-v1\n" + origin + "\n" + name + "\n" + issued + "\n" + player);
            password = issued + "." + player + "." + Sign(m.Groups[1].Value,sha.ComputeHash(data));
        }
    }
}
