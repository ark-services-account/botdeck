import {
  type BotId,
  type EnvironmentId,
  VAULT_ITEMS_MAX,
  type VaultImportResult,
} from "@t3tools/contracts";
import { UploadIcon } from "lucide-react";
import { T, Var, plural, useGT } from "gt-react";
import { useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { FormFooter } from "../BotDialog";
import { useBotFailure } from "../botCommands";
import { type ImportedLogin, readLoginCsv, savedLogins } from "./vaultImport.logic";
import { Tick, WhoCanUse } from "./VaultItemForm";

const FILE_BYTES_MAX = 5_000_000;

interface CsvFile {
  readonly logins: ReadonlyArray<ImportedLogin>;
  readonly unusable: number;
}

export function VaultImportForm({ environmentId }: { environmentId: EnvironmentId }) {
  const [file, setFile] = useState<CsvFile | null>(null);
  const [result, setResult] = useState<VaultImportResult | null>(null);
  if (result !== null) return <Imported result={result} />;
  if (file === null) return <PickFile onRead={setFile} />;
  return <PickLogins environmentId={environmentId} file={file} onImported={setResult} />;
}

function PickFile({ onRead }: { onRead: (file: CsvFile) => void }) {
  const gt = useGT();
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const read = async (file: File) => {
    setError(null);
    if (file.size > FILE_BYTES_MAX)
      return setError(gt`That file is too big for a password export.`);
    const found = readLoginCsv(await file.text().catch(() => ""));
    if (found === null)
      return setError(
        gt`That is not a password export. It needs website, username and password columns.`,
      );
    if (found.logins.length === 0) return setError(gt`There are no website logins in that file.`);
    if (found.logins.length > VAULT_ITEMS_MAX)
      return setError(
        gt`That file has more than ${{ limit: VAULT_ITEMS_MAX }} logins. Split it into smaller files.`,
      );
    onRead(found);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Import logins</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            In Chrome, open Google Password Manager, then Settings, and download your passwords.
            Exports from other browsers and password managers work too.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col items-start gap-3">
          <input
            ref={picker}
            type="file"
            accept=".csv,text/csv"
            aria-label={gt`CSV file`}
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Cleared so the same file can be picked again after a change.
              event.target.value = "";
              if (file) void read(file);
            }}
          />
          <Button autoFocus onClick={() => picker.current?.click()}>
            <UploadIcon />
            <T>Choose CSV file</T>
          </Button>
          <p className="text-xs text-muted-foreground">
            <T>You choose which logins to import next.</T>
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="ghost" />}>
          <T>Cancel</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function PickLogins({
  environmentId,
  file: { logins, unusable },
  onImported,
}: {
  environmentId: EnvironmentId;
  file: CsvFile;
  onImported: (result: VaultImportResult) => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.vaultLive({ environmentId, input: {} }));
  const isSaved = savedLogins(live.data?.items ?? []);
  const [picked, setPicked] = useState<ReadonlySet<number>>(
    () => new Set(logins.flatMap(({ key, repeated }) => (repeated ? [] : [key]))),
  );
  const [query, setQuery] = useState("");
  const [rules, setRules] = useState({
    everyBot: false,
    botIds: [] as ReadonlyArray<BotId>,
    askFirst: false,
    useEmailCode: true,
    scanInbox: false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const importLogins = useAtomCommand(serverEnvironment.importVaultLogins, {
    reportFailure: false,
  });
  const failureOf = useBotFailure();
  const patch = (change: Partial<typeof rules>) => {
    setRules((current) => ({ ...current, ...change }));
    setError(null);
  };
  const pick = (keys: ReadonlyArray<number>, checked: boolean) => {
    setPicked((current) =>
      checked
        ? new Set([...current, ...keys])
        : new Set([...current].filter((key) => !keys.includes(key))),
    );
    setError(null);
  };
  const wanted = query.trim().toLowerCase();
  const shown = logins.filter(({ name, host, username }) =>
    [name, host, username].some((text) => text.toLowerCase().includes(wanted)),
  );
  const chosen = logins.filter(({ key }) => picked.has(key));
  const onlyUpdates = chosen.length > 0 && chosen.every(isSaved);

  const submit = async () => {
    if (saving) return;
    if (chosen.length === 0) return setError(gt`Choose at least one login.`);
    if (!onlyUpdates && !rules.everyBot && rules.botIds.length === 0)
      return setError(gt`Choose at least one bot.`);
    const { everyBot, botIds, ...shared } = rules;
    setSaving(true);
    const result = await importLogins({
      environmentId,
      input: {
        ...shared,
        botIds: everyBot ? null : botIds,
        logins: chosen.map(({ name, site, username, password }) => ({
          name,
          site,
          username,
          password,
        })),
      },
    });
    if (result._tag === "Success") return onImported(result.value);
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Choose logins</T>
        </DialogTitle>
        <DialogDescription>
          <T>Untick anything your bots do not need, such as your bank or personal email.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-3">
            <Input
              type="search"
              value={query}
              aria-label={gt`Search logins`}
              placeholder={gt`Search logins`}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Tick
              checked={shown.length > 0 && shown.every(({ key }) => picked.has(key))}
              disabled={saving || shown.length === 0}
              onChange={(checked) =>
                pick(
                  shown.map(({ key }) => key),
                  checked,
                )
              }
              label={wanted === "" ? <T>Select all</T> : <T>Select all that match</T>}
            />
            <ul className="flex max-h-72 flex-col gap-3 overflow-y-auto rounded-xl border border-border p-3.5">
              {shown.length === 0 ? (
                <li className="text-sm text-muted-foreground">
                  <T>No logins match.</T>
                </li>
              ) : null}
              {shown.map((login) => (
                <li key={login.key}>
                  <Tick
                    checked={picked.has(login.key)}
                    disabled={saving}
                    onChange={(checked) => pick([login.key], checked)}
                    label={
                      <span className="flex flex-wrap items-center gap-1.5 wrap-anywhere">
                        {login.name}
                        {login.repeated ? (
                          <Badge size="sm" variant="warning">
                            <T>Second password</T>
                          </Badge>
                        ) : isSaved(login) ? (
                          <Badge size="sm" variant="secondary">
                            <T>Updates password</T>
                          </Badge>
                        ) : null}
                      </span>
                    }
                    hint={
                      <span className="wrap-anywhere">
                        {[login.username, login.host].filter(Boolean).join(" · ")}
                      </span>
                    }
                  />
                </li>
              ))}
            </ul>
            {unusable > 0 ? (
              <p className="text-xs text-muted-foreground">
                {gt`${plural(
                  { count: unusable },
                  {
                    one: "One entry was left out because it is for an app or has no password.",
                    other:
                      "Some entries were left out because they are for apps or have no password.",
                  },
                )}`}
              </p>
            ) : null}
          </div>
          {onlyUpdates ? (
            <p className="text-sm text-muted-foreground">
              <T>These are already in the Vault. They keep their bots and settings.</T>
            </p>
          ) : (
            <>
              <WhoCanUse
                environmentId={environmentId}
                draft={rules}
                patch={patch}
                saving={saving}
              />
              <fieldset className="flex flex-col gap-3" disabled={saving}>
                <legend className="mb-3 text-sm font-medium">
                  <T>Codes and checks</T>
                </legend>
                <Tick
                  checked={rules.useEmailCode}
                  disabled={saving}
                  onChange={(useEmailCode) => patch({ useEmailCode })}
                  label={<T>Use email 2FA where available</T>}
                />
                <Tick
                  checked={rules.scanInbox}
                  disabled={saving}
                  onChange={(scanInbox) => patch({ scanInbox })}
                  label={<T>Allow to scan inbox</T>}
                />
                <Tick
                  checked={rules.askFirst}
                  disabled={saving}
                  onChange={(askFirst) => patch({ askFirst })}
                  label={<T>Ask me first</T>}
                  hint={<T>You approve each sign-in. Routines wait until you do.</T>}
                />
              </fieldset>
            </>
          )}
        </div>
      </DialogPanel>
      <FormFooter
        error={error}
        saving={saving}
        label={gt`Import ${{ count: chosen.length }}`}
        onSave={() => void submit()}
      />
    </>
  );
}

function Imported({ result: { added, updated, skipped } }: { result: VaultImportResult }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Import finished</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Added: <Var>{added}</Var>. Passwords updated: <Var>{updated}</Var>.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3 text-sm">
          <p className="font-medium text-warning-foreground">
            <T>
              Now delete the CSV file and empty your recycle bin. Anyone who opens it can read every
              password in it.
            </T>
          </p>
          {skipped.length > 0 ? (
            <p className="text-muted-foreground wrap-anywhere">
              <T>
                Left out because the address is not a public website:{" "}
                <Var>{skipped.join(", ")}</Var>
              </T>
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button />}>
          <T>Done</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
