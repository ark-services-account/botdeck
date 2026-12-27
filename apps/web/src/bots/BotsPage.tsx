import { BotHome } from "./BotHome";
import { BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { useBotEntries, useBotsLoadState } from "./state";

/** Home: the message box and the bots, or an invitation to make the first one. */
export function BotsPage() {
  const bots = useBotEntries();
  const loadState = useBotsLoadState();
  return (
    <BotPageFrame area="bots" plain header={null}>
      {loadState !== "ready" ? <BotsUnavailable state={loadState} /> : <BotHome bots={bots} />}
    </BotPageFrame>
  );
}
