using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Accessibility;

namespace PolyloquyInstaller
{
    public sealed class TicketReceipt
    {
        public string phase;
        public bool formOpened, initialFocus, nativeCancelReturned, keyboardEntryStaged,
            keyboardReplacementStaged, replacementEscapeCleared, flutterCancelClosed, freshReopen;
        public bool? enrollmentIdIsPassword, msaaTicketIsPassword, uiaTicketIsPassword;
        public bool sawForegroundOwner, sawOwnerKeyboardFocus, flutterViewFocused;
        public bool? returnedOwnerForeground, returnedInvitationVisible,
            returnedEnterVisible, returnedReplaceVisible, returnedReplaceEnabled;
    }

    // The Windows Flutter engine exposes IAccessible on its FLUTTERVIEW child.
    // Read only accessible names, roles and state. The native ticket test sends
    // generated keyboard characters to the verified password HWND only.
    public static class EnrollmentWindow
    {
        private const string Open = "Use enrollment invitation", Cancel = "Cancel enrollment";
        private const string EnrollmentId = "Enrollment ID", Ticket = "Single-use ticket";
        private const string Enter = "Enter single-use ticket", Replace = "Replace single-use ticket";
        private const string DialogName = "Enrollment ticket", EditName = "Single-use enrollment ticket";
        private const string Inbox = "Inbox", Conversation = "Conversation";
        private const string InboxEmpty = "Select a workspace to open its mailboxes.";
        private const string ConversationEmpty = "Select or create a workspace and discussion to begin.";
        private const int ButtonRole = 43, TextRole = 42, ProtectedState = 0x20000000;
        private const int UnavailableState = 1, InvisibleState = 0x8000;

        private delegate bool EnumWindow(IntPtr child, IntPtr unused);
        [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr root, EnumWindow callback, IntPtr unused);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr unused);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr dialog, int id);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
            UIntPtr wparam, IntPtr lparam, uint flags, uint timeout, out UIntPtr result);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessage(IntPtr window, uint message,
            UIntPtr wparam, IntPtr lparam);
        [StructLayout(LayoutKind.Sequential)] private struct ThreadUi {
            public int Size, Flags;
            public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
            public int Left, Top, Right, Bottom;
        }
        [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref ThreadUi info);
        [DllImport("user32.dll")] private static extern bool IsChild(IntPtr root, IntPtr child);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
        [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id,
            ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IAccessible accessible);
        [DllImport("oleacc.dll")] private static extern int AccessibleChildren(IAccessible parent, int start, int count,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] object[] children, out int obtained);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateWindowEx(
            int exStyle, string cls, string text, uint style, int x, int y, int w, int h,
            IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
        [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr window);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetMessage(out NativeMessage msg, IntPtr hwnd, uint min, uint max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr DispatchMessage(ref NativeMessage msg);
        [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint message, UIntPtr wparam, IntPtr lparam);
        [StructLayout(LayoutKind.Sequential)]
        private struct NativeMessage {
            public IntPtr Window; public uint Message; public UIntPtr WParam; public IntPtr LParam;
            public uint Time; public int X; public int Y; public uint Private;
        }

        // Keep the empty comparison controls on their own pumping UI thread so
        // Windows UI Automation can use its providers from the caller thread.
        public static void WithPasswordControls(Action<IntPtr, IntPtr> inspect)
        {
            IntPtr plain = IntPtr.Zero, password = IntPtr.Zero;
            uint threadId = 0;
            Exception failure = null;
            using (var ready = new ManualResetEventSlim(false))
            {
                var thread = new Thread(delegate() {
                    IntPtr parent = IntPtr.Zero;
                    try
                    {
                        threadId = GetCurrentThreadId();
                        parent = CreateWindowEx(0, "STATIC", "", 0x80000000, 0, 0, 80, 80,
                            IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                        Require(parent != IntPtr.Zero, "Could not create the test control host.");
                        const uint child = 0x40000000, visible = 0x10000000, passwordStyle = 0x20;
                        plain = CreateWindowEx(0, "EDIT", "", child | visible, 0, 0, 20, 20,
                            parent, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                        password = CreateWindowEx(0, "EDIT", "", child | visible | passwordStyle, 0, 25, 20, 20,
                            parent, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                        Require(plain != IntPtr.Zero && password != IntPtr.Zero, "Could not create both empty test controls.");
                        ready.Set();
                        NativeMessage message;
                        while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref message);
                    }
                    catch (Exception error) { failure = error; ready.Set(); }
                    finally { if (parent != IntPtr.Zero) DestroyWindow(parent); }
                });
                thread.IsBackground = true;
                thread.SetApartmentState(ApartmentState.STA);
                thread.Start();
                try
                {
                    Require(ready.Wait(5000), "Timed out creating the empty test controls.");
                    if (failure != null) throw new InvalidOperationException("Could not create the empty test controls.", failure);
                    inspect(plain, password);
                }
                finally
                {
                    if (threadId != 0 && thread.IsAlive) PostThreadMessage(threadId, 0x0012, UIntPtr.Zero, IntPtr.Zero);
                    Require(thread.Join(5000), "The test control thread did not exit.");
                }
            }
        }

        public static bool NativeEditIsProtected(IntPtr handle)
        {
            return ReadMsaaEdit(handle, Process.GetCurrentProcess().Id, null);
        }
        private static bool ReadMsaaEdit(IntPtr handle, int pid, string expectedName)
        {
            Require(Owned(handle, pid), "Unexpected edit process.");
            var cls = new StringBuilder(16);
            Require(GetClassName(handle, cls, cls.Capacity) > 0 && string.Equals(cls.ToString(), "EDIT",
                StringComparison.OrdinalIgnoreCase), "Unexpected test-control class.");
            var iid = typeof(IAccessible).GUID;
            IAccessible acc;
            Require(AccessibleObjectFromWindow(handle, unchecked((uint)-4), ref iid, out acc) >= 0 &&
                acc != null && Convert.ToInt32(acc.get_accRole(0)) == TextRole, "The test edit did not expose its MSAA control.");
            if (expectedName != null) Require(acc.get_accName(0) == expectedName, "The native MSAA edit label changed.");
            return (Convert.ToInt32(acc.get_accState(0)) & ProtectedState) != 0;
        }

        // Read-only projection of the Windows SDK IUIAutomation interfaces.
        // Unused declarations preserve the COM ABI order from UIAutomationClient.h.
        [ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface UiaClient {
            void CompareElements(); void CompareRuntimeIds(); void GetRootElement();
            UiaElement ElementFromHandle(IntPtr hwnd);
            void ElementFromPoint(); void GetFocusedElement(); void GetRootElementBuildCache();
            void ElementFromHandleBuildCache(); void ElementFromPointBuildCache(); void GetFocusedElementBuildCache();
            void CreateTreeWalker(); void GetControlViewWalker(); void GetContentViewWalker(); void GetRawViewWalker();
            void GetRawViewCondition(); void GetControlViewCondition(); void GetContentViewCondition(); void CreateCacheRequest();
            UiaCondition CreateTrueCondition();
        }
        [ComImport, Guid("352ffba8-0973-437c-a61f-f64cafd81df9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface UiaCondition { }
        [ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface UiaElement {
            void SetFocus(); void GetRuntimeId(); void FindFirst();
            UiaElements FindAll(int scope, UiaCondition condition);
            void FindFirstBuildCache(); void FindAllBuildCache(); void BuildUpdatedCache(); void GetCurrentPropertyValue();
            [return: MarshalAs(UnmanagedType.Struct)] object GetCurrentPropertyValueEx(int id, [MarshalAs(UnmanagedType.Bool)] bool ignoreDefault);
        }
        [ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface UiaElements {
            int GetLength();
            UiaElement GetElement(int index);
        }

        private const int UiaProcessId = 30002, UiaControlType = 30003, UiaName = 30005,
            UiaIsPassword = 30019, UiaEdit = 50004, Descendants = 4;
        private static UiaClient NativeUia() {
            var cls = Type.GetTypeFromCLSID(new Guid("ff48dba4-60ef-4201-aa87-54103eef594e"), true);
            return (UiaClient)Activator.CreateInstance(cls);
        }
        private static bool ReadPassword(UiaElement edit, int pid) {
            Require(object.Equals(edit.GetCurrentPropertyValueEx(UiaProcessId, true), pid) &&
                object.Equals(edit.GetCurrentPropertyValueEx(UiaControlType, true), UiaEdit),
                "Native UIA did not identify the expected owned edit.");
            object flag = edit.GetCurrentPropertyValueEx(UiaIsPassword, true);
            Require(flag is bool, "The native UIA edit did not expose IsPassword.");
            return (bool)flag;
        }
        public static bool NativeUiaEditIsPassword(IntPtr handle) {
            int pid = Process.GetCurrentProcess().Id;
            Require(Owned(handle, pid), "The calibration edit belongs to another process.");
            return ReadPassword(NativeUia().ElementFromHandle(handle), pid);
        }
        public static bool[] ReadNativeUiaFields(IntPtr view, int pid) {
            var client = NativeUia();
            var all = client.CreateTrueCondition();
            for (int attempt = 0; attempt < 12; attempt++) {
                Require(Owned(view, pid), "The Flutter accessibility window changed.");
                var elements = client.ElementFromHandle(view).FindAll(Descendants, all);
                var count = elements.GetLength();
                Require(count >= 0 && count <= 800, "The native UIA subtree exceeded the inspection limit.");
                bool? plain = null, ticket = null;
                for (int i = 0; i < count; i++) {
                    var e = elements.GetElement(i);
                    if (!object.Equals(e.GetCurrentPropertyValueEx(UiaProcessId, true), pid) ||
                        !object.Equals(e.GetCurrentPropertyValueEx(UiaControlType, true), UiaEdit)) continue;
                    string name = e.GetCurrentPropertyValueEx(UiaName, true) as string;
                    if (name == EnrollmentId) { Require(!plain.HasValue, "Ambiguous enrollment edit."); plain = ReadPassword(e, pid); }
                    if (name == Ticket) { Require(!ticket.HasValue, "Ambiguous ticket edit."); ticket = ReadPassword(e, pid); }
                }
                if (plain.HasValue && ticket.HasValue) return new[] { plain.Value, ticket.Value };
                Thread.Sleep(100);
            }
            throw new InvalidOperationException("Native UIA did not expose both named edits under the owned Flutter view.");
        }

        private static void Require(bool ok, string message)
        {
            if (!ok) throw new InvalidOperationException(message);
        }

        private static bool Owned(IntPtr hwnd, int processId)
        {
            uint pid;
            return hwnd != IntPtr.Zero && GetWindowThreadProcessId(hwnd, out pid) != 0 && pid == (uint)processId;
        }

        private sealed class Control
        {
            internal IAccessible Owner;
            internal int Child;
            internal int Role { get { return Convert.ToInt32(Owner.get_accRole(Child)); } }
            internal int State { get { return Convert.ToInt32(Owner.get_accState(Child)); } }
        }

        private static string NavigationName(string name)
        {
            if (name == null) return null;
            // Flutter combines the destination label with its localized ordinal.
            string normalized = string.Join(" ", name.Replace(',', ' ').Split(
                (char[])null, StringSplitOptions.RemoveEmptyEntries));
            foreach (string label in new string[] { Conversation, Inbox })
            {
                string ordinal = label == Inbox ? "Tab 4 of 4" : "Tab 1 of 4";
                if (normalized == label || normalized == label + " " + ordinal ||
                    normalized == ordinal + " " + label) return label;
            }
            return null;
        }

        private static bool NavigationRole(int role) { return role == ButtonRole || role == 37 || role == 45; }

        private static void Walk(IAccessible owner, int childId, int depth,
            Dictionary<string, Control> controls, ref int visited, bool mailbox, string[] markers)
        {
            Require(++visited <= 800 && depth <= 40, "The installed accessibility tree exceeded the inspection limit.");
            string name = owner.get_accName(childId);
            if (name != null && markers != null) foreach (string marker in markers)
                Require(name.IndexOf(marker, StringComparison.Ordinal) < 0, "Synthetic ticket text appeared in a Flutter accessibility label.");
            if (mailbox)
            {
                string label = NavigationName(name);
                if (label != null || name == InboxEmpty || name == ConversationEmpty)
                {
                    var node = new Control { Owner = owner, Child = childId };
                    if ((node.State & InvisibleState) == 0 && (label == null || NavigationRole(node.Role)))
                    {
                        string key = label ?? name;
                        Require(label == null || !controls.ContainsKey(key), "The installed navigation action is ambiguous.");
                        controls[key] = node;
                    }
                }
            }
            else if (name == Open || name == Cancel || name == EnrollmentId || name == Ticket || name == Enter || name == Replace)
            {
                var node = new Control { Owner = owner, Child = childId };
                int expected = name == EnrollmentId || name == Ticket ? TextRole : ButtonRole;
                if (node.Role == expected && (node.State & InvisibleState) == 0)
                {
                    Require(!controls.ContainsKey(name), "The installed accessibility tree contains duplicate enrollment controls.");
                    controls.Add(name, node);
                }
            }
            if (childId != 0) return;
            int count = owner.accChildCount;
            Require(count >= 0 && count <= 512, "The installed accessibility group exceeded the inspection limit.");
            if (count == 0) return;
            var children = new object[count];
            int obtained;
            int hr = AccessibleChildren(owner, 0, count, children, out obtained);
            if (hr < 0) Marshal.ThrowExceptionForHR(hr);
            Require(obtained >= 0 && obtained <= count, "The accessibility provider returned an invalid child count.");
            for (int i = 0; i < obtained; i++)
            {
                var nested = children[i] as IAccessible;
                if (nested != null) Walk(nested, 0, depth + 1, controls, ref visited, mailbox, markers);
                else if (children[i] is int && (int)children[i] > 0)
                    Walk(owner, (int)children[i], depth + 1, controls, ref visited, mailbox, markers);
            }
        }

        private static Dictionary<string, Control> Wait(IntPtr window, IntPtr view, int pid,
            Func<Dictionary<string, Control>, bool> ready, string expectation, bool mailbox = false, string[] markers = null)
        {
            var timer = Stopwatch.StartNew();
            do
            {
                Require(Owned(window, pid) && Owned(view, pid) && IsChild(window, view), "The owned Flutter window changed.");
                var iid = typeof(IAccessible).GUID;
                IAccessible root;
                if (AccessibleObjectFromWindow(view, unchecked((uint)-4), ref iid, out root) >= 0 && root != null)
                {
                    var controls = new Dictionary<string, Control>(StringComparer.Ordinal);
                    int visited = 0;
                    try
                    {
                        Walk(root, 0, 0, controls, ref visited, mailbox, markers);
                        if (ready(controls)) return controls;
                    }
                    catch (COMException) { /* A render can replace an MSAA child during traversal. */ }
                }
                Thread.Sleep(150);
            } while (timer.ElapsedMilliseconds < 4000);
            throw new InvalidOperationException("The installed Flutter accessibility tree did not expose " + expectation + ".");
        }

        private static void Invoke(IntPtr window, IntPtr view, int pid, Control control, string name)
        {
            Require(Owned(window, pid) && Owned(view, pid) && IsChild(window, view) &&
                    control.Owner.get_accName(control.Child) == name && control.Role == ButtonRole &&
                    (control.State & (InvisibleState | UnavailableState)) == 0, "The installed enrollment action changed.");
            control.Owner.accDoDefaultAction(control.Child);
        }

        public static IntPtr FlutterView(IntPtr window, int processId)
        {
            Require(Owned(window, processId), "The installed window belongs to another process.");
            var views = new List<IntPtr>();
            EnumChildWindows(window, delegate(IntPtr child, IntPtr unused) {
                var name = new StringBuilder(100);
                if (Owned(child, processId) && GetClassName(child, name, name.Capacity) > 0 &&
                    name.ToString() == "FLUTTERVIEW") views.Add(child);
                return true;
            }, IntPtr.Zero);
            Require(views.Count == 1, "Expected one Flutter view under the installed window.");
            return views[0];
        }

        private static void SelectDestination(IntPtr window, IntPtr view, int pid, string destination,
            string marker, string formerMarker)
        {
            var controls = Wait(window, view, pid, c => c.ContainsKey(destination), destination, true);
            var control = controls[destination];
            Require(Owned(window, pid) && Owned(view, pid) && IsChild(window, view) &&
                NavigationName(control.Owner.get_accName(control.Child)) == destination && NavigationRole(control.Role) &&
                (control.State & (InvisibleState | UnavailableState)) == 0, "The installed navigation action changed.");
            control.Owner.accDoDefaultAction(control.Child);
            Wait(window, view, pid, c => c.ContainsKey(marker) && !c.ContainsKey(formerMarker), marker, true);
        }

        public static void VerifyInbox(IntPtr window, int processId)
        {
            var view = FlutterView(window, processId);
            try
            {
                SelectDestination(window, view, processId, Inbox, InboxEmpty, ConversationEmpty);
            }
            finally
            {
                SelectDestination(window, view, processId, Conversation, ConversationEmpty, InboxEmpty);
            }
        }

        private static bool WindowClass(IntPtr hwnd, string expected) {
            var name = new StringBuilder(80);
            return GetClassName(hwnd, name, name.Capacity) > 0 &&
                string.Equals(name.ToString(), expected, StringComparison.OrdinalIgnoreCase);
        }

        private static IntPtr TicketDialog(IntPtr window, int pid) {
            Require(Owned(window, pid), "The installed main window changed.");
            var found = new List<IntPtr>();
            EnumWindows(delegate(IntPtr candidate, IntPtr unused) {
                if (!Owned(candidate, pid) || GetWindow(candidate, 4) != window ||
                    !IsWindowVisible(candidate) || !WindowClass(candidate, "#32770")) return true;
                var caption = new StringBuilder(80);
                if (GetWindowText(candidate, caption, caption.Capacity) > 0 && caption.ToString() == DialogName)
                    found.Add(candidate);
                return true;
            }, IntPtr.Zero);
            Require(found.Count <= 1, "Multiple matching native ticket dialogs appeared.");
            return found.Count == 0 ? IntPtr.Zero : found[0];
        }

        private static void Await(Func<bool> ready, string message, int timeoutMs = 4000) {
            var timer = Stopwatch.StartNew();
            do {
                if (ready()) return;
                Thread.Sleep(35);
            } while (timer.ElapsedMilliseconds < timeoutMs);
            throw new InvalidOperationException(message);
        }

        private static IntPtr DialogControl(IntPtr dialog, int pid, int id, string cls) {
            IntPtr control = GetDlgItem(dialog, id);
            Require(Owned(dialog, pid) && Owned(control, pid) && IsChild(dialog, control) &&
                WindowClass(control, cls) && IsWindowVisible(control), "An owned native dialog control changed.");
            return control;
        }

        private static bool Focused(IntPtr edit) {
            uint pid;
            uint thread = GetWindowThreadProcessId(edit, out pid);
            var info = new ThreadUi { Size = Marshal.SizeOf(typeof(ThreadUi)) };
            return thread != 0 && GetGUIThreadInfo(thread, ref info) && info.Focus == edit;
        }

        private static Dictionary<string, Control> TicketForm(IntPtr window, IntPtr view, int pid, bool staged, string[] markers,
            TicketReceipt receipt = null) {
            string label = staged ? Replace : Enter;
            return Wait(window, view, pid, c => {
                bool invitationVisible = c.ContainsKey(EnrollmentId) && c.ContainsKey(Cancel);
                if (receipt != null) {
                    receipt.returnedInvitationVisible = invitationVisible;
                    receipt.returnedEnterVisible = c.ContainsKey(Enter);
                    receipt.returnedReplaceVisible = c.ContainsKey(Replace);
                    receipt.returnedReplaceEnabled = c.ContainsKey(Replace) && (c[Replace].State & UnavailableState) == 0;
                }
                return invitationVisible && c.ContainsKey(label) && (c[label].State & UnavailableState) == 0 &&
                    (c[Cancel].State & UnavailableState) == 0 && !c.ContainsKey(staged ? Enter : Replace) &&
                    !c.ContainsKey(Ticket);
            }, "the expected enrollment form state", false, markers);
        }

        private static IntPtr OpenTicket(IntPtr window, IntPtr view, int pid, bool staged, string[] markers, TicketReceipt receipt) {
            var form = TicketForm(window, view, pid, staged, markers);
            Require(TicketDialog(window, pid) == IntPtr.Zero, "A native ticket dialog was already open.");
            Require(GetForegroundWindow() == window && Focused(view),
                "The installed Flutter view lost foreground keyboard focus before the ticket request.");
            string label = staged ? Replace : Enter;
            Invoke(window, view, pid, form[label], label);
            IntPtr dialog = IntPtr.Zero;
            Await(delegate { dialog = TicketDialog(window, pid); return dialog != IntPtr.Zero; },
                "The native ticket dialog did not appear under the installed main window.");
            var edit = DialogControl(dialog, pid, 1001, "Edit");
            var ok = DialogControl(dialog, pid, 1, "Button");
            Await(delegate { return Focused(edit); }, "The native dialog did not focus its ticket edit.");
            receipt.initialFocus = true;
            Require(!IsWindowEnabled(window) && !IsWindowEnabled(ok), "The fresh native ticket dialog was not empty and modal.");
            receipt.msaaTicketIsPassword = ReadMsaaEdit(edit, pid, EditName);
            var element = NativeUia().ElementFromHandle(edit);
            Require(object.Equals(element.GetCurrentPropertyValueEx(UiaName, true), EditName), "The native UIA ticket label changed.");
            receipt.uiaTicketIsPassword = ReadPassword(element, pid);
            Require(receipt.msaaTicketIsPassword == true && receipt.uiaTicketIsPassword == true,
                "The owned ticket edit did not expose both Windows password flags.");
            return dialog;
        }

        private static void Character(IntPtr window, IntPtr dialog, int pid, char value) {
            var edit = DialogControl(dialog, pid, 1001, "Edit");
            Require(GetWindow(dialog, 4) == window && Owned(window, pid) && Focused(edit), "The native keyboard target changed.");
            UIntPtr ignored;
            // Target only this verified edit. Do not use the clipboard or global keyboard injection.
            Require(SendMessageTimeout(edit, 0x0102, (UIntPtr)value, new IntPtr(1), 2, 1500, out ignored) != IntPtr.Zero,
                "A synthetic keyboard character could not be delivered to the owned edit.");
        }

        private static void DialogKey(IntPtr window, IntPtr dialog, int pid, int key) {
            var edit = DialogControl(dialog, pid, 1001, "Edit");
            Require(GetWindow(dialog, 4) == window && Owned(window, pid) && Focused(edit) &&
                (key == 13 || key == 27), "The native dialog key target changed.");
            Require(GetForegroundWindow() == dialog, "The native ticket dialog lost foreground before the key press.");
            // Post KEYDOWN into the dialog's message loop so IsDialogMessage handles Return/Escape.
            Require(PostMessage(edit, 0x0100, (UIntPtr)key, new IntPtr(1)), "The native dialog key could not be delivered.");
        }

        private static void CancelDialog(IntPtr window, IntPtr dialog, int pid) {
            var cancel = DialogControl(dialog, pid, 2, "Button");
            Require(GetWindow(dialog, 4) == window && Owned(window, pid) && IsWindowEnabled(cancel),
                "The native Cancel action changed.");
            Require(PostMessage(cancel, 0x00F5, UIntPtr.Zero, IntPtr.Zero), "The native Cancel button could not be activated.");
        }

        private static void Returned(IntPtr window, int pid) {
            Await(delegate { return TicketDialog(window, pid) == IntPtr.Zero && IsWindowEnabled(window); },
                "The native ticket dialog did not return control to its original window.");
        }

        private static void Stage(IntPtr window, IntPtr view, int pid, bool replace, string fixture, string[] markers, TicketReceipt receipt) {
            var action = replace ? "replace synthetic ticket" : "stage first synthetic ticket";
            receipt.phase = action + " / open native entry";
            IntPtr dialog = OpenTicket(window, view, pid, replace, markers, receipt);
            receipt.phase = action + " / check keyboard entry";
            var ok = DialogControl(dialog, pid, 1, "Button");
            for (int i = 0; i < 42; i++) Character(window, dialog, pid, fixture[i]);
            Require(!IsWindowEnabled(ok), "Continue accepted a short synthetic ticket.");
            Character(window, dialog, pid, '*');
            Require(!IsWindowEnabled(ok), "Continue accepted a non-base64url synthetic ticket.");
            Character(window, dialog, pid, '\b');
            Character(window, dialog, pid, fixture[42]);
            Require(IsWindowEnabled(ok), "Continue refused a complete synthetic ticket.");
            Character(window, dialog, pid, 'x');
            Require(!IsWindowEnabled(ok), "Continue accepted an overlong synthetic ticket.");
            Character(window, dialog, pid, '\b');
            Require(IsWindowEnabled(ok), "Continue did not recover after correcting the synthetic ticket length.");
            receipt.phase = action + " / close native entry with Return";
            DialogKey(window, dialog, pid, 13);
            Returned(window, pid);
            receipt.returnedOwnerForeground = GetForegroundWindow() == window;
            receipt.phase = action + " / verify staged Flutter state";
            TicketForm(window, view, pid, true, markers, receipt);
        }

        public static void VerifySecureTicket(IntPtr window, int pid, TicketReceipt receipt, Action<IntPtr, int> readyForFocus) {
            var view = FlutterView(window, pid);
            receipt.phase = "activate installed main window";
            // The shortcut can launch behind the shell that is running this
            // test. Make one ordinary activation request for the owned HWND.
            // Windows retains the decision. Later focus changes abort the test.
            if (GetForegroundWindow() != window) SetForegroundWindow(window);
            readyForFocus(window, pid);
            // A foreground frame can still have an inactive Flutter child.
            // Observe the real input target without moving focus or sending keys.
            Await(delegate {
                Require(Owned(window, pid) && Owned(view, pid) && IsChild(window, view),
                    "The installed Flutter view changed while awaiting focus.");
                if (GetForegroundWindow() != window) return false;
                receipt.sawForegroundOwner = true;
                receipt.sawOwnerKeyboardFocus |= Focused(window);
                receipt.flutterViewFocused = Focused(view);
                return receipt.flutterViewFocused;
            }, "The installed Flutter view did not receive foreground keyboard focus within 120 seconds.", 120000);
            string first = "syntheticqa" + Guid.NewGuid().ToString("N");
            string second = "syntheticqa" + Guid.NewGuid().ToString("N");
            var markers = new[] { first, second, "syntheticqa", first.Substring(35), second.Substring(35) };
            receipt.phase = "open invitation";
            var initial = Wait(window, view, pid, c => c.ContainsKey(Open) && !c.ContainsKey(Cancel), "the invitation action");
            Invoke(window, view, pid, initial[Open], Open);
            try {
                var form = TicketForm(window, view, pid, false, markers);
                receipt.formOpened = true;
                receipt.enrollmentIdIsPassword = (form[EnrollmentId].State & ProtectedState) != 0;
                Require(receipt.enrollmentIdIsPassword == false, "The plain Enrollment ID was marked as protected.");
                receipt.phase = "open native dialog and cancel";
                var dialog = OpenTicket(window, view, pid, false, markers, receipt);
                CancelDialog(window, dialog, pid);
                Returned(window, pid);
                TicketForm(window, view, pid, false, markers);
                receipt.nativeCancelReturned = true;
                receipt.phase = "stage first synthetic ticket";
                Stage(window, view, pid, false, first, markers, receipt);
                receipt.keyboardEntryStaged = true;
                receipt.phase = "replace with second synthetic ticket";
                Stage(window, view, pid, true, second, markers, receipt);
                receipt.keyboardReplacementStaged = true;
                receipt.phase = "escape replacement";
                dialog = OpenTicket(window, view, pid, true, markers, receipt);
                DialogKey(window, dialog, pid, 27);
                Returned(window, pid);
                TicketForm(window, view, pid, false, markers);
                receipt.replacementEscapeCleared = true;
                receipt.phase = "cancel enrollment with a staged ticket";
                Stage(window, view, pid, false, first, markers, receipt);
                form = TicketForm(window, view, pid, true, markers);
                Invoke(window, view, pid, form[Cancel], Cancel);
                initial = Wait(window, view, pid, c => c.ContainsKey(Open) && !c.ContainsKey(Cancel) &&
                    !c.ContainsKey(EnrollmentId) && !c.ContainsKey(Replace) && !c.ContainsKey(Enter), "the closed invitation form", false, markers);
                receipt.flutterCancelClosed = true;
                receipt.phase = "reopen cleared invitation";
                Invoke(window, view, pid, initial[Open], Open);
                TicketForm(window, view, pid, false, markers);
                receipt.freshReopen = true;
            } finally {
                var remaining = TicketDialog(window, pid);
                if (remaining != IntPtr.Zero) { CancelDialog(window, remaining, pid); Returned(window, pid); }
                var current = Wait(window, view, pid, c => c.ContainsKey(Cancel) || c.ContainsKey(Open), "the invitation form or its launch action");
                if (current.ContainsKey(Cancel)) Invoke(window, view, pid, current[Cancel], Cancel);
                Wait(window, view, pid, c => c.ContainsKey(Open) && !c.ContainsKey(Cancel), "the restored invitation action", false, markers);
            }
            receipt.phase = "complete";
        }

        public static bool[] VerifyFields(IntPtr window, int processId, Action<IntPtr> inspectUia)
        {
            var view = FlutterView(window, processId);
            var initial = Wait(window, view, processId, c => c.ContainsKey(Open) || c.ContainsKey(Cancel), "the invitation action");
            if (!initial.ContainsKey(Cancel)) Invoke(window, view, processId, initial[Open], Open);
            var form = Wait(window, view, processId,
                c => c.ContainsKey(EnrollmentId) && c.ContainsKey(Ticket) && c.ContainsKey(Cancel), "both editable fields and Cancel enrollment");
            try
            {
                var fields = new[] { (form[EnrollmentId].State & ProtectedState) != 0,
                                     (form[Ticket].State & ProtectedState) != 0 };
                if (inspectUia != null) inspectUia(view);
                return fields;
            }
            finally
            {
                Invoke(window, view, processId, form[Cancel], Cancel);
                Wait(window, view, processId, c => c.ContainsKey(Open) && !c.ContainsKey(Cancel) &&
                    !c.ContainsKey(Ticket) && !c.ContainsKey(EnrollmentId), "the cleared invitation form");
            }
        }

        public static bool Verify(IntPtr window, int processId)
        {
            var fields = VerifyFields(window, processId, null);
            return !fields[0] && fields[1];
        }
    }
}
