import type {
  BotId,
  ConnectorAccount,
  ConnectorApp,
  ConnectorSignIn,
  EnvironmentId,
} from "@t3tools/contracts";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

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
import { Spinner } from "../../components/ui/spinner";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useBotFailure } from "../botCommands";
import { FormFooter } from "../BotDialog";
import { closeBotDialog } from "../botDialogs";
import { BotField } from "../BotField";
import { Tick, WhoCanUse } from "../vault/VaultItemForm";

interface Draft {
  readonly name: string;
  readonly everyBot: boolean;
  readonly botIds: ReadonlyArray<BotId>;
  readonly askFirst: boolean;
}

export function ConnectorAddForm({
  environmentId,
  app,
  name,
}: {
  environmentId: EnvironmentId;
  app: ConnectorApp;
  name: string;
}) {
  const gt = useGT();
  const [signIn, setSignIn] = useState<ConnectorSignIn | null>(null);
  const add = useAtomCommand(serverEnvironment.addConnector, { reportFailure: false });
  const failureOf = useBotFailure();
  if (signIn !== null) {
    return <SignInStep environmentId={environmentId} app={app} signIn={signIn} />;
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Connect ${{ app: app.name }}`}</DialogTitle>
        <DialogDescription>
          <T>You sign in on the next step. Bots never see your password or sign-in.</T>
        </DialogDescription>
      </DialogHeader>
      <RulesForm
        environmentId={environmentId}
        initial={{ name, everyBot: true, botIds: [], askFirst: true }}
        label={gt`Continue`}
        save={async (rules) => {
          const result = await add({ environmentId, input: { ...rules, app: app.slug } });
          if (result._tag === "Success") setSignIn(result.value);
          return failureOf(result)?.message ?? null;
        }}
      />
    </>
  );
}

export function ConnectorEditForm({
  environmentId,
  account,
}: {
  environmentId: EnvironmentId;
  account: ConnectorAccount;
}) {
  const gt = useGT();
  const update = useAtomCommand(serverEnvironment.updateConnector, { reportFailure: false });
  const failureOf = useBotFailure();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Edit ${{ name: account.name }}`}</DialogTitle>
        <DialogDescription>{account.identity ?? account.app.name}</DialogDescription>
      </DialogHeader>
      <RulesForm
        environmentId={environmentId}
        initial={{
          name: account.name,
          everyBot: account.botIds === null,
          botIds: account.botIds ?? [],
          askFirst: account.askFirst,
        }}
        label={gt`Save`}
        save={async (rules) => {
          const result = await update({ environmentId, input: { ...rules, id: account.id } });
          if (result._tag === "Success") closeBotDialog();
          return failureOf(result)?.message ?? null;
        }}
      />
    </>
  );
}

export function ConnectorSignInForm({
  environmentId,
  account,
}: {
  environmentId: EnvironmentId;
  account: ConnectorAccount;
}) {
  const gt = useGT();
  const [signIn, setSignIn] = useState<ConnectorSignIn | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reconnect = useAtomCommand(serverEnvironment.reconnectConnector, { reportFailure: false });
  const failureOf = useBotFailure();
  if (signIn !== null) {
    return <SignInStep environmentId={environmentId} app={account.app} signIn={signIn} />;
  }
  const submit = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const result = await reconnect({ environmentId, input: { id: account.id } });
    if (result._tag === "Success") return setSignIn(result.value);
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Sign in to ${{ name: account.name }}`}</DialogTitle>
        <DialogDescription>
          {account.identity === null ? (
            <T>It keeps its name, bots and settings.</T>
          ) : (
            gt`Sign in as ${{ identity: account.identity }}. It keeps its name, bots and settings.`
          )}
        </DialogDescription>
      </DialogHeader>
      <FormFooter error={error} saving={saving} label={gt`Continue`} onSave={() => void submit()} />
    </>
  );
}

function RulesForm({
  environmentId,
  initial,
  label,
  save,
}: {
  environmentId: EnvironmentId;
  initial: Draft;
  label: string;
  /** Resolves to what went wrong, or null. */
  save: (rules: {
    readonly name: string;
    readonly botIds: ReadonlyArray<BotId> | null;
    readonly askFirst: boolean;
  }) => Promise<string | null>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (change: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setError(null);
  };
  const submit = async () => {
    if (saving) return;
    const name = draft.name.trim();
    if (name === "") return setError(gt`Give it a name.`);
    if (!draft.everyBot && draft.botIds.length === 0) return setError(gt`Choose at least one bot.`);
    setSaving(true);
    setError(
      await save({ name, botIds: draft.everyBot ? null : draft.botIds, askFirst: draft.askFirst }),
    );
    setSaving(false);
  };
  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <BotField
            id="connector-name"
            label={gt`Name`}
            hint={gt`Bots choose between accounts by this, so say whose it is or what it is for.`}
          >
            <Input
              id="connector-name"
              autoFocus
              autoComplete="off"
              value={draft.name}
              maxLength={80}
              disabled={saving}
              aria-describedby="connector-name-hint"
              onChange={(event) => patch({ name: event.target.value })}
            />
          </BotField>
          <Tick
            checked={draft.askFirst}
            disabled={saving}
            onChange={(askFirst) => patch({ askFirst })}
            label={<T>Ask me before changes</T>}
            hint={
              <T>
                Bots read without asking. You approve each time one sends, adds, changes or deletes
                something. Routines wait until you do.
              </T>
            }
          />
          <WhoCanUse environmentId={environmentId} draft={draft} patch={patch} saving={saving} />
        </div>
      </DialogPanel>
      <FormFooter error={error} saving={saving} label={label} onSave={() => void submit()} />
    </>
  );
}

/** The person signs in on another page. The server notices, and the live list says so here. */
function SignInStep({
  environmentId,
  app,
  signIn,
}: {
  environmentId: EnvironmentId;
  app: Pick<ConnectorApp, "name">;
  signIn: ConnectorSignIn;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.connectorsLive({ environmentId, input: {} }));
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const account = live.data?.accounts.find(({ id }) => id === signIn.id);
  // The list can be a moment behind the reply that brought us here.
  const status = account?.status ?? "waiting";
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {status === "active"
            ? gt`${{ app: app.name }} is connected`
            : gt`Sign in to ${{ name: app.name }}`}
        </DialogTitle>
        <DialogDescription>
          {status === "active" ? (
            account?.identity ? (
              gt`Signed in as ${{ identity: account.identity }}.`
            ) : (
              <T>Your bots can use it now.</T>
            )
          ) : status === "ended" ? (
            <T>The sign-in did not finish. Close this and choose Sign in to try again.</T>
          ) : (
            <T>A new page opens, run by Composio. Come back here when you are done.</T>
          )}
        </DialogDescription>
      </DialogHeader>
      {status === "waiting" ? (
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <Button render={<a href={signIn.url} target="_blank" rel="noreferrer" />}>
                <ExternalLinkIcon />
                <T>Open sign-in page</T>
              </Button>
              <Button variant="outline" onClick={() => copyToClipboard(signIn.url)}>
                {isCopied ? <CheckIcon /> : <CopyIcon />}
                {isCopied ? <T>Copied</T> : <T>Copy link</T>}
              </Button>
            </div>
            <p className="text-xs text-pretty text-muted-foreground">
              <T>
                Adding a second account of the same app? Your browser may pick the first one by
                itself. Copy the link into a private window to choose another.
              </T>
            </p>
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              <T>Waiting for you to sign in</T>
            </p>
          </div>
        </DialogPanel>
      ) : null}
      <DialogFooter>
        <DialogClose render={<Button variant={status === "active" ? "default" : "ghost"} />}>
          {status === "active" ? <T>Done</T> : <T>Close</T>}
        </DialogClose>
      </DialogFooter>
    </>
  );
}
