import { useState, useRef, useEffect, useEffectEvent } from "react";
import { createRoot } from "react-dom/client";
import { initializeGT, GTProvider, useMessages } from "gt-react";
import "@fontsource-variable/inter";
import "./base.css";
import {
  Sidebar,
  SidebarProvider,
  SidebarTrigger,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarFooter,
  SidebarHeader,
  useSidebar,
} from "~/components/ui/sidebar";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import {
  HomeGreeting,
  HomeTabs,
  HomeCard,
  HomeTemplates,
  HomeNewBotCard,
  HomeComposerBox,
  homeCardLinkClass,
  homeCardClass,
} from "~/bots/BotHomeView";
import { BotAvatar, nextAvatar } from "~/bots/BotAvatar";
import {
  SquarePenIcon,
  NetworkIcon,
  SearchIcon,
  PlusIcon,
  Building2Icon,
  MonitorIcon,
  SettingsIcon,
  PlugIcon,
  LogOutIcon,
  MessageCircleIcon,
  TrashIcon,
} from "lucide-react";
import { Organisation, Connectors } from "./Management";
import {
  Heading,
  EditBot,
  Create,
  Setup,
  Preferences,
  Computers,
  Sources,
  selectStyle,
} from "./Setup";
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function decorate(data) {
  const bots = [];
  for (const bot of data.bots || []) bots.push({ ...bot, avatar: bot.avatar || nextAvatar(bots) });
  return { ...data, bots };
}
function MenuItem({ action, active, icon: Icon, children }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton onClick={action} isActive={active} className="cursor-pointer">
        {Icon && <Icon />}
        <span className="truncate">{children}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
function Section({ children, action }) {
  return (
    <div className="mt-3 flex items-center gap-2 px-2 py-2 text-xs font-medium">
      {children}
      <div className="h-px flex-1 bg-border" />
      {action && (
        <button
          type="button"
          aria-label="New bot"
          className="cursor-pointer rounded p-1 hover:bg-accent"
          onClick={action}
        >
          <PlusIcon size={14} />
        </button>
      )}
    </div>
  );
}
function Navigation({ context, chat, openChat, start, signOut }) {
  const { data, page, go, api, run, refresh, admin } = context;
  const { isMobile, open } = useSidebar();
  const ready = !!data.me?.setup;
  return (
    <>
      <Sidebar data-app-sidebar="" resizable aria-label="BotDeck">
        <SidebarHeader>
          <div className="flex h-10 items-center gap-3">
            <SidebarTrigger />
            <img src="/icon.svg" className="size-5" alt="" />
            BotDeck
          </div>
        </SidebarHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-2">
          {(data.space || data.computerOwner) && (
            <select
              aria-label="Switch workspace"
              className={selectStyle + " mb-2 w-full"}
              value={data.space?.id ?? ""}
              onChange={(e) => {
                const workspaceId = e.target.value;
                if (workspaceId === "computer") return location.assign("/bots");
                run(async () => {
                  await api("switch", { workspaceId });
                  await refresh();
                });
              }}
            >
              {!data.space && <option value="">Choose where to work</option>}
              {data.computerOwner && <option value="computer">My BotDeck</option>}
              {data.spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <SidebarMenu>
            {ready && (
              <>
                <MenuItem icon={SquarePenIcon} action={() => start()} active={page === "home"}>
                  New chat
                </MenuItem>
                <MenuItem icon={SearchIcon} action={() => go("search")} active={page === "search"}>
                  Search
                </MenuItem>
                <MenuItem icon={NetworkIcon} action={() => go("bots")} active={page === "bots"}>
                  Bot profiles
                </MenuItem>
                <MenuItem
                  icon={PlugIcon}
                  action={() => go("connections")}
                  active={page === "connections"}
                >
                  Connectors
                </MenuItem>
                {admin && (
                  <MenuItem
                    icon={Building2Icon}
                    action={() => go("organisation")}
                    active={page === "organisation"}
                  >
                    {data.space.kind === "team" ? "Organisation" : "Usage"}
                  </MenuItem>
                )}
              </>
            )}
          </SidebarMenu>
          {ready && (
            <>
              <Section action={admin ? () => go("edit") : null}>Bots</Section>
              {data.bots.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  onClick={() => start(b)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left hover:bg-sidebar-accent"
                >
                  <BotAvatar avatar={b.avatar} size="sm" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">{b.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{b.title}</span>
                  </span>
                </button>
              ))}
              {!!data.chats.length && (
                <>
                  <Section>Chats</Section>
                  <SidebarMenu>
                    {data.chats.map((c) => (
                      <MenuItem
                        key={c.id}
                        icon={MessageCircleIcon}
                        active={page === "home" && chat === c.id}
                        action={() => openChat(c)}
                      >
                        {c.title}
                      </MenuItem>
                    ))}
                  </SidebarMenu>
                </>
              )}
            </>
          )}
        </div>
        <SidebarFooter>
          <div className="flex items-center justify-between">
            {ready && (
              <>
                <Button size="sm" variant="ghost" onClick={() => go("computers")}>
                  <MonitorIcon />
                  Computers
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Preferences"
                  title="Preferences"
                  onClick={() => go("preferences")}
                >
                  <SettingsIcon />
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={signOut}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOutIcon />
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>
      {(isMobile || !open) && (
        <div className="absolute start-2 top-2 z-10 rounded-lg bg-background">
          <SidebarTrigger />
        </div>
      )}
    </>
  );
}
function Chart({ context, parent = null }) {
  const { data, go } = context;
  return data.bots
    .filter((b) => b.parent === parent)
    .map((b) => (
      <div key={b.id}>
        <button
          className="flex w-full cursor-pointer items-center gap-3 rounded-xl p-2 text-left hover:bg-accent"
          onClick={() => go("edit", b)}
        >
          <BotAvatar avatar={b.avatar} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{b.name}</p>
            <p className="truncate text-xs text-muted-foreground">{b.title}</p>
          </div>
          <span className="text-xs text-muted-foreground">
            {context.admin ? "Edit and share" : b.level === "manage" ? "Edit" : "View"}
          </span>
        </button>
        <div className="ms-5 border-s ps-2">
          <Chart context={context} parent={b.id} />
        </div>
      </div>
    ));
}
function Workspace({ data, request, refresh, invite, connections }) {
  const { setOpenMobile } = useSidebar();
  const m = useMessages();
  const [page, setPage] = useState(
    invite
      ? "accept"
      : !data.space
        ? "create"
        : !data.me.setup
          ? "setup"
          : connections
            ? "connections"
            : "home",
  );
  const [source, setSource] = useState(data.me?.source || "");
  const [provider, setProvider] = useState(data.providers[0]?.id);
  const [editing, edit] = useState(null);
  const [profile, select] = useState(null);
  const [direct, setDirect] = useState(false);
  const [chat, setChat] = useState(null);
  const [turns, setTurns] = useState([]);
  const [draft, write] = useState("");
  const [search, filter] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, notify] = useState("");
  const scroll = useRef(null);
  const epoch = useRef(0);
  const admin = !!data.me && data.me.role !== "member";
  const api = (op, body = {}) =>
    request("/api/workspace/" + op, { workspaceId: data.space?.id, ...body });
  const auth = (op, body = {}) => request("/api/auth/" + op, body);
  async function run(fn) {
    notify("");
    try {
      await fn();
    } catch (e) {
      notify(e.message);
    }
  }
  function go(next, bot = null) {
    epoch.current++;
    notify("");
    edit(bot);
    setPage(next);
    setOpenMobile(false);
    scroll.current?.scrollTo(0, 0);
  }
  function start(bot = null, text = "") {
    go("home");
    select(bot?.id || null);
    setDirect(!!bot);
    setChat(null);
    setTurns([]);
    write(text);
  }
  function openChat(c) {
    const ticket = ++epoch.current;
    run(async () => {
      const { turns } = await api("history", { id: c.id });
      if (epoch.current !== ticket) return;
      start({ id: c.profile });
      setDirect(!!c.profile);
      setChat(c.id);
      setTurns(turns.map((turn) => ({ ...turn, key: crypto.randomUUID() })));
    });
  }
  function send() {
    if (!source) {
      notify("Choose a model connection or link a computer first.");
      return;
    }
    if (sending) return;
    const ticket = ++epoch.current;
    setSending(true);
    run(async () => {
      try {
        const { id } = await api("send", { chat, profile, source, text: draft });
        await refresh();
        if (ticket === epoch.current) openChat({ id, profile });
      } finally {
        setSending(false);
      }
    });
  }
  const signOut = () =>
    run(async () => {
      await auth("logout");
      location.replace("/account");
    });
  const context = {
    data,
    page,
    admin,
    api,
    auth,
    run,
    refresh,
    notify,
    go,
    source,
    setSource,
    provider,
    setProvider,
    onAttach: (text) => start(null, text),
  };
  const target = data.bots.find((b) => b.id === profile);
  const canConnect = data.connections?.configured || data.devices?.length;
  const theme = data.me?.theme;
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () =>
      document.documentElement.classList.toggle(
        "dark",
        theme === "dark" || (theme !== "light" && media.matches),
      );
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [theme]);
  const openSearch = useEffectEvent(() => go("search"));
  useEffect(() => {
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k" && data.me?.setup) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [data.me?.setup]);
  useEffect(() => {
    if (page === "home" && chat && turns.length && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [page, chat, turns]);
  const match = (s) => s.toLowerCase().includes(search.toLowerCase());
  const home = (
    <>
      <div className="flex flex-col gap-6">
        {chat ? (
          <>
            <div className="flex items-center justify-between">
              <Heading>{target?.name || "General chat"}</Heading>
              <Button
                variant="ghost"
                aria-label="Delete chat"
                onClick={() => {
                  if (confirm("Delete this private chat?"))
                    run(async () => {
                      await api("deleteChat", { id: chat });
                      await refresh();
                      start();
                    });
                }}
              >
                <TrashIcon />
              </Button>
            </div>
            {turns.map((t) => (
              <div key={t.key} className="flex flex-col gap-5 whitespace-pre-wrap wrap-anywhere">
                <div className="max-w-[85%] self-end rounded-2xl bg-muted px-4 py-3">
                  {t.question}
                </div>
                <p className="font-reading text-lg leading-relaxed">{t.reply}</p>
              </div>
            ))}
          </>
        ) : (
          <>
            <HomeGreeting />
            <HomeTabs
              direct={direct}
              onChange={(value) => {
                setDirect(value);
                select(value ? data.bots[0]?.id : null);
              }}
            />
            {direct && (
              <select
                aria-label="Message a bot"
                className={selectStyle + " self-center"}
                value={profile || ""}
                onChange={(e) => select(e.target.value)}
              >
                {!data.bots.length && <option>No bots available</option>}
                {data.bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
        <HomeComposerBox
          name={target?.name || "BotDeck"}
          value={draft}
          onChange={write}
          onSend={send}
          controls={
            canConnect ? (
              <Sources value={source} onChange={setSource} data={data} />
            ) : (
              <Button size="sm" variant="outline" onClick={() => go("setup")}>
                Connect a model
              </Button>
            )
          }
          sending={sending}
          disabledReason={direct && !target ? "Choose a bot first" : null}
          error={null}
        />
        {sending && (
          <p role="status" className="text-sm text-muted-foreground">
            Waiting for a reply…
          </p>
        )}
      </div>
      {!chat && (
        <>
          <ul className="flex flex-wrap justify-center gap-2.5">
            {data.bots.map((bot) => (
              <li className={homeCardClass} key={bot.id}>
                <button
                  type="button"
                  onClick={() => start(bot, draft)}
                  className={homeCardLinkClass + " w-full cursor-pointer"}
                >
                  <HomeCard {...bot} />
                </button>
              </li>
            ))}
            {admin && <HomeNewBotCard onClick={() => go("edit")} />}
          </ul>
          {admin && (
            <HomeTemplates
              onPick={(t) =>
                go("edit", { name: t.name, title: m(t.title), brief: t.brief, avatar: t.avatar })
              }
            />
          )}
        </>
      )}
    </>
  );
  return (
    <>
      <Navigation {...{ context, chat, openChat, start, signOut }} />
      <div ref={scroll} className="h-dvh min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-[45rem] flex-col gap-10 px-4 pt-12 pb-16 sm:px-6 sm:pt-20">
          {page === "accept" ? (
            <>
              <Heading>Join a workspace</Heading>
              <p>Accept this invitation as {data.user.email}?</p>
              <Button
                onClick={() =>
                  run(async () => {
                    await auth("accept", { invite });
                    location.replace("/account");
                  })
                }
              >
                Accept invitation
              </Button>
              <Button variant="outline" onClick={signOut}>
                Sign out
              </Button>
            </>
          ) : page === "create" ? (
            <Create {...context} />
          ) : page === "setup" ? (
            <Setup context={context} />
          ) : page === "connections" ? (
            <Connectors {...context} />
          ) : page === "organisation" && admin ? (
            <Organisation {...context} />
          ) : page === "computers" ? (
            <Computers {...context} />
          ) : page === "preferences" ? (
            <Preferences {...context} />
          ) : page === "edit" ? (
            <EditBot
              key={editing?.id || "new"}
              context={context}
              initial={editing || {}}
              onSave={() => go("bots")}
            />
          ) : page === "bots" ? (
            <>
              <div className="flex items-center justify-between">
                <Heading>Bot profiles</Heading>
                {admin && (
                  <Button onClick={() => go("edit")}>
                    <PlusIcon />
                    New bot
                  </Button>
                )}
              </div>
              <div>
                <Chart context={context} />
              </div>
            </>
          ) : page === "search" ? (
            <>
              <Heading>Search</Heading>
              <Input
                autoFocus
                value={search}
                onChange={(e) => filter(e.target.value)}
                placeholder="Find bots and private chats"
              />
              <div className="flex flex-col items-start gap-1">
                {data.bots
                  .filter((b) => match(b.name + " " + b.title))
                  .map((b) => (
                    <Button key={b.id} variant="ghost" onClick={() => start(b)}>
                      <BotAvatar size="xs" avatar={b.avatar} />
                      {b.name}
                    </Button>
                  ))}
                {data.chats
                  .filter((c) => match(c.title))
                  .map((c) => (
                    <Button key={c.id} variant="ghost" onClick={() => openChat(c)}>
                      <MessageCircleIcon />
                      {c.title}
                    </Button>
                  ))}
              </div>
            </>
          ) : (
            home
          )}
        </div>
      </div>
      {notice && (
        <button
          className="fixed bottom-3 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-xl border bg-popover px-4 py-3 text-sm shadow-md"
          role="alert"
          onClick={() => notify("")}
        >
          {notice} ×
        </button>
      )}
    </>
  );
}
function App({ initial, request, ...props }) {
  const [data, set] = useState(() => decorate(initial));
  async function refresh() {
    const next = await request("/api/state");
    if (next.user?.id !== initial.user.id) {
      location.reload();
      throw Error("Sign in again.");
    }
    set(decorate(next));
    return next;
  }
  return (
    <SidebarProvider storageKey="botdeck-team-sidebar" style={{ "--sidebar-width": "21rem" }}>
      <Workspace
        key={data.space?.id || "new"}
        data={data}
        request={request}
        refresh={refresh}
        {...props}
      />
    </SidebarProvider>
  );
}
export async function mount(root, props) {
  const { initial, connections, request } = props;
  if (connections && initial.space) {
    for (const { provider, scope, status } of initial.connections.connectors) {
      if (status === "pending" && (scope === "personal" || initial.me.role !== "member"))
        await request("/api/workspace/refresh", {
          workspaceId: initial.space.id,
          provider,
          scope,
        }).catch(() => {});
    }
    props.initial = await request("/api/state");
  }
  createRoot(root).render(
    <GTProvider>
      <App {...props} />
    </GTProvider>,
  );
}
