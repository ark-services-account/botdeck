// oxlint-disable effecttsgo/node-builtin-import -- Tests Node's own file functions.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { afterAll, assert, describe, it } from "@effect/vitest";

import { guardServerFiles } from "./serverFileGuard.ts";

const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "guard-")));
afterAll(() => NodeFS.rmSync(root, { recursive: true, force: true }));

const bots = `${root}/bots`;
const server = `${root}/server`;
const secret = `${server}/secret`;
NodeFS.mkdirSync(bots);
NodeFS.mkdirSync(server);
NodeFS.writeFileSync(secret, "secret");
NodeFS.writeFileSync(`${bots}/plain`, "plain");
NodeFS.symlinkSync("plain", `${bots}/fine`);
NodeFS.symlinkSync(secret, `${bots}/link`);
NodeFS.symlinkSync(`${server}/new`, `${bots}/dangling`);
NodeFS.symlinkSync("../server", `${bots}/folder`);
NodeFS.symlinkSync("/proc/self/environ", `${bots}/environ`);

// `default` is the object `require("node:fs")` gives, so the test guards a copy of it.
const guarded = {
  ...NodeFS,
  promises: { ...NodeFS.promises },
} as unknown as typeof NodeFS;
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
guardServerFiles(
  guarded,
  {
    isBots: (path) => within(path, bots),
    isKept: (path) => within(path, server) || within(path, "/proc"),
  },
  NodePath.resolve,
);

const refused = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EACCES";
  }
  return false;
};

describe("serverFileGuard", () => {
  it("reads and writes the bots' plain files and links among them", async () => {
    assert.equal(guarded.readFileSync(`${bots}/fine`, "utf8"), "plain");
    assert.equal(await guarded.promises.readFile(`${bots}/plain`, "utf8"), "plain");
    assert.equal(
      await NodeUtil.promisify(guarded.readFile)(`${bots}/plain`, { encoding: "utf8" }),
      "plain",
    );
    guarded.writeFileSync(`${bots}/made`, "made");
    await guarded.promises.rename(`${bots}/made`, `${bots}/moved`);
    guarded.unlinkSync(`${bots}/moved`);
    // A link itself can go; only what it points at is kept.
    guarded.symlinkSync(secret, `${bots}/old-link`);
    guarded.rmSync(`${bots}/old-link`);
    assert.equal(guarded.readFileSync(secret, "utf8"), "secret");
  });

  it("refuses to read the server's files through a bot's link", async () => {
    for (const path of [`${bots}/link`, `${bots}/folder/secret`, `${bots}/environ`]) {
      assert.isTrue(await refused(() => guarded.readFileSync(path)), path);
      assert.isTrue(await refused(() => guarded.openSync(path, "r")), path);
      assert.isTrue(await refused(() => guarded.promises.readFile(path)), path);
      assert.isTrue(await refused(() => guarded.promises.open(path)), path);
      assert.isTrue(await refused(() => NodeUtil.promisify(guarded.readFile)(path)), path);
      assert.isTrue(await refused(() => guarded.copyFileSync(path, `${bots}/copy`)), path);
    }
  });

  it("refuses to change the server's files through a bot's link", async () => {
    assert.isTrue(await refused(() => guarded.writeFileSync(`${bots}/link`, "x")));
    assert.isTrue(await refused(() => guarded.promises.writeFile(`${bots}/dangling`, "x")));
    assert.isTrue(await refused(() => guarded.promises.writeFile(`${bots}/folder/new`, "x")));
    assert.isTrue(await refused(() => guarded.promises.mkdir(`${bots}/folder/new`)));
    assert.isTrue(await refused(() => guarded.rmSync(`${bots}/folder/secret`)));
    assert.isTrue(
      await refused(() => guarded.renameSync(`${bots}/plain`, `${bots}/folder/secret`)),
    );
    assert.equal(NodeFS.readFileSync(secret, "utf8"), "secret");
    assert.isFalse(NodeFS.existsSync(`${server}/new`));
  });
});
