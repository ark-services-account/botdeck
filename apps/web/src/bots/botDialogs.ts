import { useAtomValue } from "@effect/atom-react";
import type {
  BotId,
  ConnectorAccount,
  ConnectorApp,
  EnvironmentId,
  VaultItem,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import type { BotEntry, RoomEntry } from "./state";

export type BotDialogRequest =
  | { readonly kind: "library"; readonly brain: boolean }
  | { readonly kind: "create-bot"; readonly templateId?: string; readonly manager?: BotEntry }
  | {
      readonly kind: "group";
      readonly environmentId: EnvironmentId;
      /** The group to change, or null for a new one. */
      readonly name: string | null;
      /** The bot a new group starts with. */
      readonly first?: BotId | undefined;
    }
  | { readonly kind: "edit-bot"; readonly entry: BotEntry }
  | {
      readonly kind: "vault-item";
      readonly environmentId: EnvironmentId;
      readonly type: VaultItem["kind"];
      /** The item to change, or null for a new one. */
      readonly item: VaultItem | null;
    }
  | { readonly kind: "vault-import"; readonly environmentId: EnvironmentId }
  | { readonly kind: "vault-mailbox"; readonly environmentId: EnvironmentId }
  | {
      readonly kind: "connector-add";
      readonly environmentId: EnvironmentId;
      readonly app: ConnectorApp;
      /** One no other account has. */
      readonly name: string;
    }
  | {
      readonly kind: "connector-edit";
      readonly environmentId: EnvironmentId;
      readonly account: ConnectorAccount;
    }
  | {
      readonly kind: "connector-sign-in";
      readonly environmentId: EnvironmentId;
      readonly account: ConnectorAccount;
    }
  | { readonly kind: "create-room"; readonly environmentId?: EnvironmentId }
  | { readonly kind: "edit-room"; readonly entry: RoomEntry };

// The sequence remounts the form on every opening, so it never shows an earlier draft.
const dialogAtom = Atom.make<{
  readonly open: boolean;
  readonly sequence: number;
  readonly request: BotDialogRequest | null;
}>({ open: false, sequence: 0, request: null }).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-bots:dialog"),
);

export function openBotDialog(request: BotDialogRequest) {
  appAtomRegistry.update(dialogAtom, ({ sequence }) => ({
    open: true,
    sequence: sequence + 1,
    request,
  }));
}

/** Keeps the request, so the dialog still has its content while it animates out. */
export function closeBotDialog() {
  appAtomRegistry.update(dialogAtom, (current) => ({ ...current, open: false }));
}

export const useBotDialog = () => useAtomValue(dialogAtom);
