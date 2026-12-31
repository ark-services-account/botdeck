import * as Redacted from "effect/Redacted";
import { expect, it } from "vite-plus/test";

import { readLoginCsv } from "./vaultImport.logic";

const read = (text: string) => {
  const result = readLoginCsv(text);
  return (
    result && {
      unusable: result.unusable,
      logins: result.logins.map(({ name, site, username, password, repeated }) => [
        name,
        site,
        username,
        Redacted.value(password),
        repeated,
      ]),
    }
  );
};

it("reads what Chrome exports", () => {
  const file = [
    "\uFEFFname,url,username,password,note",
    'www.acme.com,https://www.acme.com/login?next=/,mia@acme.com,"a,b""c\nd ",hello',
    // The same login again, then with another password.
    'acme.com,http://acme.com/,Mia@acme.com,"a,b""c\nd ",',
    "acme.com,https://acme.com/,mia@acme.com,older,",
    ",https://shop.example/,,secret,",
    "App,android://hash@com.example.app/,mia,secret,",
    "Empty,https://empty.example/,mia,,",
    "",
  ].join("\r\n");
  expect(read(file)).toEqual({
    unusable: 2,
    logins: [
      ["www.acme.com", "https://www.acme.com", "mia@acme.com", 'a,b"c\nd ', false],
      ["acme.com", "https://acme.com", "mia@acme.com", "older", true],
      ["shop.example", "https://shop.example", "", "secret", false],
    ],
  });
});

it("reads other managers' column names and refuses any other file", () => {
  expect(
    read("name,login_uri,login_username,login_password\nAcme,acme.com,mia,pw")?.logins,
  ).toEqual([["Acme", "https://acme.com", "mia", "pw", false]]);
  expect(read("date,amount\n2026-01-01,12")).toBeNull();
  expect(read("")).toBeNull();
});
