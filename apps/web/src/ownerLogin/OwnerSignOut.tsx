import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { LogOutIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../components/ui/sidebar";
import { isOwnerLoginOffered, signOutOwner } from "./ownerLoginClient";

const ownerLoginOfferedAtom = Atom.make(Effect.promise(isOwnerLoginOffered));

/** Ends this browser's session. Only where the owner can sign in again without a pairing link. */
export function OwnerSignOut() {
  const gt = useGT();
  const offered = AsyncResult.getOrElse(useAtomValue(ownerLoginOfferedAtom), () => false);
  const [busy, setBusy] = useState(false);
  if (!offered) return null;
  const signOut = async () => {
    setBusy(true);
    // A full load, so nothing of the signed-in app stays in memory.
    if (await signOutOwner()) return window.location.assign("/");
    setBusy(false);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not sign out`,
        description: gt`Check your connection and try again.`,
      }),
    );
  };
  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            aria-label={gt`Sign out`}
            disabled={busy}
            onClick={() => void signOut()}
          >
            <LogOutIcon />
            {/* A phone shows the settings sections as a rail of icons. */}
            <span className="truncate max-md:hidden">
              <T>Sign out</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
