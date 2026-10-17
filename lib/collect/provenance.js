'use strict';
const fs = require('fs');
const path = require('path');
const { git } = require('./git');

/**
 * Who ticked each plan step: your agent, or you?
 *
 * Once an agent maintains the plan, "done" can mean "the agent says it's
 * done". The report should show where each status came from, so the person
 * reading it knows which ticks to double-check.
 *
 * For each step's line, `git blame` gives the commit that last changed it.
 * That commit is the agent's when it carries an agent's signature: the
 * Co-Authored-By trailer Claude Code adds, Codex/Cursor/Copilot equivalents,
 * or a bot author. A line changed since the last commit is credited to the
 * agent only when its session log shows it editing the plan file after that
 * commit; otherwise it is "not committed yet", owner unknown.
 */

const AGENT_SIGNATURES = [
  [/co-authored-by:\s*claude\b|generated with \[?claude code|claude\.com\/claude-code|noreply@anthropic\.com/i, 'Claude Code'],
  [/co-authored-by:\s*(?:openai\s+)?codex\b|codex@openai\.com|chatgpt-codex-connector/i, 'Codex'],
  [/co-authored-by:\s*cursor\b|cursoragent@cursor\.com/i, 'Cursor'],
  [/co-authored-by:\s*(?:github\s+)?copilot\b|copilot-swe-agent|copilot@github\.com/i, 'GitHub Copilot'],
  [/co-authored-by:\s*(?:google\s+)?(?:gemini|jules|antigravity)\b/i, 'Gemini'],
  [/co-authored-by:\s*aider\b|^aider:/im, 'Aider'],
  [/co-authored-by:\s*devin\b|devin-ai-integration/i, 'Devin']
];
const BOT_AUTHOR = /\[bot\]|\bbot@|^(claude|codex|cursor|copilot|devin|aider)\b/i;

/** Which agent signed this commit, if any. */
function agentOf(author, email, message) {
  const text = `${author} <${email}>\n${message}`;
  for (const [re, name] of AGENT_SIGNATURES) if (re.test(text)) return name;
  if (BOT_AUTHOR.test(author) || BOT_AUTHOR.test(email)) return author.replace(/\[bot\]/i, '').trim() || 'a bot';
  return null;
}

/** git blame --line-porcelain -> per line: { hash, author, email, time }. */
function blame(root, file) {
  const raw = git(root, ['blame', '--line-porcelain', '--', file]);
  if (!raw) return null;
  const lines = {};
  let cur = null;
  for (const l of raw.split('\n')) {
    const head = l.match(/^([0-9a-f]{40}) \d+ (\d+)/);
    if (head) { cur = { hash: head[1], line: Number(head[2]) }; continue; }
    if (!cur) continue;
    if (l.startsWith('author ')) cur.author = l.slice(7);
    else if (l.startsWith('author-mail ')) cur.email = l.slice(12).replace(/[<>]/g, '');
    else if (l.startsWith('author-time ')) cur.time = Number(l.slice(12)) * 1000;
    else if (l.startsWith('\t')) { lines[cur.line] = cur; cur = null; }
  }
  return lines;
}

/** Full messages for a set of commits, in one git call. */
function messages(root, hashes) {
  const out = {};
  if (!hashes.length) return out;
  const raw = git(root, ['show', '-s', '--format=%H%x01%B%x02', ...hashes]) || '';
  for (const chunk of raw.split('\x02')) {
    const [hash, body] = chunk.trim().split('\x01');
    if (hash) out[hash.trim()] = body || '';
  }
  return out;
}

/** Latest time the agent edited this file, from session logs (ms), or 0. */
function agentEditedAt(root, file, sessions) {
  const want = [path.resolve(root, file)];
  try { want.push(fs.realpathSync(path.join(root, file))); } catch { /* gone */ }
  let latest = 0;
  for (const [abs, entry] of Object.entries((sessions && sessions.edits) || {})) {
    if (!want.includes(path.resolve(abs))) continue;
    for (const ts of Object.values(entry.sessions || {})) if (ts > latest) latest = ts;
  }
  return latest;
}

const UNCOMMITTED = /^0{40}$/;

/**
 * @returns { [line]: { by: 'agent'|'person'|'unknown', agent?, when, commit?, committed } } or null
 */
function tickProvenance(root, planFile, steps, sessions) {
  if (!planFile || /^Antigravity /.test(planFile)) return null;
  const wanted = steps.filter((s) => s.line && s.status !== 'pending');
  if (!wanted.length) return null;
  const blamed = blame(root, planFile);
  if (!blamed) return null; // not a git repo, or the file is untracked

  const hashes = [...new Set(wanted.map((s) => blamed[s.line] && blamed[s.line].hash).filter((h) => h && !UNCOMMITTED.test(h)))];
  const msg = messages(root, hashes);
  const agentEdit = agentEditedAt(root, planFile, sessions);
  const lastCommit = Math.max(0, ...hashes.map((h) => (Object.values(blamed).find((b) => b.hash === h) || {}).time || 0));

  const out = {};
  for (const s of wanted) {
    const b = blamed[s.line];
    if (!b) continue;
    if (UNCOMMITTED.test(b.hash)) {
      // Changed since the last commit. Credit the agent only with evidence.
      const byAgent = agentEdit && agentEdit >= lastCommit;
      out[s.line] = byAgent
        ? { by: 'agent', agent: 'Claude Code', when: new Date(agentEdit).toISOString(), committed: false }
        : { by: 'unknown', committed: false };
      continue;
    }
    const agent = agentOf(b.author || '', b.email || '', msg[b.hash] || '');
    out[s.line] = {
      by: agent ? 'agent' : 'person',
      agent: agent || undefined,
      when: b.time ? new Date(b.time).toISOString() : undefined,
      commit: b.hash.slice(0, 7),
      committed: true
    };
  }
  return out;
}

module.exports = { tickProvenance, agentOf };
