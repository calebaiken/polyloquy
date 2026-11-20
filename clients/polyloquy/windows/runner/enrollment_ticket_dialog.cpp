#include "enrollment_ticket_dialog.h"

#include <flutter/standard_method_codec.h>

#include <array>
#include <string>
#include <utility>

#include "resource.h"

namespace {
constexpr UINT kShowTicket = WM_APP + 0x42;
constexpr UINT kReplyTicket = WM_APP + 0x43;
constexpr int kLength = 43;

bool ReadTicket(HWND dialog, std::string* output) {
  HWND edit = GetDlgItem(dialog, IDC_ENROLLMENT_TICKET);
  if (GetWindowTextLengthW(edit) != kLength) return false;

  std::array<wchar_t, kLength + 1> buffer{};
  bool valid = GetWindowTextW(edit, buffer.data(), kLength + 1) == kLength;
  for (int i = 0; valid && i < kLength; ++i) {
    const wchar_t c = buffer[i];
    valid = (c >= L'A' && c <= L'Z') || (c >= L'a' && c <= L'z') ||
            (c >= L'0' && c <= L'9') || c == L'_' || c == L'-';
  }
  if (valid && output) {
    output->resize(kLength);
    for (int i = 0; i < kLength; ++i) {
      (*output)[i] = static_cast<char>(buffer[i]);
    }
  }
  SecureZeroMemory(buffer.data(), sizeof(buffer));
  return valid;
}

void ClearEdit(HWND dialog) {
  HWND edit = GetDlgItem(dialog, IDC_ENROLLMENT_TICKET);
  if (edit) {
    SetWindowTextW(edit, L"");
    SendMessageW(edit, EM_EMPTYUNDOBUFFER, 0, 0);
  }
}
}  // namespace

EnrollmentTicketDialog::EnrollmentTicketDialog(
    HWND owner, HWND view, flutter::BinaryMessenger* messenger)
    : owner_(owner),
      view_(view),
      channel_(messenger, "app.polyloquy/secure_input",
               &flutter::StandardMethodCodec::GetInstance()) {
  channel_.SetMethodCallHandler(
      [this](const flutter::MethodCall<Value>& call,
             std::unique_ptr<Result> result) {
        if (call.method_name() != "enrollmentTicket") {
          result->NotImplemented();
        } else if (call.arguments() && !call.arguments()->IsNull()) {
          result->Error("invalid_arguments");
        } else if (GetCurrentThreadId() != GetWindowThreadProcessId(owner_, nullptr) ||
                   !IsWindowVisible(owner_) || IsIconic(owner_)) {
          result->Error("window_unavailable");
        } else if (pending_) {
          result->Error("already_open");
        } else if (!IsWindowEnabled(owner_) || GetForegroundWindow() != owner_) {
          result->Error("window_unavailable");
        } else {
          pending_ = std::move(result);
          // Return to the embedding before changing focus or creating HWNDs.
          if (!PostMessageW(owner_, kShowTicket, ++request_id_, 0)) {
            auto failed = std::move(pending_);
            failed->Error("window_unavailable");
          }
        }
      });
}

EnrollmentTicketDialog::~EnrollmentTicketDialog() {
  channel_.SetMethodCallHandler(nullptr);
  Finish(nullptr, false);
}

bool EnrollmentTicketDialog::Translate(MSG* message) const {
  return dialog_ && (message->hwnd == dialog_ || IsChild(dialog_, message->hwnd)) &&
         IsDialogMessageW(dialog_, message);
}

bool EnrollmentTicketDialog::HandleOwnerMessage(UINT message, WPARAM wparam) {
  if (message == kShowTicket) {
    if (pending_ && request_id_ == wparam && !dialog_ && !queued_reply_) Show();
    return true;
  }
  if (message == kReplyTicket) {
    if (queued_reply_ && request_id_ == wparam) {
      CompleteQueuedReply(OwnerHasViewFocus());
    }
    return true;
  }
  if ((!wparam && (message == WM_ACTIVATEAPP || message == WM_SHOWWINDOW)) ||
      (message == WM_SIZE && wparam == SIZE_MINIMIZED)) {
    Finish(nullptr, false);
  }
  return false;
}

void EnrollmentTicketDialog::Show() {
  if (!IsWindowVisible(owner_) || !IsWindowEnabled(owner_) ||
      IsIconic(owner_) || GetForegroundWindow() != owner_) {
    Finish(nullptr, false);
    return;
  }
  previous_focus_ = GetFocus();
  HWND dialog = CreateDialogParamW(
      GetModuleHandleW(nullptr), MAKEINTRESOURCEW(IDD_ENROLLMENT_TICKET),
      owner_, DialogProc, reinterpret_cast<LPARAM>(this));
  if (!dialog) {
    previous_focus_ = nullptr;
    if (pending_) {
      auto result = std::move(pending_);
      result->Error("window_unavailable");
    }
    return;
  }
  if (dialog_ != dialog) return;
  ShowWindow(dialog, SW_SHOW);
  if (dialog_ != dialog) return;
  SetActiveWindow(dialog);
  if (dialog_ != dialog) return;
  disabled_owner_ = true;
  EnableWindow(owner_, FALSE);
  if (dialog_ == dialog) SetFocus(GetDlgItem(dialog, IDC_ENROLLMENT_TICKET));
}

bool EnrollmentTicketDialog::OwnerHasViewFocus() const {
  return IsWindowVisible(owner_) && IsWindowEnabled(owner_) &&
         !IsIconic(owner_) && GetForegroundWindow() == owner_ &&
         GetFocus() == view_;
}

void EnrollmentTicketDialog::CompleteQueuedReply(bool deliver) {
  auto result = std::move(pending_);
  auto reply = std::exchange(queued_reply_, std::nullopt);
  if (deliver) {
    result->Success(*reply);
  } else {
    result->Success();
  }
  if (auto* ticket = std::get_if<std::string>(&*reply)) {
    SecureZeroMemory(ticket->data(), ticket->size());
  }
}

void EnrollmentTicketDialog::Finish(Value* value, bool restore_focus) {
  if (!pending_) return;
  if (queued_reply_) {
    CompleteQueuedReply(false);
    return;
  }
  auto result = std::move(pending_);
  HWND dialog = std::exchange(dialog_, nullptr);
  HWND previous = std::exchange(previous_focus_, nullptr);
  const bool foreground = dialog && GetForegroundWindow() == dialog;
  if (dialog) ClearEdit(dialog);
  if (std::exchange(disabled_owner_, false) && IsWindow(owner_)) {
    EnableWindow(owner_, TRUE);
  }
  if (dialog && IsWindow(dialog)) DestroyWindow(dialog);
  if (restore_focus && foreground && IsWindowVisible(owner_) && !IsIconic(owner_)) {
    SetActiveWindow(owner_);
    if (previous && IsChild(owner_, previous)) SetFocus(previous);
  }
  if (!restore_focus || !foreground || !OwnerHasViewFocus()) {
    result->Success();
    return;
  }
  queued_reply_.emplace(value ? std::move(*value) : Value());
  pending_ = std::move(result);
  // The Flutter view has scheduled its lifecycle update on this thread.
  // Let the message pump dispatch that update before completing the method.
  if (!PostMessageW(owner_, kReplyTicket, request_id_, 0)) {
    CompleteQueuedReply(false);
  }
}

INT_PTR CALLBACK EnrollmentTicketDialog::DialogProc(
    HWND dialog, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_INITDIALOG) {
    auto self = reinterpret_cast<EnrollmentTicketDialog*>(lparam);
    SetWindowLongPtrW(dialog, DWLP_USER, reinterpret_cast<LONG_PTR>(self));
    self->dialog_ = dialog;
    // One excess character keeps a too-long paste from becoming a valid ticket.
    SendDlgItemMessageW(dialog, IDC_ENROLLMENT_TICKET, EM_SETLIMITTEXT,
                        kLength + 1, 0);
    SetFocus(GetDlgItem(dialog, IDC_ENROLLMENT_TICKET));
    return FALSE;
  }
  auto self = reinterpret_cast<EnrollmentTicketDialog*>(
      GetWindowLongPtrW(dialog, DWLP_USER));
  if (!self || self->dialog_ != dialog) return FALSE;

  if (message == WM_COMMAND) {
    switch (LOWORD(wparam)) {
      case IDC_ENROLLMENT_TICKET:
        if (HIWORD(wparam) == EN_CHANGE) {
          EnableWindow(GetDlgItem(dialog, IDOK), ReadTicket(dialog, nullptr));
          return TRUE;
        }
        break;
      case IDOK: {
        if (GetForegroundWindow() != dialog || !IsWindowVisible(self->owner_) ||
            IsIconic(self->owner_)) {
          self->Finish(nullptr, false);
          return TRUE;
        }
        Value value{std::string()};
        auto& ticket = std::get<std::string>(value);
        if (ReadTicket(dialog, &ticket)) {
          self->Finish(&value, true);
          SecureZeroMemory(ticket.data(), ticket.size());
        }
        return TRUE;
      }
      case IDCANCEL:
        self->Finish(nullptr, true);
        return TRUE;
    }
  } else if (message == WM_CLOSE) {
    self->Finish(nullptr, true);
    return TRUE;
  } else if ((!wparam && (message == WM_ACTIVATEAPP || message == WM_SHOWWINDOW)) ||
             (message == WM_SIZE && wparam == SIZE_MINIMIZED)) {
    self->Finish(nullptr, false);
    return TRUE;
  } else if (message == WM_DESTROY) {
    // Handle destruction initiated by the system or the owner's teardown.
    ClearEdit(dialog);
    self->dialog_ = nullptr;
    self->Finish(nullptr, false);
  }
  return FALSE;
}
