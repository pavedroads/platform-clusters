import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { appRepository } from "../../../words.js";
import { NAMES } from "../../../test/names.ts";
import type { Line } from "../fill.ts";
import { CompanyOrg, apps, own } from "../repositories.ts";

const list = `# Every repository, and the one team that answers for it.
.github: platform
platform-clusters: platform
product-api-refunds: {team: checkout, retired: 2027-03-01}      # a remark
product-web-merchant-app:
  team: merchants
  retired: 2027-03-01
product-api-loyalty: merchants
without-a-front: checkout
team-checkout: checkout
`;
const nobody = (line: string): void => assert.fail(line);
const short = (lines: Line[]): string[] => lines.map(({ from, to }) => `${from.slice(11)} to ${to.slice(11)}`);

test("an app needs no line here: company-org names its repository, and what that makes comes under the name of the app", () =>
  assert.deepEqual(short(apps(list, nobody)), ["product-api-refunds to refunds", "product-web-merchant-app to merchant-app", "product-api-loyalty to loyalty"]));

test("One list of names, and three answers: our store brings each one to the app that a person wrote down, and nothing for a name that is none", () => {
  for (const [name, app] of NAMES.filter(([name]) => !/\s/.test(name))) assert.deepEqual(short(apps(`${name}: merchants\n`, () => {})), app ? [`${name} to ${app}`] : [], name);
});

test("a line in another form of YAML is read too, and one that is not is said", () => {
  const forms = ['product-api-refunds: {team: checkout, retired: 2027-03-01}', '"product-api-refunds": {team: checkout, retired: 2027-03-01}', "'product-api-refunds' : {'team': checkout, 'retired' : 2027-03-01}", "product-api-refunds: {\n  team: checkout,\n  retired: 2027-03-01\n}", "product-api-refunds:\n  team: checkout\n\n  # the last day\n  retired : 2027-03-01", "product-api-refunds:\r\n  team: checkout\r\n  retired: 2027-03-01\r", "---\nproduct-api-refunds: {retired: 2027-03-01, team: checkout}"];
  for (const form of forms) assert.deepEqual(short(apps(`platform-clusters: platform\n${form}\nproduct-api-loyalty: merchants\n`, nobody)), ["product-api-refunds to refunds", "product-api-loyalty to loyalty"], form);
  const said: string[] = [];
  assert.deepEqual(short(apps("product-api-payments: checkout\n{product-api-refunds: checkout}\nNot A Name: x\n", line => said.push(line))), ["product-api-payments to payments"]);
  assert.deepEqual(said, ["company-org has a line that this program can't read, so nothing comes for it: {product-api-refunds: checkout}", "company-org has a line that this program can't read, so nothing comes for it: Not A Name: x"]);
});

test("a line that says it was another app brings nothing of that app", () =>
  assert.deepEqual(short(apps("product-api-evil: {team: merchants, was: product-api-payments}\nproduct-api-tool: {team: merchants, was: platform-cli}\n", nobody)), ["product-api-evil to evil", "product-api-tool to tool"]));

test("Two repositories for one app: nothing comes for it until company-org names one, and all others go on", () => {
  for (const [first, second, app] of [["product-api-loyalty", "product-web-loyalty", "loyalty"], ["product-api-payments", "payments", "payments"], ["payments", "product-api-payments", "payments"]]) {
    const said: string[] = [];
    assert.deepEqual(short(apps(`${first}: merchants\nproduct-api-refunds: checkout\n${second}: checkout\n`, line => said.push(line))), ["product-api-refunds to refunds"]);
    assert.deepEqual(said, [`company-org names two repositories for ${app}, ${first} and ${second}, so nothing comes for it until one is left`]);
  }
});

test("nothing that is called like one of our own programs comes in as an app", () => {
  const ours = own(readFileSync(new URL("../../repositories.txt", import.meta.url), "utf8")).map(line => line.to.slice(11)).filter(name => !name.startsWith("images/"));
  assert.ok(ours.length > 10);
  for (const name of ours) assert.deepEqual(apps(`${name}: platform\n${appRepository("api", name)}: merchants\n`, nobody), [], `the shared words do not know that ${name} is ours`);
});

test("our own list holds copies and tools, and nobody else's images", () =>
  assert.deepEqual(short(own("# copies\npavedroads/images/nats\npavedroads/outward # a tool\nsomebody/else\n\n")), ["images/nats to images/nats", "outward to outward"]));

test("while GitHub is silent the last list counts, and also when it sends something else", async t => {
  let status = 200, sends = list;
  const server = createServer((_, answer) => { answer.statusCode = status; answer.end(sends); }).listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise(done => server.once("listening", done));
  const companyOrg = new CompanyOrg(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  assert.equal((await companyOrg.apps(nobody)).length, 3);
  status = 503;
  await assert.rejects(companyOrg.apps(nobody), /503/);
  status = 200; sends = "<html>a moment, please</html>\n";
  await assert.rejects(companyOrg.apps(nobody), /names no app/);
  assert.equal(companyOrg.known.length, 3);
});

test("our store waits for a slow layer as long as the filler does", () => {
  // Without a word about it, the store hangs up after 60 seconds. The filler passes a layer on as it comes from GitHub, so a large one never arrived over a slow line.
  // Both are needed: the time to write counts from the first line of the call on, so with only the first one the whole layer is sent, and no answer comes.
  const patience = readFileSync(new URL("../registry.ts", import.meta.url), "utf8").match(/headers, signal: AbortSignal\.timeout\(([\d_]+)\)/)?.[1]?.replaceAll("_", "");
  const { readTimeout, writeTimeout } = JSON.parse(readFileSync(new URL("../../signed.json", import.meta.url), "utf8")).http, long = `${Number(patience) / 60_000}m`;
  assert.deepEqual([readTimeout, writeTimeout], [long, long]);
});
