import { createFileRoute } from "@tanstack/react-router";

import { BotPage } from "../bots/BotPage";

export const Route = createFileRoute("/_chat/bots/$botId")({ component: BotPage });
