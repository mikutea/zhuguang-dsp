using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Zhuguang;

// Never hand the game the launcher token, a reusable room password or private key.
// Only the opaque name of a user-scoped, non-exportable CNG key and public
// fingerprint are needed by the approved entry plugin.
internal sealed record Device(string Slot, string Fingerprint)
{
    internal const string Prefix = "Zhuguang.Entry.v1.";
    private const string Reference = "entry.ref";
    internal static string Encode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');

    internal static string KeySlot(Invite invite) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
            "zhuguang-slot-v1\n" + invite.Origin.GetLeftPart(UriPartial.Authority) + "\n" + invite.Token)));

    internal static CngKey Open(string slot)
    {
        var name = Prefix + slot;
        var provider = CngProvider.MicrosoftSoftwareKeyStorageProvider;
        var key = CngKey.Exists(name, provider)
            ? CngKey.Open(name, provider, CngKeyOpenOptions.Silent)
            : CngKey.Create(CngAlgorithm.ECDsaP256, name, new CngKeyCreationParameters
              {
                  Provider = provider,
                  ExportPolicy = CngExportPolicies.None,
                  KeyUsage = CngKeyUsages.Signing
              });
        return Validate(key);
    }

    private static CngKey Validate(CngKey key)
    {
        if (key.IsMachineKey || key.KeySize != 256 || key.AlgorithmGroup != CngAlgorithmGroup.ECDsa ||
            key.ExportPolicy != CngExportPolicies.None)
        {
            key.Dispose();
            throw new LauncherError("设备密钥不可用，请联系房主换发邀请。");
        }
        return key;
    }

    // Only open an existing reference. Open(slot) can create a key, so never call it during preflight.
    internal static bool Matches(string root, Invite invite)
    {
        var path = ReferencePath(root);
        if (!File.Exists(path)) return false;
        var slot = KeySlot(invite);
        var reference = File.ReadAllText(path, Encoding.ASCII);
        if (!reference.StartsWith(slot + ".", StringComparison.Ordinal)) return false;
        using var key = Validate(CngKey.Open(Prefix + slot, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.Silent));
        using var signer = new ECDsaCng(key);
        return reference == slot + "." + Encode(SHA256.HashData(signer.ExportSubjectPublicKeyInfo()));
    }

    private static string ReferencePath(string root)
    {
        if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
        var path = Path.Join(root, Reference);
        if (File.Exists(path) && ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0
            || new FileInfo(path).Length > 256)) throw new InvalidDataException();
        return path;
    }
    internal void Activate(string root)
    {
        var path = ReferencePath(root);
        var temp = path + "." + Guid.NewGuid().ToString("N");
        try
        {
            using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                output.Write(Encoding.ASCII.GetBytes(Slot + "." + Fingerprint));
                output.Flush(true);
            }
            File.Move(temp, path, true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    internal static void Detach(string root)
    {
        var path = ReferencePath(root);
        if (File.Exists(path)) File.Delete(path);
    }
}

internal sealed partial class Feed
{
    private sealed record Challenge([property:System.Text.Json.Serialization.JsonPropertyName("challenge")] string Value);
    private sealed record DeviceSession(string Session, string Fingerprint);
    private string? deviceSession;

    private async Task<T> DevicePost<T>(object body, CancellationToken stop) where T : class
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(invite.Origin, "/api/player/device"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", invite.Token);
        request.Headers.Add("X-Zhuguang", "device-v1");
        request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        using var response = await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,timeout.Token).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.Unauthorized) throw new InvitationRejected();
        if (response.StatusCode != HttpStatusCode.OK) throw new LauncherError(response.StatusCode switch
        {
            HttpStatusCode.Conflict => "邀请已绑定其他设备。请联系房主换发邀请，再解除本机绑定并输入新邀请。",
            HttpStatusCode.TooManyRequests => "验证较频繁，请稍后再试。",
            _ => "未能验证此设备，请稍后重试或联系房主。"
        });
        if (response.Content.Headers.ContentLength > 2048 || response.Content.Headers.ContentEncoding.Count != 0 ||
            response.Content.Headers.ContentType?.MediaType != "application/json") throw new InvalidDataException();
        await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        var output = new byte[2049];
        var read = await stream.ReadAtLeastAsync(output,output.Length,false,timeout.Token).ConfigureAwait(false);
        if (read == 0 || read >= output.Length) throw new InvalidDataException();
        return JsonSerializer.Deserialize<T>(output.AsSpan(0, read),Strict) ?? throw new InvalidDataException();
    }

    internal async Task<Device> BindDevice(CancellationToken stop)
    {
        try
        {
            var slot = Device.KeySlot(invite);
            using var key = Device.Open(slot);
            using var signer = new ECDsaCng(key);
            var der = signer.ExportSubjectPublicKeyInfo();
            var encoded = Device.Encode(der);
            var fingerprint = Device.Encode(SHA256.HashData(der));
            var challenge = (await DevicePost<Challenge>(new { key = encoded }, stop).ConfigureAwait(false)).Value;
            if (Invite.Decode(challenge).Length != 32) throw new InvalidDataException();
            var data = Encoding.UTF8.GetBytes("zhuguang-bind-v1\n" + invite.Origin.GetLeftPart(UriPartial.Authority)
                + "\n" + challenge + "\n" + encoded);
            var proof = Device.Encode(signer.SignData(data,HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
            var result = await DevicePost<DeviceSession>(new { key = encoded, challenge, proof },stop).ConfigureAwait(false);
            if (result.Fingerprint != fingerprint || Invite.Decode(result.Session).Length != 32) throw new InvalidDataException();
            deviceSession = result.Session;
            return new Device(slot,fingerprint);
        }
        catch (Exception e) when (e is CryptographicException or InvalidDataException or JsonException or FormatException)
        {
            throw new LauncherError("设备验证失败，请确认 Windows 账号正常，并检查启动器版本。");
        }
    }
}
