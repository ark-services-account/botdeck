import type { BotId, EnvironmentId, VaultItem, VaultSaveInput } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { Checkbox } from "../../components/ui/checkbox";
import {
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotAvatar } from "../BotAvatar";
import { useBotFailure } from "../botCommands";
import { FormFooter } from "../BotDialog";
import { closeBotDialog } from "../botDialogs";
import { BotField } from "../BotField";
import { useBotEntries } from "../state";
import { formatExpiry, parseExpiry, splitSites } from "./vaultForm.logic";

const DOTS = "••••••••";

const emptyDraft = {
  name: "",
  sites: "",
  username: "",
  password: "",
  cardholder: "",
  number: "",
  expiry: "",
  securityCode: "",
  dropSecurityCode: false,
  postcode: "",
  everyBot: true,
  botIds: [] as ReadonlyArray<BotId>,
  askFirst: false,
  useEmailCode: true,
  scanInbox: false,
  codeSenders: "",
};
type Draft = typeof emptyDraft;

function draftOf(item: VaultItem | null): Draft {
  if (item === null) return emptyDraft;
  const { name, botIds, useEmailCode, scanInbox, codeSenders } = item;
  const shared = {
    ...emptyDraft,
    name,
    everyBot: botIds === null,
    botIds: botIds ?? [],
    useEmailCode,
    scanInbox,
    codeSenders: codeSenders.join(", "),
  };
  return item.kind === "login"
    ? {
        ...shared,
        sites: item.sites.join(", "),
        username: item.username,
        askFirst: item.askFirst,
      }
    : {
        ...shared,
        cardholder: item.cardholder,
        expiry: formatExpiry({ month: item.expiryMonth, year: item.expiryYear }),
        postcode: item.postcode,
      };
}

export function VaultItemForm({
  environmentId,
  type,
  item,
}: {
  environmentId: EnvironmentId;
  type: VaultItem["kind"];
  item: VaultItem | null;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(() => draftOf(item));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useAtomCommand(serverEnvironment.saveVaultItem, { reportFailure: false });
  const failureOf = useBotFailure();
  const patch = (change: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setError(null);
  };

  const submit = async () => {
    if (saving) return;
    const name = draft.name.trim();
    if (name === "") return setError(gt`Give it a name.`);
    if (!draft.everyBot && draft.botIds.length === 0) return setError(gt`Choose at least one bot.`);
    const shared = {
      ...(item === null ? {} : { id: item.id }),
      name,
      botIds: draft.everyBot ? null : draft.botIds,
      useEmailCode: draft.useEmailCode,
      scanInbox: draft.scanInbox,
      codeSenders: splitSites(draft.codeSenders),
    };
    let input: VaultSaveInput;
    if (type === "login") {
      const sites = splitSites(draft.sites);
      if (sites.length === 0) return setError(gt`Add the website this login is for.`);
      if (item === null && draft.password === "") return setError(gt`Enter the password.`);
      input = {
        ...shared,
        kind: "login",
        sites,
        username: draft.username.trim(),
        askFirst: draft.askFirst,
        ...(draft.password === "" ? {} : { password: Redacted.make(draft.password) }),
      };
    } else {
      const expiry = parseExpiry(draft.expiry);
      if (expiry === null) return setError(gt`Enter the expiry date as MM/YY.`);
      const number = draft.number.trim();
      if (item === null && number === "") return setError(gt`Enter the card number.`);
      const securityCode = draft.securityCode.trim();
      if (securityCode !== "" && !/^\d{3,4}$/.test(securityCode))
        return setError(gt`The security code is 3 or 4 digits.`);
      input = {
        ...shared,
        kind: "card",
        cardholder: draft.cardholder.trim(),
        expiryMonth: expiry.month,
        expiryYear: expiry.year,
        postcode: draft.postcode.trim(),
        ...(number === "" ? {} : { number: Redacted.make(number) }),
        ...(securityCode === ""
          ? draft.dropSecurityCode
            ? { securityCode: null }
            : {}
          : { securityCode: Redacted.make(securityCode) }),
      };
    }
    setSaving(true);
    const result = await save({ environmentId, input });
    if (result._tag === "Success") return closeBotDialog();
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
  };

  const title =
    type === "login"
      ? item === null
        ? gt`Add login`
        : gt`Edit login`
      : item === null
        ? gt`Add card`
        : gt`Edit card`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {type === "login" ? (
            <T>Saved encrypted on your computer. BotDeck never shows the password again.</T>
          ) : (
            <T>
              Saved encrypted on your computer. BotDeck never shows the number again. You approve
              the site and amount of every payment.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <BotField id="vault-name" label={gt`Name`}>
            <Input
              id="vault-name"
              autoFocus
              autoComplete="off"
              value={draft.name}
              maxLength={80}
              disabled={saving}
              placeholder={type === "login" ? "LinkedIn" : gt`Company card`}
              onChange={(event) => patch({ name: event.target.value })}
            />
          </BotField>
          {type === "login" ? (
            <LoginFields draft={draft} patch={patch} saving={saving} saved={item !== null} />
          ) : (
            <CardFields
              draft={draft}
              patch={patch}
              saving={saving}
              card={item?.kind === "card" ? item : null}
            />
          )}
          <fieldset className="flex flex-col gap-3" disabled={saving}>
            <legend className="mb-3 text-sm font-medium">
              <T>Codes and checks</T>
            </legend>
            <Tick
              checked={draft.useEmailCode}
              disabled={saving}
              onChange={(useEmailCode) => patch({ useEmailCode })}
              label={<T>Use email 2FA where available</T>}
              hint={<T>When the site offers a choice, the code is sent by email.</T>}
            />
            <Tick
              checked={draft.scanInbox}
              disabled={saving}
              onChange={(scanInbox) => patch({ scanInbox })}
              label={<T>Allow to scan inbox</T>}
              hint={
                <T>
                  BotDeck finds the code in your Outlook or Gmail from Connectors, or in a mailbox
                  you add in the Vault. Without this, the bot asks you for it.
                </T>
              }
            />
            {draft.scanInbox ? (
              <BotField
                id="vault-senders"
                label={type === "login" ? gt`Codes also come from (optional)` : gt`Codes come from`}
                hint={
                  type === "login"
                    ? gt`Only if the emails come from another address than the website, such as facebookmail.com.`
                    : gt`Your bank's email address after the @, such as mybank.co.uk.`
                }
              >
                <Input
                  id="vault-senders"
                  autoComplete="off"
                  value={draft.codeSenders}
                  disabled={saving}
                  aria-describedby="vault-senders-hint"
                  onChange={(event) => patch({ codeSenders: event.target.value })}
                />
              </BotField>
            ) : null}
            {type === "login" ? (
              <Tick
                checked={draft.askFirst}
                disabled={saving}
                onChange={(askFirst) => patch({ askFirst })}
                label={<T>Ask me first</T>}
                hint={<T>You approve each sign-in. Routines wait until you do.</T>}
              />
            ) : null}
          </fieldset>
          <WhoCanUse environmentId={environmentId} draft={draft} patch={patch} saving={saving} />
        </div>
      </DialogPanel>
      <FormFooter error={error} saving={saving} label={gt`Save`} onSave={() => void submit()} />
    </>
  );
}

interface FieldsProps {
  readonly draft: Draft;
  readonly patch: (change: Partial<Draft>) => void;
  readonly saving: boolean;
}

function LoginFields({ draft, patch, saving, saved }: FieldsProps & { saved: boolean }) {
  const gt = useGT();
  return (
    <>
      <BotField
        id="vault-sites"
        label={gt`Website`}
        hint={gt`Where the sign-in page is. The password is only ever typed there. Separate more than one with a comma.`}
      >
        <Input
          id="vault-sites"
          autoComplete="off"
          inputMode="url"
          value={draft.sites}
          disabled={saving}
          placeholder="linkedin.com"
          aria-describedby="vault-sites-hint"
          onChange={(event) => patch({ sites: event.target.value })}
        />
      </BotField>
      <div className="grid gap-5 sm:grid-cols-2">
        <BotField id="vault-username" label={gt`Email or username`}>
          <Input
            id="vault-username"
            autoComplete="off"
            value={draft.username}
            maxLength={200}
            disabled={saving}
            onChange={(event) => patch({ username: event.target.value })}
          />
        </BotField>
        <BotField
          id="vault-password"
          label={gt`Password`}
          hint={saved ? gt`Leave empty to keep the saved one.` : undefined}
        >
          <Input
            id="vault-password"
            type="password"
            autoComplete="new-password"
            value={draft.password}
            maxLength={1000}
            disabled={saving}
            placeholder={saved ? DOTS : undefined}
            aria-describedby="vault-password-hint"
            onChange={(event) => patch({ password: event.target.value })}
          />
        </BotField>
      </div>
    </>
  );
}

function CardFields({
  draft,
  patch,
  saving,
  card,
}: FieldsProps & { card: Extract<VaultItem, { kind: "card" }> | null }) {
  const gt = useGT();
  // A new number belongs to another card, whose code is not saved.
  const codeSaved =
    card?.hasSecurityCode === true && draft.number === "" && !draft.dropSecurityCode;
  return (
    <>
      <BotField
        id="vault-number"
        label={gt`Card number`}
        hint={card ? gt`Leave empty to keep the saved one.` : undefined}
      >
        <Input
          id="vault-number"
          autoComplete="off"
          inputMode="numeric"
          value={draft.number}
          maxLength={30}
          disabled={saving}
          placeholder={card ? `•••• ${card.last4}` : "1234 5678 9012 3456"}
          aria-describedby="vault-number-hint"
          onChange={(event) => patch({ number: event.target.value })}
        />
      </BotField>
      <div className="grid grid-cols-2 gap-5">
        <BotField id="vault-expiry" label={gt`Expiry date`}>
          <Input
            id="vault-expiry"
            autoComplete="off"
            inputMode="numeric"
            value={draft.expiry}
            maxLength={9}
            disabled={saving}
            placeholder={gt`MM/YY`}
            onChange={(event) => patch({ expiry: event.target.value })}
          />
        </BotField>
        <BotField id="vault-cvc" label={gt`Security code (optional)`}>
          <Input
            id="vault-cvc"
            type="password"
            autoComplete="off"
            inputMode="numeric"
            value={draft.securityCode}
            maxLength={4}
            disabled={saving}
            placeholder={codeSaved ? "•••" : "123"}
            aria-describedby="vault-cvc-note"
            onChange={(event) => patch({ securityCode: event.target.value })}
          />
        </BotField>
      </div>
      <div className="-mt-3 flex flex-col gap-2">
        <p id="vault-cvc-note" className="text-xs text-muted-foreground">
          {codeSaved ? (
            <T>Leave the security code empty to keep the saved one.</T>
          ) : (
            <T>Without a security code, the bot asks you for it at each payment.</T>
          )}
        </p>
        {card?.hasSecurityCode === true && draft.number === "" ? (
          <Tick
            checked={draft.dropSecurityCode}
            disabled={saving}
            onChange={(dropSecurityCode) => patch({ dropSecurityCode })}
            label={<T>Remove the saved security code</T>}
          />
        ) : null}
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <BotField id="vault-cardholder" label={gt`Name on card`}>
          <Input
            id="vault-cardholder"
            autoComplete="off"
            value={draft.cardholder}
            maxLength={200}
            disabled={saving}
            onChange={(event) => patch({ cardholder: event.target.value })}
          />
        </BotField>
        <BotField id="vault-postcode" label={gt`Billing postcode (optional)`}>
          <Input
            id="vault-postcode"
            autoComplete="off"
            value={draft.postcode}
            maxLength={20}
            disabled={saving}
            onChange={(event) => patch({ postcode: event.target.value })}
          />
        </BotField>
      </div>
    </>
  );
}

type Access = Pick<Draft, "everyBot" | "botIds">;

export function WhoCanUse({
  environmentId,
  draft,
  patch,
  saving,
}: {
  environmentId: EnvironmentId;
  draft: Access;
  patch: (change: Partial<Access>) => void;
  saving: boolean;
}) {
  const bots = useBotEntries().filter((entry) => entry.environmentId === environmentId);
  return (
    <fieldset className="flex flex-col gap-3" disabled={saving}>
      <legend className="mb-3 text-sm font-medium">
        <T>Who can use it</T>
      </legend>
      <Tick
        checked={draft.everyBot}
        disabled={saving}
        onChange={(everyBot) => patch({ everyBot })}
        label={<T>Every bot</T>}
        hint={<T>Bots you add later too.</T>}
      />
      {draft.everyBot
        ? null
        : bots.map(({ bot }) => (
            <Tick
              key={bot.id}
              checked={draft.botIds.includes(bot.id)}
              disabled={saving}
              onChange={(checked) =>
                patch({
                  botIds: checked
                    ? [...draft.botIds, bot.id]
                    : draft.botIds.filter((id) => id !== bot.id),
                })
              }
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <BotAvatar avatar={bot.avatar} size="xs" />
                  <span className="truncate">{bot.name}</span>
                </span>
              }
            />
          ))}
    </fieldset>
  );
}

export function Tick({
  checked,
  disabled,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <label className="flex min-w-0 cursor-pointer items-start gap-2.5">
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm leading-4.5 sm:leading-4">{label}</span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </label>
  );
}
