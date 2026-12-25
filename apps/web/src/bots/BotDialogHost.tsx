import { Dialog, DialogPopup } from "../components/ui/dialog";
import { BotDialogForm } from "./BotDialog";
import { closeBotDialog, useBotDialog } from "./botDialogs";
import { RoomDialogForm } from "./RoomDialog";
import { useRememberHiddenBotScope } from "./state";

/** Mounted once by the app layout, so the sidebar, pages and command palette open the same dialogs. */
export function BotDialogHost() {
  useRememberHiddenBotScope();
  const { open, sequence, request } = useBotDialog();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeBotDialog())}>
      <DialogPopup>
        {request === null ? null : request.kind === "create-bot" ? (
          <BotDialogForm key={sequence} entry={null} templateId={request.templateId} />
        ) : request.kind === "edit-bot" ? (
          <BotDialogForm key={sequence} entry={request.entry} templateId={undefined} />
        ) : request.kind === "create-room" ? (
          <RoomDialogForm
            key={sequence}
            entry={null}
            initialEnvironmentId={request.environmentId}
          />
        ) : (
          <RoomDialogForm key={sequence} entry={request.entry} initialEnvironmentId={undefined} />
        )}
      </DialogPopup>
    </Dialog>
  );
}
