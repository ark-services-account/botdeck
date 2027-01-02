import type { EnvironmentId } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useBotFailure } from "../botCommands";
import { FormFooter } from "../BotDialog";
import { closeBotDialog } from "../botDialogs";
import { BotField } from "../BotField";
import { mailServerFor } from "./vaultForm.logic";

type Kind = "imap" | "microsoft";

export function VaultMailboxForm({ environmentId }: { environmentId: EnvironmentId }) {
  const [kind, setKind] = useState<Kind>("imap");
  const choice = <KindChoice kind={kind} set={setKind} />;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Connect mailbox</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            BotDeck reads it only when a site has just sent a login code, and marks nothing as read.
          </T>
        </DialogDescription>
        <p className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm text-pretty">
          <span className="min-w-0 flex-1">
            <T>Outlook, Microsoft 365 and Gmail are easier in Connectors: you only sign in.</T>
          </span>
          <Button
            size="sm"
            variant="outline"
            render={<Link to="/settings/connectors" onClick={closeBotDialog} />}
          >
            <T>Open Connectors</T>
          </Button>
        </p>
      </DialogHeader>
      {kind === "imap" ? (
        <ImapForm environmentId={environmentId} choice={choice} />
      ) : (
        <MicrosoftForm environmentId={environmentId} choice={choice} />
      )}
    </>
  );
}

function KindChoice({ kind, set }: { kind: Kind; set: (kind: Kind) => void }) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Kind of mailbox`}
      value={[kind]}
      onValueChange={([next]) => {
        if (next) set(next as Kind);
      }}
    >
      <Toggle value="imap">
        <T>Gmail and others</T>
      </Toggle>
      {/* oxlint-disable-next-line t3code/no-untranslated-copy -- a product name */}
      <Toggle value="microsoft">Microsoft 365</Toggle>
    </ToggleGroup>
  );
}

function ImapForm({ environmentId, choice }: { environmentId: EnvironmentId; choice: ReactNode }) {
  const gt = useGT();
  const [address, setAddress] = useState("");
  const [typedHost, setHost] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = useAtomCommand(serverEnvironment.connectVaultMailbox, { reportFailure: false });
  const failureOf = useBotFailure();
  const host = typedHost ?? mailServerFor(address);
  const submit = async () => {
    if (saving) return;
    if (address.trim() === "" || password === "" || host.trim() === "")
      return setError(gt`Fill in all three boxes.`);
    setSaving(true);
    setError(null);
    const result = await connect({
      environmentId,
      input: { address: address.trim(), host: host.trim(), password: Redacted.make(password) },
    });
    if (result._tag === "Success") return closeBotDialog();
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
  };
  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          {choice}
          <BotField id="mailbox-address" label={gt`Email address`}>
            <Input
              id="mailbox-address"
              type="email"
              autoComplete="off"
              value={address}
              disabled={saving}
              onChange={(event) => setAddress(event.target.value)}
            />
          </BotField>
          <BotField
            id="mailbox-password"
            label={gt`App password`}
            hint={gt`Gmail, iCloud and Yahoo do not accept your usual password here. Create an app password in your account's security settings.`}
          >
            <Input
              id="mailbox-password"
              type="password"
              autoComplete="new-password"
              value={password}
              disabled={saving}
              aria-describedby="mailbox-password-hint"
              onChange={(event) => setPassword(event.target.value)}
            />
          </BotField>
          <BotField
            id="mailbox-host"
            label={gt`Mail server (IMAP)`}
            hint={gt`Filled in for the common ones.`}
          >
            <Input
              id="mailbox-host"
              autoComplete="off"
              value={host}
              disabled={saving}
              placeholder="imap.gmail.com"
              aria-describedby="mailbox-host-hint"
              onChange={(event) => setHost(event.target.value)}
            />
          </BotField>
        </div>
      </DialogPanel>
      <FormFooter error={error} saving={saving} label={gt`Connect`} onSave={() => void submit()} />
    </>
  );
}

function MicrosoftForm({
  environmentId,
  choice,
}: {
  environmentId: EnvironmentId;
  choice: ReactNode;
}) {
  const gt = useGT();
  const [clientId, setClientId] = useState("");
  const [tenant, setTenant] = useState("");
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [callback, setCallback] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = useAtomCommand(serverEnvironment.startVaultMicrosoft, { reportFailure: false });
  const finish = useAtomCommand(serverEnvironment.finishVaultMicrosoft, { reportFailure: false });
  const failureOf = useBotFailure();
  const submit = async () => {
    if (saving) return;
    setError(null);
    if (signInUrl === null) {
      if (clientId.trim() === "" || tenant.trim() === "") return setError(gt`Fill in both boxes.`);
      setSaving(true);
      const result = await start({
        environmentId,
        input: { clientId: clientId.trim(), tenant: tenant.trim() },
      });
      if (result._tag === "Success") setSignInUrl(result.value.url);
      else setError(failureOf(result)?.message ?? null);
      return setSaving(false);
    }
    if (callback.trim() === "") return setError(gt`Paste the address first.`);
    setSaving(true);
    const result = await finish({
      environmentId,
      input: { callbackUrl: Redacted.make(callback.trim()) },
    });
    if (result._tag === "Success") return closeBotDialog();
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
  };
  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          {choice}
          {signInUrl === null ? (
            <>
              <p className="text-sm text-pretty text-muted-foreground">
                <T>
                  You need an app in Microsoft Entra. Under Authentication, add the platform "Mobile
                  and desktop applications" with the address http://localhost. Under API
                  permissions, add the delegated Microsoft Graph permission Mail.Read.
                </T>
              </p>
              <BotField id="mailbox-client" label={gt`Application (client) ID`}>
                <Input
                  id="mailbox-client"
                  autoComplete="off"
                  value={clientId}
                  disabled={saving}
                  onChange={(event) => setClientId(event.target.value)}
                />
              </BotField>
              <BotField id="mailbox-tenant" label={gt`Directory (tenant) ID or domain`}>
                <Input
                  id="mailbox-tenant"
                  autoComplete="off"
                  value={tenant}
                  disabled={saving}
                  onChange={(event) => setTenant(event.target.value)}
                />
              </BotField>
            </>
          ) : (
            <>
              <p className="text-sm text-pretty text-muted-foreground">
                <T>
                  Sign in with Microsoft. Your browser then goes to a page that cannot be reached,
                  which is right. Copy its whole address and paste it here.
                </T>
              </p>
              <div>
                <Button
                  variant="outline"
                  render={<a href={signInUrl} target="_blank" rel="noreferrer" />}
                >
                  <ExternalLinkIcon />
                  <T>Sign in with Microsoft</T>
                </Button>
              </div>
              <BotField id="mailbox-callback" label={gt`Address of that page`}>
                <Input
                  id="mailbox-callback"
                  autoComplete="off"
                  value={callback}
                  disabled={saving}
                  placeholder="http://localhost/?code=…"
                  onChange={(event) => setCallback(event.target.value)}
                />
              </BotField>
            </>
          )}
        </div>
      </DialogPanel>
      <FormFooter
        error={error}
        saving={saving}
        label={signInUrl === null ? gt`Continue` : gt`Connect`}
        onSave={() => void submit()}
      />
    </>
  );
}
