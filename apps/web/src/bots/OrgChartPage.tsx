import { Link } from "@tanstack/react-router";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { createContext, use, useState } from "react";
import { EyeIcon, EyeOffIcon, GripVerticalIcon, NetworkIcon, PlusIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { cn } from "../lib/utils";
import { BotAvatar } from "./BotAvatar";
import { openBotDialog } from "./botDialogs";
import { BotMenu } from "./BotMenu";
import { BotNotice, BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useBotAction, useCanManageBots } from "./botCommands";
import { inBotPicker, possibleManagers, orgChart, type OrgNode } from "./orgChart";
import { type BotEntry, useBotEntries, useBotEnvironments, useBotsLoadState } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

type Node = OrgNode<BotEntry>;

export function OrgChartPage() {
  const loadState = useBotsLoadState();
  const bots = useBotEntries();
  return (
    <BotPageFrame
      area="org-chart"
      header={
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
          <h1 className="truncate text-sm font-medium">
            <T>Org chart</T>
          </h1>
          <Button size="sm" variant="ghost" onClick={() => openBotDialog({ kind: "create-bot" })}>
            <PlusIcon />
            <T>New bot</T>
          </Button>
        </div>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : bots.length === 0 ? (
        <BotNotice
          title={<T>No bots yet</T>}
          description={<T>Add a bot, then add sub-bots for it to lead.</T>}
        />
      ) : (
        <Charts bots={bots} />
      )}
    </BotPageFrame>
  );
}

function Charts({ bots }: { bots: ReadonlyArray<BotEntry> }) {
  const environments = useBotEnvironments().filter(({ environmentId }) =>
    bots.some((entry) => entry.environmentId === environmentId),
  );
  return (
    <div className="flex flex-col gap-8 p-4 sm:p-6">
      <p className="max-w-prose text-sm text-muted-foreground">
        <T>
          Drag a bot onto its new lead. Its sub-bots move with it. A lead can edit the titles and
          briefs of all bots below it.
        </T>{" "}
        <T>Use the eye to choose which bots appear in New chat.</T>
      </p>
      {environments.map(({ environmentId, label, connected }) => (
        <section key={environmentId} className="flex flex-col gap-6">
          {environments.length > 1 ? <h2 className="text-sm font-medium">{label}</h2> : null}
          <ComputerChart
            entries={bots.filter((entry) => entry.environmentId === environmentId)}
            connected={connected}
          />
        </section>
      ))}
    </div>
  );
}

const ROOT = "chart:top";
const Moves = createContext<{ enabled: boolean; targets: ReadonlySet<string> | null }>({
  enabled: false,
  targets: null,
});

function ComputerChart({
  entries,
  connected,
}: {
  entries: ReadonlyArray<BotEntry>;
  connected: boolean;
}) {
  const gt = useGT();
  const environmentId = entries[0]!.environmentId;
  const canManage = useCanManageBots(environmentId);
  const enabled = canManage && connected;
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const act = useBotAction();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [moving, setMoving] = useState<string | null>(null);
  const source = entries.find((e) => e.bot.id === moving);
  const targets = source
    ? new Set<string>(
        possibleManagers(entries, source)
          .filter((e) => e.bot.id !== source.bot.reportsTo)
          .map((e) => e.bot.id),
      )
    : null;
  if (source?.bot.reportsTo) targets?.add(ROOT);
  const describeTarget = (over: { id: UniqueIdentifier } | null) => {
    const manager =
      over?.id === ROOT ? gt`Nobody` : entries.find((entry) => entry.bot.id === over?.id)?.bot.name;
    return manager ? gt`Reports to ${{ manager }}` : undefined;
  };
  function drop({ active, over }: DragEndEvent) {
    setMoving(null);
    if (
      !enabled ||
      !source ||
      active.id !== source.bot.id ||
      !over ||
      !targets?.has(String(over.id))
    )
      return;
    const lead = entries.find((e) => e.bot.id === over.id);
    if (!lead && over.id !== ROOT) return;
    void act(
      gt`Could not change ${{ name: source.bot.name }}`,
      update({ environmentId, input: { id: source.bot.id, reportsTo: lead?.bot.id ?? null } }),
    );
  }
  return (
    <DndContext
      sensors={sensors}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) =>
            gt`Move ${{ name: entries.find((entry) => entry.bot.id === active.id)?.bot.name ?? "" }}`,
          onDragOver: ({ over }) => describeTarget(over),
          onDragEnd: ({ over }) => describeTarget(over) ?? gt`Cancelled`,
          onDragCancel: () => gt`Cancelled`,
        },
      }}
      collisionDetection={(args) => {
        const rect = args.collisionRect;
        return pointerWithin({
          ...args,
          pointerCoordinates: args.pointerCoordinates ?? {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          },
        });
      }}
      onDragStart={({ active }) => setMoving(String(active.id))}
      onDragCancel={() => setMoving(null)}
      onDragEnd={drop}
    >
      <Moves value={{ enabled, targets }}>
        {enabled && entries.some((e) => e.bot.reportsTo !== null) && <TopLevel />}
        {orgChart(entries).map(({ name, nodes }) => (
          <div key={name ?? ""} className="flex min-w-0 flex-col gap-3">
            {name !== null && <h3 className="text-xs font-medium text-muted-foreground">{name}</h3>}
            <div className="overflow-x-auto p-1">
              <ul className="flex min-w-full flex-col gap-5 sm:flex-row sm:flex-wrap">
                {nodes.map((node) => (
                  <li key={node.entry.bot.id} className="min-w-0 sm:w-max">
                    <Branch node={node} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ))}
        <DragOverlay dropAnimation={null} className="pointer-events-none">
          {source && (
            <div className="flex h-12 w-fit max-w-64 items-center gap-2 rounded-xl border border-primary bg-card px-3 shadow-lg">
              <BotAvatar avatar={source.bot.avatar} size="sm" />
              <span className="truncate text-sm font-medium">{source.bot.name}</span>
            </div>
          )}
        </DragOverlay>
      </Moves>
    </DndContext>
  );
}

function TopLevel() {
  const { targets } = use(Moves);
  const { setNodeRef, isOver } = useDroppable({ id: ROOT, disabled: !targets?.has(ROOT) });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "sticky top-1 z-10 flex items-center justify-center gap-2 rounded-xl border border-dashed bg-background px-3 py-2 text-sm text-muted-foreground",
        targets?.has(ROOT) && "border-primary text-primary",
        isOver && "bg-accent ring-2 ring-primary",
      )}
    >
      <NetworkIcon className="size-4" />
      <T>Drop here to report to nobody</T>
    </div>
  );
}

/**
 * Side by side where a branch splits again and there is room. Bots with nobody below them are
 * stacked instead, so a lead with ten of them does not make the chart ten cards wide.
 */
function Branch({ node: { entry, reports } }: { node: Node }) {
  const wide = useMediaQuery("sm");
  if (reports.length === 0) return <Card entry={entry} />;
  if (wide && reports.some((node) => node.reports.length > 0)) {
    return (
      <div className="flex w-max flex-col items-center">
        <Card entry={entry} />
        <span aria-hidden className="h-4 border-s border-input" />
        <ul className="flex items-start">
          {reports.map((node, index) => (
            <li
              key={node.entry.bot.id}
              className={cn(
                "relative flex flex-col items-center px-3 before:h-4 before:border-s before:border-input",
                reports.length > 1 &&
                  "after:absolute after:top-0 after:border-t after:border-input",
                index === 0 ? "after:start-1/2 after:end-0" : "after:start-0",
                index === reports.length - 1 ? "after:end-1/2" : "after:end-0",
              )}
            >
              <Branch node={node} />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <Card entry={entry} />
      <ul className="ms-3 flex flex-col sm:ms-6">
        {reports.map((node) => (
          <li
            key={node.entry.bot.id}
            // The curve ends half way down the card: 0.5rem of space and half of its 3.5rem.
            className="relative ps-3 pt-2 sm:ps-5 before:absolute before:start-0 before:top-0 before:h-9 before:w-3 sm:before:w-5 before:rounded-es-lg before:border-s before:border-b before:border-input not-last:after:absolute not-last:after:inset-y-0 not-last:after:start-0 not-last:after:border-s not-last:after:border-input"
          >
            <Branch node={node} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Card({ entry }: { entry: BotEntry }) {
  const m = useMessages();
  const { bot } = entry;
  const { status } = useBotPresence(entry);
  const gt = useGT();
  const { enabled, targets } = use(Moves);
  const drag = useDraggable({ id: bot.id, disabled: !enabled });
  const drop = useDroppable({ id: bot.id, disabled: !targets?.has(bot.id) });
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const act = useBotAction();
  const shown = inBotPicker(entry);
  const toggle = () =>
    void act(
      gt`Could not change ${{ name: bot.name }}`,
      update({ environmentId: entry.environmentId, input: { id: bot.id, showInPicker: !shown } }),
    );
  return (
    <div
      ref={(element) => {
        drag.setNodeRef(element);
        drop.setNodeRef(element);
      }}
      className={cn(
        "flex h-14 w-full min-w-60 sm:w-84 items-center gap-1 rounded-xl border border-border bg-card px-1.5 hover:bg-accent/60",
        targets && !targets.has(bot.id) && "opacity-45",
        drop.isOver && "border-primary bg-accent ring-2 ring-primary",
      )}
    >
      {enabled && (
        <button
          type="button"
          ref={drag.setActivatorNodeRef}
          className="flex h-full w-6 shrink-0 touch-none items-center justify-center rounded-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset cursor-grab active:cursor-grabbing"
          {...drag.attributes}
          {...drag.listeners}
          aria-label={gt`Move ${{ name: bot.name }}`}
        >
          <GripVerticalIcon className="size-4" />
        </button>
      )}
      <Link
        draggable={false}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse") drag.listeners?.onPointerDown?.(event);
        }}
        to="/bots/$botId"
        params={{ botId: bot.id }}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-xl ps-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <BotAvatar avatar={bot.avatar} size="sm" status={status} dimmed={bot.paused} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{bot.name}</span>
          <span
            className={cn(
              "truncate text-xs",
              status === "needs-you"
                ? "font-medium text-warning-foreground"
                : "text-muted-foreground",
            )}
          >
            {(status === "available" ? bot.title.trim() : "") || m(BOT_STATUS_LABELS[status])}
          </span>
        </span>
      </Link>
      {enabled && (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Show ${{ name: bot.name }} in New chat`}
          aria-pressed={shown}
          onClick={toggle}
        >
          {shown ? <EyeIcon /> : <EyeOffIcon />}
        </Button>
      )}
      <BotMenu entry={entry} />
    </div>
  );
}
