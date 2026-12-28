import { useState } from "react";
import { T, Var, useGT } from "gt-react";
import {
  Building2Icon,
  ChartNoAxesColumnIcon,
  CopyIcon,
  CreditCardIcon,
  FolderIcon,
  HistoryIcon,
  LinkIcon,
  MailIcon,
  MessageSquarePlusIcon,
  PlugIcon,
  UsersIcon,
} from "lucide-react";
import { Button } from "../../../../apps/web/src/components/ui/button";
import { Input } from "../../../../apps/web/src/components/ui/input";
import { Badge } from "../../../../apps/web/src/components/ui/badge";
import { SettingsGroup } from "../../../../apps/web/src/components/settings/SettingsGroup";
import { ITEM_ROW_CLASSNAME } from "../../../../apps/web/src/components/settings/itemRows";

const description = "text-xs leading-normal text-muted-foreground";
const controls = "flex flex-wrap items-center gap-2";
const number = new Intl.NumberFormat("en-GB");
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

// Email subjects may repeat, and activity entries have no public ID.
function keyed(items) {
  const counts = new Map();
  return items.map((item) => {
    const value = JSON.stringify(item);
    const count = counts.get(value) ?? 0;
    counts.set(value, count + 1);
    return { key: value + "/" + count, item };
  });
}

function Section({ icon: Icon, title, detail, children }) {
  return (
    <section className="min-w-0 space-y-2.5">
      <div className="space-y-1 px-3 sm:px-4">
        <h2 className="flex min-h-7 items-center gap-2 text-base font-semibold text-foreground">
          <Icon className="size-4 text-muted-foreground" />
          {title}
        </h2>
        {detail && <p className={description}>{detail}</p>}
      </div>
      <SettingsGroup>{children}</SettingsGroup>
    </section>
  );
}

function Row({ title, detail, actions, children }) {
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-44 space-y-1 [overflow-wrap:anywhere]">
          <h3 className="text-sm font-medium">{title}</h3>
          <div className={description}>{detail}</div>
        </div>
        {actions && <div className={controls}>{actions}</div>}
      </div>
      {children}
    </div>
  );
}

function useAction(notify) {
  const [busy, setBusy] = useState(false);
  async function perform(task) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } catch (error) {
      notify(error.message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, perform };
}

export function Budget(props) {
  return <BudgetSettings key={props.data.space.id} {...props} />;
}

function BudgetSettings({ data, api, refresh, notify }) {
  const gt = useGT();
  const { busy, perform } = useAction(notify);
  const c = data.connections;
  const month = new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(c.month + "-01T00:00:00Z"));
  function save(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    perform(async () => {
      await api("configure", {
        budgetUsd: Number(fields.get("budgetUsd")),
        key: fields.get("key").trim() || undefined,
      });
      form.elements.namedItem("key").value = "";
      await refresh();
      notify(gt`Workspace API settings saved.`);
    });
  }
  function remove() {
    if (!window.confirm(gt`Remove the API key and stop workspace API access for everyone?`)) return;
    perform(async () => {
      await api("configure", { remove: true });
      if (data.me.source === "company") await api("settings", { source: "" });
      await refresh();
      notify(gt`Workspace API key removed.`);
    });
  }
  return (
    <Section
      icon={CreditCardIcon}
      title={gt`Workspace API`}
      detail={gt`This limit covers the workspace key only. Personal subscriptions are separate.`}
    >
      <div className={ITEM_ROW_CLASSNAME}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-medium">{c.model}</span>
          <span className={description}>{month} UTC</span>
        </div>
        <div className="mt-3 text-sm tabular-nums">
          <T>
            <strong>
              <Var>{`$${c.spentUsd.toFixed(4)}`}</Var>
            </strong>{" "}
            of <Var>{`$${c.budgetUsd.toFixed(2)}`}</Var>
          </T>
        </div>
        <progress
          aria-label={gt`Monthly API usage`}
          className="my-2 block h-1.5 w-full overflow-hidden rounded-full accent-primary"
          value={c.spentUsd}
          max={c.budgetUsd || 1}
        />
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>
            <T>Requests</T> · {number.format(c.requests)}
          </span>
          <span>
            <T>Input tokens</T> · {number.format(c.inputTokens)}
          </span>
          <span>
            <T>Output tokens</T> · {number.format(c.outputTokens)}
          </span>
          <span>
            <T>Reserved</T> · ${c.heldUsd.toFixed(4)}
          </span>
        </div>
      </div>
      {data.me.role !== "member" &&
        (c.available ? (
          <form
            key={c.configured + "/" + c.budgetUsd}
            onSubmit={save}
            className={ITEM_ROW_CLASSNAME}
          >
            <div className="flex flex-wrap gap-3 text-sm font-medium">
              <label className="grid min-w-0 flex-1 basis-56 gap-1.5">
                {c.configured ? gt`Replace OpenAI API key (optional)` : gt`OpenAI API key`}
                <Input type="password" autoComplete="off" name="key" required={!c.configured} />
              </label>
              <label className="grid min-w-0 grow basis-36 gap-1.5">
                <T>Monthly limit (USD)</T>
                <Input
                  name="budgetUsd"
                  type="number"
                  min="0"
                  max="1000000"
                  step="0.01"
                  required
                  defaultValue={c.budgetUsd}
                />
              </label>
            </div>
            <p className="my-3 text-xs text-muted-foreground">
              <T>
                Each reply needs enough budget to cover its maximum cost. Set the limit to zero to
                pause new requests.
              </T>
            </p>
            <div className={controls}>
              <Button type="submit" size="sm" disabled={busy}>
                <T>Save settings</T>
              </Button>
              {c.configured && (
                <Button size="sm" variant="destructive-outline" disabled={busy} onClick={remove}>
                  <T>Remove key</T>
                </Button>
              )}
            </div>
          </form>
        ) : (
          <div className={ITEM_ROW_CLASSNAME}>
            <p className={description}>
              <T>The host has not enabled API key storage.</T>
            </p>
          </div>
        ))}
    </Section>
  );
}

const apps = {
  outlook: ["Microsoft Outlook", MailIcon],
  gmail: ["Gmail", MailIcon],
  microsoft_teams: ["Microsoft Teams", UsersIcon],
  share_point: ["SharePoint", FolderIcon],
  hubspot: ["HubSpot", Building2Icon],
};

function Connector({ connector, data, api, refresh, notify, onAttach }) {
  const gt = useGT();
  const { busy, perform } = useAction(notify);
  const [items, setItems] = useState(null);
  const { status, provider, scope, available } = connector;
  const [name, Icon] = apps[provider] ?? [provider, PlugIcon];
  const canManage = scope === "personal" || data.me.role !== "member";
  const labels = {
    disconnected: gt`Not connected`,
    pending: gt`Waiting for sign-in`,
    expired: gt`Expired`,
    revoking: gt`Revocation pending`,
    active: gt`Connected`,
  };
  const content = {
    outlook: gt`Email subjects`,
    gmail: gt`Email subjects`,
    microsoft_teams: gt`Teams`,
    share_point: gt`Followed sites`,
    hubspot: gt`Company names`,
  };
  function act(op) {
    if (op === "disconnect" && !window.confirm(gt`Disconnect this account and request revocation?`))
      return;
    perform(async () => {
      setItems(null);
      try {
        const result = await api(op, { provider, scope });
        if (op === "connect") return window.location.assign(result.url);
        if (op === "read") setItems(result.items);
      } finally {
        if (op !== "connect") await refresh();
      }
    });
  }
  return (
    <Row
      title={
        <span className="flex items-center gap-2">
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          {name}
        </span>
      }
      detail={
        <div className="flex flex-wrap items-center gap-2">
          {available && status === "active" ? (
            <Badge variant="success">{labels.active}</Badge>
          ) : available ? (
            labels[status]
          ) : (
            gt`Not configured`
          )}
          {available && <span>· {content[provider]}</span>}
        </div>
      }
      actions={
        <>
          {available && status === "active" && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => (items ? setItems(null) : act("read"))}
            >
              {items ? gt`Hide results` : gt`View recent`}
            </Button>
          )}
          {available && canManage && status === "disconnected" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("connect")}>
              <T>Connect</T>
            </Button>
          )}
          {available && canManage && status === "pending" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("refresh")}>
              <T>Check connection</T>
            </Button>
          )}
          {canManage && status !== "disconnected" && (
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={busy}
              onClick={() => act("disconnect")}
            >
              {status === "revoking" ? gt`Retry disconnect` : gt`Disconnect`}
            </Button>
          )}
        </>
      }
    >
      {items && status === "active" && available && (
        <div className="mt-3 space-y-3 rounded-lg bg-muted/50 p-3 text-sm">
          {items.length ? (
            <>
              <ul className="list-disc space-y-1 ps-4 [overflow-wrap:anywhere]">
                {keyed(items).map(({ item, key }) => (
                  <li key={key}>{item}</li>
                ))}
              </ul>
              <Button
                size="sm"
                variant="outline"
                onClick={() => perform(() => onAttach(items.join("\n")))}
              >
                <MessageSquarePlusIcon />
                <T>Add to new chat</T>
              </Button>
            </>
          ) : (
            <T>Nothing found</T>
          )}
        </div>
      )}
    </Row>
  );
}

export function Connectors(props) {
  const gt = useGT();
  const { data } = props;
  return (
    <div className="min-w-0 space-y-8">
      <div className="space-y-1 px-3 sm:px-4">
        <h1 className="text-xl font-semibold">
          <T>Connectors</T>
        </h1>
        <p className={description}>
          <T>
            Sign in through Composio. Preview up to five items and choose what to include in a new
            chat.
          </T>
        </p>
      </div>
      {(data.space.kind === "team" ? ["personal", "company"] : ["personal"]).map((scope) => (
        <Section
          key={scope}
          icon={scope === "personal" ? PlugIcon : Building2Icon}
          title={scope === "personal" ? gt`My apps` : gt`Company apps`}
          detail={
            scope === "personal"
              ? gt`Only you can use these connections.`
              : gt`Everyone in this organisation can read these results. Only connect accounts approved for the whole team.`
          }
        >
          {data.connections.connectors
            .filter((c) => c.scope === scope)
            .map((c) => (
              <Connector
                key={data.space.id + "/" + data.user.id + "/" + c.provider}
                connector={c}
                {...props}
              />
            ))}
        </Section>
      ))}
    </div>
  );
}

function People({ data, api, refresh, notify }) {
  const gt = useGT();
  const { busy, perform } = useAction(notify);
  const [invitation, setInvitation] = useState(null);
  const owner = data.me.role === "owner";
  const roles = { owner: gt`Owner`, admin: gt`Admin`, member: gt`Member` };
  function update(member, role) {
    const email = member.email;
    const question =
      role === "remove"
        ? gt`Remove ${{ email }} from this workspace?`
        : role === "admin"
          ? gt`Give ${{ email }} access to all bot profiles, shared apps and billing?`
          : gt`Remove administrator access for ${{ email }}?`;
    if (!window.confirm(question)) return;
    perform(async () => {
      await api("member", { id: member.id, role });
      await refresh();
    });
  }
  function invite(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const email = new FormData(form).get("email").trim();
    perform(async () => {
      const result = await api("invite", { email });
      setInvitation({ email, url: location.origin + "/account#invite=" + result.invite });
      form.reset();
      await refresh();
    });
  }
  function cancel(invite) {
    perform(async () => {
      await api("cancel", { id: invite.id });
      if (invitation?.email.toLowerCase() === invite.email.toLowerCase()) setInvitation(null);
      await refresh();
    });
  }
  function copy() {
    perform(async () => {
      await navigator.clipboard.writeText(invitation.url);
      notify(gt`Invitation copied.`);
    });
  }
  return (
    <>
      <Section
        title={gt`People`}
        icon={UsersIcon}
        detail={gt`Admins manage all bots, invitations, shared apps and the API budget. Chats remain private.`}
      >
        {data.members.map((m) => (
          <Row
            key={m.id}
            title={
              <span className="flex flex-wrap items-center gap-2">
                <span className="min-w-0">{m.email}</span>
                <Badge variant="secondary">{roles[m.role]}</Badge>
              </span>
            }
            detail={
              <>
                <T>Replies in 30 days</T> · {number.format(m.replies)} · <T>Last seen</T>{" "}
                {date.format(m.seen)}
              </>
            }
            actions={
              m.id !== data.user.id &&
              m.role !== "owner" && (
                <>
                  {owner && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => update(m, m.role === "admin" ? "member" : "admin")}
                    >
                      {m.role === "admin" ? gt`Make member` : gt`Make admin`}
                    </Button>
                  )}
                  {(owner || m.role === "member") && (
                    <Button
                      size="sm"
                      variant="ghost-destructive"
                      disabled={busy}
                      onClick={() => update(m, "remove")}
                    >
                      <T>Remove</T>
                    </Button>
                  )}
                </>
              )
            }
          />
        ))}
      </Section>
      <Section
        icon={LinkIcon}
        title={gt`Invitations`}
        detail={gt`Create a private link and send it to your colleague. It works once and expires in seven days.`}
      >
        <form onSubmit={invite} className={ITEM_ROW_CLASSNAME}>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 flex-1 basis-48 gap-1.5 text-sm font-medium">
              <T>Email address</T>
              <Input
                type="email"
                name="email"
                autoComplete="off"
                maxLength={254}
                required
                placeholder="colleague@example.com"
              />
            </label>
            <Button type="submit" disabled={busy}>
              <LinkIcon />
              <T>Create invitation</T>
            </Button>
          </div>
          {invitation && (
            <div className="mt-3 space-y-2 rounded-lg bg-muted/50 p-3" role="status">
              <p className="text-sm [overflow-wrap:anywhere]">
                <T>
                  Send this link privately to{" "}
                  <strong>
                    <Var>{invitation.email}</Var>
                  </strong>
                  .
                </T>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 basis-44">
                  <Input
                    readOnly
                    aria-label={gt`Invitation link`}
                    value={invitation.url}
                    onFocus={(event) => event.target.select()}
                  />
                </div>
                <Button size="sm" variant="outline" disabled={busy} onClick={copy}>
                  <CopyIcon />
                  <T>Copy link</T>
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setInvitation(null)}>
                  <T>Hide</T>
                </Button>
              </div>
            </div>
          )}
        </form>
        {data.invites.map((x) => (
          <Row
            key={x.id}
            title={x.email}
            detail={
              <T>
                Expires <Var>{date.format(x.expires)}</Var>
              </T>
            }
            actions={
              <Button
                size="sm"
                variant="ghost-destructive"
                disabled={busy}
                onClick={() => cancel(x)}
              >
                <T>Revoke</T>
              </Button>
            }
          />
        ))}
      </Section>
    </>
  );
}

export function Organisation(props) {
  const gt = useGT();
  const { data } = props;
  const [now] = useState(() => Date.now());
  const team = data.space.kind === "team";
  if (!data.members)
    return (
      <p className={description}>
        <T>Only administrators can manage this workspace.</T>
      </p>
    );
  const stats = [
    [gt`Members`, data.members.length],
    [gt`Active in 7 days`, data.members.filter((m) => now - m.seen < 7 * 86400000).length],
    [gt`Replies in 30 days`, data.members.reduce((n, m) => n + m.replies, 0)],
  ];
  return (
    <div className="min-w-0 space-y-8">
      <div className="space-y-4">
        <h1 className="flex items-center gap-2 px-3 text-xl font-semibold sm:px-4">
          <ChartNoAxesColumnIcon className="size-5 text-muted-foreground" />
          {team ? gt`Organisation` : gt`Usage`}
        </h1>
        <SettingsGroup divided={false}>
          <dl className="grid grid-cols-3 divide-x divide-border/50 py-3">
            {stats.map(([label, value]) => (
              <div
                key={label}
                className="flex min-w-0 flex-col-reverse justify-end gap-1 px-3 sm:px-4"
              >
                <dt className={description}>{label}</dt>
                <dd className="text-lg font-semibold tabular-nums sm:text-xl">
                  {number.format(value)}
                </dd>
              </div>
            ))}
          </dl>
        </SettingsGroup>
      </div>
      {team && <People key={data.space.id + data.user.id} {...props} />}
      <Budget {...props} />
      <Section
        icon={HistoryIcon}
        title={gt`Recent activity`}
        detail={gt`The latest 100 events. Message contents stay private.`}
      >
        {keyed(data.activity).map(({ item, key }) => (
          <Row
            key={key}
            title={item.event}
            detail={item.email}
            actions={
              <time
                className="text-xs text-muted-foreground tabular-nums"
                dateTime={new Date(item.time).toISOString()}
              >
                {date.format(item.time)}
              </time>
            }
          />
        ))}
        {!data.activity.length && (
          <div className={ITEM_ROW_CLASSNAME}>
            <T>No activity yet.</T>
          </div>
        )}
      </Section>
    </div>
  );
}
