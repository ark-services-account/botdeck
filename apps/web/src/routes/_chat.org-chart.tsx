import { createFileRoute } from "@tanstack/react-router";

import { OrgChartPage } from "../bots/OrgChartPage";

export const Route = createFileRoute("/_chat/org-chart")({ component: OrgChartPage });
