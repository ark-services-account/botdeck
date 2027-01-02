import { createFileRoute } from "@tanstack/react-router";

import { BrainPage } from "../bots/Library";

export const Route = createFileRoute("/_chat/settings/brain")({ component: BrainPage });
