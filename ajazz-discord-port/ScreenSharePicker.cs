using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

static class ScreenSharePicker
{
    delegate bool EnumWindow(IntPtr window, IntPtr parameter);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow visit, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    static readonly string[] DiscordClients = { "Discord", "DiscordPTB", "DiscordCanary" };
    static readonly string[] ShareLabels = {
        "Share Your Screen", "Share Screen", "Поделиться экраном", "Показать экран",
        "Демонстрация экрана", "Начать демонстрацию экрана", "Продемонстрируйте свой экран",
        "Поделиться своим экраном"
    };
    static readonly string[] DisconnectLabels = { "Disconnect", "Отключиться", "Отключение" };
    static readonly Condition ApplicationTab = VisibleTab("Applications", "Приложения");
    static readonly Condition ScreenTab = VisibleTab("Entire Screen", "Screens", "Весь экран", "Экраны");

    static Condition NameMatches(params string[] names)
    {
        return new OrCondition(Array.ConvertAll(names, name => (Condition)new PropertyCondition(
            AutomationElement.NameProperty, name, PropertyConditionFlags.IgnoreCase)));
    }

    static Condition VisibleTab(params string[] names)
    {
        return new AndCondition(NameMatches(names),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
    }

    static bool PickerIsOpen(AutomationElement root)
    {
        return root.FindFirst(TreeScope.Descendants, ApplicationTab) != null &&
               root.FindFirst(TreeScope.Descendants, ScreenTab) != null;
    }

    static bool IsDiscordTitle(string title)
    {
        foreach (string product in new[] { "Discord", "Discord PTB", "Discord Canary" })
            if (title.Equals(product, StringComparison.OrdinalIgnoreCase) ||
                title.EndsWith(" - " + product, StringComparison.OrdinalIgnoreCase))
                return true;
        return false;
    }

    static IntPtr FindDiscordWindow()
    {
        var foreground = GetForegroundWindow();
        foreach (string client in DiscordClients)
        {
            IntPtr candidate = IntPtr.Zero;
            foreach (Process process in Process.GetProcessesByName(client))
            using (process)
            {
                uint discordId = (uint)process.Id;
                EnumWindows((window, parameter) => {
                    uint owner;
                    GetWindowThreadProcessId(window, out owner);
                    if (owner != discordId) return true;
                    var title = new StringBuilder(512);
                    GetWindowText(window, title, title.Capacity);
                    if (!IsDiscordTitle(title.ToString())) return true;
                    if (candidate == IntPtr.Zero || window == foreground) candidate = window;
                    return window != foreground;
                }, IntPtr.Zero);
                if (candidate == foreground && candidate != IntPtr.Zero) return candidate;
            }
            if (candidate != IntPtr.Zero) return candidate;
        }
        return IntPtr.Zero;
    }

    static bool IsVoiceControl(AutomationElement button)
    {
        var walker = TreeWalker.ControlViewWalker;
        var sibling = walker.GetPreviousSibling(button);
        // Electron exposes the nearby Disconnect control and tooltip text as siblings.
        for (int i = 0; sibling != null && i < 8; i++)
        {
            if (sibling.Current.ControlType == ControlType.Button &&
                Array.Exists(DisconnectLabels, label => label.Equals(sibling.Current.Name, StringComparison.OrdinalIgnoreCase)))
                return true;
            sibling = walker.GetPreviousSibling(sibling);
        }
        return false;
    }

    static AutomationElement FindShareButton(AutomationElement window)
    {
        var types = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
        var matches = window.FindAll(TreeScope.Descendants, new AndCondition(NameMatches(ShareLabels), types));
        var candidates = new HashSet<AutomationElement>();
        AutomationElement candidate = null;
        foreach (AutomationElement label in matches)
        {
            var button = label.Current.ControlType == ControlType.Button
                ? label : TreeWalker.ControlViewWalker.GetPreviousSibling(label);
            if (button == null || button.Current.ControlType != ControlType.Button ||
                !button.Current.IsEnabled || button.Current.IsOffscreen) continue;
            if (IsVoiceControl(button)) return button;
            candidates.Add(button);
            candidate = button;
        }
        return candidates.Count == 1 ? candidate : null;
    }

    public static int Open()
    {
        try
        {
            var window = FindDiscordWindow();
            if (window == IntPtr.Zero) return 2;
            if (IsIconic(window) || !IsWindowVisible(window))
            {
                ShowWindowAsync(window, 9); // SW_RESTORE
                Thread.Sleep(250);
            }
            SetForegroundWindow(window);
            var root = AutomationElement.FromHandle(window);
            if (PickerIsOpen(root)) return 0;

            var button = FindShareButton(root);
            if (button == null) return 3;
            if (!Invoke(button))
            {
                object expand;
                if (!button.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out expand)) return 3;
                var action = (ExpandCollapsePattern)expand;
                if (action.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) action.Expand();
                else if (action.Current.ExpandCollapseState != ExpandCollapseState.Expanded) return 3;
            }
            for (int i = 0; i < 14; i++)
            {
                if (PickerIsOpen(root)) return 0;
                Thread.Sleep(100);
            }
            return 3;
        }
        catch (ElementNotAvailableException) { return 3; }
        catch (InvalidOperationException) { return 3; }
        catch (COMException) { return 3; }
    }

    static bool Invoke(AutomationElement element)
    {
        object pattern;
        if (!element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return false;
        ((InvokePattern)pattern).Invoke();
        return true;
    }
}
