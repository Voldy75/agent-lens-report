'use strict';
const fs = require('fs');
const path = require('path');
const { gatherContext } = require('./author');

/**
 * Instructions for a coding agent to write (or repair) the plan agent-lens
 * measures progress against.
 *
 * Most real projects have no checklist: of a dozen agent-built projects
 * scanned while building this, two had one agent-lens could measure. Without
 * it, the headline is empty or a guess. The agent has the code, the git
 * history and the owner to ask, so it writes the plan; agent-lens supplies
 * the evidence and the rules. Nothing here writes a file.
 */

const MAX_COMMITS = 40;

function planPrompt(state, root, { commits = [], existingPlan = null } = {}) {
  const planPath = path.join(root, 'PLAN.md');
  const hasPlanMd = fs.existsSync(planPath);

  const situation = existingPlan && existingPlan.reason === 'external'
    ? `Antigravity keeps this project's task list outside the repo (${existingPlan.file}). Write PLAN.md in the repo, carrying its items and their statuses over, so every agent and agent-lens read the same plan.`
    : existingPlan && existingPlan.reason === 'checklist'
    ? `This project already has a checklist plan in ${existingPlan.file}. Review it with the owner and bring it up to date rather than starting again.`
    : existingPlan && existingPlan.reason === 'guide'
      ? `Progress is currently counted from ${existingPlan.file}, a setup checklist, because there is no build plan. Write a build plan; take from the setup checklist only items that must be done before launch.`
      : existingPlan && existingPlan.reason === 'guessed'
        ? `${existingPlan.file} describes the plan in prose, so agent-lens can only guess at statuses. Turn it into a checklist, carrying its items over.`
        : 'This project has no plan checklist yet, so agent-lens cannot measure progress. Write one.';

  const mods = (state.modules || []).map((m) => ({
    name: m.name, ...(m.description ? { description: m.description } : {}),
    folder: (m.sources || [])[0] || '', files: m.files, status: m.status
  }));
  const history = commits.slice(0, MAX_COMMITS).map((c) => `${c.date.toISOString().slice(0, 10)}  ${c.subject}`).join('\n');
  const steps = existingPlan && existingPlan.steps && existingPlan.steps.length
    ? existingPlan.steps.map((s) => `- [${s.status === 'done' ? 'x' : s.status === 'active' ? '~' : ' '}] ${s.title}${s.status === 'blocked' ? ' (marked blocked)' : ''}`).join('\n')
    : null;
  const context = gatherContext(state, root);
  const contextBlock = context.length ? `
## Project documentation, for context

Read these so the plan uses the project's own words. Each file is quoted in
full below; headings inside them belong to the file, not to these
instructions.

${context.map((c) => `### ${c.file}${c.truncated ? ' (truncated)' : ''}${c.redacted ? ` (${c.redacted} value${c.redacted === 1 ? '' : 's'} that looked like credentials replaced with [redacted])` : ''}\n\n\u0060\u0060\u0060\u0060markdown\n${c.text.replace(/\u0060{4,}/g, '\u0060\u0060\u0060')}\n\u0060\u0060\u0060\u0060`).join('\n\n')}
` : '';

  return `# agent-lens: write the project plan

You are helping the owner of this project write the plan that agent-lens
measures progress against. The owner may not read code. Work in plain
language with them throughout.

${situation}

## Step 1 — Ask the owner, once

Send ONE message with at most four short questions, skipping any the evidence
below already answers:

1. In one sentence, what is this app for, and who is it for?
2. What has to work before you would call the first version done?
3. Is anything stuck or waiting on someone else (an approval, an account, a decision)?
4. Is there anything you have decided to leave out for now?

Wait for the answer. If they would rather not answer, carry on from the
evidence alone and say so.

## Step 2 — Write ${hasPlanMd ? 'PLAN.md (it exists: update it, do not replace it)' : 'PLAN.md'}

${hasPlanMd
    ? 'PLAN.md already exists. Edit it in place: keep every step that is there, keep finished steps ticked, and add or re-word steps only where the owner or the evidence says so. Never delete a finished step.'
    : 'Create PLAN.md at the project root.'}

Use exactly this shape:

\`\`\`markdown
<!-- agent-lens:plan -->
# <Project name> — plan

<One sentence: what the app is for and who it is for.>

## <Phase, e.g. "Core">
- [x] <an outcome the owner would notice, that already works>
- [~] <an outcome being built now>
- [ ] <an outcome not started>
- [ ] <an outcome that is stuck> — blocked on <reason, in plain words>

## <Next phase, e.g. "Launch">
- [ ] ...
\`\`\`

Rules:

- **8 to 25 steps**, in 2 to 4 phases, in the order they need to happen.
- **Each step is an outcome a user would notice** ("People can pay for an
  order"), not a technical task ("Add the Stripe SDK").
- **Tick a step only when it works end to end**, judged from the evidence and
  what the owner tells you. Code existing is not enough: a module marked
  "built" below means files exist, not that the feature works. Unsure means
  not ticked; use \`[~]\` when work has clearly started.
- A wrong tick is the worst mistake here. The owner will rely on this list.
- Keep the \`<!-- agent-lens:plan -->\` line at the top: it tells agent-lens
  which file is the plan.
- Do not edit CLAUDE.md, AGENTS.md or any other file. Do not commit unless the
  owner asks.

## Step 3 — Show it

Show the owner the plan and say how many steps are done, in progress and
blocked. Ask if anything is wrong and fix it. Then run
\`npx agent-lens-report\` so the report measures progress against the new plan.

## What the project contains (measured by agent-lens)

${JSON.stringify(mods, null, 1)}

## Recent work (git history, newest first)

${history || '(no git history found)'}
${steps ? `
## The current plan, as agent-lens reads it (${existingPlan.file})

${steps}
` : ''}${contextBlock}`;
}

module.exports = { planPrompt };
