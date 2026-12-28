import * as NodeCrypto from "node:crypto";

export function requireThat(ok, message = "You do not have access to this.", status = 403) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
function field(value, max, optional = false) {
  requireThat(
    typeof value === "string" && (optional || value.trim()) && value.length <= max,
    "Check the length of your entry.",
    400,
  );
  return value.trim();
}
function choice(value, options) {
  requireThat(options.includes(value), "Choose an available option.", 400);
  return value;
}

export function makeWorkspace(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members(space TEXT, user TEXT, role TEXT NOT NULL, seen INTEGER, setup INTEGER DEFAULT 0,
      preference TEXT DEFAULT '', source TEXT DEFAULT '', theme TEXT DEFAULT 'system', PRIMARY KEY(space,user));
    CREATE TABLE IF NOT EXISTS current_space(user TEXT PRIMARY KEY, space TEXT);
    CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, space TEXT NOT NULL, name TEXT NOT NULL,
      title TEXT NOT NULL, brief TEXT NOT NULL, parent TEXT);
    CREATE TABLE IF NOT EXISTS avatars(profile TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE, emoji TEXT, color INTEGER);
    CREATE TABLE IF NOT EXISTS grants(profile TEXT, user TEXT, level TEXT, PRIMARY KEY(profile,user));
    CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, space TEXT, actor TEXT, event TEXT, time INTEGER);
    CREATE INDEX IF NOT EXISTS recent_activity ON activity(space,time DESC);
    CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, space TEXT, user TEXT, profile TEXT, title TEXT, updated INTEGER);
    CREATE INDEX IF NOT EXISTS recent_chats ON chats(space,user,updated DESC);
    CREATE TABLE IF NOT EXISTS turns(id INTEGER PRIMARY KEY, chat TEXT REFERENCES chats(id) ON DELETE CASCADE, question TEXT, reply TEXT);
    CREATE INDEX IF NOT EXISTS history ON turns(chat,id);
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const log = ({ workspaceId, userId }, event) =>
    run(
      "INSERT INTO activity(space,actor,event,time) VALUES(?,?,?,?)",
      workspaceId,
      userId,
      event,
      Date.now(),
    );
  const member = (space, user) =>
    one("SELECT * FROM members WHERE space=? AND user=?", space, user);
  const canAccess = ({ workspaceId, userId, admin }) => {
    const m = member(workspaceId, userId);
    return !!m && (!admin || m.role !== "member");
  };
  const select = (user, space) => {
    requireThat(member(space, user));
    run("INSERT OR REPLACE INTO current_space VALUES(?,?)", user, space);
  };
  const onJoin = ({ id }, space) => {
    if (!space) return;
    requireThat(one("SELECT id FROM spaces WHERE id=? AND kind='team'", space));
    requireThat(!member(space, id), "You already belong to this workspace.", 409);
    run("INSERT INTO members(space,user,role,seen) VALUES(?,?, 'member',?)", space, id, Date.now());
    select(id, space);
    log({ workspaceId: space, userId: id }, "Joined workspace");
  };
  function context(userId, workspaceId) {
    requireThat(typeof workspaceId === "string");
    const m = member(workspaceId, userId);
    requireThat(m, "Choose a workspace you belong to.", 403);
    return { userId, workspaceId, admin: m.role !== "member", owner: m.role === "owner" };
  }
  function profile(ctx, id) {
    const bot = one(
      "SELECT p.*,g.level FROM profiles p LEFT JOIN grants g ON g.profile=p.id AND g.user=? WHERE p.space=? AND p.id=?",
      ctx.userId,
      ctx.workspaceId,
      id,
    );
    requireThat(bot && (ctx.admin || bot.level));
    return bot;
  }
  function chat(ctx, id) {
    const row = one(
      "SELECT * FROM chats WHERE id=? AND user=? AND space=?",
      id,
      ctx.userId,
      ctx.workspaceId,
    );
    requireThat(row);
    if (row.profile) profile(ctx, row.profile);
    return row;
  }
  function state(user, services) {
    const spaces = all(
      "SELECT s.*,m.role FROM spaces s JOIN members m ON s.id=m.space WHERE m.user=? ORDER BY s.name",
      user.id,
    );
    const active = one("SELECT space FROM current_space WHERE user=?", user.id)?.space;
    const space = spaces.find((s) => s.id === active) ?? spaces[0];
    const base = { user, spaces, method: services.auth.method(user.id) };
    if (!space) return base;
    const ctx = context(user.id, space.id);
    const { workspaceId: w, userId: u, admin } = ctx;
    const me = member(w, u);
    if (Date.now() - me.seen > 300000)
      run("UPDATE members SET seen=? WHERE space=? AND user=?", Date.now(), w, u);
    const bots = all(
      `SELECT p.id,p.name,p.title,p.brief,p.parent,g.level FROM profiles p LEFT JOIN grants g ON g.profile=p.id AND g.user=?
      WHERE p.space=? AND (? OR g.level IS NOT NULL) ORDER BY p.name`,
      u,
      w,
      +admin,
    );
    const visible = new Set(bots.map((b) => b.id));
    const avatars = new Map(
      all("SELECT a.* FROM avatars a JOIN profiles p ON p.id=a.profile WHERE p.space=?", w).map(
        (a) => [a.profile, { emoji: a.emoji, color: a.color }],
      ),
    );
    for (const bot of bots) {
      if (!visible.has(bot.parent)) bot.parent = null;
      bot.avatar = avatars.get(bot.id);
    }
    const chats = all(
      "SELECT id,title,profile FROM chats WHERE user=? AND space=? ORDER BY updated DESC LIMIT 100",
      u,
      w,
    ).filter((c) => !c.profile || visible.has(c.profile));
    const result = {
      ...base,
      space,
      me,
      bots,
      chats,
      devices: services.computers.list(u),
      connections: services.connections.status(ctx),
    };
    if (admin) {
      result.members = all(
        `SELECT u.id,u.email,m.role,m.seen,(SELECT COUNT(*) FROM activity a WHERE a.space=m.space AND a.actor=m.user AND a.event='Chat reply' AND a.time>=?) replies
        FROM members m JOIN users u ON m.user=u.id WHERE m.space=? ORDER BY u.email`,
        Date.now() - 30 * 86400000,
        w,
      );
      result.grants = all(
        "SELECT g.* FROM grants g JOIN profiles p ON p.id=g.profile WHERE p.space=?",
        w,
      );
      result.activity = all(
        "SELECT a.event,a.time,u.email FROM activity a JOIN users u ON u.id=a.actor WHERE space=? ORDER BY a.id DESC LIMIT 100",
        w,
      );
      result.invites = services.auth.invites(w);
    }
    return result;
  }
  const busy = new Set();
  async function send(ctx, b, { computers, connections }, stillSignedIn) {
    const { workspaceId: w, userId: u } = ctx;
    const question = field(b.text, 8000);
    const existing = b.chat ? chat(ctx, b.chat) : null;
    const id = existing?.id ?? NodeCrypto.randomUUID();
    const botId = existing ? existing.profile : b.profile || null;
    const bot = botId ? profile(ctx, botId) : null;
    const me = member(w, u);
    const history = all(
      "SELECT question,reply FROM turns WHERE chat=? ORDER BY id DESC LIMIT 10",
      id,
    ).reverse();
    const prompt = JSON.stringify({
      assistant: bot ? { name: bot.name, brief: bot.brief } : undefined,
      preferences: me.preference,
      history: history
        .map((t) => [t.question, t.reply])
        .slice(-5)
        .map(([q, a]) => [q.slice(0, 650), a.slice(0, 1100)]),
      message: question,
    });
    const source = field(b.source, 100);
    requireThat(!busy.has(u), "Wait for your current reply.", 409);
    busy.add(u);
    try {
      const response =
        source === "company"
          ? await connections.run(ctx, prompt)
          : await computers.run(u, source, prompt);
      requireThat(stillSignedIn() && canAccess(ctx));
      if (existing) chat(ctx, id);
      if (botId) profile(ctx, botId);
      const reply = field(response, 131072);
      run(
        "INSERT INTO chats VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated",
        id,
        w,
        u,
        botId,
        question.slice(0, 64),
        Date.now(),
      );
      run("INSERT INTO turns(chat,question,reply) VALUES(?,?,?)", id, question, reply);
      log(ctx, "Chat reply");
      return { id };
    } catch (err) {
      log(ctx, "Chat failed");
      throw err;
    } finally {
      busy.delete(u);
    }
  }
  async function action(user, op, b, services, stillSignedIn) {
    const { auth, connections, computers } = services;
    const u = user.id;
    if (op === "create") {
      const kind = choice(b.kind, ["personal", "team"]);
      const id = NodeCrypto.randomUUID();
      requireThat(
        one("SELECT count(*) n FROM members WHERE user=? AND role='owner'", u).n < 12,
        "Workspace limit reached.",
        409,
      );
      run("INSERT INTO spaces VALUES(?,?,?)", id, field(b.name, 80), kind);
      run("INSERT INTO members(space,user,role,seen) VALUES(?,?,'owner',?)", id, u, Date.now());
      select(u, id);
      log(context(u, id), "Created workspace");
      return {};
    }
    const w = b.workspaceId;
    const ctx = context(u, w);
    const { admin, owner } = ctx;
    const team = one("SELECT kind FROM spaces WHERE id=?", w).kind === "team";
    switch (op) {
      case "switch":
        select(u, w);
        break;
      case "settings": {
        const existing = member(w, u);
        run(
          "UPDATE members SET preference=?,theme=?,source=?,setup=? WHERE space=? AND user=?",
          field(b.preference ?? existing.preference, 600, true),
          choice(b.theme ?? existing.theme, ["light", "dark", "system"]),
          field(b.source ?? existing.source, 100, true),
          b.finish === true ? 1 : existing.setup,
          w,
          u,
        );
        break;
      }
      case "invite": {
        requireThat(admin && team);
        const email = field(b.email, 254).toLowerCase();
        requireThat(
          !one(
            "SELECT 1 FROM users u JOIN members m ON u.id=m.user WHERE u.email=? AND m.space=?",
            email,
            w,
          ),
          "Already a member.",
          409,
        );
        const invite = auth.invite(email, w);
        log(ctx, "Created invitation");
        return { invite };
      }
      case "cancel":
        requireThat(admin && team);
        auth.cancel(w, b.id);
        log(ctx, "Cancelled invitation");
        break;
      case "member": {
        const target = member(w, b.id);
        requireThat(
          team &&
            admin &&
            target &&
            b.id !== u &&
            target.role !== "owner" &&
            (owner || target.role === "member"),
        );
        if (b.role === "remove") {
          run(
            "DELETE FROM grants WHERE user=? AND profile IN (SELECT id FROM profiles WHERE space=?)",
            b.id,
            w,
          );
          run("DELETE FROM members WHERE user=? AND space=?", b.id, w);
          log(ctx, "Removed member");
          const revocations = await connections.removeMember({ workspaceId: w, userId: b.id });
          if (revocations.pending) log(ctx, "Pending connector revocation");
        } else {
          requireThat(owner);
          run(
            "UPDATE members SET role=? WHERE space=? AND user=?",
            choice(b.role, ["admin", "member"]),
            w,
            b.id,
          );
          log(ctx, "Changed member role");
        }
        break;
      }
      case "saveBot": {
        const old = b.id ? profile(ctx, b.id) : null;
        requireThat(admin || old?.level === "manage");
        const id = old?.id ?? NodeCrypto.randomUUID();
        if (b.avatar)
          requireThat(
            Number.isInteger(b.avatar.color) &&
              b.avatar.color >= 0 &&
              b.avatar.color < 12 &&
              typeof b.avatar.emoji === "string" &&
              b.avatar.emoji.length <= 24 &&
              /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]+$/u.test(b.avatar.emoji),
            "Choose a bot avatar.",
            400,
          );
        const parent = admin ? b.parent || null : old.parent;
        for (let current = admin ? parent : null; current; current = profile(ctx, current).parent)
          requireThat(current !== id, "A bot cannot report to itself.", 400);
        run(
          `INSERT INTO profiles VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,title=excluded.title,brief=excluded.brief,parent=excluded.parent`,
          id,
          w,
          field(b.name, 64),
          field(b.title ?? "", 100, true),
          field(b.brief, 6000),
          parent,
        );
        if (b.avatar)
          run("INSERT OR REPLACE INTO avatars VALUES(?,?,?)", id, b.avatar.emoji, b.avatar.color);
        log(ctx, old ? "Updated bot profile" : "Created bot profile");
        return { id };
      }
      case "deleteBot": {
        requireThat(admin);
        profile(ctx, b.id);
        run("UPDATE profiles SET parent=NULL WHERE parent=?", b.id);
        run("DELETE FROM grants WHERE profile=?", b.id);
        run("DELETE FROM profiles WHERE id=?", b.id);
        log(ctx, "Deleted bot profile");
        break;
      }
      case "grant": {
        requireThat(admin && team && member(w, b.user)?.role === "member");
        profile(ctx, b.id);
        const level = choice(b.level, ["none", "chat", "manage"]);
        const ids =
          b.branch === true
            ? all(
                `WITH RECURSIVE tree(id) AS (SELECT id FROM profiles WHERE id=? AND space=? UNION
        SELECT p.id FROM profiles p JOIN tree t ON p.parent=t.id WHERE p.space=?) SELECT id FROM tree`,
                b.id,
                w,
                w,
              )
            : [{ id: b.id }];
        for (const row of ids) {
          if (level === "none")
            run("DELETE FROM grants WHERE profile=? AND user=?", row.id, b.user);
          else run("INSERT OR REPLACE INTO grants VALUES(?,?,?)", row.id, b.user, level);
        }
        log(ctx, level === "none" ? "Revoked bot access" : "Shared bot for " + level);
        break;
      }
      case "history":
        chat(ctx, b.id);
        return {
          turns: all(
            "SELECT question,reply FROM turns WHERE chat=? ORDER BY id DESC LIMIT 50",
            b.id,
          ).reverse(),
        };
      case "deleteChat":
        run("DELETE FROM chats WHERE user=? AND space=? AND id=?", u, w, b.id);
        break;
      case "send":
        return send(ctx, b, services, stillSignedIn);
      case "pair":
        return computers.pair(u, b.provider);
      case "unpair":
        computers.remove(u, b.id);
        break;
      case "configure":
        requireThat(admin);
        await connections.configure(ctx, b);
        log(ctx, "Updated model billing");
        break;
      case "connect":
      case "refresh":
      case "disconnect":
      case "read": {
        const result = await connections[op](ctx, b);
        requireThat(stillSignedIn() && canAccess(ctx));
        if (op !== "refresh") log(ctx, "Connector " + op);
        return result;
      }
      default:
        requireThat(false, "Unknown action.", 404);
    }
    return {};
  }
  return { onJoin, canAccess, state, action };
}
