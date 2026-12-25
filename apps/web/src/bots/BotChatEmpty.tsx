import { T, Var } from "gt-react";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { BotAvatar } from "./BotAvatar";
import type { BotEntry } from "./state";

/** Stands in for the timeline's "No messages yet" in a bot's own chat. */
export function BotChatEmpty({ bot }: { bot: BotEntry["bot"] }) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <div className="mb-2">
          <BotAvatar avatar={bot.avatar} size="xl" />
        </div>
        <EmptyTitle>
          <T>
            Say hello to <Var>{bot.name}</Var>
          </T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Write as you would to a colleague. It remembers what matters for next time.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
