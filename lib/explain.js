'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

/**
 * --explain: everything a scan read, wrote and sent, in plain words.
 *
 * agent-lens reads people's agent session logs, which is a lot to ask of a
 * tool nobody has heard of. "Read the source" doesn't help someone who
 * doesn't read code, so this shows them instead.
 *
 * Rather than trusting a hand-kept list of read sites (which goes stale the
 * day someone adds one), the file, git and network functions are wrapped for
 * the length of the scan and every call is recorded. Network functions are
 * recorded and still allowed, so the report is honest even if a future
 * change starts using the network: the count would then not be zero.
 */

function watch() {
  const ledger = { reads: new Set(), lists: new Set(), writes: new Set(), git: [], network: [] };
  const restore = [];
  const wrap = (obj, name, record) => {
    const orig = obj && obj[name];
    if (typeof orig !== 'function') return;
    // Record only calls that succeed: a file that was looked for but does not
    // exist was not read. (Network calls are recorded as attempts, below.)
    obj[name] = function (...args) {
      const result = orig.apply(this, args);
      try { record(...args); } catch { /* never break the scan */ }
      return result;
    };
    restore.push(() => { obj[name] = orig; });
  };
  const p = (x) => (typeof x === 'string' ? x : x instanceof URL ? x.pathname : Buffer.isBuffer(x) ? x.toString() : null);

  wrap(fs, 'readFileSync', (f) => { if (typeof f !== 'number' && p(f)) ledger.reads.add(path.resolve(p(f))); });
  wrap(fs, 'createReadStream', (f) => { if (p(f)) ledger.reads.add(path.resolve(p(f))); });
  wrap(fs, 'readdirSync', (d) => { if (p(d)) ledger.lists.add(path.resolve(p(d))); });
  wrap(fs, 'writeFileSync', (f) => { if (typeof f !== 'number' && p(f)) ledger.writes.add(path.resolve(p(f))); });
  wrap(fs, 'appendFileSync', (f) => { if (typeof f !== 'number' && p(f)) ledger.writes.add(path.resolve(p(f))); });
  wrap(cp, 'execFileSync', (cmd, args) => { if (cmd === 'git') ledger.git.push((args || []).join(' ')); });

  // Network: record the attempt before it runs, so even a failing call counts.
  const wrapFirst = (obj, name, record) => {
    const orig = obj && obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = function (...args) { try { record(...args); } catch { /* never break the scan */ } return orig.apply(this, args); };
    restore.push(() => { obj[name] = orig; });
  };
  const net = (kind) => (...args) => {
    const a = args[0];
    const where = typeof a === 'string' ? a : a && (a.href || a.host || a.hostname || (a.port && `port ${a.port}`)) || '?';
    ledger.network.push(`${kind} ${where}`);
  };
  for (const mod of ['http', 'https']) { const m = require(mod); wrapFirst(m, 'request', net(mod)); wrapFirst(m, 'get', net(mod)); }
  const n = require('net'); wrapFirst(n, 'connect', net('net')); wrapFirst(n, 'createConnection', net('net'));
  wrapFirst(require('tls'), 'connect', net('tls'));
  wrapFirst(require('dns'), 'lookup', net('dns'));
  if (typeof globalThis.fetch === 'function') wrapFirst(globalThis, 'fetch', net('fetch'));

  return { ledger, stop: () => restore.reverse().forEach((r) => r()) };
}

const plural = (n, word, many) => `${n} ${n === 1 ? word : many || word + 's'}`;

/** Turn the ledger into a short, plain-language account. */
function describe(ledger, { root, home = os.homedir(), sources = {}, packageDir = path.join(__dirname, '..') }) {
  const roots = [path.resolve(root)];
  try { roots.push(fs.realpathSync(root)); } catch { /* gone */ }
  const inside = (f, dir) => f === dir || f.startsWith(dir + path.sep);
  const inProject = (f) => roots.some((r) => inside(f, r));
  const rel = (f) => { const r = roots.find((x) => inside(f, x)); return path.relative(r, f).split(path.sep).join('/') || '.'; };
  const tilde = (f) => (inside(f, home) ? '~' + f.slice(home.length) : f).split(path.sep).join('/');

  const claude = path.join(home, '.claude', 'projects');
  const codex = path.join(home, '.codex', 'sessions');
  const gemini = path.join(home, '.gemini', 'antigravity', 'brain');
  const own = path.join(home, '.agent-lens');

  const reads = [...ledger.reads];
  const project = reads.filter(inProject).map(rel).filter((f) => !f.startsWith('.agent-lens/'));
  const md = project.filter((f) => /\.(md|markdown|mdx)$/i.test(f));
  const config = project.filter((f) => /(^|\/)(package\.json|[tj]sconfig\.json|\.agent-lens\.json)$/.test(f));
  const code = project.filter((f) => !md.includes(f) && !config.includes(f));
  const ownState = reads.filter(inProject).map(rel).filter((f) => f.startsWith('.agent-lens/'));
  const claudeFiles = reads.filter((f) => inside(f, claude));
  const codexFiles = reads.filter((f) => inside(f, codex));
  const geminiFiles = reads.filter((f) => inside(f, gemini));
  const other = reads.filter((f) => !inProject(f) && ![claude, codex, gemini, own, packageDir].some((d) => inside(f, d)));

  const out = [];
  const section = (title, lines) => { if (lines.length) out.push(`  ${title}`, ...lines.map((l) => `    ${l}`), ''); };
  const list = (files, max = 6) => files.slice(0, max).join(', ') + (files.length > max ? `, and ${files.length - max} more` : '');

  section('Your project folder', [
    `${plural(code.length, 'code file')} (to measure size, imports and web requests)`,
    md.length ? `${plural(md.length, 'markdown file')}: ${list(md)}` : null,
    config.length ? `${plural(config.length, 'settings file')}: ${list(config)}` : null,
    ownState.length ? `agent-lens's own saved files: ${list(ownState)}` : null
  ].filter(Boolean));

  section('Git (read-only commands)', ledger.git.length
    ? [...new Set(ledger.git.map((g) => 'git ' + g.split(' ').slice(0, 3).join(' ')))]
    : ['none (not a git repository)']);

  section('Claude Code logs', [
    ledger.lists.has(claude) ? `listed the folder names in ${tilde(claude)} to find this project's (names only)` : `${tilde(claude)} not found`,
    claudeFiles.length
      ? `read ${plural(claudeFiles.length, 'session file')} in ${list([...new Set(claudeFiles.map((f) => tilde(path.join(claude, path.relative(claude, f).split(path.sep)[0]))))], 2)}`
      : 'read no session files: none belong to this folder',
    'read no other project\'s logs'
  ].filter(Boolean));

  const cx = sources.codex;
  section('Codex logs', codexFiles.length || (cx && cx.checked)
    ? (() => {
      const checked = cx ? cx.checked : codexFiles.length, mine = cx ? cx.mine : 0, others = checked - mine;
      return [
        `opened ${plural(checked, 'session file')} in ${tilde(codex)}; each one's first line names the folder it belongs to`,
        mine ? `${plural(mine, 'file')} ${mine === 1 ? 'belongs' : 'belong'} to this project and ${mine === 1 ? 'was' : 'were'} read in full` : 'none belong to this project',
        others ? `${others === checked ? (others === 1 ? 'it was' : 'they were') : `the other ${plural(others, 'file')} ${others === 1 ? 'was' : 'were'}`} closed after that first line` : null
      ].filter(Boolean);
    })()
    : [`${tilde(codex)} not found or empty`]);

  const ag = sources.antigravity;
  section('Antigravity', ag && ag.checked
    ? [`read the plan files of all ${plural(ag.checked, 'conversation')} in ${tilde(gemini)} (${plural(geminiFiles.length, 'file')}) to see which link to this folder`,
      ag.mine ? `${plural(ag.mine, 'conversation')} ${ag.mine === 1 ? 'is' : 'are'} about this project` : 'none are about this project; nothing from them is used']
    : [`${tilde(gemini)} not found or empty`]);

  if (other.length) section('Elsewhere', other.slice(0, 8).map(tilde));

  const writes = [...ledger.writes].map((f) => (inProject(f) ? rel(f) : tilde(f)));
  section('Written', writes.length ? writes : ['nothing']);

  section('Network', ledger.network.length
    ? [`${plural(ledger.network.length, 'connection')} attempted:`, ...ledger.network.slice(0, 5)]
    : ['no network connections were attempted; nothing left this machine']);

  return 'What agent-lens read for this scan\n\n' + out.join('\n');
}

module.exports = { watch, describe };
