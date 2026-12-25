import { assert, it } from "@effect/vitest";

import { codexApprovalSubject } from "./CodexApprovalSubject.ts";

it.each([
  ["git status", "git status"],
  ["/bin/bash -lc 'git status'", "git status"],
  ['/usr/bin/zsh -lc "git commit -m \\"Hi\\""', 'git commit -m "Hi"'],
  // Only the wrapper Codex adds comes off, not one the agent wrote.
  ["bash -lc \"bash -c 'rm -rf x'\"", "bash -c 'rm -rf x'"],
  // More than one word follows, or the shell would fill something in: left whole.
  ["bash -lc 'git status' extra", "bash -lc 'git status' extra"],
  ['bash -lc "echo $HOME"', 'bash -lc "echo $HOME"'],
  ["bash -lc 'git status'; rm -rf x", "bash -lc 'git status'; rm -rf x"],
])("reads %s as %s", (command, value) => {
  assert.deepEqual(codexApprovalSubject({ command }), { type: "command", value });
});

it("does not name a request that is about more than its command", () => {
  const command = "curl example.com";
  assert.isUndefined(codexApprovalSubject({ command: null }));
  assert.isUndefined(
    codexApprovalSubject({
      command,
      networkApprovalContext: { host: "example.com", protocol: "https" },
    }),
  );
  assert.isUndefined(
    codexApprovalSubject({
      command,
      proposedNetworkPolicyAmendments: [{ host: "example.com", action: "allow" }],
    }),
  );
});
