import { T, useGT } from "gt-react";
import { Building2Icon, ChevronsUpDownIcon, MonitorIcon, Settings2Icon } from "lucide-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { BRAND } from "@t3tools/shared/branding";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";

const Account = Schema.Struct({
  spaces: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
type Spaces = (typeof Account.Type)["spaces"];
const decodeAccount = Schema.decodeUnknownOption(Account);

/** Null on a computer that has no workspace sign-in in front of it. */
async function loadSpaces(signal: AbortSignal): Promise<Spaces | null> {
  const gateway = await fetch("/account", { method: "HEAD", signal, redirect: "error" });
  if (gateway.headers.get("X-BotDeck-Workspace") !== "1") return null;
  const response = await fetch("/api/state", { signal });
  return Option.getOrNull(decodeAccount(await response.json()))?.spaces ?? null;
}

async function openSpace(workspaceId: string) {
  // The workspace page signs the person in again, or says what is wrong, if this did not work.
  await fetch("/api/workspace/switch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspaceId }),
  }).catch(() => undefined);
  window.location.assign("/account");
}

/** Moves between this computer and the workspaces the signed-in account belongs to. */
export function WorkspaceSwitcher() {
  const gt = useGT();
  const [spaces, setSpaces] = useState<Spaces | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the external sign-in gateway knows the account's workspaces.
  useEffect(() => {
    const controller = new AbortController();
    void loadSpaces(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setSpaces(loaded);
      })
      .catch(() => {
        /* A standalone computer has no workspace gateway. */
      });
    return () => controller.abort();
  }, []);
  if (spaces === null) return null;
  const app = BRAND.name;
  const here = gt`My ${{ app }}`;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Menu>
          <MenuTrigger
            render={<SidebarMenuButton aria-label={gt`${{ here }}. Switch workspace`} />}
          >
            <MonitorIcon />
            <span className="flex-1 truncate">{here}</span>
            <ChevronsUpDownIcon />
          </MenuTrigger>
          <MenuPopup align="start" className="w-(--anchor-width)">
            <MenuItem aria-current="true">
              <MonitorIcon />
              <span className="min-w-0 flex-1 truncate">{here}</span>
              <span className="text-xs text-muted-foreground">
                <T context="the workspace that is open now">Current</T>
              </span>
            </MenuItem>
            {spaces.length === 0 ? null : (
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Workspaces</T>
                </MenuGroupLabel>
                {spaces.map(({ id, name }) => (
                  <MenuItem key={id} onClick={() => void openSpace(id)}>
                    <Building2Icon />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                  </MenuItem>
                ))}
              </MenuGroup>
            )}
            <MenuSeparator />
            <MenuItem onClick={() => window.location.assign("/account")}>
              <Settings2Icon />
              <T>Manage workspaces</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
