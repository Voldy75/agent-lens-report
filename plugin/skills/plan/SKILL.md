---
name: plan
description: Write the project's plan checklist (PLAN.md) together with the owner, so agent-lens can measure real progress. Use when the user asks to create, write, set up or rebuild the project plan or roadmap, when there is no plan, or when agent-lens says plan statuses are guessed or progress is being counted from a setup guide.
---

# Write the plan with the owner

agent-lens measures progress against a checklist. Most projects don't have
one, so the progress figure is empty or a guess. Write it with the owner now.

1. Get the instructions and evidence (this reads the project and writes
   nothing):

   ```bash
   npx -y agent-lens-report@latest plan
   ```

2. Follow its output exactly. In particular:
   - Ask the owner its questions in **one** message, and wait for the answer.
   - Tick a step only when it works end to end. Unsure means not ticked.
   - If `PLAN.md` already exists, update it in place; never delete finished
     steps.
   - Do not edit `CLAUDE.md` or `AGENTS.md`, and do not commit unless asked.

3. When the plan is written and the owner is happy with it, run
   `npx -y agent-lens-report@latest --no-open` and tell them the new progress
   figure in one line. From then on, the `keep-plan` skill keeps it current.
