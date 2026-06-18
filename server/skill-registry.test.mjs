import assert from "node:assert/strict";
import { test } from "node:test";
import { createSkillRegistry } from "./skills/skill-registry.mjs";
import { skillResult } from "./skills/skill-result.mjs";

test("skill registry selects the first matching skill", async () => {
  const registry = createSkillRegistry([
    {
      name: "chat",
      canHandle: ({ plan }) => plan.action === "chat",
      async run() {
        return skillResult({ status: "success", summary: "chat", response: { intent: "chat" } });
      }
    },
    {
      name: "nl2sql",
      canHandle: ({ plan }) => plan.action === "data_query",
      async run() {
        return skillResult({ status: "success", summary: "data", response: { intent: "data" } });
      }
    }
  ]);

  const response = await registry.run({ plan: { action: "data_query" } });

  assert.equal(response.status, 200);
  assert.equal(response.body.intent, "data");
  assert.equal(response.skill.name, "nl2sql");
});

test("skill registry returns an error response when no skill matches", async () => {
  const registry = createSkillRegistry([]);

  const response = await registry.run({ plan: { action: "unknown" } });

  assert.equal(response.status, 500);
  assert.match(response.body.detail, /No skill can handle/);
});
