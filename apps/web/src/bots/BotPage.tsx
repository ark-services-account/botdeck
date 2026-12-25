import { Link, useParams } from "@tanstack/react-router";
import { T } from "gt-react";

import { Button } from "../components/ui/button";
import { BotNotice, BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { useBotEntry, useBotsLoadState } from "./state";

/**
 * Shown only until the bot's home thread is known: from then on the `_chat` layout renders the
 * thread itself, because `useThreadRouteTarget` resolves this route to it.
 */
export function BotPage() {
  const { botId } = useParams({ from: "/_chat/bots/$botId" });
  const loadState = useBotsLoadState();
  const entry = useBotEntry(botId);
  return (
    <BotPageFrame
      area="bot"
      header={<h1 className="truncate text-sm font-medium">{entry?.bot.name ?? <T>Bot</T>}</h1>}
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : entry === null ? (
        <BotNotice
          title={<T>This bot is not here</T>}
          description={<T>It may have been deleted, or its computer is offline.</T>}
          action={
            <Button size="sm" variant="outline" render={<Link to="/bots" />}>
              <T>See all bots</T>
            </Button>
          }
        />
      ) : null}
    </BotPageFrame>
  );
}
