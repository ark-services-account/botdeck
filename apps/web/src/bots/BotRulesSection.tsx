import type { BotRule } from "@t3tools/contracts";
import { Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useBotAction, useBotFailure, useCanManageBots } from "./botCommands";
import { SectionNote } from "./BotSectionParts";
import { type BotEntry, useBotRules } from "./state";

/** A command, so the same in every language. */
const RULE_EXAMPLE = "git push *";

export function BotRulesSection({ entry }: { entry: BotEntry }) {
  const gt = useGT();
  const { environmentId, bot } = entry;
  const canManage = useCanManageBots(environmentId);
  const rules = useBotRules(environmentId).filter(
    ({ botId }) => botId === null || botId === bot.id,
  );
  const remove = useAtomCommand(serverEnvironment.deleteBotRule, { reportFailure: false });
  const act = useBotAction();
  return (
    <div className="flex flex-col gap-3">
      <SectionNote>
        <T>
          Answers for things it keeps asking about. When two rules match, the one that asks you
          wins.
        </T>
      </SectionNote>
      {rules.length === 0 ? (
        <SectionNote>
          <T>No rules yet.</T>
        </SectionNote>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-start gap-2 py-2">
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <span className="text-xs text-muted-foreground">
                  {rule.effect === "allow" ? <T>Go ahead without asking</T> : <T>Always ask me</T>}
                </span>
                <code className="text-xs wrap-anywhere">{rule.pattern}</code>
                {rule.problem ? <p className="text-xs text-warning">{rule.problem}</p> : null}
                {rule.botId === null ? (
                  <Badge size="sm" variant="secondary">
                    <T>Every bot</T>
                  </Badge>
                ) : null}
              </div>
              {canManage ? (
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={gt`Delete rule ${{ pattern: rule.pattern }}`}
                  onClick={() =>
                    void act(
                      gt`Could not delete the rule`,
                      remove({ environmentId, input: { id: rule.id } }),
                    )
                  }
                >
                  <Trash2Icon />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canManage ? <RuleForm entry={entry} /> : null}
    </div>
  );
}

function RuleForm({ entry }: { entry: BotEntry }) {
  const gt = useGT();
  const [effect, setEffect] = useState<BotRule["effect"]>("ask");
  const [pattern, setPattern] = useState("");
  const [everyBot, setEveryBot] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useAtomCommand(serverEnvironment.saveBotRule, { reportFailure: false });
  const failureOf = useBotFailure();
  const submit = async () => {
    if (saving || pattern.trim() === "") return;
    setSaving(true);
    const result = await save({
      environmentId: entry.environmentId,
      input: { botId: everyBot ? null : entry.bot.id, effect, pattern: pattern.trim() },
    });
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
    if (result._tag === "Success") setPattern("");
  };
  return (
    <form
      className="flex flex-col gap-2 border-t border-border/60 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ToggleGroup
        aria-label={gt`What the rule does`}
        value={[effect]}
        onValueChange={([next]) => {
          if (next) setEffect(next as BotRule["effect"]);
        }}
      >
        <Toggle value="ask">
          <T>Always ask me</T>
        </Toggle>
        <Toggle value="allow">
          <T>Go ahead</T>
        </Toggle>
      </ToggleGroup>
      <Input
        size="sm"
        font="mono"
        aria-label={gt`Command or tool`}
        placeholder={RULE_EXAMPLE}
        value={pattern}
        maxLength={200}
        disabled={saving}
        onChange={(event) => setPattern(event.target.value)}
      />
      <SectionNote>
        <T>
          A command or tool name. In a go-ahead, * works only after commands that just read, such as
          ls, cat and grep. When commands are joined together, each one needs its own go-ahead.
        </T>
      </SectionNote>
      <label className="flex cursor-pointer items-center gap-2 text-xs">
        <Checkbox checked={everyBot} disabled={saving} onCheckedChange={setEveryBot} />
        <T>For every bot</T>
      </label>
      {error ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={saving || pattern.trim() === ""}
        >
          <T>Add rule</T>
        </Button>
      </div>
    </form>
  );
}
