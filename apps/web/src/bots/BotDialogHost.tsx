import { Dialog, DialogPopup } from "../components/ui/dialog";
import { Library } from "./Library";
import { BotDialogForm } from "./BotDialog";
import { closeBotDialog, useBotDialog } from "./botDialogs";
import {
  ConnectorAddForm,
  ConnectorEditForm,
  ConnectorSignInForm,
} from "./connectors/ConnectorForms";
import { GroupDialogForm } from "./GroupDialog";
import { RoomDialogForm } from "./RoomDialog";
import { useRememberHiddenBotScope } from "./state";
import { VaultImportForm } from "./vault/VaultImportForm";
import { VaultItemForm } from "./vault/VaultItemForm";
import { VaultMailboxForm } from "./vault/VaultMailboxForm";

/** Mounted once by the app layout, so the sidebar, pages and command palette open the same dialogs. */
export function BotDialogHost() {
  useRememberHiddenBotScope();
  const { open, sequence, request } = useBotDialog();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : closeBotDialog())}>
      <DialogPopup className={request?.kind === "library" ? "max-w-3xl" : undefined}>
        {request === null ? null : request.kind === "library" ? (
          <Library key={sequence} brain={request.brain} />
        ) : request.kind === "create-bot" ? (
          <BotDialogForm
            key={sequence}
            entry={null}
            templateId={request.templateId}
            manager={request.manager}
          />
        ) : request.kind === "edit-bot" ? (
          <BotDialogForm key={sequence} entry={request.entry} templateId={undefined} />
        ) : request.kind === "group" ? (
          <GroupDialogForm
            key={sequence}
            environmentId={request.environmentId}
            name={request.name}
            first={request.first}
          />
        ) : request.kind === "vault-item" ? (
          <VaultItemForm
            key={sequence}
            environmentId={request.environmentId}
            type={request.type}
            item={request.item}
          />
        ) : request.kind === "vault-import" ? (
          <VaultImportForm key={sequence} environmentId={request.environmentId} />
        ) : request.kind === "vault-mailbox" ? (
          <VaultMailboxForm key={sequence} environmentId={request.environmentId} />
        ) : request.kind === "connector-add" ? (
          <ConnectorAddForm
            key={sequence}
            environmentId={request.environmentId}
            app={request.app}
            name={request.name}
          />
        ) : request.kind === "connector-edit" ? (
          <ConnectorEditForm
            key={sequence}
            environmentId={request.environmentId}
            account={request.account}
          />
        ) : request.kind === "connector-sign-in" ? (
          <ConnectorSignInForm
            key={sequence}
            environmentId={request.environmentId}
            account={request.account}
          />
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
