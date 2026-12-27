import { PlusIcon } from "lucide-react";
import { T, useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { BotAvatar } from "./BotAvatar";
import { BotHome } from "./BotHome";
import { BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { openBotDialog } from "./botDialogs";
import { BOT_TEMPLATES } from "./botTemplates";
import { useBotEntries, useBotsLoadState } from "./state";

/** Home: the message box and the bots, or an invitation to make the first one. */
export function BotsPage() {
  const bots = useBotEntries();
  const loadState = useBotsLoadState();
  return (
    <BotPageFrame area="bots" plain header={null}>
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : bots.length > 0 ? (
        <BotHome bots={bots} />
      ) : (
        <WorkspacePageContainer width="readable">
          <div className="flex flex-col items-center gap-5 pt-2 sm:pt-12 pb-2 text-center">
            <div className="flex max-w-xl flex-col gap-3">
              <h1 className="font-reading text-3xl leading-tight tracking-tight text-balance sm:text-4xl">
                <T>Who do you need on the team?</T>
              </h1>
              <p className="text-base text-pretty text-muted-foreground">
                <T>
                  Pick a starting point and make it yours, or start from nothing. Each bot remembers
                  what you tell it and keeps working while you are away.
                </T>
              </p>
            </div>
            <Button onClick={() => openBotDialog({ kind: "create-bot" })}>
              <PlusIcon />
              <T>Start from nothing</T>
            </Button>
          </div>
          <Templates />
        </WorkspacePageContainer>
      )}
    </BotPageFrame>
  );
}

function Templates() {
  const m = useMessages();
  return (
    <section>
      <h2 className="sr-only">
        <T>Starting points</T>
      </h2>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {BOT_TEMPLATES.map((template) => (
          <li key={template.id}>
            <button
              type="button"
              onClick={() => openBotDialog({ kind: "create-bot", templateId: template.id })}
              className="flex h-full w-full cursor-pointer items-start gap-3 rounded-2xl border border-border bg-card p-4 text-left outline-none hover:bg-accent/60 motion-safe:transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <BotAvatar avatar={template.avatar} size="md" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium">{m(template.title)}</span>
                <span className="text-xs text-pretty text-muted-foreground">
                  {m(template.pitch)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
