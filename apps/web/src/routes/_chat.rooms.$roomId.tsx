import { createFileRoute } from "@tanstack/react-router";

import { RoomPage } from "../bots/RoomPage";

export const Route = createFileRoute("/_chat/rooms/$roomId")({ component: RoomPage });
