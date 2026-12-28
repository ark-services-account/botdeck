import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { BotAvatar, BotAvatarPicker, nextAvatar } from "~/bots/BotAvatar";
import { MonitorIcon, UsersIcon, UserRoundIcon, ChevronRightIcon } from "lucide-react";
import { Budget } from "./Management";
export const selectStyle =
  "min-w-0 max-w-full cursor-pointer rounded-lg border border-input bg-card px-2 py-1 text-sm text-foreground shadow-xs";
const stack = "flex flex-col gap-4 text-sm";
const field = "flex flex-col gap-1.5 text-sm font-medium";
const hint = "text-sm text-muted-foreground";
export function Heading({ children }) {
  return <h2 className="font-reading text-2xl">{children}</h2>;
}
export function Sources({ data, value, onChange }) {
  return (
    <select
      aria-label="Model connection"
      className={selectStyle}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Choose a connection</option>
      {data.connections.configured && (
        <option value="company">{data.connections.model} · Workspace API</option>
      )}
      {data.devices.map((d) => (
        <option key={d.id} value={d.id}>
          {data.providers.find((p) => p.id === d.provider)?.name} · {d.name}
          {d.online ? "" : " (offline)"}
        </option>
      ))}
    </select>
  );
}
export function Create({ run, api, refresh, go, data }) {
  const [kind, set] = useState("personal");
  return (
    <form
      className={stack}
      onSubmit={(e) => {
        e.preventDefault();
        const name = new FormData(e.currentTarget).get("name");
        run(async () => {
          await api("create", { kind, name });
          await refresh();
          go("setup");
        });
      }}
    >
      <Heading>Are you setting up for individual use or team/organisation use?</Heading>
      <div className="flex flex-wrap gap-2">
        {[
          ["personal", "Individual", UserRoundIcon],
          ["team", "Team or organisation", UsersIcon],
        ].map(([id, label, Icon]) => (
          <Button
            key={id}
            aria-pressed={kind === id}
            variant={kind === id ? "default" : "outline"}
            onClick={() => set(id)}
          >
            <Icon />
            {label}
          </Button>
        ))}
      </div>
      <label className={field}>
        {kind === "team" ? "Organisation name" : "Workspace name"}
        <Input
          key={kind}
          name="name"
          defaultValue={kind === "personal" ? "My workspace" : ""}
          required
          maxLength={80}
        />
      </label>
      <div className="flex justify-end gap-2">
        {data.space && (
          <Button variant="ghost" onClick={() => go("home")}>
            Cancel
          </Button>
        )}
        <Button type="submit">
          Create workspace <ChevronRightIcon />
        </Button>
      </div>
    </form>
  );
}
export function EditBot({ context, initial = {}, onSave }) {
  const { data, api, refresh, notify, run, go, admin } = context;
  const [name, setName] = useState(initial.name || "");
  const [title, setTitle] = useState(initial.title || "");
  const [brief, setBrief] = useState(initial.brief || "");
  const [avatar, setAvatar] = useState(() => initial.avatar || nextAvatar(data.bots));
  const id = initial.id;
  const editable = admin || initial.level === "manage";
  const save = (e) => {
    e.preventDefault();
    const parent = new FormData(e.currentTarget).get("parent");
    run(async () => {
      await api("saveBot", { id, name, title, brief, parent, avatar });
      await refresh();
      notify("Bot saved.");
      onSave();
    });
  };
  async function importFile(file) {
    if (!file) return;
    if (file.size > 128000) throw Error("Choose a file smaller than 128 KB.");
    const text = await file.text();
    const obj = file.name.endsWith(".json") ? JSON.parse(text) : { brief: text };
    const instructions = obj?.brief || obj?.instructions || obj?.systemPrompt;
    if (typeof instructions !== "string" || !instructions.trim() || instructions.length > 6000)
      throw Error("Choose a brief between 1 and 6,000 characters.");
    setName(String(obj.name || file.name.replace(/\.[^.]+$/, "")).slice(0, 64));
    setTitle(String(obj.title || "").slice(0, 100));
    setBrief(instructions);
    notify("Review these instructions before saving.");
  }
  function download() {
    const link = document.createElement("a");
    link.download = "bot-profile.json";
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify({ name, title, brief }, null, 2)], { type: "application/json" }),
    );
    link.click();
    URL.revokeObjectURL(link.href);
  }
  return (
    <div className={stack}>
      <form className={stack} onSubmit={save}>
        <div className="flex items-center gap-3">
          <BotAvatar size="lg" avatar={avatar} />
          <Heading>{id ? initial.name : "New bot"}</Heading>
        </div>
        {editable ? (
          <>
            <details>
              <summary className="cursor-pointer text-muted-foreground">Change avatar</summary>
              <BotAvatarPicker value={avatar} onChange={setAvatar} />
            </details>
            {!id && (
              <label className={field}>
                Import instructions from JSON, Markdown or text
                <input
                  className="text-xs file:mr-2 file:rounded-md file:border file:px-2 file:py-1"
                  type="file"
                  accept=".md,.txt,.json"
                  onChange={(e) => run(() => importFile(e.target.files[0]))}
                />
              </label>
            )}
            <label className={field}>
              Name
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={64}
              />
            </label>
            <label className={field}>
              Role
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} />
            </label>
            <label className={field}>
              Brief
              <Textarea
                rows={5}
                required
                maxLength={6000}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="What should this bot do? Leave out private details."
              />
            </label>
            {admin && data.bots.length > 0 && (
              <label className={field}>
                Reports to
                <select className={selectStyle} name="parent" defaultValue={initial.parent || ""}>
                  <option value="">No one</option>
                  {data.bots
                    .filter((b) => b.id !== id)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <div>
              <Button type="submit">{id ? "Save changes" : "Create bot"}</Button>
            </div>
          </>
        ) : (
          <p className="whitespace-pre-wrap">{brief}</p>
        )}
      </form>
      {id && admin && data.space.kind === "team" && (
        <section className={stack}>
          <Heading>Who has access?</Heading>
          <p className={hint}>
            Managers can edit this profile for everyone. Chat history and credentials stay private.
            Branch changes apply to current sub-bots.
          </p>
          {data.members
            .filter((m) => m.role === "member")
            .map((m) => (
              <form
                key={m.id}
                className="flex flex-wrap items-center gap-3 border-t pt-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  run(async () => {
                    await api("grant", {
                      id,
                      user: m.id,
                      level: f.get("level"),
                      branch: f.has("branch"),
                    });
                    await refresh();
                    notify("Access updated.");
                  });
                }}
              >
                <span className="min-w-0 flex-1 truncate">{m.email}</span>
                <select
                  className={selectStyle}
                  aria-label="Bot access"
                  name="level"
                  defaultValue={
                    data.grants.find((g) => g.profile === id && g.user === m.id)?.level || "none"
                  }
                >
                  <option value="none">No access</option>
                  <option value="chat">Chat</option>
                  <option value="manage">Manage</option>
                </select>
                <label>
                  <input type="checkbox" name="branch" /> Whole branch
                </label>
                <Button type="submit" variant="outline">
                  Apply
                </Button>
              </form>
            ))}
          <div>
            <Button variant="outline" onClick={() => go("organisation")}>
              Manage people
            </Button>
          </div>
        </section>
      )}
      {id && (
        <div className="flex gap-2">
          <Button variant="outline" onClick={download}>
            Export profile
          </Button>
          {admin && (
            <Button
              variant="destructive-outline"
              onClick={() => {
                if (confirm("Delete this profile? Its chats will no longer be available."))
                  run(async () => {
                    await api("deleteBot", { id });
                    await refresh();
                    go("bots");
                  });
              }}
            >
              Delete bot
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
export function Computers({
  data,
  source,
  setSource,
  api,
  refresh,
  notify,
  run,
  provider,
  setProvider,
}) {
  const [os, setOs] = useState(
    /Win/.test(navigator.platform) ? "Windows" : /Mac/.test(navigator.platform) ? "macOS" : "Linux",
  );
  const [pair, setPair] = useState(null);
  const p = data.providers.find((x) => x.id === provider);
  return (
    <div className={stack}>
      <Heading>Link a computer</Heading>
      <p className={hint}>
        Sign in locally and confirm each request in your terminal. Your subscription credentials
        stay on the computer.
      </p>
      {data.devices.map((d) => (
        <div key={d.id} className="flex items-center gap-2 border-b pb-2">
          <MonitorIcon size={16} />
          <span className="flex-1">
            {d.name} · {d.provider} · {d.online ? "Online" : "Offline"}
          </span>
          <Button
            variant="outline"
            onClick={() =>
              run(async () => {
                if (confirm("Unlink this computer?")) {
                  await api("unpair", { id: d.id });
                  if (source === d.id) {
                    setSource("");
                    await api("settings", { source: "" });
                  }
                  await refresh();
                }
              })
            }
          >
            Unlink
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {["Windows", "macOS", "Linux"].map((s) => (
          <Button
            key={s}
            variant={s === os ? "default" : "outline"}
            aria-pressed={s === os}
            onClick={() => setOs(s)}
          >
            {s}
          </Button>
        ))}
      </div>
      <select
        aria-label="Subscription"
        className={selectStyle}
        value={provider}
        onChange={(e) => {
          setProvider(e.target.value);
          setPair(null);
        }}
      >
        {data.providers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <ol className="list-decimal space-y-4 pl-5">
        <li>
          Install{" "}
          <a
            className="underline"
            href="https://nodejs.org/en/download"
            target="_blank"
            rel="noreferrer"
          >
            Node.js 26
          </a>{" "}
          and {p.name}. Open{" "}
          {os === "Windows"
            ? "PowerShell"
            : os === "macOS"
              ? "Terminal in Applications → Utilities"
              : "a terminal (Ctrl + Alt + T)"}{" "}
          and sign in.<pre className="mt-2 rounded-lg bg-muted p-3">{p.login}</pre>
        </li>
        <li>
          <a className="underline" href="/companion.mjs" download>
            Download the companion
          </a>{" "}
          to Downloads and run
          <pre className="mt-2 rounded-lg bg-muted p-3 whitespace-pre-wrap break-all">
            {[
              os === "Windows" ? 'Set-Location "$HOME\\Downloads"' : 'cd "$HOME/Downloads"',
              "node ./companion.mjs " + location.origin,
            ].join("\n")}
          </pre>
        </li>
        <li>
          Enter the code in the terminal. Keep it open while chatting.
          {pair && (
            <p className="my-2 font-mono">
              {pair.code} · expires {new Date(pair.expires).toLocaleTimeString()}
            </p>
          )}
        </li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => run(async () => setPair(await api("pair", { provider })))}
        >
          {pair ? "New code" : "Get a link code"}
        </Button>
        <Button
          onClick={() =>
            run(async () => {
              const state = await refresh();
              const d = state.devices.findLast((x) => x.provider === provider && x.online);
              if (!d)
                throw Error("No connection yet. Check the code and keep the companion running.");
              await api("settings", { source: d.id });
              setSource(d.id);
              setPair(null);
              notify("Connected to " + d.name);
            })
          }
        >
          Check connection
        </Button>
      </div>
    </div>
  );
}
export function Preferences({
  data,
  source,
  setSource,
  api,
  auth,
  run,
  refresh,
  go,
  notify,
  setup = false,
}) {
  return (
    <div className={stack}>
      <Heading>Preferences</Heading>
      <form
        id="preferences"
        className={stack}
        onSubmit={(e) => {
          e.preventDefault();
          const fields = Object.fromEntries(new FormData(e.currentTarget));
          run(async () => {
            await api("settings", { ...fields, source });
            await refresh();
            notify("Preferences saved.");
          });
        }}
      >
        <label className={field}>
          How should bots reply?
          <Textarea name="preference" rows={4} maxLength={600} defaultValue={data.me.preference} />
        </label>
        <label className={field}>
          Appearance
          <select name="theme" className={selectStyle} defaultValue={data.me.theme}>
            <option value="system">Match this device</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        {!setup && (
          <>
            <label className={field}>
              Default model
              <Sources data={data} value={source} onChange={setSource} />
            </label>
            <div>
              <Button type="submit">Save preferences</Button>
            </div>
          </>
        )}
      </form>
      {!setup && (
        <>
          <Heading>Account</Heading>
          <p>{data.user.email}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => go("setup")}>
              Run setup again
            </Button>
            <Button variant="outline" onClick={() => go("create")}>
              New workspace
            </Button>
          </div>
          {data.method === "password" && (
            <details>
              <summary className="cursor-pointer">Change password</summary>
              <form
                className={stack}
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  run(async () => {
                    await auth("password", Object.fromEntries(new FormData(form)));
                    form.reset();
                    notify("Password changed.");
                  });
                }}
              >
                <label>
                  Current password
                  <Input
                    type="password"
                    required
                    name="currentPassword"
                    autoComplete="current-password"
                  />
                </label>
                <label>
                  New password, 15 characters or more
                  <Input
                    type="password"
                    required
                    minLength={15}
                    maxLength={256}
                    name="password"
                    autoComplete="new-password"
                  />
                </label>
                <Button type="submit">Change password</Button>
              </form>
            </details>
          )}
        </>
      )}
    </div>
  );
}
export function Setup({ context }) {
  const [step, setStep] = useState(0);
  const { data, run, admin, api, refresh, go, source, provider, setProvider, setSource } = context;
  function advance(finish) {
    const form = document.querySelector("#preferences");
    run(async () => {
      await api("settings", {
        ...(form ? Object.fromEntries(new FormData(form)) : {}),
        source,
        finish,
      });
      await refresh();
      if (finish) go("home");
      else setStep(step + 1);
    });
  }
  return (
    <div className={stack}>
      <div className="flex gap-2 text-xs">
        {["Models", "Preferences", "Import", "Computer"].map((name, i) => (
          <div
            className={
              "flex-1 border-t-2 pt-2 " + (step >= i ? "border-primary" : "text-muted-foreground")
            }
            key={name}
          >
            {name}
          </div>
        ))}
      </div>
      {step === 0 ? (
        <>
          <Heading>Connect your models</Heading>
          <p className={hint}>
            Choose your subscription. You’ll sign in on your own computer in the last step.
          </p>
          <div className="flex gap-2 flex-wrap">
            {data.providers.map((p) => (
              <Button
                key={p.id}
                variant={provider === p.id ? "default" : "outline"}
                aria-pressed={provider === p.id}
                onClick={() => setProvider(p.id)}
              >
                {p.name}
              </Button>
            ))}
          </div>
          {(data.connections.configured || data.devices.length > 0) && (
            <Sources data={data} value={source} onChange={setSource} />
          )}
          {admin && (
            <details>
              <summary className="cursor-pointer">Use a workspace API key instead</summary>
              <Budget {...context} />
            </details>
          )}
        </>
      ) : step === 1 ? (
        <Preferences {...context} setup />
      ) : step === 2 ? (
        admin ? (
          <EditBot context={context} onSave={() => setStep(3)} />
        ) : (
          <p>
            Your admin can share bot profiles with you. Create a personal workspace in Preferences
            to import your own bots.
          </p>
        )
      ) : (
        <Computers {...context} />
      )}
      <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
        {step > 0 && (
          <Button variant="ghost" onClick={() => setStep(step - 1)}>
            Back
          </Button>
        )}
        <Button variant="ghost" onClick={() => advance(true)}>
          Skip setup
        </Button>
        <Button onClick={() => advance(step === 3)}>
          {step === 3 ? "Open chat" : step === 2 ? "Skip import" : "Continue"}
        </Button>
      </div>
    </div>
  );
}
