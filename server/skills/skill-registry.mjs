export function createSkillRegistry(skills = []) {
  const orderedSkills = [...skills];

  return {
    skills: orderedSkills,
    select(input) {
      return orderedSkills.find((skill) => skill.canHandle(input)) ?? null;
    },
    async run(input, context = {}) {
      const skill = this.select(input);
      if (!skill) {
        return {
          status: 500,
          body: {
            detail: `No skill can handle action: ${input?.plan?.action ?? "unknown"}`
          }
        };
      }
      const started = performance.now();
      await emitTrace(context, {
        type: "skill_started",
        skill_name: skill.name,
        input_summary: input?.plan?.action ?? "unknown"
      });
      try {
        const result = await skill.run(input, context);
        const elapsedMs = Math.round(performance.now() - started);
        await emitTrace(context, {
          type: "skill_completed",
          skill_name: skill.name,
          status: result.status,
          elapsed_ms: elapsedMs,
          output_summary: result.summary
        });
        return {
          status: result.http_status ?? 200,
          body: result.response,
          skill_result: result,
          skill: {
            name: skill.name,
            elapsed_ms: elapsedMs
          }
        };
      } catch (error) {
        await emitTrace(context, {
          type: "skill_failed",
          skill_name: skill.name,
          status: "error",
          elapsed_ms: Math.round(performance.now() - started),
          error: error instanceof Error ? error.message : String(error)
        });
        throw error;
      }
    }
  };
}

async function emitTrace(context, event) {
  try {
    await context.trace?.(event);
  } catch {
    // Tracing must not affect user-facing query execution.
  }
}
