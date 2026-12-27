using System;
using System.IO;
using System.Runtime.InteropServices;

// Embeds the installed game's Mono runtime in a fresh test process. No Unity
// scene, game save, Steam window, player profile or production channel is used.
internal static class MonoHost
{
    private const string Mono="mono-2.0-bdwgc.dll";
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadLibrary(string path);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern void mono_set_dirs(string managed, string etc);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern void mono_set_assemblies_path(string path);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern void mono_config_parse(IntPtr config);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern IntPtr mono_jit_init_version(string domain, string version);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern IntPtr mono_domain_assembly_open(IntPtr domain, string name);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern int mono_jit_exec(IntPtr domain, IntPtr assembly, int argc, IntPtr argv);
    [DllImport(Mono,CallingConvention=CallingConvention.Cdecl)] static extern void mono_jit_cleanup(IntPtr domain);
    private static int Main(string[] args)
    {
        string managed=Path.GetFullPath(args[0]);
        string mono=Path.GetFullPath(Path.Combine(managed,@"..\..\MonoBleedingEdge"));
        string test=Path.GetDirectoryName(typeof(MonoHost).Assembly.Location);
        Environment.CurrentDirectory=test;
        var peer=Path.Combine(test,"EntryPeer.exe");
        if (!File.Exists(peer) || LoadLibrary(Path.Combine(mono,@"EmbedRuntime\mono-2.0-bdwgc.dll"))==IntPtr.Zero) return 12;
        mono_set_dirs(managed,Path.Combine(mono,"etc"));
        mono_set_assemblies_path(managed+";"+test);
        mono_config_parse(IntPtr.Zero);
        var domain=mono_jit_init_version("EntryFixture","v4.0.30319");
        if (domain==IntPtr.Zero) return 13;
        var exe=mono_domain_assembly_open(domain,peer);
        if (exe==IntPtr.Zero) return 14;
        var argv=Marshal.AllocHGlobal((args.Length+2)*IntPtr.Size);
        for(int i=0;i<args.Length+1;i++)
        {
            var bytes=System.Text.Encoding.UTF8.GetBytes((i==0?peer:args[i-1])+"\0");
            var str=Marshal.AllocHGlobal(bytes.Length);
            Marshal.Copy(bytes,0,str,bytes.Length);
            Marshal.WriteIntPtr(argv,IntPtr.Size*i,str);
        }
        Marshal.WriteIntPtr(argv,IntPtr.Size*(args.Length+1),IntPtr.Zero);
        int status=mono_jit_exec(domain,exe,args.Length+1,argv);
        mono_jit_cleanup(domain);
        return status;
    }
}
