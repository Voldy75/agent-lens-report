#!/usr/bin/env node
'use strict';

/**
 * Self-test. Builds a throwaway git repo, scans it, applies an authoring pass,
 * and checks the report came out intact. Run after installing:
 *
 *   agent-lens-selftest        (if installed globally)
 *   node test/selftest.js       (from a checkout)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BIN = path.join(__dirname, '..', 'bin', 'agent-lens.js');
let pass = 0, fail = 0;

function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? '  — ' + detail : ''}`); }
}

// Every run gets its own fake home folder, so the selftest never reads your
// real agent logs and never adds its throwaway projects to your `ls` list.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-home-'));
const ENV = { ...process.env, HOME, USERPROFILE: HOME };
const run = (args, cwd) => execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: ENV });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const gitInit = (cwd) => {
  try {
    execFileSync('git', ['init', '-q'], { cwd, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'i'], { cwd, stdio: 'ignore' });
  } catch { /* git unavailable; the checks below do not depend on it */ }
};
const stateOf = (cwd) => JSON.parse(fs.readFileSync(path.join(cwd, '.agent-lens', 'state.json'), 'utf8'));

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-selftest-'));
  console.log(`\nagent-lens selftest\n  scratch ${dir}\n`);

  // --- build a small repo -------------------------------------------------
  fs.mkdirSync(path.join(dir, 'src', 'checkout'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'db'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });

  const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n');
  fs.writeFileSync(path.join(dir, 'src/db/client.ts'), body(60));
  fs.writeFileSync(path.join(dir, 'src/catalog/list.ts'), `import { v0 } from '../db/client.js';\n` + body(80));
  fs.writeFileSync(path.join(dir, 'src/catalog/card.ts'), body(30));
  fs.writeFileSync(path.join(dir, 'src/checkout/form.ts'), `import { v0 } from '../catalog/list.js';\n` + body(90));
  fs.writeFileSync(path.join(dir, 'test/catalog.test.ts'), `import { v0 } from '../src/catalog/list.js';\n`);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'selftest-app', version: '0.2.0' }, null, 2));
  fs.writeFileSync(path.join(dir, 'task.md'), [
    '# Task: Build the shop',
    '',
    '- [x] Set up the database',
    '- [x] Product catalog',
    '- [~] Checkout form',
    '- [ ] Payment capture — blocked on gateway approval',
    '- [ ] Order emails'
  ].join('\n'));

  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  try {
    g('init', '-q');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'initial shop scaffold');
  } catch { console.log('  skip  git unavailable — some checks will be weaker'); }

  // --- scan ---------------------------------------------------------------
  let out = '';
  try {
    out = run(['scan'], dir);
  } catch (e) {
    console.log(`  FAIL  scan crashed: ${e.message}`);
    process.exit(1);
  }
  ok('scan runs', out.includes('selftest-app'));

  const stateFile = path.join(dir, '.agent-lens', 'state.json');
  const reportFile = path.join(dir, '.agent-lens', 'report.html');
  ok('state.json written', fs.existsSync(stateFile));
  ok('report.html written', fs.existsSync(reportFile));

  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  ok('modules found', state.modules.length >= 3, `${state.modules.length} modules`);
  ok('imports resolved into edges', state.edges.length >= 2, `${state.edges.length} edges`);
  ok('plan parsed', state.plan.length === 5, `${state.plan.length} steps`);
  ok('done steps detected', state.plan.filter((p) => p.status === 'done').length === 2);
  ok('in-progress step detected', state.plan.some((p) => p.status === 'active'));
  ok('blocked step detected', state.plan.some((p) => p.status === 'blocked'));
  ok('blocker surfaced', state.blockers.length === 1);
  ok('antigravity artifact detected', (state.meta.agentsDetected || []).includes('antigravity'));

  const tested = state.modules.find((m) => m.id.includes('catalog'));
  ok('catalog module present', !!tested);

  const html = fs.readFileSync(reportFile, 'utf8');
  ok('report is self-contained', !/<script\s+src=|<link[^>]+href="http/i.test(html));
  ok('report embeds state', html.includes('const STATE ='));
  ok('no unreplaced placeholders', !html.includes('__STATE__') && !html.includes('__TITLE__'));

  // --- determinism --------------------------------------------------------
  const first = fs.readFileSync(reportFile, 'utf8').match(/const STATE = .*/)[0];
  run(['scan'], dir);
  const second = fs.readFileSync(reportFile, 'utf8').match(/const STATE = .*/)[0];
  ok('two scans give identical state', first === second);

  // --- authoring ----------------------------------------------------------
  const authored = {
    modules: state.modules.slice(0, 2).map((m, i) => ({
      id: m.id, name: ['Checkout', 'Catalog'][i], description: 'Authored in the selftest.'
    })).concat([{ id: 'does-not-exist', name: 'Injected', description: 'should be rejected' }]),
    flows: state.modules.length >= 2 ? [{
      id: 'buy', name: 'Buy something', status: 'built', description: 'Selftest flow.',
      path: state.modules.slice(0, 2).map((m) => ({ module: m.id, note: 'step' }))
    }] : [],
    summary: { headline: 'Authored headline.', subhead: 'Authored subhead.' }
  };
  const af = path.join(dir, 'authored.json');
  fs.writeFileSync(af, JSON.stringify(authored));
  const aout = run(['author', '--apply', af], dir);
  ok('authoring applied', /applied\s+2 names/.test(aout), aout.trim());

  const after = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  ok('authored name took effect', after.modules[0].name === 'Checkout' || after.modules.some((m) => m.name === 'Checkout'));
  ok('fabricated module rejected', !after.modules.some((m) => m.id === 'does-not-exist'));
  ok('measured status untouched', after.modules.every((m) => ['built', 'active', 'flag', 'ghost', 'ext'].includes(m.status)));
  ok('flow accepted', after.flows.length === 1);

  run(['scan'], dir);
  const rescanned = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  ok('authoring survives a rescan', rescanned.flows.length === 1 && rescanned.modules.some((m) => m.name === 'Checkout'));

  // --- plan discovery -----------------------------------------------------
  const disc = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-discovery-'));
  fs.mkdirSync(path.join(disc, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(disc, 'src', 'app'), { recursive: true });
  fs.writeFileSync(path.join(disc, 'src/app/x.ts'), body(40));
  // a decoy changelog that does not use the word "changelog"
  fs.writeFileSync(path.join(disc, 'RELEASE-NOTES.md'),
    '# Release notes\n\n## v2.1.0 - 2026-08-02\n- Add retries\n- Fix totals\n- Build the page\n- Implement search\n');
  fs.writeFileSync(path.join(disc, 'docs/sprint-7.md'),
    '# Sprint 7\n\n## Remaining work\n- [x] Search\n- [~] Checkout\n- [ ] Payments — blocked on keys\n');
  try {
    execFileSync('git', ['init', '-q'], { cwd: disc, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: disc, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'i'], { cwd: disc, stdio: 'ignore' });
  } catch { /* fine */ }
  run(['scan'], disc);
  const ds = JSON.parse(fs.readFileSync(path.join(disc, '.agent-lens', 'state.json'), 'utf8'));
  ok('finds a custom-named plan file', ds.meta.planFile === 'docs/sprint-7.md', String(ds.meta.planFile));
  ok('rejects a disguised changelog', ds.plan.every((p) => !/retries|totals/i.test(p.title)));
  ok('plan statuses survive discovery', ds.plan.some((p) => p.status === 'blocked'));

  // marker beats scoring
  fs.writeFileSync(path.join(disc, 'weird-name.md'),
    '# Notes\n\n<!-- agent-lens:plan -->\n\n- [x] Alpha\n- [ ] Beta\n');
  run(['scan'], disc);
  const ms = JSON.parse(fs.readFileSync(path.join(disc, '.agent-lens', 'state.json'), 'utf8'));
  ok('agent-lens:plan marker wins', ms.meta.planFile === 'weird-name.md', String(ms.meta.planFile));

  // --plan wins over the marker
  const po = run(['scan', '--plan', 'docs/sprint-7.md'], disc);
  ok('--plan overrides everything', /docs\/sprint-7\.md/.test(po));

  // credentials never reach the prompt
  fs.writeFileSync(path.join(disc, 'SETUP.md'), '# Setup\n\nUse `api_key=sk-live-zzz` here.\n');
  run(['scan'], disc);
  const prompt = run(['author', '--prompt'], disc);
  ok('credentials never reach the prompt', !prompt.includes('sk-live-zzz') && /\[redacted\]/.test(prompt));
  // Docs that merely talk about tokens and keys are kept, not skipped.
  write(path.join(disc, 'DESIGN.md'), '# Design\n\nColours come from design tokens. Put your API key in .env as API_KEY=<your key>.\n');
  run(['scan'], disc);
  const prompt2 = run(['author', '--prompt'], disc);
  ok('docs that mention tokens are not skipped', /Colours come from design tokens/.test(prompt2) && !/skipped — looks like/.test(prompt2));

  // --- degradation --------------------------------------------------------
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-bare-'));
  let bareOut = '';
  try { bareOut = run(['scan'], bare); }
  catch (e) { bareOut = 'CRASH: ' + e.message; }
  ok('empty folder does not crash', !bareOut.startsWith('CRASH'));
  ok('empty folder explains itself', /not a git repository|no recognised source files/.test(bareOut));

  fixes();

  console.log(`\n  ${pass} passed, ${fail} failed`);
  console.log(`  open ${reportFile}\n`);
  if (fail) process.exit(1);
}

/* Regression checks for problems found by running 0.2.3 on real projects. */
function fixes() {
  const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n');

  // --- a folder name with spaces, and Claude Code logs for it -------------
  const proj = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-')), 'My Shop App');
  write(path.join(proj, 'src/app/main.ts'), body(30));
  fs.mkdirSync(proj, { recursive: true });
  // Agents log the physical path (on macOS the temp folder /var is really /private/var).
  const real = fs.realpathSync(proj);
  const slug = real.replace(/[^a-zA-Z0-9]/g, '-');
  const usage = { input_tokens: 1e5, cache_read_input_tokens: 1e7, cache_creation_input_tokens: 0, output_tokens: 1e6 };
  const reply = (id) => JSON.stringify({ type: 'assistant', timestamp: '2026-09-01T10:00:00Z', requestId: 'r' + id, message: { id: 'msg_' + id, usage, content: [{ type: 'tool_use', input: { file_path: path.join(real, 'src/app/main.ts') } }] } });
  // One API response is logged as several lines; a second response once.
  write(path.join(HOME, '.claude', 'projects', slug, 's1.jsonl'), [reply(1), reply(1), reply(1), reply(2)].join('\n') + '\n');

  // --- a Codex session whose token_count events are running totals --------
  const tc = (inp, cached, out) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: inp, cached_input_tokens: cached, output_tokens: out } } } });
  write(path.join(HOME, '.codex', 'sessions', '2026', '09', '02', 'rollout-x.jsonl'), [
    JSON.stringify({ type: 'session_meta', timestamp: '2026-09-02T10:00:00Z', payload: { cwd: real } }),
    tc(1e6, 0, 1e5), tc(2.5e6, 1e6, 3e5), tc(4e6, 2e6, 5e5)
  ].join('\n') + '\n');

  // --- an Antigravity task list kept outside the repo ---------------------
  write(path.join(HOME, '.gemini', 'antigravity', 'brain', 'abcdef12-0000', 'task.md'), [
    '# Task', '', `Working in [main.ts](file://${real.split(path.sep).map(encodeURIComponent).join('/').replace(/^\/?/, '/')}/src/app/main.ts)`, '',
    '- [x] Scaffold the app', '- [/] Build the cart', '- [ ] Add payments', ''
  ].join('\n'));
  // Another conversation, for a different project, must be ignored.
  write(path.join(HOME, '.gemini', 'antigravity', 'brain', 'ffff0000-1111', 'task.md'),
    '# Task\n\nSee [x](file:///somewhere/else/x.ts)\n\n- [x] One\n- [x] Two\n- [x] Three\n- [x] Four\n');

  // --- decoys: a README and a setup guide full of checkboxes --------------
  write(path.join(proj, 'README.md'), '# My Shop\n\n## Roadmap\n- [x] a\n- [x] b\n- [ ] c\n- [ ] d\n');
  write(path.join(proj, 'MOBILE_SETUP.md'), '# Mobile setup\n\n## Steps\n' + Array.from({ length: 12 }, (_, i) => `- [ ] Configure thing ${i}`).join('\n') + '\n');
  gitInit(proj);

  const out = run(['scan'], proj);
  const st = stateOf(proj);
  const stat = (label) => ((st.cost.stats || []).find((x) => x.label === label) || {}).value;

  ok('finds Claude Code logs for a folder with spaces', st.meta.agentsDetected.includes('claude-code'), st.meta.agentsDetected.join(','));
  // 2 unique Claude replies (4 log lines) + 3 Codex turns.
  ok('counts each Claude reply once', stat('Replies') === '5', `replies ${stat('Replies')}`);
  // Claude: 2 unique replies x 11.1M = 22.2M (counting every log line gives 44.4M).
  // Codex: the last running total, 4M in + 0.5M out = 4.5M (summing them gives 8.4M).
  ok('token total is not inflated', stat('Tokens') === '26.7M', `tokens ${stat('Tokens')}`);
  ok('cost total matches the weekly chart', Math.abs(st.cost.series.reduce((n, w) => n + w.value, 0) - 26.7) < 0.05, JSON.stringify(st.cost.series));
  ok('finds the Antigravity task list outside the repo', /^Antigravity task list/.test(st.meta.planFile || ''), String(st.meta.planFile));
  ok('Antigravity statuses read', st.plan.length === 3 && st.plan[1].status === 'active', JSON.stringify(st.plan.map((p) => p.status)));
  ok('README is never the plan', st.meta.planFile !== 'README.md');
  ok('a setup guide does not beat a real plan', st.meta.planFile !== 'MOBILE_SETUP.md');
  ok('no noise about agents you do not use', !/no Codex sessions|no Antigravity artifacts|scan was incomplete/i.test(out + fs.readFileSync(path.join(proj, '.agent-lens', 'report.html'), 'utf8')));

  // A doc that explains the marker inside a code block is not using it.
  const doc = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(doc, 'src/a/x.ts'), body(5));
  write(path.join(doc, 'GUIDE-TO-TOOL.md'), '# How it works\n\n## Plan\n\n```markdown\n<!-- agent-lens:plan -->\n```\n\n- [x] a\n- [ ] b\n');
  write(path.join(doc, 'PLAN.md'), '# Plan\n\n- [x] Real one\n- [ ] Real two\n- [ ] Real three\n');
  run(['scan'], doc);
  ok('marker inside a code block is ignored', stateOf(doc).meta.planFile === 'PLAN.md', String(stateOf(doc).meta.planFile));

  // --- plan text: wrapped items and long titles ---------------------------
  const wrap = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(wrap, 'src/a/x.ts'), body(10));
  write(path.join(wrap, 'PLAN.md'), [
    '# Plan', '',
    '- [ ] Export ANDROID_HOME in your shell profile so every build can find the SDK without setting it per command',
    '- [ ] Upload the APNs key to Firebase', '  this is what lets push notifications reach iPhones',
    '- [x] Done thing here', ''
  ].join('\n'));
  run(['scan'], wrap);
  const wp = stateOf(wrap).plan;
  ok('long step titles break between words', wp[0] && !/\w…\w/.test(wp[0].title + wp[0].description) && /…$/.test(wp[0].title) && wp[0].title.endsWith('without…') === false && !/ \w{1,2}…$/.test(wp[0].title), wp[0] && wp[0].title);
  ok('wrapped plan items stay whole', wp.some((p) => /reach iPhones/.test(p.title + ' ' + p.description)), JSON.stringify(wp.map((p) => p.title + ' | ' + p.description)));

  // --- authoring must not freeze the plan or the headline -----------------
  const snap = stateOf(wrap);
  const af = path.join(wrap, 'authored.json');
  write(af, JSON.stringify({
    modules: [{ id: snap.modules[0].id, name: 'Android build', description: 'Build settings.' }],
    summary: { headline: 'Everything is finished!', subhead: 'Trust me.' }
  }));
  run(['author', '--apply', af], wrap);
  const authored = stateOf(wrap);
  ok('agent cannot replace the measured headline', /\[\[1 of 3 steps\]\]/.test(authored.summary.headline), authored.summary.headline);
  ok("agent's summary is shown separately", /Everything is finished/.test(authored.summary.about || ''));
  write(path.join(wrap, 'PLAN.md'), '# Plan\n\n- [x] One\n- [x] Two\n- [x] Three\n- [ ] Four\n');
  run(['scan'], wrap); run(['scan'], wrap);
  const later = stateOf(wrap);
  ok('rescans pick up plan changes after authoring', later.plan.length === 4 && later.plan.filter((p) => p.status === 'done').length === 3, later.summary.headline);
  ok('real plan is not relabelled as reconstructed', later.plan.every((p) => !/reconstructed/.test((p.evidence || []).join())));
  ok('authored names survive two rescans', later.modules.some((m) => m.name === 'Android build'));

  // The cost breakdown follows authored names, and one-off files are not "rewrites".
  const shopMod = st.modules.find((m) => (st.cost.byArea || []).some((r) => r.id === m.id));
  if (shopMod) {
    const af2 = path.join(proj, 'authored.json');
    write(af2, JSON.stringify({ modules: [{ id: shopMod.id, name: 'Storefront', description: 'x' }] }));
    run(['author', '--apply', af2], proj);
  }
  ok('cost breakdown uses authored names', !!shopMod && stateOf(proj).cost.byArea.some((r) => r.label === 'Storefront'), JSON.stringify(stateOf(proj).cost.byArea));
  ok('files changed once are not listed as rewrites', stateOf(proj).health.rows.every((r) => r.rewrites >= 2), JSON.stringify(stateOf(proj).health.rows.map((r) => r.rewrites)));
  ok('"1 test file", not "1 test files"', !/\b1 test files\b/.test(JSON.stringify(stateOf(proj).health)));

  // --- the index and the commands -----------------------------------------
  const idx = JSON.parse(fs.readFileSync(path.join(HOME, '.agent-lens', 'projects.json'), 'utf8'));
  ok('selftest projects stay out of your real ls list', Object.keys(idx).some((p) => p.includes('My Shop App')));
  const gone = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(gone, 'src/a/x.ts'), body(5)); write(path.join(gone, 'PLAN.md'), '# Plan\n\n- [ ] a\n- [ ] b\n- [ ] c\n');
  run(['scan'], gone); fs.rmSync(gone, { recursive: true, force: true });
  ok('ls forgets deleted folders', !run(['ls'], wrap).includes(gone));
  const prompt = run(['author', '--prompt'], wrap);
  ok('printed commands work without a global install', /npx agent-lens-report author --apply/.test(prompt) && !/(^|\s)agent-lens author/m.test(prompt));
  const jsonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  run(['--json'], jsonDir);
  ok('--json leaves nothing behind', !fs.existsSync(path.join(jsonDir, '.agent-lens')));

  // --- imports through shortcuts, baseUrl and workspace packages ---------
  const mono = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(mono, 'apps/web/tsconfig.json'), '{\n  // Next.js style, with a comment and a trailing comma\n  "compilerOptions": { "paths": { "@/*": ["./src/*"], }, },\n}\n');
  write(path.join(mono, 'apps/web/src/lib/cart.ts'), body(20));
  write(path.join(mono, 'apps/web/src/checkout/page.tsx'), "import { v0 } from '@/lib/cart';\nimport { v1 } from '@acme/shared';\n" + body(20));
  write(path.join(mono, 'apps/admin/jsconfig.json'), '{ "compilerOptions": { "baseUrl": "src" } }');
  write(path.join(mono, 'apps/admin/src/users/list.js'), "import { v0 } from 'reports/chart';\n" + body(20));
  write(path.join(mono, 'apps/admin/src/reports/chart.js'), body(20));
  write(path.join(mono, 'packages/shared/package.json'), JSON.stringify({ name: '@acme/shared', main: 'src/index.ts' }));
  write(path.join(mono, 'packages/shared/src/index.ts'), body(20));
  run(['scan'], mono);
  const ms = stateOf(mono);
  const modOf = (file) => (ms.modules.find((m) => (m.sources || []).some((s) => s === file || file.startsWith(s))) || {}).id;
  const hasEdge = (a, b) => ms.edges.some(([x, y]) => x === modOf(a) && y === modOf(b));
  // Small apps are one module each, so check these two at the file level.
  const { collectFiles, resolveImport } = require(path.join(__dirname, '..', 'lib', 'collect', 'files'));
  const mf = collectFiles(mono), mset = new Set(mf.map((f) => f.path));
  ok('follows "@/" shortcuts from the nearest tsconfig', resolveImport('apps/web/src/checkout/page.tsx', '@/lib/cart', mset, mf.resolver) === 'apps/web/src/lib/cart.ts');
  ok('follows baseUrl imports from jsconfig', resolveImport('apps/admin/src/users/list.js', 'reports/chart', mset, mf.resolver) === 'apps/admin/src/reports/chart.js');
  ok('a shortcut from one app does not leak into another', resolveImport('apps/admin/src/users/list.js', '@/lib/cart', mset, mf.resolver) === null);
  ok('follows workspace package imports', hasEdge('apps/web/src/checkout/page.tsx', 'packages/shared/src/index.ts'), JSON.stringify(ms.modules.map((m) => [m.id, m.sources])));

  // A project with no tests at all says so once instead of "100% untested".
  const nt = stateOf(mono).health;
  ok('no-test projects say "no tests" instead of "100% untested"', nt.stats.some((x) => x.label === 'Automated tests' && x.value === 'None') && !nt.stats.some((x) => x.label === 'Untested modules'), JSON.stringify(nt.stats));
  const withTests = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(withTests, 'src/a/x.ts'), body(5));
  write(path.join(withTests, 'src/b/y.ts'), body(5));
  write(path.join(withTests, 'tests/x.test.ts'), "import { v0 } from '../src/a/x';\n");
  run(['scan'], withTests);
  ok('projects with tests still show untested modules', stateOf(withTests).health.stats.some((x) => x.label === 'Untested modules'));

  // Which file counts as the plan changed between scans: say so.
  const flip = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(flip, 'src/a/x.ts'), body(5));
  write(path.join(flip, 'PLAN.md'), '# Plan\n\n- [x] One\n- [ ] Two\n- [ ] Three\n');
  run(['scan'], flip);
  ok('no change note on a first scan', !stateOf(flip).meta.planChanged);
  fs.renameSync(path.join(flip, 'PLAN.md'), path.join(flip, 'ROADMAP.md'));
  const flipOut = run(['scan'], flip);
  const fs2 = stateOf(flip);
  ok('says when the plan file changed between scans', fs2.meta.planChanged && fs2.meta.planChanged.from === 'PLAN.md' && fs2.meta.planChanged.to === 'ROADMAP.md' && /not comparable/.test(fs2.summary.subhead) && /--plan PLAN\.md/.test(flipOut), fs2.summary.subhead);
  run(['scan'], flip);
  ok('the note goes away once it is stable', !stateOf(flip).meta.planChanged);
  ok('nothing opens without a terminal', !/opened in your browser/.test(flipOut));

  // "blocked" only counts when the wording says the step is blocked.
  const { parseCheckboxes } = require(path.join(__dirname, '..', 'lib', 'collect', 'plans'));
  const bl = parseCheckboxes([
    '- [ ] Payments — blocked on provider approval',
    '- [ ] Launch: blocked by legal review',
    '- [ ] Emails (stuck on DNS)',
    '- [ ] Prompts for blocked and pending steps',
    '- [ ] Show which users are blocked from signing in'
  ].join('\n'), 'plan').map((x) => x.status);
  ok('"blocked on/by", "stuck" mark a step blocked', bl[0] === 'blocked' && bl[1] === 'blocked' && bl[2] === 'blocked', bl.join());
  ok('mentioning "blocked" in a feature does not block it', bl[3] === 'pending' && bl[4] === 'pending', bl.join());

  // --- who ticked each step: your agent or you ----------------------------
  const tk = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  const gitc = (args, env) => { try { execFileSync('git', args, { cwd: tk, stdio: 'ignore', env: { ...process.env, ...env } }); } catch { /* no git */ } };
  const asSam = { GIT_AUTHOR_NAME: 'Sam', GIT_AUTHOR_EMAIL: 'sam@example.com', GIT_COMMITTER_NAME: 'Sam', GIT_COMMITTER_EMAIL: 'sam@example.com' };
  const planText = (a, b, c, d) => `# Plan\n\n- [${a}] Sign-in\n- [${b}] Checkout\n- [${c}] Emails\n- [${d}] Search\n- [ ] Launch\n`;
  write(path.join(tk, 'src/a/x.ts'), body(5));
  write(path.join(tk, 'PLAN.md'), planText(' ', ' ', ' ', ' '));
  gitc(['init', '-q']); gitc(['add', '-A']); gitc(['commit', '-qm', 'plan'], asSam);
  write(path.join(tk, 'PLAN.md'), planText('x', ' ', ' ', ' '));
  gitc(['commit', '-qam', 'sign-in works'], asSam);
  write(path.join(tk, 'PLAN.md'), planText('x', 'x', ' ', ' '));
  gitc(['commit', '-qam', 'Checkout done\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>'], asSam);
  // Two ticks not committed yet. The agent's session log shows it editing the plan just now.
  write(path.join(tk, 'PLAN.md'), planText('x', 'x', 'x', '~'));
  const tkSlug = fs.realpathSync(tk).replace(/[^a-zA-Z0-9]/g, '-');
  write(path.join(HOME, '.claude', 'projects', tkSlug, 's.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(),
    message: { id: 'mt1', content: [{ type: 'tool_use', id: 'tt1', name: 'Edit', input: { file_path: path.join(fs.realpathSync(tk), 'PLAN.md') } }] } }) + '\n');
  run(['scan'], tk);
  const tks = stateOf(tk);
  const byTitle = Object.fromEntries(tks.plan.map((p) => [p.title, p.ticked]));
  ok('a tick in a plain commit is credited to you', byTitle['Sign-in'] && byTitle['Sign-in'].by === 'person' && byTitle['Sign-in'].committed, JSON.stringify(byTitle['Sign-in']));
  ok('a tick in a commit Claude Code signed is credited to the agent', byTitle['Checkout'] && byTitle['Checkout'].by === 'agent' && byTitle['Checkout'].agent === 'Claude Code', JSON.stringify(byTitle['Checkout']));
  ok('an uncommitted tick the agent made is credited to it', byTitle['Emails'] && byTitle['Emails'].by === 'agent' && byTitle['Emails'].committed === false, JSON.stringify(byTitle['Emails']));
  ok('steps not started carry no tick', !byTitle['Launch']);
  ok('the plan heading says how many ticks were the agent\'s', /2 were ticked by your agent and 1 by you/.test(tks.headings.plan.sub), tks.headings.plan.sub);
  // Without session evidence, an uncommitted tick is not guessed.
  fs.rmSync(path.join(HOME, '.claude', 'projects', tkSlug), { recursive: true, force: true });
  run(['scan'], tk);
  ok('without evidence, an uncommitted tick is not attributed', stateOf(tk).plan.find((p) => p.title === 'Emails').ticked.by === 'unknown');
  const { agentOf } = require(path.join(__dirname, '..', 'lib', 'collect', 'provenance'));
  ok('recognises Codex, Cursor, Copilot and bot commits', agentOf('Sam', 's@x', 'Fix\n\nCo-authored-by: Codex <codex@openai.com>') === 'Codex'
    && agentOf('Sam', 's@x', 'x\n\nCo-authored-by: Cursor Agent <cursoragent@cursor.com>') === 'Cursor'
    && agentOf('copilot-swe-agent[bot]', 'x@users.noreply.github.com', 'x') === 'GitHub Copilot'
    && agentOf('Sam', 's@x', 'Fixed the claude.md typo') === null, 'signature detection');

  // --- writing the plan with the owner -------------------------------------
  const pp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(pp, 'src/cart/add.ts'), body(10));
  write(path.join(pp, 'README.md'), '# Shop\n\nA small shop. Use API_KEY=sk-ant-abcdefghijklmnopqrstuvwx for testing.\n');
  try { execFileSync('git', ['init', '-q'], { cwd: pp, stdio: 'ignore' }); execFileSync('git', ['add', '-A'], { cwd: pp, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'Add to cart works'], { cwd: pp, stdio: 'ignore' }); } catch { /* no git */ }
  const before2 = fs.readdirSync(pp).sort().join();
  const prompt3 = run(['plan'], pp);
  ok('plan writes nothing', fs.readdirSync(pp).sort().join() === before2);
  ok('with no plan, it asks for a new PLAN.md', /no plan checklist yet/.test(prompt3) && /Create PLAN\.md/.test(prompt3));
  ok('it asks the owner at most four questions, once', /ONE message with at most four short questions/.test(prompt3));
  ok('it carries the evidence: modules and git history', /"folder": "src\/cart/.test(prompt3) && /Add to cart works/.test(prompt3));
  ok('secrets in docs stay out of the plan prompt', !/sk-ant-abcdef/.test(prompt3) && /\[redacted\]/.test(prompt3));


  // --- web requests: screens reaching the server without an import --------
  const { extractRequests, fileRoutes, codeRoutes, buildRequestEdges } = require(path.join(__dirname, '..', 'lib', 'collect', 'requests'));
  const fileOf = (p, text) => {
    const f = { path: p, requests: extractRequests(text || ''), fileRoutes: fileRoutes(p) };
    const cr = codeRoutes(text || ''); f.codeRoutes = cr.routes; f.mounts = cr.mounts;
    return f;
  };
  const reqFiles = [
    // Next.js app router, with a route group and a dynamic segment, in two apps of a monorepo
    fileOf('apps/admin/app/api/flags/route.ts'), // listed first, so only the same-app preference can pick shop's
    fileOf('apps/shop/app/(store)/api/orders/[id]/route.ts'),
    fileOf('apps/shop/app/api/flags/route.ts'),
    fileOf('apps/shop/app/token/route.ts'),
    fileOf('apps/shop/app/checkout/page.tsx', "const o = await fetch(`/api/orders/${id}`); const { data } = useSWR('/api/flags'); await fetch('https://oauth2.googleapis.com/token');"),
    fileOf('apps/shop/app/cart/page.tsx', "await apiFetch('/api/orders/latest'); const note = '/api/flags';"),
    // Next.js pages router, SvelteKit, Nuxt
    fileOf('pages/api/login.ts'),
    fileOf('components/LoginForm.tsx', "axios.post<Session>('/api/login', body)"),
    fileOf('src/routes/api/items/[id]/+server.ts'),
    fileOf('src/lib/items.ts', "const r = await fetch(`${base}/api/items/${itemId}?full=1`);"),
    fileOf('server/api/cart.post.ts'),
    fileOf('pages/cart.vue', "await $fetch('/api/cart', { method: 'POST' })"),
    // Express router mounted under /api
    fileOf('server/index.js', "const users = require('./users'); app.use('/api', users);"),
    fileOf('server/users.js', "router.get('/users/:id', show); router.post('/users', create);"),
    fileOf('web/profile.js', "fetch('/api/users/42'); fetch('/api/users', { method: 'POST' });")
  ];
  const selfOwner = new Map(reqFiles.map((f) => [f.path, f.path]));
  const reqRes = buildRequestEdges(reqFiles, selfOwner);
  const linked = (a, b) => reqRes.edges.some(([x, y, k]) => x === a && y === b && k === 'request');
  ok('links a Next.js screen to its dynamic app-router route', linked('apps/shop/app/checkout/page.tsx', 'apps/shop/app/(store)/api/orders/[id]/route.ts'), JSON.stringify(reqRes.edges));
  ok('in a monorepo, a screen reaches its own app\'s route', linked('apps/shop/app/checkout/page.tsx', 'apps/shop/app/api/flags/route.ts') && !linked('apps/shop/app/checkout/page.tsx', 'apps/admin/app/api/flags/route.ts'));
  ok('a literal path matches a dynamic route; a wrapper call counts', linked('apps/shop/app/cart/page.tsx', 'apps/shop/app/(store)/api/orders/[id]/route.ts'));
  ok('an outside service is not mistaken for a local route', !linked('apps/shop/app/checkout/page.tsx', 'apps/shop/app/token/route.ts'));
  ok('a path string that is not a request is ignored', reqFiles.find((f) => f.path === 'apps/shop/app/cart/page.tsx').requests.join() === '/api/orders/latest');
  ok('pages router, SvelteKit and Nuxt routes are matched', linked('components/LoginForm.tsx', 'pages/api/login.ts') && linked('src/lib/items.ts', 'src/routes/api/items/[id]/+server.ts') && linked('pages/cart.vue', 'server/api/cart.post.ts'), JSON.stringify(reqRes.edges));
  ok('Express routes mounted under a prefix are matched', linked('web/profile.js', 'server/users.js'));

  // End to end: a screen folder and a server folder become separate modules joined by a request.
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(web, 'client/cart.js'), "export async function add(item) { return fetch('/api/cart', { method: 'POST', body: JSON.stringify(item) }); }\n" + body(20));
  write(path.join(web, 'server/index.js'), "const cart = require('./cart');\napp.use('/api', cart);\n" + body(20));
  write(path.join(web, 'server/cart.js'), "router.post('/cart', (req, res) => res.json({}));\n" + body(20));
  run(['scan'], web);
  const ws = stateOf(web);
  ok('web requests appear as connections on the map', ws.edges.some(([a, b, k]) => k === 'request' && a === 'client' && b === 'server'), JSON.stringify(ws.edges));
  ok('the report counts requests found and matched', ws.meta.requests && ws.meta.requests.calls === 1 && ws.meta.requests.matched === 1, JSON.stringify(ws.meta.requests));
  ok('the authoring prompt offers requests for journeys', /"request"\]/.test(run(['author', '--prompt'], web)));

  // --- going in circles --------------------------------------------------
  const loop = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  const commitAt = (cwd, daysAgo, msg) => {
    const when = new Date(Date.now() - daysAgo * 864e5).toISOString();
    const env = { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
    try {
      execFileSync('git', ['add', '-A'], { cwd, stdio: 'ignore' });
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', msg], { cwd, stdio: 'ignore', env });
    } catch { /* git unavailable */ }
  };
  try { execFileSync('git', ['init', '-q'], { cwd: loop, stdio: 'ignore' }); } catch { /* no git */ }
  write(path.join(loop, 'PLAN.md'), '# Plan\n\n- [x] Catalog\n- [~] Checkout\n- [ ] Payments\n');
  write(path.join(loop, 'src/catalog/list.ts'), body(10));
  write(path.join(loop, 'src/checkout/pay.ts'), body(10));
  commitAt(loop, 20, 'plan and scaffold');
  for (let i = 0; i < 6; i++) { write(path.join(loop, 'src/checkout/pay.ts'), body(11 + i)); commitAt(loop, 10 - i, 'fix checkout ' + i); }
  for (let i = 0; i < 6; i++) { write(path.join(loop, `src/catalog/n${i}.ts`), body(3)); commitAt(loop, 9 - i, 'catalog ' + i); }
  const old = new Date(Date.now() - 20 * 864e5);
  fs.utimesSync(path.join(loop, 'PLAN.md'), old, old); // the plan really was last touched 20 days ago

  const loopSlug = fs.realpathSync(loop).replace(/[^a-zA-Z0-9]/g, '-');
  const ts = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const call = (id, name, input) => JSON.stringify({ type: 'assistant', timestamp: ts(2), message: { id: 'm' + id, content: [{ type: 'tool_use', id: 't' + id, name, input }] } });
  const result = (id, text, d) => JSON.stringify({ type: 'user', timestamp: ts(d), message: { content: [{ type: 'tool_result', tool_use_id: 't' + id, is_error: true, content: text }] } });
  const tsErr = (n) => `Exit code 2\nsrc/checkout/pay.ts(${n},3): error TS2345: Argument of type 'string' is not assignable to parameter of type 'number'.`;
  write(path.join(HOME, '.claude', 'projects', loopSlug, 'a.jsonl'), [
    call(1, 'Bash', { command: 'npx tsc' }), result(1, tsErr(4), 3),
    call(2, 'Bash', { command: 'npx tsc' }), result(2, tsErr(9), 3),
    call(3, 'Bash', { command: 'rm -rf x' }), result(3, "The user doesn't want to proceed with this tool use.", 3),
    call(4, 'mcp__browser__click', {}), result(4, 'Error: click timed out', 3)
  ].join('\n') + '\n');
  write(path.join(HOME, '.claude', 'projects', loopSlug, 'b.jsonl'), [
    call(5, 'Bash', { command: 'npx tsc' }), result(5, tsErr(12), 1),
    call(6, 'Bash', { command: 'rm -rf x' }), result(6, "The user doesn't want to proceed with this tool use.", 1),
    call(7, 'Bash', { command: 'rm -rf y' }), result(7, "The user doesn't want to proceed with this tool use.", 1),
    call(8, 'mcp__browser__click', {}), result(8, 'Error: click timed out', 1),
    call(9, 'mcp__browser__click', {}), result(9, 'Error: click timed out', 1)
  ].join('\n') + '\n');

  const loopOut = run(['scan'], loop);
  const lc = stateOf(loop).circles || [];
  const kinds = lc.map((c) => c.kind);
  ok('spots a file that keeps being reworked', lc.some((c) => c.kind === 'rework' && /src\/checkout\/pay\.ts/.test(c.detail) && /6 commits/.test(c.detail)), JSON.stringify(lc.map((c) => c.detail)));
  ok('spots the same error coming back across sessions', lc.some((c) => c.kind === 'failure' && /TS2345/.test(c.detail) && /3 times across 2 agent sessions/.test(c.detail)), JSON.stringify(lc.map((c) => c.detail)));
  ok('declined tool calls and tool hiccups are not errors', lc.filter((c) => c.kind === 'failure').length === 1 && !lc.some((c) => /want to proceed|timed out/.test(c.detail)));
  ok('spots work continuing while the plan stands still', lc.some((c) => c.kind === 'stalled' && /PLAN\.md/.test(c.detail) && /20 days/.test(c.detail)), JSON.stringify(kinds));
  ok('each signal says what to ask the agent', lc.length >= 3 && lc.every((c) => c.ask && c.ask.length > 20));
  ok('scan prints the signals', /watch:\s+.*keeps being reworked/.test(loopOut) && /Ask your agent:/.test(loopOut));
  const loopMod = lc.find((c) => c.kind === 'rework').moduleId;
  write(path.join(loop, 'authored.json'), JSON.stringify({ modules: [{ id: loopMod, name: 'Checkout', description: 'Paying.' }] }));
  run(['author', '--apply', path.join(loop, 'authored.json')], loop);
  ok('signals use authored names', (stateOf(loop).circles || []).some((c) => c.title === 'Checkout keeps being reworked'), JSON.stringify(stateOf(loop).circles.map((c) => c.title)));
  // Ticking the plan clears the stall.
  write(path.join(loop, 'PLAN.md'), '# Plan\n\n- [x] Catalog\n- [x] Checkout\n- [ ] Payments\n');
  run(['scan'], loop);
  ok('updating the plan clears the stall signal', !(stateOf(loop).circles || []).some((c) => c.kind === 'stalled'));
  ok('a quiet project raises nothing', (stateOf(wrap).circles || []).length === 0);

  // --- plan tip: suggest lines for CLAUDE.md, never write them -------------
  const tipProj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(tipProj, 'src/a/x.ts'), body(5));
  write(path.join(tipProj, 'handoff.md'), '# Handoff\n\nNotes for whoever picks this up next, human or agent.\n\n## Plan\n- Search is done\n- Checkout in progress\n- Payments blocked on keys from the provider\n- Order emails\n\n## Status\nWorking on checkout this week.\n');
  const claudeMd = '# My app\n\nUse TypeScript.\n';
  write(path.join(tipProj, 'CLAUDE.md'), claudeMd);
  gitInit(tipProj);
  const before = fs.readdirSync(tipProj).sort().join(',');
  const tipOut = run(['scan'], tipProj);
  const tip = stateOf(tipProj).meta.planTip;
  ok('suggests plan lines when statuses are guesses', !!tip && tip.reason === 'guessed' && tip.planFile === 'handoff.md', JSON.stringify(tip));
  ok('suggestion names the instruction file the project has', !!tip && tip.targets.length === 1 && tip.targets[0].file === 'CLAUDE.md');
  ok('scan points to the plan-tip command', /npx agent-lens-report plan-tip/.test(tipOut));
  ok('CLAUDE.md is never modified', fs.readFileSync(path.join(tipProj, 'CLAUDE.md'), 'utf8') === claudeMd);
  ok('no files are added outside .agent-lens', fs.readdirSync(tipProj).filter((f) => f !== '.agent-lens').sort().join(',') === before.split(',').filter((f) => f !== '.agent-lens').join(','));
  const tipCmd = run(['plan-tip'], tipProj);
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(freshDir, 'src/a/x.ts'), body(5));
  ok('plan-tip works without a scan and writes nothing', /Project plan \(read by agent-lens\)/.test(run(['plan-tip'], freshDir)) && !fs.existsSync(path.join(freshDir, '.agent-lens')));
  ok('plan-tip prints the lines to add', /Project plan \(read by agent-lens\)/.test(tipCmd) && /handoff\.md/.test(tipCmd) && /will not edit/.test(tipCmd));
  const tipHtml = fs.readFileSync(path.join(tipProj, '.agent-lens', 'report.html'), 'utf8');
  const embedded = JSON.parse(tipHtml.match(/const STATE = (.*);\s*$/m)[1]);
  ok('report embeds the suggestion for the page to show', embedded.planTip && embedded.planTip.reason === 'guessed', JSON.stringify(Object.keys(embedded)));
  // Once the user has pasted the lines in, stop asking.
  write(path.join(tipProj, 'CLAUDE.md'), claudeMd + '\n' + tip.text + '\n');
  run(['scan'], tipProj);
  ok('no suggestion once the lines are in CLAUDE.md', !stateOf(tipProj).meta.planTip);
  // A real checklist needs no suggestion.
  ok('no suggestion for a checkbox plan', !stateOf(wrap).meta.planTip);
  // A setup guide that won only because nothing else qualified still gets the suggestion.
  const guideProj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(guideProj, 'src/a/x.ts'), body(5));
  write(path.join(guideProj, 'MOBILE_SETUP.md'), '# Mobile setup\n\n## Steps\n' + Array.from({ length: 12 }, (_, i) => `- [${i < 3 ? 'x' : ' '}] Set up thing ${i}`).join('\n') + '\n\n## Remaining checklist\n- [ ] Submit to the store\n');
  // Like a real one, it has been edited several times.
  gitInit(guideProj);
  for (let i = 0; i < 3; i++) {
    fs.appendFileSync(path.join(guideProj, 'MOBILE_SETUP.md'), `\nNote ${i}.\n`);
    try { execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'edit ' + i], { cwd: guideProj, stdio: 'ignore' }); } catch { /* git unavailable */ }
  }
  run(['scan'], guideProj);
  const gt = stateOf(guideProj);
  ok('suggests a build plan when progress comes from a setup guide', gt.meta.planFile === 'MOBILE_SETUP.md' && gt.meta.planTip && gt.meta.planTip.reason === 'guide' && gt.meta.planTip.planFile === 'PLAN.md', JSON.stringify(gt.meta.planTip));

  // No plan and no instruction files: offer both, with a new PLAN.md.
  const bareTip = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lens-fix-'));
  write(path.join(bareTip, 'src/a/x.ts'), body(5));
  run(['scan'], bareTip);
  const bt = stateOf(bareTip).meta.planTip;
  ok('with no plan, suggests a new PLAN.md for either agent file', !!bt && bt.reason === 'missing' && bt.planFile === 'PLAN.md' && bt.targets.map((t) => t.file).join() === 'CLAUDE.md,AGENTS.md', JSON.stringify(bt));

  // A setup guide in place of a plan, then an existing PLAN.md
  const gp = run(['plan'], guideProj);
  ok('for a setup guide, it asks for a build plan', /counted from MOBILE_SETUP\.md, a setup checklist/.test(gp));
  const ep = run(['plan'], tk);
  ok('for an existing PLAN.md, it updates rather than replaces', /already has a checklist plan in PLAN\.md/.test(ep) && /update it, do not replace it/.test(ep) && /- \[x\] Sign-in/.test(ep));

  // A plan written exactly as the prompt asks is read correctly and wins.
  write(path.join(guideProj, 'PLAN.md'), [
    '<!-- agent-lens:plan -->', '# Mobile app — plan', '', 'Helps people order lunch at work.', '',
    '## Core', '- [x] People can sign in', '- [x] People can browse the menu', '- [~] People can pay for an order',
    '- [ ] People get an email receipt — blocked on email provider approval', '',
    '## Launch', '- [ ] App store listing', '- [ ] First 20 users from the office', ''
  ].join('\n'));
  run(['scan'], guideProj);
  const wp2 = stateOf(guideProj);
  ok('a plan in the prompt\'s format is picked over a setup guide', wp2.meta.planFile === 'PLAN.md', String(wp2.meta.planFile));
  ok('its statuses are read exactly', wp2.plan.map((p) => p.status).join() === 'done,done,active,blocked,pending,pending', wp2.plan.map((p) => p.status).join());
  ok('the plan tip goes away once there is a real plan', !wp2.meta.planTip);

  // --- --explain: everything a scan read, wrote and sent -------------------
  const ex = run(['scan', '--explain'], proj);
  ok('explain lists the project\'s markdown files', /markdown files: .*README\.md/.test(ex) && /MOBILE_SETUP\.md/.test(ex), ex);
  ok('explain says which Claude Code logs were read', /read 1 session file in ~\/\.claude\/projects\/\S/.test(ex) && /read no other project's logs/.test(ex), ex);
  ok('explain says how Codex files were checked', /opened 1 session file in ~\/\.codex\/sessions/.test(ex) && /1 file belongs to this project and was read in full/.test(ex));
  ok('explain says Antigravity conversations were checked', /read the plan files of all 2 conversations/.test(ex) && /1 conversation is about this project/.test(ex));
  ok('explain lists what was written', /Written[\s\S]*\.agent-lens\/state\.json[\s\S]*~\/\.agent-lens\/projects\.json/.test(ex));
  ok('explain reports no network use', /no network connections were attempted/.test(ex));
  ok('a file that does not exist is not listed as read', !/AGENTS\.md|\.agent-lens\.json/.test(ex.split('Written')[0]));
  const exA = JSON.stringify(stateOf(proj).modules), exB = (run(['scan'], proj), JSON.stringify(stateOf(proj).modules));
  ok('explain does not change what the scan finds', exA === exB);
  // The network watch really catches a connection attempt, and lets go afterwards.
  const explainLib = require(path.join(__dirname, '..', 'lib', 'explain'));
  const dnsMod = require('dns'), origLookup = dnsMod.lookup, origRead = fs.readFileSync, origExec = require('child_process').execFileSync;
  const w = explainLib.watch();
  try { dnsMod.lookup('localhost', () => {}); } catch { /* fine */ }
  w.stop();
  ok('explain catches a network attempt', w.ledger.network.length === 1 && /dns localhost/.test(w.ledger.network[0]), JSON.stringify(w.ledger.network));
  ok('explain puts everything back afterwards', dnsMod.lookup === origLookup && fs.readFileSync === origRead && require('child_process').execFileSync === origExec);

  // --- release plumbing ---------------------------------------------------
  const pkgJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const pluginJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8'));
  ok('plugin version matches the package', pluginJson.version === pkgJson.version, `${pluginJson.version} vs ${pkgJson.version}`);
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  ok('CHANGELOG has an entry for this version', new RegExp(`^## \\[?${pkgJson.version.replace(/\./g, '\\.')}\\]?( |$)`, 'm').test(changelog));

  // --- the map: clicking a building must reach the building ---------------
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'lib', 'template.html'), 'utf8');
  const down = (tpl.match(/addEventListener\("pointerdown",[^\n]*/) || [''])[0];
  ok('map does not capture the pointer on press', down && !/setPointerCapture/.test(down));
}

main();
