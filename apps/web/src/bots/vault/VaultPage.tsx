import {
  CONNECTOR_MAIL_APPS,
  type ConnectorAccount,
  type EnvironmentId,
  type VaultItem,
  type VaultMailbox,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  CreditCardIcon,
  KeyRoundIcon,
  MailIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { RelativeTime } from "../../components/RelativeTime";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useBotAction, useCanManageBots } from "../botCommands";
import { openBotDialog } from "../botDialogs";
import { BotListSkeleton, BotNotice, BotPageFrame, BotsUnavailable } from "../BotPageFrame";
import { ComputerChoice } from "../GeneralComposer";
import { useBotEntries, useBotsLoadState } from "../state";
import { formatExpiry, isExpired } from "./vaultForm.logic";

/** A longer list of logins folds and gets a search box, so the cards below stay in reach. */
const LOGINS_FOLDED = 10;

export function VaultPage() {
  const loadState = useBotsLoadState();
  return (
    <BotPageFrame
      area="vault"
      header={
        <h1 className="truncate text-sm font-medium">
          <T>Vault</T>
        </h1>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : (
        <WorkspacePageContainer width="readable">
          <ComputerChoice>{(id) => <Vault key={id} environmentId={id} />}</ComputerChoice>
        </WorkspacePageContainer>
      )}
    </BotPageFrame>
  );
}

function Vault({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const canManage = useCanManageBots(environmentId);
  const live = useEnvironmentQuery(
    canManage ? serverEnvironment.vaultLive({ environmentId, input: {} }) : null,
  );
  const connectors = useEnvironmentQuery(
    canManage ? serverEnvironment.connectorsLive({ environmentId, input: {} }) : null,
  );
  const removeItem = useAtomCommand(serverEnvironment.deleteVaultItem, { reportFailure: false });
  const removeMailbox = useAtomCommand(serverEnvironment.deleteVaultMailbox, {
    reportFailure: false,
  });
  const act = useBotAction();
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState(false);
  if (!canManage) {
    return (
      <BotNotice
        title={<T>You cannot see this vault</T>}
        description={<T>This session can only read. Sign in as the owner to open the vault.</T>}
      />
    );
  }
  if (live.data === null) {
    return live.error ? (
      <BotNotice title={<T>The vault did not load</T>} description={live.error} />
    ) : (
      <BotListSkeleton />
    );
  }
  const { items, mailboxes } = live.data;
  const confirmed = async (message: string) =>
    (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
  const edit = (item: VaultItem) =>
    openBotDialog({ kind: "vault-item", environmentId, type: item.kind, item });
  const remove = async (item: VaultItem) => {
    if (!(await confirmed(gt`Delete ${{ name: item.name }} from the vault?`))) return;
    await act(gt`Could not delete it`, removeItem({ environmentId, input: { id: item.id } }));
  };
  const disconnect = async (mailbox: VaultMailbox) => {
    if (!(await confirmed(gt`Stop looking for codes in ${{ address: mailbox.address }}?`))) return;
    await act(
      gt`Could not remove the mailbox`,
      removeMailbox({ environmentId, input: { id: mailbox.id } }),
    );
  };
  const logins = items.filter((item) => item.kind === "login");
  const searchable = logins.length > LOGINS_FOLDED;
  const wanted = searchable ? query.trim().toLowerCase() : "";
  const matching = logins.filter((item) =>
    [item.name, item.username, ...item.sites].some((text) => text.toLowerCase().includes(wanted)),
  );
  const folded = !unfolded && matching.length > LOGINS_FOLDED;
  // Without a Composio key no connected account works.
  const mailAccounts = (connectors.data?.ready ? connectors.data.accounts : []).filter(({ app }) =>
    CONNECTOR_MAIL_APPS.includes(app.slug),
  );
  const mailKnown = connectors.data !== null || connectors.error !== null;
  const wantsInbox = mailKnown && items.some(({ scanInbox }) => scanInbox);
  return (
    <div className="flex flex-col gap-8">
      <p className="max-w-prose text-sm text-muted-foreground">
        <T>
          Bots use these to sign in and pay in the browser. They never see a password or card
          number: BotDeck types it in for them. A password goes only to the website you saved it
          for.
        </T>
      </p>
      <VaultSection
        title={<T>Logins</T>}
        addLabel={<T>Add login</T>}
        onAdd={() =>
          openBotDialog({ kind: "vault-item", environmentId, type: "login", item: null })
        }
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => openBotDialog({ kind: "vault-import", environmentId })}
          >
            <UploadIcon />
            <T>Import CSV</T>
          </Button>
        }
        search={
          searchable ? (
            <Input
              type="search"
              value={query}
              aria-label={gt`Search logins`}
              placeholder={gt`Search logins`}
              onChange={(event) => setQuery(event.target.value)}
            />
          ) : null
        }
        footer={
          folded ? (
            <Button
              className="self-center"
              size="sm"
              variant="ghost"
              onClick={() => setUnfolded(true)}
            >
              {gt`Show all ${{ count: matching.length }}`}
            </Button>
          ) : null
        }
        empty={wanted === "" ? <T>No logins yet.</T> : <T>No logins match.</T>}
      >
        {(folded ? matching.slice(0, LOGINS_FOLDED) : matching).map((item) => (
          <ItemRow
            key={item.id}
            environmentId={environmentId}
            item={item}
            icon={<KeyRoundIcon />}
            line={[item.username, item.sites.join(", ")].filter(Boolean).join(" · ")}
            onEdit={() => edit(item)}
            onDelete={() => void remove(item)}
          />
        ))}
      </VaultSection>
      <VaultSection
        title={<T>Bank cards</T>}
        note={<T>A bot asks you before every payment.</T>}
        addLabel={<T>Add card</T>}
        onAdd={() => openBotDialog({ kind: "vault-item", environmentId, type: "card", item: null })}
        empty={<T>No cards yet.</T>}
      >
        {items.flatMap((item) =>
          item.kind === "card"
            ? [
                <ItemRow
                  key={item.id}
                  environmentId={environmentId}
                  item={item}
                  icon={<CreditCardIcon />}
                  line={`${item.brand} •••• ${item.last4} · ${formatExpiry({ month: item.expiryMonth, year: item.expiryYear })}`}
                  onEdit={() => edit(item)}
                  onDelete={() => void remove(item)}
                />,
              ]
            : [],
        )}
      </VaultSection>
      <VaultSection
        title={<T>Mailboxes for codes</T>}
        note={
          <T>
            BotDeck looks here for a login code when you allow it on a login or card. Your Outlook
            and Gmail accounts from Connectors are included.
          </T>
        }
        addLabel={<T>Connect mailbox</T>}
        onAdd={() => openBotDialog({ kind: "vault-mailbox", environmentId })}
        empty={
          wantsInbox ? (
            <span className="text-warning-foreground">
              <T>
                You allowed inbox scanning on an item, but no mailbox is connected, so it does
                nothing yet.
              </T>
            </span>
          ) : (
            <T>No mailbox connected.</T>
          )
        }
      >
        {[
          ...mailAccounts.map((account) => (
            <MailAccountRow key={account.id} environmentId={environmentId} account={account} />
          )),
          ...mailboxes.map((mailbox) => (
            <Row
              key={mailbox.id}
              icon={<MailIcon />}
              title={mailbox.address}
              line={mailbox.kind === "microsoft" ? "Microsoft 365" : "IMAP"}
              actions={
                <Button
                  size="icon-sm"
                  variant="ghost-destructive"
                  aria-label={gt`Remove ${{ address: mailbox.address }}`}
                  onClick={() => void disconnect(mailbox)}
                >
                  <Trash2Icon />
                </Button>
              }
            >
              {mailbox.problem ? (
                <p className="text-xs text-warning-foreground">{mailbox.problem}</p>
              ) : null}
            </Row>
          )),
        ]}
      </VaultSection>
    </div>
  );
}

/** A mail account from Connectors. It is changed and disconnected there. */
function MailAccountRow({
  environmentId,
  account,
}: {
  environmentId: EnvironmentId;
  account: ConnectorAccount;
}) {
  return (
    <Row
      icon={<MailIcon />}
      title={account.identity ?? account.name}
      line={[account.app.name, account.name]
        .filter((text, at, all) => all.indexOf(text) === at)
        .join(" · ")}
      actions={
        <Button size="sm" variant="ghost" render={<Link to="/connectors" />}>
          <T>Open Connectors</T>
        </Button>
      }
    >
      <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <Badge size="sm" variant="secondary">
          <BotsAllowed environmentId={environmentId} botIds={account.botIds} />
        </Badge>
        {account.status === "active" ? null : (
          <Badge size="sm" variant="warning">
            {account.status === "waiting" ? <T>Not signed in yet</T> : <T>Sign in again</T>}
          </Badge>
        )}
      </span>
    </Row>
  );
}

function BotsAllowed({
  environmentId,
  botIds,
}: {
  environmentId: EnvironmentId;
  botIds: VaultItem["botIds"];
}) {
  const names = useBotEntries().flatMap((entry) =>
    entry.environmentId === environmentId && botIds?.includes(entry.bot.id) === true
      ? [entry.bot.name]
      : [],
  );
  return botIds === null ? <T>Every bot</T> : names.join(", ") || <T>No bot</T>;
}

function VaultSection({
  title,
  note,
  addLabel,
  onAdd,
  action,
  search,
  footer,
  empty,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  addLabel: ReactNode;
  onAdd: () => void;
  action?: ReactNode;
  search?: ReactNode;
  footer?: ReactNode;
  empty: ReactNode;
  children: ReadonlyArray<ReactNode>;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {note ? <p className="text-xs text-pretty text-muted-foreground">{note}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {action}
          <Button size="sm" variant="outline" onClick={onAdd}>
            <PlusIcon />
            {addLabel}
          </Button>
        </div>
      </div>
      {search}
      {children.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3.5 py-5 text-center text-sm text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-xl border border-border bg-card">
          {children}
        </ul>
      )}
      {footer}
    </section>
  );
}

export function Row({
  icon,
  title,
  line,
  actions,
  children,
}: {
  icon: ReactNode;
  title: string;
  line: string;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3 px-3.5 py-3">
      <span aria-hidden className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{line}</span>
        {children}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
    </li>
  );
}

function ItemRow({
  environmentId,
  item,
  icon,
  line,
  onEdit,
  onDelete,
}: {
  environmentId: EnvironmentId;
  item: VaultItem;
  icon: ReactNode;
  line: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const gt = useGT();
  const [now] = useState(() => new Date());
  return (
    <Row
      icon={icon}
      title={item.name}
      line={line}
      actions={
        <>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Edit ${{ name: item.name }}`}
            onClick={onEdit}
          >
            <PencilIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost-destructive"
            aria-label={gt`Delete ${{ name: item.name }}`}
            onClick={onDelete}
          >
            <Trash2Icon />
          </Button>
        </>
      }
    >
      <span className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
        <Badge size="sm" variant="secondary">
          <BotsAllowed environmentId={environmentId} botIds={item.botIds} />
        </Badge>
        {item.kind === "login" && item.askFirst ? (
          <Badge size="sm" variant="secondary">
            <T>Asks first</T>
          </Badge>
        ) : null}
        {item.useEmailCode ? (
          <Badge size="sm" variant="secondary">
            <T>Email 2FA</T>
          </Badge>
        ) : null}
        {item.scanInbox ? (
          <Badge size="sm" variant="secondary">
            <T>Scans inbox</T>
          </Badge>
        ) : null}
        {isExpired(item, now) ? (
          <Badge size="sm" variant="warning">
            <T>Expired</T>
          </Badge>
        ) : null}
        {item.lastUsedAt === null ? null : (
          <span>
            <T>Last used</T> <RelativeTime timestamp={item.lastUsedAt} />
          </span>
        )}
      </span>
    </Row>
  );
}
