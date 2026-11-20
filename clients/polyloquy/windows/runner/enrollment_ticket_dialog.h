#ifndef RUNNER_ENROLLMENT_TICKET_DIALOG_H_
#define RUNNER_ENROLLMENT_TICKET_DIALOG_H_

#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>
#include <windows.h>

#include <memory>
#include <optional>

class EnrollmentTicketDialog {
 public:
  EnrollmentTicketDialog(HWND owner, HWND view,
                         flutter::BinaryMessenger* messenger);
  ~EnrollmentTicketDialog();

  // Called on the owning platform thread from the ordinary Win32 pump.
  bool Translate(MSG* message) const;
  bool HandleOwnerMessage(UINT message, WPARAM wparam);

 private:
  using Value = flutter::EncodableValue;
  using Result = flutter::MethodResult<Value>;
  static INT_PTR CALLBACK DialogProc(HWND dialog, UINT message,
                                     WPARAM wparam, LPARAM lparam);
  void Show();
  void Finish(Value* value, bool restore_focus);
  void CompleteQueuedReply(bool deliver);
  bool OwnerHasViewFocus() const;

  HWND owner_;
  HWND view_;
  HWND dialog_ = nullptr;
  HWND previous_focus_ = nullptr;
  bool disabled_owner_ = false;
  UINT_PTR request_id_ = 0;
  std::unique_ptr<Result> pending_;
  std::optional<Value> queued_reply_;
  flutter::MethodChannel<Value> channel_;
};

#endif  // RUNNER_ENROLLMENT_TICKET_DIALOG_H_
