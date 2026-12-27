import { T } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import { ScrollArea } from "../components/ui/scroll-area";
import { SidebarInset } from "../components/ui/sidebar";
import { Skeleton } from "../components/ui/skeleton";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import type { BotsLoadState } from "./state";

/** The header and scrolling body shared by the bot pages. `fixed` leaves the body to do its own scrolling; `plain` drops the line under the header. */
export function BotPageFrame({
  area,
  header,
  fixed = false,
  plain = false,
  children,
}: {
  area: string;
  header: ReactNode;
  fixed?: boolean;
  plain?: boolean;
  children: ReactNode;
}) {
  return (
    <SidebarInset
      {...workspaceAreaProps(area, 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader
          electron={isElectron}
          className={plain ? "" : "border-b border-border/60"}
        >
          {header}
        </WorkspacePageHeader>
        {fixed ? children : <ScrollArea className="min-h-0 flex-1">{children}</ScrollArea>}
      </div>
    </SidebarInset>
  );
}

export function BotListSkeleton() {
  return (
    <div aria-hidden className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-5 pt-6 sm:px-6">
      {["w-2/5", "w-3/5", "w-1/2", "w-2/5"].map((width, index) => (
        <div
          // Fixed placeholder rows.
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          className="flex items-center gap-3"
        >
          <Skeleton shape="pill" className="size-10" />
          <div className="flex flex-1 flex-col gap-2">
            <div className={width}>
              <Skeleton className="h-3.5 w-full" />
            </div>
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function BotNotice({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/** What a page shows while bots are not there to show. `ready` is the page's own business. */
export function BotsUnavailable({ state }: { state: Exclude<BotsLoadState, "ready"> }) {
  if (state === "loading") return <BotListSkeleton />;
  return state === "offline" ? (
    <BotNotice
      title={<T>Your computer is offline</T>}
      description={
        <T>Bots live on it, so nothing can load. This page fills in when it reconnects.</T>
      }
    />
  ) : (
    <BotNotice
      title={<T>Bots did not load</T>}
      description={
        <T>
          This computer may be running a version without bots. Update it, or reload to try again.
        </T>
      }
      action={
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <T>Reload</T>
        </Button>
      }
    />
  );
}
