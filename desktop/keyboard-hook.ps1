$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class CuestaKeyboardHook {
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;
    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;
    private const int VK_LSHIFT = 0xA0;
    private const int VK_RSHIFT = 0xA1;
    private const int VK_LCONTROL = 0xA2;
    private const int VK_RCONTROL = 0xA3;
    private const int VK_LMENU = 0xA4;
    private const int VK_RMENU = 0xA5;

    private static bool shiftDown;
    private static bool ctrlDown;
    private static bool altDown;
    private static bool winDown;
    private static bool armedCtrlWin;
    private static bool armedAltWin;
    private static bool armedShiftWin;
    private static bool chordFiredDuringWinHold;

    // Keys whose KEYDOWN this hook swallowed. Windows pairs its modifier state
    // from the down/up stream it actually receives, so a keydown that was hidden
    // from the OS must have its keyup hidden too — and a keydown that was
    // delivered must have its keyup delivered. Breaking that parity is what left
    // Win logically stuck down (press Win, then Ctrl) and turned every later
    // keystroke into a random Win+<key> shortcut.
    private static readonly HashSet<int> swallowedDown = new HashSet<int>();

    private static LowLevelKeyboardProc callback = HookCallback;
    private static IntPtr hook = IntPtr.Zero;

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    private static void Emit(string line) {
        Console.WriteLine(line);
        Console.Out.Flush();
    }

    private static bool IsShift(int vk) { return vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT; }
    private static bool IsCtrl(int vk) { return vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL; }
    private static bool IsAlt(int vk) { return vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU; }

    /** Release the chord on whichever half is let go first, exactly once. */
    private static void ReleaseArmedChords() {
        if (armedCtrlWin && (!ctrlDown || !winDown)) {
            armedCtrlWin = false;
            Emit("CUESTA_CTRL_WIN_UP");
        }
        if (armedAltWin && (!altDown || !winDown)) {
            armedAltWin = false;
            Emit("CUESTA_ALT_WIN_UP");
        }
        if (armedShiftWin && (!shiftDown || !winDown)) armedShiftWin = false;
    }

    /** Returns true when this keydown must be kept away from the OS. */
    private static bool HandleKeyDown(int vk) {
        bool isWinKey = vk == VK_LWIN || vk == VK_RWIN;
        bool winWasDown = winDown;

        if (IsShift(vk)) shiftDown = true;
        if (IsCtrl(vk)) ctrlDown = true;
        if (IsAlt(vk)) altDown = true;
        if (isWinKey) {
            winDown = true;
            // Only a *new* Win press starts a hold; auto-repeat keeps it going.
            if (!winWasDown) chordFiredDuringWinHold = false;
            if (swallowedDown.Contains(vk)) return true;
        }

        // One chord at a time: once any Win chord is armed, adding another
        // modifier must not fire a second, unrelated action mid-hold.
        bool noChord = !chordFiredDuringWinHold && !armedCtrlWin && !armedAltWin && !armedShiftWin;

        if (ctrlDown && winDown && !altDown && !shiftDown && noChord) {
            armedCtrlWin = true;
            chordFiredDuringWinHold = true;
            Emit("CUESTA_CTRL_WIN_DOWN");
        }
        if (altDown && winDown && !ctrlDown && !shiftDown && noChord) {
            armedAltWin = true;
            chordFiredDuringWinHold = true;
            Emit("CUESTA_ALT_WIN_DOWN");
        }
        if (shiftDown && winDown && !ctrlDown && !altDown && noChord) {
            armedShiftWin = true;
            chordFiredDuringWinHold = true;
            Emit("CUESTA_SHIFT_WIN");
        }

        // The Win key is the only key this hook ever hides from the OS: while a
        // chord is armed it must not also open the Start menu or fire a Win
        // shortcut. Every other modifier is forwarded untouched, so the chord's
        // extra keypress is visible to Windows and cancels Start activation.
        if (isWinKey && (armedCtrlWin || armedAltWin || armedShiftWin)) {
            swallowedDown.Add(vk);
            return true;
        }
        return false;
    }

    /** Returns true when this keyup must be kept away from the OS. */
    private static bool HandleKeyUp(int vk) {
        if (IsShift(vk)) shiftDown = false;
        if (IsCtrl(vk)) ctrlDown = false;
        if (IsAlt(vk)) altDown = false;
        if (vk == VK_LWIN || vk == VK_RWIN) winDown = false;

        ReleaseArmedChords();
        if (!winDown) chordFiredDuringWinHold = false;

        // Keep the OS modifier state in parity with what it received.
        return swallowedDown.Remove(vk);
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode >= 0) {
            int vk = Marshal.ReadInt32(lParam);
            int message = wParam.ToInt32();
            bool swallowed = false;
            if (message == WM_KEYDOWN || message == WM_SYSKEYDOWN) swallowed = HandleKeyDown(vk);
            else if (message == WM_KEYUP || message == WM_SYSKEYUP) swallowed = HandleKeyUp(vk);
            if (swallowed) return (IntPtr)1;
        }
        return CallNextHookEx(hook, nCode, wParam, lParam);
    }

    public static void Run() {
        // Exit when the parent Electron process closes our stdin pipe (normal quit
        // or crash) so the hook never stays alive as an orphan in the background.
        System.Threading.ThreadPool.QueueUserWorkItem(_ => {
            try { while (Console.In.ReadLine() != null) { } } catch { }
            try { System.Windows.Forms.Application.Exit(); } catch { }
        });
        using (Process current = Process.GetCurrentProcess())
        using (ProcessModule module = current.MainModule) {
            hook = SetWindowsHookEx(WH_KEYBOARD_LL, callback, GetModuleHandle(module.ModuleName), 0);
        }
        if (hook == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        Application.Run();
        UnhookWindowsHookEx(hook);
    }
}
'@
Add-Type -TypeDefinition $source -ReferencedAssemblies 'System.Windows.Forms'
[CuestaKeyboardHook]::Run()
