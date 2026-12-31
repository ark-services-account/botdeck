import type { ConnectorAccount, ConnectorApp, EnvironmentId } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { ExternalLinkIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { RelativeTime } from "../../components/RelativeTime";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { requestConfirmDialog } from "../../confirmDialog";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useBotAction, useBotFailure, useCanManageBots } from "../botCommands";
import { openBotDialog } from "../botDialogs";
import { BotField, describedBy } from "../BotField";
import { BotListSkeleton, BotNotice, BotPageFrame, BotsUnavailable } from "../BotPageFrame";
import { ComputerChoice } from "../GeneralComposer";
import { useBotEntries, useBotsLoadState } from "../state";
import { Row } from "../vault/VaultPage";
import { ConnectorLogo } from "./ConnectorLogo";
import { freeName } from "./connectorNames";

const KEYS_PAGE = "https://platform.composio.dev";

export function ConnectorsPage() {
  const loadState = useBotsLoadState();
  return (
    <BotPageFrame
      area="connectors"
      header={
        <h1 className="truncate text-sm font-medium">
          <T>Connectors</T>
        </h1>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : (
        <WorkspacePageContainer width="readable">
          <ComputerChoice>{(id) => <Connectors key={id} environmentId={id} />}</ComputerChoice>
        </WorkspacePageContainer>
      )}
    </BotPageFrame>
  );
}

function Connectors({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const canManage = useCanManageBots(environmentId);
  const live = useEnvironmentQuery(
    canManage ? serverEnvironment.connectorsLive({ environmentId, input: {} }) : null,
  );
  const [changingKey, setChangingKey] = useState(false);
  const remove = useAtomCommand(serverEnvironment.deleteConnector, { reportFailure: false });
  const saveKey = useAtomCommand(serverEnvironment.saveConnectorsKey, { reportFailure: false });
  const act = useBotAction();
  if (!canManage) {
    return (
      <BotNotice
        title={<T>You cannot see these accounts</T>}
        description={<T>This session can only read. Sign in as the owner to open Connectors.</T>}
      />
    );
  }
  if (live.data === null) {
    return live.error ? (
      <BotNotice title={<T>Connectors did not load</T>} description={live.error} />
    ) : (
      <BotListSkeleton />
    );
  }
  const { ready, problem, accounts } = live.data;
  const confirmed = async (message: string) =>
    (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
  const disconnect = async (account: ConnectorAccount) => {
    if (!(await confirmed(gt`Disconnect ${{ name: account.name }}? Bots can no longer use it.`)))
      return;
    await act(gt`Could not disconnect it`, remove({ environmentId, input: { id: account.id } }));
  };
  const forgetKey = async () => {
    if (!(await confirmed(gt`Remove the Composio key? No connected account works without it.`)))
      return;
    await act(gt`Could not remove the key`, saveKey({ environmentId, input: { apiKey: null } }));
  };
  return (
    <div className="flex flex-col gap-8">
      <p className="max-w-prose text-sm text-muted-foreground">
        <T>
          Connect your accounts in other apps, and bots can work in them directly. Connect as many
          accounts of one app as you like. Composio keeps the sign-ins, and bots never see them.
        </T>
      </p>
      {accounts.length === 0 && !ready ? null : (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">
            <T>Your accounts</T>
          </h2>
          {ready && problem !== null ? (
            <p role="alert" className="text-xs text-warning-foreground">
              {problem}
            </p>
          ) : null}
          {accounts.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-3.5 py-5 text-center text-sm text-muted-foreground">
              <T>No accounts yet. Choose an app below.</T>
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60 rounded-xl border border-border bg-card">
              {accounts.map((account) => (
                <AccountRow
                  key={account.id}
                  environmentId={environmentId}
                  account={account}
                  ready={ready}
                  onDelete={() => void disconnect(account)}
                />
              ))}
            </ul>
          )}
        </section>
      )}
      {ready && !changingKey ? (
        <>
          <AppPicker environmentId={environmentId} accounts={accounts} />
          <div className="flex flex-wrap items-center gap-1 border-t border-border/60 pt-4 text-xs text-muted-foreground">
            <span className="me-auto">
              <T>A Composio key is saved on this computer.</T>
            </span>
            <Button size="sm" variant="ghost" onClick={() => setChangingKey(true)}>
              <T>Change key</T>
            </Button>
            <Button size="sm" variant="ghost-destructive" onClick={() => void forgetKey()}>
              <T>Remove key</T>
            </Button>
          </div>
        </>
      ) : (
        <KeyForm
          environmentId={environmentId}
          onDone={() => setChangingKey(false)}
          cancellable={ready}
        />
      )}
    </div>
  );
}

function KeyForm({
  environmentId,
  onDone,
  cancellable,
}: {
  environmentId: EnvironmentId;
  onDone: () => void;
  cancellable: boolean;
}) {
  const gt = useGT();
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useAtomCommand(serverEnvironment.saveConnectorsKey, { reportFailure: false });
  const failureOf = useBotFailure();
  const submit = async () => {
    if (saving) return;
    if (key.trim() === "") return setError(gt`Paste the key first.`);
    setSaving(true);
    setError(null);
    const result = await save({
      environmentId,
      input: { apiKey: Redacted.make(key.trim()) },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setKey("");
      return onDone();
    }
    setError(failureOf(result)?.message ?? null);
  };
  return (
    <form
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">
          <T>Add your Composio key</T>
        </h2>
        <p className="text-sm text-pretty text-muted-foreground">
          <T>
            Composio runs the sign-ins for BotDeck. Open your project there, copy its API key from
            the settings and paste it here. You only do this once.
          </T>
        </p>
      </div>
      <BotField
        id="connectors-key"
        label={gt`API key`}
        error={error}
        hint={gt`Kept on your computer. Bots cannot see it.`}
      >
        <Input
          id="connectors-key"
          type="password"
          autoComplete="off"
          value={key}
          maxLength={500}
          disabled={saving}
          placeholder="ak_…"
          aria-invalid={error !== null}
          aria-describedby={describedBy("connectors-key", error)}
          onChange={(event) => {
            setKey(event.target.value);
            setError(null);
          }}
        />
      </BotField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? <T>Checking…</T> : <T>Save key</T>}
        </Button>
        <Button variant="outline" render={<a href={KEYS_PAGE} target="_blank" rel="noreferrer" />}>
          <ExternalLinkIcon />
          <T>Open Composio</T>
        </Button>
        {cancellable ? (
          <Button variant="ghost" disabled={saving} onClick={onDone}>
            <T>Cancel</T>
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function AccountRow({
  environmentId,
  account,
  ready,
  onDelete,
}: {
  environmentId: EnvironmentId;
  account: ConnectorAccount;
  ready: boolean;
  onDelete: () => void;
}) {
  const gt = useGT();
  const names = useBotEntries().flatMap((entry) =>
    entry.environmentId === environmentId && account.botIds?.includes(entry.bot.id) === true
      ? [entry.bot.name]
      : [],
  );
  return (
    <Row
      icon={<ConnectorLogo app={account.app} />}
      title={account.name}
      line={[account.app.name, account.identity].filter(Boolean).join(" · ")}
      actions={
        <>
          {ready && account.status !== "active" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => openBotDialog({ kind: "connector-sign-in", environmentId, account })}
            >
              <T>Sign in</T>
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Edit ${{ name: account.name }}`}
            onClick={() => openBotDialog({ kind: "connector-edit", environmentId, account })}
          >
            <PencilIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost-destructive"
            aria-label={gt`Disconnect ${{ name: account.name }}`}
            onClick={onDelete}
          >
            <Trash2Icon />
          </Button>
        </>
      }
    >
      <span className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
        {account.status === "active" ? (
          <Badge size="sm" variant="success">
            <T>Connected</T>
          </Badge>
        ) : (
          <Badge size="sm" variant="warning">
            {account.status === "waiting" ? <T>Not signed in yet</T> : <T>Sign in again</T>}
          </Badge>
        )}
        <Badge size="sm" variant="secondary">
          {account.botIds === null ? <T>Every bot</T> : names.join(", ") || <T>No bot</T>}
        </Badge>
        <Badge size="sm" variant="secondary">
          {account.askFirst ? <T>Asks before changes</T> : <T>Changes without asking</T>}
        </Badge>
        {account.lastUsedAt === null ? null : (
          <span>
            <T>Last used</T> <RelativeTime timestamp={account.lastUsedAt} />
          </span>
        )}
      </span>
    </Row>
  );
}

function AppPicker({
  environmentId,
  accounts,
}: {
  environmentId: EnvironmentId;
  accounts: ReadonlyArray<ConnectorAccount>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query.trim(), 250);
  const found = useEnvironmentQuery(
    serverEnvironment.connectorApps({ environmentId, input: { search } }),
  );
  const connect = (app: ConnectorApp) =>
    openBotDialog({
      kind: "connector-add",
      environmentId,
      app,
      name: freeName(
        app.name,
        accounts.map(({ name }) => name),
      ),
    });
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">
        <T>Add an account</T>
      </h2>
      <Input
        type="search"
        value={query}
        maxLength={100}
        aria-label={gt`Search apps`}
        placeholder={gt`Search apps`}
        onChange={(event) => setQuery(event.target.value)}
      />
      {found.data === null ? (
        found.error ? (
          <p role="alert" className="text-sm text-warning-foreground">
            {found.error}
          </p>
        ) : (
          <BotListSkeleton />
        )
      ) : found.data.apps.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3.5 py-5 text-center text-sm text-muted-foreground">
          <T>No apps match.</T>
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {found.data.apps.map((app) => (
            <li
              key={app.slug}
              className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
            >
              <ConnectorLogo app={app} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{app.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {app.signIn === "own-app" ? (
                    <T>Needs your own app in Composio</T>
                  ) : app.signIn === "key" ? (
                    <T>Uses an API key</T>
                  ) : (
                    app.description
                  )}
                </span>
              </span>
              <Button
                size="sm"
                variant="outline"
                aria-label={gt`Connect ${{ app: app.name }}`}
                onClick={() => connect(app)}
              >
                {accounts.some((account) => account.app.slug === app.slug) ? (
                  <T>Add another</T>
                ) : (
                  <T>Connect</T>
                )}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
