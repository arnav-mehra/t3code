/// <reference lib="dom" />
import { expect } from "e2e";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const catalog = `
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) { console.log("codex-cli 0.156.1"); process.exit(0); }
const model = {
  id:"gpt-demo", model:"gpt-demo", displayName:"GPT Demo", description:"Synthetic model",
  isDefault:true, hidden:false, additionalSpeedTiers:[], defaultReasoningEffort:"medium",
  supportedReasoningEfforts:["low","medium","high"].map(reasoningEffort=>({reasoningEffort,description:reasoningEffort}))
};
for await (const line of createInterface({input:process.stdin})) {
  const {id,method}=JSON.parse(line);
  if(id===undefined)continue;
  const result = method==="initialize" ? {userAgent:"codex/0.156.1",codexHome:process.env.CODEX_HOME,platformFamily:"unix",platformOs:"linux"}
   : method==="account/read" ? {account:{type:"chatgpt",email:"demo@example.invalid",planType:"plus"},requiresOpenaiAuth:true}
   : method==="model/list" ? {data:[model],nextCursor:null}
   : method==="skills/list" ? {data:[]} : undefined;
  console.log(JSON.stringify(result===undefined ? {id,error:{code:-32601,message:"Method not found"}}:{id,result}));
}
`;

test(
  "Autopilot pauses for a missing account and saves the selected model and effort",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const thread = await t3.thread({ project, title: "Improve checkout", messages: ["first"] });
    await t3.open(thread);
    const selector = `[data-sidebar-row$=":${thread.threadId}"]`;
    const open = async () => {
      await browser.locator(selector).waitFor();
      await browser.evaluate((selector) => {
        const element = document.querySelector(selector)!;
        const { x, y } = element.getBoundingClientRect();
        element.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x + 40,
            clientY: y + 10,
          }),
        );
        return null;
      }, selector);
      await screen.getByRole("menuitem", "Autopilot").hover();
    };
    await open();
    await expect(screen.getByText("Engineering through PR3")).toBeVisible();
    await app.screenshot("autopilot-menu");
    await screen.getByText("Engineering through PR3").tap();
    await browser.locator('[aria-label*="Check the Codex"]').waitFor();
    await open();
    await screen.getByText("Turn off").tap();
    await browser.locator('[aria-label*="Check the Codex"]').waitFor({ state: "detached" });
    await runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const homePath = path.join(T3_HOME, "demo-codex");
        const binaryPath = writeFakeCli({
          directory: path.join(T3_HOME, "bin"),
          name: "demo-codex",
          source: catalog,
          env: { CODEX_HOME: homePath },
        });
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        yield* client["server.updateSettings"]({
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId: ProviderInstanceId.make("demo-codex"),
            instance: {
              driver: ProviderDriverKind.make("codex"),
              displayName: "Demo Codex",
              enabled: true,
              config: { setupMode: "existing", binaryPath, homePath },
            },
          },
        });
      }).pipe(Effect.scoped),
    );
    await t3.open("/settings/threads");
    await screen
      .getByRole("button", /GPT Demo/)
      .first()
      .waitFor();
    await screen.getByText("Add workflow").tap();
    await screen.getByRole("textbox", "Title", { exact: true }).fill("Ship a fix");
    await screen.getByRole("textbox", "Workflow prompt").fill("Verify the fix, then stop.");
    await screen.getByRole("button", /^Default agent/).tap();
    await browser.locator("[data-model-picker-effort]").waitFor();
    await screen.getByRole("combobox", /Search models/).fill("Demo");
    await screen.getByRole("option", /Demo/).tap();
    await browser.locator('[data-effort-level="High"]').tap();
    await browser.locator('[data-effort-level="High"][aria-checked="true"]').waitFor();
    await app.screenshot("autopilot-picker");
    await screen.getByRole("textbox", "Workflow prompt").tap();
    await browser.locator("[data-model-picker-effort]").waitFor({ state: "detached" });
    await app.screenshot("autopilot-settings");
    await screen.getByRole("button", "Save", { exact: true }).tap();
    await expect(screen.getByText("Ship a fix")).toBeVisible();
    await t3.open("/settings/threads");
    await expect(screen.getByText(/GPT Demo · High/)).toBeVisible();
    await screen.getByRole("button", "Edit", { exact: true }).last().tap();
    await browser.locator("[data-autopilot-model] button").tap();
    await browser.locator('[data-effort-level="High"][aria-checked="true"]').waitFor();
    await t3.open(thread);
    await open();
    await expect(screen.getByText("Ship a fix")).toBeVisible();
  },
);
