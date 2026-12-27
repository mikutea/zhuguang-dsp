using System.Runtime.InteropServices;

namespace Zhuguang;

internal sealed partial class Window
{
    // Keep the native sizing frame, system menu and taskbar-aware maximize.
    // Only the caption is replaced by WebView2's draggable artwork.
    protected override CreateParams CreateParams
    {
        get
        {
            const int WS_CAPTION = 0x00C00000;
            var parameters = base.CreateParams;
            parameters.Style &= ~WS_CAPTION;
            return parameters;
        }
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint hwnd, int attribute, ref int value, int size);

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        // The top resize margin is still painted by DWM. Match the sky on
        // Windows 11 and use the system dark frame where colors aren't supported.
        const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20, DWMWA_BORDER_COLOR = 34, DWMWA_CAPTION_COLOR = 35;
        int dark = 1, navy = 0x331708; // COLORREF for #081733
        DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int));
        DwmSetWindowAttribute(Handle, DWMWA_CAPTION_COLOR, ref navy, sizeof(int));
        DwmSetWindowAttribute(Handle, DWMWA_BORDER_COLOR, ref navy, sizeof(int));
    }

    private bool? maximized;

    private void UpdateFrame(bool force = false)
    {
        browser.Visible = WindowState != FormWindowState.Minimized;
        if (!browser.Visible || quitting || browser.IsDisposed || browser.CoreWebView2?.Source != Origin) return;
        var expanded = WindowState == FormWindowState.Maximized;
        if (!force && maximized == expanded) return;
        maximized = expanded;
        browser.CoreWebView2.PostWebMessageAsString(expanded ? "windowMaximized" : "windowRestored");
    }

    private bool HandleFrame(string action)
    {
        switch (action)
        {
            case "ready":
                UpdateFrame(force: true);
                return false;
            case "windowMinimize":
                WindowState = FormWindowState.Minimized;
                break;
            case "windowToggleMaximize":
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                break;
            case "windowClose":
                // Leave the WebView2 callback before disposing the browser.
                BeginInvoke(Close);
                break;
            default:
                return false;
        }
        return true;
    }
}
