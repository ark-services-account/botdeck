import { createFileRoute } from "@tanstack/react-router";

import { ConnectorsPage } from "../bots/connectors/ConnectorsPage";

export const Route = createFileRoute("/_chat/settings/connectors")({ component: ConnectorsPage });
