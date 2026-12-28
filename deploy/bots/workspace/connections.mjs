import * as NodeCrypto from "node:crypto";

function refuse(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function requireAdmin(ctx) {
  if (ctx.admin !== true) refuse("Only an administrator can change this.", 403);
}

// Nanodollars per token, standard text rates at https://developers.openai.com/api/docs/models/gpt-5.4-mini
const model = "gpt-5.4-mini";
const snapshot = "gpt-5.4-mini-2026-03-17";
const dollar = 1_000_000_000;
const maxOutput = 2048;
const cost = (input, output, cached = 0) => (input - cached) * 750 + cached * 75 + output * 4500;
const monthNow = () => new Date().toISOString().slice(0, 7);

function encrypt(master, workspaceId, key) {
  const nonce = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", master, nonce);
  cipher.setAAD(Buffer.from(workspaceId));
  const ciphertext = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

function decrypt(master, workspaceId, sealed) {
  try {
    const cipher = NodeCrypto.createDecipheriv("aes-256-gcm", master, sealed.subarray(0, 12));
    cipher.setAAD(Buffer.from(workspaceId));
    cipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([cipher.update(sealed.subarray(28)), cipher.final()]).toString("utf8");
  } catch {
    refuse(
      "The stored API key could not be opened. Ask an administrator to check the server key.",
      503,
    );
  }
}

function makeBudget(db, env) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conn_budgets(
      workspace TEXT PRIMARY KEY, sealed BLOB NOT NULL, cap INTEGER NOT NULL CHECK(cap >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS conn_usage(
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, member TEXT NOT NULL, month TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount >= 0), input INTEGER, output INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS conn_month ON conn_usage(workspace, month);
  `);
  const master = Buffer.from(env.BOTDECK_KEY_ENCRYPTION ?? "", "base64");
  const available = master.length === 32;
  const settings = db.prepare("SELECT sealed, cap FROM conn_budgets WHERE workspace = ?");
  const usage = db.prepare(`
    SELECT count(*) AS requests, sum(input) AS inputTokens, sum(output) AS outputTokens,
      sum(amount) AS spent, sum(amount) FILTER (WHERE input IS NULL) AS held
    FROM conn_usage WHERE workspace = ? AND month = ?
  `);

  function status({ workspaceId }) {
    const month = monthNow();
    const config = settings.get(workspaceId);
    const totals = usage.get(workspaceId, month);
    return {
      model,
      available,
      configured: Boolean(config),
      month,
      budgetUsd: (config?.cap ?? 0) / dollar,
      spentUsd: (totals.spent ?? 0) / dollar,
      heldUsd: (totals.held ?? 0) / dollar,
      requests: totals.requests,
      inputTokens: totals.inputTokens ?? 0,
      outputTokens: totals.outputTokens ?? 0,
    };
  }

  function configure(ctx, { key, budgetUsd, remove }) {
    requireAdmin(ctx);
    const { workspaceId } = ctx;
    if (remove === true) {
      db.prepare("DELETE FROM conn_budgets WHERE workspace = ?").run(workspaceId);
      return;
    }
    if (!available) refuse("The host must enable API key encryption first.", 503);
    if (
      !Number.isFinite(budgetUsd) ||
      budgetUsd < 0 ||
      budgetUsd > 1_000_000 ||
      Math.round(budgetUsd * 100) / 100 !== budgetUsd
    ) {
      refuse("Enter a monthly budget between $0 and $1,000,000, to the nearest cent.");
    }
    const cap = Math.round(budgetUsd * 100) * (dollar / 100);
    if (key === undefined || key === "") {
      if (
        !db.prepare("UPDATE conn_budgets SET cap = ? WHERE workspace = ?").run(cap, workspaceId)
          .changes
      ) {
        refuse("Add an OpenAI API key first.");
      }
      return;
    }
    if (typeof key !== "string" || !/^sk-[A-Za-z0-9_-]{16,500}$/.test(key)) {
      refuse("Enter an OpenAI API key.");
    }
    db.prepare(`
      INSERT INTO conn_budgets(workspace, sealed, cap) VALUES (?, ?, ?)
      ON CONFLICT(workspace) DO UPDATE SET sealed = excluded.sealed, cap = excluded.cap
    `).run(workspaceId, encrypt(master, workspaceId, key), cap);
  }

  // One conditional write reserves the maximum against simultaneous turns. Key changes
  // and removal leave charges in place. A timeout or crash keeps the hold for this month.
  const reserve = db.prepare(`
    INSERT INTO conn_usage(id, workspace, member, month, amount)
    SELECT ?, workspace, ?, ?, ? FROM conn_budgets
    WHERE workspace = ? AND sealed = ? AND cap >= ? + (
      SELECT coalesce(sum(amount), 0) FROM conn_usage WHERE workspace = ? AND month = ?
    )
  `);
  async function run({ workspaceId, userId }, prompt) {
    const config = settings.get(workspaceId);
    if (!config) refuse("Add an OpenAI API key in settings or choose a linked computer.");
    if (typeof prompt !== "string" || !prompt.trim() || Buffer.byteLength(prompt) > 65536) {
      refuse("Send a shorter message or start a new chat.");
    }
    const key = decrypt(master, workspaceId, config.sealed);
    const month = monthNow();
    const id = NodeCrypto.randomUUID();
    // One text message, byte-level tokenisation plus generous framing headroom.
    const hold = cost(Buffer.byteLength(prompt) + 1024, maxOutput);
    if (
      !reserve.run(id, userId, month, hold, workspaceId, config.sealed, hold, workspaceId, month)
        .changes
    ) {
      refuse("There is not enough monthly budget left for this reply.", 409);
    }
    let response;
    let data;
    try {
      response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: JSON.stringify({
          model: snapshot,
          messages: [{ role: "user", content: prompt }],
          service_tier: "default",
          max_completion_tokens: maxOutput,
          store: false,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(85_000),
      });
      if (response.ok) data = await response.json();
    } catch {
      refuse("OpenAI did not confirm usage. The maximum cost is reserved for this month.", 502);
    }
    if ([400, 401, 403, 404, 413, 422, 429].includes(response.status)) {
      db.prepare("DELETE FROM conn_usage WHERE id = ?").run(id);
      refuse("OpenAI declined the request. Check the API key, model access and rate limits.", 502);
    }
    const input = data?.usage?.prompt_tokens;
    const output = data?.usage?.completion_tokens;
    const cached = data?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    if (
      ![input, output, cached].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      cached > input ||
      input > 400_000 ||
      output > maxOutput
    ) {
      refuse("OpenAI did not confirm usage. The maximum cost is reserved for this month.", 502);
    }
    db.prepare("UPDATE conn_usage SET amount = ?, input = ?, output = ? WHERE id = ?").run(
      cost(input, output, cached),
      input,
      output,
      id,
    );
    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply !== "string" || !reply.trim()) refuse("OpenAI returned no text.", 502);
    return reply;
  }

  return { status, configure, run };
}

const graph = "https://graph.microsoft.com/v1.0/me/";
const mail = "https://gmail.googleapis.com/gmail/v1/users/me/messages";

// Each reader owns its entire request. A browser cannot supply a URL, account ID or tool.
const readers = {
  async outlook(get) {
    const result = await get(graph + "mailFolders/inbox/messages", {
      $select: "subject",
      $orderby: "receivedDateTime desc",
      $top: "5",
    });
    return result.value?.map((item) => item.subject);
  },
  async gmail(get) {
    const result = await get(mail, { maxResults: "5", labelIds: "INBOX" });
    return Promise.all(
      (result.messages ?? []).slice(0, 5).map(async ({ id }) => {
        if (typeof id !== "string" || !/^[a-z0-9_-]+$/i.test(id))
          refuse("Invalid message reference.", 502);
        const message = await get(mail + "/" + id, {
          format: "metadata",
          metadataHeaders: "Subject",
        });
        return message.payload?.headers?.find((header) => header.name?.toLowerCase() === "subject")
          ?.value;
      }),
    );
  },
  async hubspot(get) {
    const result = await get("https://api.hubapi.com/crm/v3/objects/companies", {
      limit: "5",
      properties: "name",
    });
    return result.results?.map((item) => item.properties?.name);
  },
  async microsoft_teams(get) {
    return (await get(graph + "joinedTeams")).value?.map((item) => item.displayName);
  },
  async share_point(get) {
    return (await get(graph + "followedSites", { $select: "displayName", $top: "5" })).value?.map(
      (item) => item.displayName,
    );
  },
};

export function makeConnections(db, { origin, env, canAccess = () => true }) {
  const budget = makeBudget(db, env);
  db.exec(`
    CREATE TABLE IF NOT EXISTS conn_links(
      workspace TEXT NOT NULL, owner TEXT NOT NULL, provider TEXT NOT NULL, initiator TEXT NOT NULL,
      identity TEXT UNIQUE NOT NULL, config TEXT NOT NULL, account TEXT UNIQUE,
      state TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(workspace, owner, provider)
    ) STRICT;
  `);
  const lookup = db.prepare(
    "SELECT * FROM conn_links WHERE workspace = ? AND owner = ? AND provider = ?",
  );
  const visible = db.prepare(`SELECT provider, owner, state, created, config FROM conn_links
    WHERE workspace = ? AND owner IN ('', ?)`);
  const byIdentity = db.prepare("SELECT * FROM conn_links WHERE identity = ?");
  const disable = db.prepare("UPDATE conn_links SET state = 'revoking' WHERE identity = ?");
  const forget = db.prepare("DELETE FROM conn_links WHERE identity = ?");
  const authConfig = (provider) => env["COMPOSIO_" + provider.toUpperCase() + "_AUTH_CONFIG_ID"];
  const available = (provider) => Boolean(env.COMPOSIO_API_KEY && authConfig(provider));
  const agedOut = (row) => row.state === "pending" && Date.now() - row.created > 15 * 60_000;

  function check(ctx) {
    if (!canAccess(ctx)) refuse("You no longer have access to this workspace.", 403);
  }

  function slot(ctx, { provider, scope }, manage) {
    check(ctx);
    if (
      typeof provider !== "string" ||
      !Object.hasOwn(readers, provider) ||
      !["personal", "company"].includes(scope)
    )
      refuse("Unknown connector.");
    if (manage && scope === "company") requireAdmin(ctx);
    return [ctx.workspaceId, scope === "company" ? "" : ctx.userId, provider];
  }

  function status(ctx) {
    check(ctx);
    const rows = visible.all(ctx.workspaceId, ctx.userId);
    const connectors = ["personal", "company"].flatMap((scope) =>
      Object.keys(readers).map((provider) => {
        const owner = scope === "company" ? "" : ctx.userId;
        const row = rows.find((link) => link.owner === owner && link.provider === provider);
        const expired =
          row && row.state !== "revoking" && (agedOut(row) || row.config !== authConfig(provider));
        return {
          provider,
          scope,
          available: available(provider),
          status: expired ? "expired" : (row?.state ?? "disconnected"),
        };
      }),
    );
    return { ...budget.status(ctx), connectors };
  }

  async function composio(path, method = "GET", body) {
    if (!env.COMPOSIO_API_KEY) refuse("Composio is unavailable on this host.", 503);
    try {
      const response = await fetch("https://backend.composio.dev/api/v3.1/" + path, {
        method,
        headers: { "x-api-key": env.COMPOSIO_API_KEY, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
      if (method === "DELETE" && (response.ok || response.status === 404)) return;
      if (response.ok) return await response.json();
    } catch {
      refuse("Could not reach Composio. Try again.", 502);
    }
    refuse(
      "Composio declined the request. Check the connector configuration and permissions.",
      502,
    );
  }

  async function revoke(row) {
    disable.run(row.identity);
    if (row.account) {
      await composio("connected_accounts/" + row.account + "?revoke_on_delete=true", "DELETE");
    }
    forget.run(row.identity);
  }

  async function connect(ctx, request) {
    const [workspace, owner, provider] = slot(ctx, request, true);
    if (!available(provider)) refuse("The host has not enabled this connector.", 503);
    const identity = "botdeck_" + NodeCrypto.randomUUID();
    const config = authConfig(provider);
    const created = db
      .prepare(`
      INSERT INTO conn_links(workspace, owner, provider, initiator, identity, config, created, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT(workspace, owner, provider) DO NOTHING
    `)
      .run(workspace, owner, provider, ctx.userId, identity, config, Date.now());
    if (!created.changes) refuse("Disconnect the existing account before reconnecting.", 409);
    let link;
    try {
      link = await composio("connected_accounts/link", "POST", {
        user_id: identity,
        auth_config_id: config,
        callback_url: new URL("/?connections=1", origin).href,
      });
      if (
        typeof link?.connected_account_id !== "string" ||
        !/^ca_[A-Za-z0-9_-]+$/.test(link.connected_account_id) ||
        !URL.canParse(link.redirect_url) ||
        new URL(link.redirect_url).origin !== "https://connect.composio.dev"
      ) {
        refuse("Composio returned an invalid connection link.", 502);
      }
    } catch (error) {
      forget.run(identity);
      throw error;
    }
    const saved = db
      .prepare("UPDATE conn_links SET account = ? WHERE identity = ? AND state = 'pending'")
      .run(link.connected_account_id, identity);
    if (!saved.changes || !canAccess(ctx)) {
      await revoke({ account: link.connected_account_id, identity });
      refuse("This connection was cancelled.", 409);
    }
    return { url: link.redirect_url };
  }

  async function verify(ctx, row) {
    if (!row?.account || row.state === "revoking") refuse("Connect this account first.", 409);
    if (row.config !== authConfig(row.provider)) {
      refuse("This connector has changed. Disconnect and reconnect it.", 409);
    }
    const query = new URLSearchParams({
      connected_account_ids: row.account,
      auth_config_ids: row.config,
      user_ids: row.identity,
      toolkit_slugs: row.provider,
      statuses: "ACTIVE",
    });
    const result = await composio("connected_accounts?" + query);
    check(ctx);
    const match = result.items?.some(
      (account) =>
        account.id === row.account &&
        account.status === "ACTIVE" &&
        account.is_disabled === false &&
        account.toolkit?.slug === row.provider &&
        account.auth_config?.id === row.config &&
        account.auth_config.is_disabled === false &&
        (!account.user_id || account.user_id === row.identity),
    );
    const state =
      agedOut(row) || row.state === "expired"
        ? "expired"
        : match
          ? "active"
          : row.state === "pending"
            ? "pending"
            : "expired";
    if (
      !db
        .prepare("UPDATE conn_links SET state = ? WHERE identity = ? AND state = ?")
        .run(state, row.identity, row.state).changes
    )
      refuse("This connection has changed. Try again.", 409);
    return state;
  }

  async function read(ctx, request) {
    const row = lookup.get(...slot(ctx, request, false));
    if (row?.state !== "active" || (await verify(ctx, row)) !== "active") {
      refuse("Check the connection before reading.", 409);
    }
    function stillActive() {
      check(ctx);
      if (byIdentity.get(row.identity)?.state !== "active")
        refuse("This connection has closed.", 409);
    }
    const items = await readers[row.provider](async (endpoint, params = {}) => {
      stillActive();
      const result = await composio("tools/execute/proxy", "POST", {
        endpoint,
        method: "GET",
        user_id: row.identity,
        connected_account_id: row.account,
        parameters: Object.entries(params).map(([name, value]) => ({ in: "query", name, value })),
      });
      stillActive();
      if (result?.status !== 200 || !result.data)
        refuse("Check this account's read permissions.", 502);
      return result.data;
    });
    stillActive();
    if (!Array.isArray(items)) refuse("The connector returned an unexpected response.", 502);
    return {
      items: items
        .slice(0, 5)
        .map((value) =>
          typeof value === "string" && value.trim() ? value.slice(0, 240) : "(Untitled)",
        ),
    };
  }

  return {
    status,
    configure(ctx, body) {
      check(ctx);
      budget.configure(ctx, body);
      return status(ctx);
    },
    async run(ctx, prompt) {
      check(ctx);
      const result = await budget.run(ctx, prompt);
      check(ctx);
      return result;
    },
    connect,
    async refresh(ctx, body) {
      await verify(ctx, lookup.get(...slot(ctx, body, true)));
      return status(ctx);
    },
    async disconnect(ctx, body) {
      const row = lookup.get(...slot(ctx, body, true));
      if (row) await revoke(row);
      return status(ctx);
    },
    read,
    async removeMember({ workspaceId, userId }) {
      const rows = db
        .prepare(`SELECT * FROM conn_links WHERE workspace = ?
        AND (owner = ? OR (initiator = ? AND state = 'pending'))`)
        .all(workspaceId, userId, userId);
      const results = await Promise.allSettled(rows.map(revoke));
      return { pending: results.filter((result) => result.status === "rejected").length };
    },
  };
}
