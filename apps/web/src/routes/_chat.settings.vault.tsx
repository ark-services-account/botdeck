import { createFileRoute } from "@tanstack/react-router";

import { VaultPage } from "../bots/vault/VaultPage";

export const Route = createFileRoute("/_chat/settings/vault")({ component: VaultPage });
