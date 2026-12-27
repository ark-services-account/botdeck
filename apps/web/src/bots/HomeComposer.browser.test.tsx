import type { Bot, EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { HomeMessageBox } from "./HomeComposer";
import type { BotEntry } from "./state";

const bot = (id: string, name: string): BotEntry => ({
  environmentId: "laptop" as EnvironmentId,
  bot: { id, name, title: "Helper", avatar: { emoji: "🦉", color: 1 }, paused: false } as Bot,
});
const bots = [bot("juno", "Juno"), bot("otis", "Otis")];

function Home({
  onSend,
  disabledReason = null,
}: {
  onSend: (botId: string, text: string) => Promise<string | null>;
  disabledReason?: string | null;
}) {
  const [chosenId, setChosenId] = useState("juno");
  const chosen = bots.find((entry) => entry.bot.id === chosenId)!;
  return (
    <HomeMessageBox
      bots={bots}
      chosen={chosen}
      onChoose={setChosenId}
      disabledReason={disabledReason}
      onSend={(text) => onSend(chosenId, text)}
    />
  );
}

it("is ready to type in, and Enter sends what was written", async () => {
  const onSend = vi.fn(async () => null);
  await using screen = await render(<Home onSend={onSend} />);
  const box = screen.getByRole("textbox", { name: "Message Juno" });
  await expect.element(box).toHaveFocus();
  await expect.element(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("Two lines{Shift>}{Enter}{/Shift}of it{Enter}");
  await expect.element(box).toHaveValue("");
  expect(onSend).toHaveBeenCalledExactlyOnceWith("juno", "Two lines\nof it");
});

it("writes to another bot picked by keyboard", async () => {
  const onSend = vi.fn(async () => null);
  await using screen = await render(<Home onSend={onSend} />);
  screen
    .getByRole("button", { name: /Writing to Juno/ })
    .element()
    .focus();
  await userEvent.keyboard("{Enter}");
  const otis = page.getByRole("menuitemradio", { name: /Otis/ });
  await expect.element(otis).toBeVisible();
  await userEvent.keyboard("{End}{Enter}");
  await expect.element(otis).not.toBeInTheDocument();
  const box = screen.getByRole("textbox", { name: "Message Otis" });
  await box.fill("Hello");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(box).toHaveValue("");
  expect(onSend).toHaveBeenCalledExactlyOnceWith("otis", "Hello");
});

it("keeps the words and says why when a message does not go", async () => {
  let failure: string | null = "The disk is full.";
  await using screen = await render(<Home onSend={async () => failure} />);
  const box = screen.getByRole("textbox", { name: "Message Juno" });
  await box.fill("Do not lose me");
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The disk is full.");
  await expect.element(box).toHaveValue("Do not lose me");
  failure = null;
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(box).toHaveValue("");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("says so instead of taking a message its computer cannot get", async () => {
  await using screen = await render(
    <Home onSend={async () => null} disabledReason="Juno's computer is offline" />,
  );
  const box = screen.getByRole("textbox", { name: "Message Juno" });
  await expect.element(box).toBeDisabled();
  await expect.element(box).toHaveAttribute("placeholder", "Juno's computer is offline");
});
