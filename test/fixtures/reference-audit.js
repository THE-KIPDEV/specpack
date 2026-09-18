/**
 * Prompt Generator Website - CLAUDE.md audit (100% client-side, nothing is uploaded)
 *
 * Verdicts:
 *   keep    - project-specific, removing it can change what the agent does
 *   cut     - describes default behaviour or restates a file the agent can read
 *   offload - real knowledge, but situational: belongs in a file loaded on demand
 */

var LINE_CEILING = 200;   // our hard ceiling for an always-loaded memory file
var LINE_TARGET = 60;     // what a trimmed CLAUDE.md looks like in practice
var CHARS_PER_TOKEN = 4;  // rough English estimate, good enough for a budget

var RE = {
    heading: /^\s{0,3}#{1,6}\s+\S/,
    fence: /^\s*(```|~~~)/,
    bullet: /^\s*([-*+]|\d+[.)])\s+/,
    command: /(^|\s)(npm|pnpm|yarn|bun|npx|make|composer|php|python|pip|pytest|go|cargo|docker|docker-compose|rails|bundle|artisan|prisma|psql|mysql|git|vitest|jest|eslint|ruff|mypy|tsc)\s+[a-z]/i,
    path: /(^|\s|`|\()(\.?\/[\w.\-]+\/[\w.\-\/*]+|[\w.\-]+\/[\w.\-]+\.\w{1,5}|@[\w.\-\/]+\.md)/,
    envvar: /\b[A-Z][A-Z0-9]{2,}_[A-Z0-9_]{2,}\b/,
    constraint: /\b(never|don't|do not|avoid|must not|instead of|breaks|fails|will not work|is broken|gotcha|beware|only ever)\b/i,
    treeGlyph: /[├└│┌─]{1,}/,
    endpoint: /^\s*([-*+]\s*)?(`?)(GET|POST|PUT|PATCH|DELETE)\2\s+`?\//,
    sqlish: /^\s*(model\s+\w+\s*\{|CREATE TABLE|ALTER TABLE|type\s+\w+\s*@|\w+\s+(varchar|integer|bigint|boolean|timestamp|uuid|serial)\b)/i,
    rolePlay: /^\s*(#{1,6}\s*)?(you are|act as|you're|imagine you are|as an? (ai|expert|senior))\b/i,
    politeness: /\b(please|thank you|thanks|kindly|feel free to|don't hesitate)\b/i,
    genericAdvice: /\b(clean,? readable code|write clean code|best practices?|follow (the )?conventions?|meaningful (variable|function|names?)|self[- ]documenting|keep it simple|kiss principle|dry principle|don't repeat yourself|solid principles?|readable and maintainable|maintainable code|proper indentation|comment your code|write good tests|handle errors (properly|gracefully|correctly)|use descriptive names|be consistent|production[- ]ready|modern (javascript|typescript|code)|high[- ]quality code)\b/i,
    depVersion: /^\s*([-*+]\s*)?[`"']?(react|next(\.js)?|vue|nuxt|svelte|angular|typescript|tailwind(css)?|laravel|django|flask|fastapi|express|rails|prisma|drizzle|postgres(ql)?|mysql|redis|node(\.js)?|php|python)[`"']?\s*:?\s*v?\d+(\.\d+)*/i,
    emphasis: /\b(IMPORTANT|CRITICAL|ALWAYS|NEVER|MUST|MANDATORY|REQUIRED)\b/g,
    situational: /^\s*#{1,6}\s*(how to |setup|set[- ]up|installation|getting started|onboarding|troubleshooting|migration|deploy(ment|ing)? guide|release process|api reference|database schema|schema reference|glossary|architecture overview|background|history|changelog|roadmap|faq)\b/i
};

function normalize(s) {
    return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function estimateTokens(str) {
    return Math.ceil(str.length / CHARS_PER_TOKEN);
}

function analyze(text) {
    var rawLines = text.replace(/\r\n/g, '\n').split('\n');
    var lines = [];
    var inFence = false;
    var seen = {};
    var emphasisCount = (text.match(RE.emphasis) || []).length;
    var emphasisInflated = emphasisCount > 5;
    var situationalDepth = 0; // heading level of the situational section we are inside, 0 = none

    for (var i = 0; i < rawLines.length; i++) {
        var raw = rawLines[i];
        var line = { n: i + 1, text: raw, verdict: 'keep', rule: '', why: '' };

        if (RE.fence.test(raw) || inFence) {
            if (RE.fence.test(raw)) inFence = !inFence;
            if (situationalDepth) {
                line.verdict = 'offload';
                line.rule = 'situational section';
                line.why = 'Belongs to a section that is only relevant sometimes — load it on demand instead of every session.';
            } else {
                line.verdict = 'code';
            }
            lines.push(line);
            continue;
        }

        if (raw.trim() === '') {
            line.verdict = 'blank';
            lines.push(line);
            continue;
        }

        var headingLevel = 0;
        if (RE.heading.test(raw)) {
            headingLevel = raw.trim().indexOf(' ');
            if (RE.situational.test(raw)) {
                situationalDepth = headingLevel;
                line.verdict = 'offload';
                line.rule = 'situational section';
                line.why = 'Only a fraction of your sessions need this. Move the section to its own file and point at it with @docs/… so it loads when the task asks for it.';
                lines.push(line);
                continue;
            }
            if (situationalDepth && headingLevel <= situationalDepth) situationalDepth = 0;
        }

        if (situationalDepth) {
            line.verdict = 'offload';
            line.rule = 'situational section';
            line.why = 'Belongs to a section that is only relevant sometimes — load it on demand instead of every session.';
            lines.push(line);
            continue;
        }

        var key = normalize(raw);
        if (key.length > 8 && seen[key]) {
            line.verdict = 'cut';
            line.rule = 'duplicate';
            line.why = 'Same instruction as line ' + seen[key] + '. Repeating it does not make it more likely to be followed.';
            lines.push(line);
            continue;
        }
        if (key.length > 8) seen[key] = i + 1;

        if (RE.rolePlay.test(raw)) {
            line.verdict = 'cut';
            line.rule = 'role-play preamble';
            line.why = 'CLAUDE.md is project memory, not a system prompt. "You are an expert…" costs tokens and changes nothing about the code produced.';
        } else if (RE.treeGlyph.test(raw)) {
            line.verdict = 'offload';
            line.rule = 'file tree';
            line.why = 'The agent can run ls / glob and get the real tree. A pasted tree goes stale within a week and then actively misleads.';
        } else if (RE.endpoint.test(raw)) {
            line.verdict = 'offload';
            line.rule = 'endpoint list';
            line.why = 'Routes live in your router file. Reference it (@app/routes.php) rather than maintaining a second copy here.';
        } else if (RE.sqlish.test(raw)) {
            line.verdict = 'offload';
            line.rule = 'schema dump';
            line.why = 'Your schema file is the source of truth. Point at it — a copy here drifts after the first migration.';
        } else if (RE.depVersion.test(raw) && !RE.constraint.test(raw)) {
            line.verdict = 'cut';
            line.rule = 'restates a manifest';
            line.why = 'package.json / composer.json / requirements.txt already state this, and the agent reads them. Keep it only if the version pin has a non-obvious reason.';
        } else if (RE.genericAdvice.test(raw)) {
            line.verdict = 'cut';
            line.rule = 'default behaviour';
            line.why = 'Removing this line does not make the model write worse code — it already tries to do this. It only dilutes the lines that matter.';
        } else if (RE.politeness.test(raw) && !RE.command.test(raw)) {
            line.verdict = 'cut';
            line.rule = 'filler';
            line.why = 'Politeness and softeners ("please make sure to…") add tokens and no instruction.';
        } else if (emphasisInflated && RE.emphasis.test(raw)) {
            RE.emphasis.lastIndex = 0;
            line.verdict = 'cut';
            line.rule = 'emphasis inflation';
            line.why = 'You shout ' + emphasisCount + ' times in this file. When everything is IMPORTANT, nothing is — keep the caps for the two rules that actually burned you.';
        } else if (raw.length > 180 && !RE.command.test(raw) && !RE.path.test(raw) && !RE.constraint.test(raw) && !/`/.test(raw)) {
            line.verdict = 'cut';
            line.rule = 'prose';
            line.why = raw.length + ' characters of description with no path, no command and no constraint. Prose explains; it does not instruct.';
        } else if (RE.command.test(raw)) {
            line.rule = 'command';
            line.why = 'A command the agent would otherwise guess wrong.';
        } else if (RE.constraint.test(raw)) {
            line.rule = 'constraint';
            line.why = 'A "do not" the agent has no way to infer from the code.';
        } else if (RE.path.test(raw) || RE.envvar.test(raw)) {
            line.rule = 'project fact';
            line.why = 'Names a real path or variable in this repo.';
        } else if (headingLevel) {
            line.rule = 'structure';
            line.why = 'Heading.';
        } else {
            line.rule = 'unverified';
            line.why = 'We cannot tell if this one is load-bearing. Apply the test yourself: would removing it make the agent do the wrong thing? If not, cut it.';
        }

        RE.emphasis.lastIndex = 0;
        lines.push(line);
    }

    // Long fenced blocks: real knowledge, wrong place.
    inFence = false;
    var blockStart = -1;
    var blockLen = 0;
    for (var j = 0; j < lines.length; j++) {
        if (lines[j].verdict !== 'code') continue;
        if (RE.fence.test(lines[j].text)) {
            if (!inFence) { inFence = true; blockStart = j; blockLen = 0; }
            else {
                inFence = false;
                if (blockLen > 12) {
                    for (var k = blockStart; k <= j; k++) {
                        lines[k].verdict = 'offload';
                        lines[k].rule = 'long code block';
                        lines[k].why = blockLen + ' lines of code pasted into memory. Put it in a real file the agent can open, and keep one line here saying when to open it.';
                    }
                }
            }
            continue;
        }
        if (inFence) blockLen++;
    }
    // A pasted tree usually opens with a bare root line ("src/") that no glyph rule catches.
    for (var t = 1; t < lines.length; t++) {
        if (lines[t].rule !== 'file tree' || lines[t].verdict !== 'offload') continue;
        var prev = t - 1;
        while (prev >= 0 && lines[prev].verdict === 'blank') prev--;
        if (prev < 0) continue;
        if (lines[prev].verdict === 'offload' || RE.heading.test(lines[prev].text)) continue;
        if (/^\s*[\w.\-]+\/\s*$/.test(lines[prev].text)) {
            lines[prev].verdict = 'offload';
            lines[prev].rule = 'file tree';
            lines[prev].why = 'Root of a pasted directory tree. The agent can run ls and get the real one — a copy goes stale after the first refactor.';
        }
    }

    for (var m = 0; m < lines.length; m++) {
        if (lines[m].verdict === 'code') { lines[m].verdict = 'keep'; lines[m].rule = lines[m].rule || 'code'; lines[m].why = lines[m].why || 'Short snippet, cheap to keep.'; }
    }

    var stats = { total: 0, keep: 0, cut: 0, offload: 0, blank: 0, tokens: 0, keptTokens: 0, cutTokens: 0, offloadTokens: 0 };
    for (var p = 0; p < lines.length; p++) {
        var L = lines[p];
        var t = estimateTokens(L.text) + 1;
        stats.tokens += t;
        if (L.verdict === 'blank') { stats.blank++; continue; }
        stats.total++;
        if (L.verdict === 'cut') { stats.cut++; stats.cutTokens += t; }
        else if (L.verdict === 'offload') { stats.offload++; stats.offloadTokens += t; }
        else { stats.keep++; stats.keptTokens += t; }
    }
    stats.lines = lines.length;
    stats.bloat = stats.tokens ? Math.round(((stats.cutTokens + stats.offloadTokens) / stats.tokens) * 100) : 0;
    return { lines: lines, stats: stats };
}

function buildTrimmed(lines) {
    var out = [];
    var lastBlank = true;
    for (var i = 0; i < lines.length; i++) {
        var L = lines[i];
        if (L.verdict === 'cut' || L.verdict === 'offload') continue;
        if (L.verdict === 'blank') {
            if (!lastBlank) { out.push(''); lastBlank = true; }
            continue;
        }
        out.push(L.text);
        lastBlank = false;
    }
    // drop headings left with nothing under them
    var cleaned = [];
    for (var j = 0; j < out.length; j++) {
        if (RE.heading.test(out[j])) {
            var k = j + 1;
            while (k < out.length && out[k].trim() === '') k++;
            if (k >= out.length || RE.heading.test(out[k])) continue;
        }
        cleaned.push(out[j]);
    }
    return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// --- rendering ---

function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function verdictLabel(v) {
    if (v === 'cut') return 'cut';
    if (v === 'offload') return 'offload';
    return 'keep';
}

function render(result) {
    var s = result.stats;
    var panel = document.getElementById('auditResult');
    var budgetClass = s.lines > LINE_CEILING ? 'over' : (s.lines > LINE_TARGET ? 'warn' : 'ok');
    var scoreClass = s.bloat >= 50 ? 'over' : (s.bloat >= 25 ? 'warn' : 'ok');

    var verdictLine;
    if (s.bloat >= 50) {
        verdictLine = 'Over half of this file is doing nothing. It is not neutral weight — it is what your real rules are competing against.';
    } else if (s.bloat >= 25) {
        verdictLine = 'There is a solid file in here, wrapped in padding. Cut the red, move the amber, keep the rest.';
    } else {
        verdictLine = 'This one is lean. Read the amber lines anyway — situational knowledge is the thing that grows back.';
    }

    var html = '';
    html += '<div class="audit-scorecard">';
    html += '  <div class="audit-score ' + scoreClass + '"><span class="audit-score-num">' + s.bloat + '%</span><span class="audit-score-label">bloat<br>(tokens that earn nothing)</span></div>';
    html += '  <div class="audit-metrics">';
    html += '    <div class="audit-metric ' + budgetClass + '"><strong>' + s.lines + ' lines</strong><span>ceiling ' + LINE_CEILING + ' &middot; trimmed files land near ' + LINE_TARGET + '</span></div>';
    html += '    <div class="audit-metric"><strong>~' + s.tokens.toLocaleString('en-US') + ' tokens</strong><span>loaded into every single session, before you type anything</span></div>';
    html += '    <div class="audit-metric"><strong>' + s.keep + ' keep &middot; ' + s.cut + ' cut &middot; ' + s.offload + ' offload</strong><span>of ' + s.total + ' non-empty lines</span></div>';
    html += '  </div>';
    html += '</div>';
    html += '<p class="audit-verdict">' + verdictLine + '</p>';

    html += '<div class="audit-legend">';
    html += '<span class="audit-tag keep">keep</span> earns its place';
    html += '<span class="audit-tag cut">cut</span> removing it changes nothing';
    html += '<span class="audit-tag offload">offload</span> real knowledge, wrong place — load it on demand';
    html += '</div>';

    html += '<div class="audit-lines">';
    for (var i = 0; i < result.lines.length; i++) {
        var L = result.lines[i];
        if (L.verdict === 'blank') continue;
        html += '<div class="audit-line ' + L.verdict + '">';
        html += '<span class="audit-line-n">' + L.n + '</span>';
        html += '<code class="audit-line-code">' + esc(L.text.length > 200 ? L.text.slice(0, 200) + '…' : L.text) + '</code>';
        html += '<span class="audit-tag ' + L.verdict + '">' + verdictLabel(L.verdict) + '</span>';
        if (L.why) html += '<p class="audit-line-why"><strong>' + esc(L.rule) + '</strong> — ' + esc(L.why) + '</p>';
        html += '</div>';
    }
    html += '</div>';

    var trimmed = buildTrimmed(result.lines);
    var trimmedLines = trimmed.split('\n').length;
    html += '<div class="audit-output">';
    html += '<div class="audit-output-head"><h3>Your file, minus the noise — ' + trimmedLines + ' lines</h3>';
    html += '<div><button type="button" class="btn btn-sm btn-outline" id="auditCopyBtn">Copy</button> ';
    html += '<button type="button" class="btn btn-sm btn-primary" id="auditDlBtn">Download CLAUDE.md</button></div></div>';
    html += '<textarea id="auditTrimmed" class="audit-trimmed" rows="14" spellcheck="false">' + esc(trimmed) + '</textarea>';
    html += '<p class="audit-note">Keep-only, in your original order. The offloaded lines are not deleted from your repo — move them into files and reference them with <code>@path/to/file.md</code> so they load when the task actually needs them.</p>';
    html += '</div>';

    panel.innerHTML = html;
    panel.hidden = false;

    document.getElementById('auditCopyBtn').addEventListener('click', function () {
        var ta = document.getElementById('auditTrimmed');
        navigator.clipboard.writeText(ta.value).then(function () {
            var b = document.getElementById('auditCopyBtn');
            b.textContent = 'Copied';
            setTimeout(function () { b.textContent = 'Copy'; }, 1800);
        });
    });
    document.getElementById('auditDlBtn').addEventListener('click', function () {
        var blob = new Blob([document.getElementById('auditTrimmed').value], { type: 'text/markdown' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'CLAUDE.md';
        a.click();
        URL.revokeObjectURL(url);
        if (typeof kp === 'function') kp('cta_click', { tool: 'claude-md-audit', action: 'download_trimmed' });
    });

    if (typeof kp === 'function') kp('tool_started', { tool: 'claude-md-audit', bloat: s.bloat, lines: s.lines });
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

var SAMPLE = [
    '# CLAUDE.md',
    '',
    'You are an expert senior full-stack developer with 10 years of experience.',
    'Please always write clean, readable and maintainable code.',
    'IMPORTANT: follow best practices at all times.',
    'IMPORTANT: use meaningful variable names.',
    'IMPORTANT: handle errors gracefully.',
    'ALWAYS write production-ready code.',
    'NEVER write code that is not production-ready.',
    '',
    '## Tech stack',
    '- Next.js 15.1',
    '- React 19.0',
    '- TypeScript 5.6',
    '- TailwindCSS 3.4',
    '- Prisma 6.1',
    '',
    '## Database schema',
    'model User {',
    '  id        String   @id @default(cuid())',
    '  email     String   @unique',
    '  createdAt DateTime @default(now())',
    '}',
    '',
    '## API reference',
    '- GET /api/users',
    '- POST /api/users',
    '- DELETE /api/users/:id',
    '',
    '## Project structure',
    'src/',
    '├── app/',
    '│   ├── (marketing)/',
    '│   └── api/',
    '└── lib/',
    '',
    '## Commands',
    '- pnpm dev — starts the dev server on port 3001, not 3000',
    '- pnpm test:e2e — needs a seeded DB, run pnpm db:seed first',
    '',
    '## Rules that actually bit us',
    '- Never import from src/legacy/* — it is scheduled for deletion, the linter does not catch it.',
    '- Do not run prisma migrate dev against staging; staging shares its DB with the demo tenant.',
    '- Our design tokens live in lib/tokens.ts. Do not add raw hex values to Tailwind classes.'
].join('\n');

document.addEventListener('DOMContentLoaded', function () {
    var input = document.getElementById('auditInput');
    var btn = document.getElementById('auditBtn');
    var sampleBtn = document.getElementById('auditSampleBtn');
    if (!input || !btn) return;

    btn.addEventListener('click', function () {
        var text = input.value;
        if (!text || text.trim().length < 20) {
            input.focus();
            input.classList.add('audit-input-error');
            setTimeout(function () { input.classList.remove('audit-input-error'); }, 1200);
            return;
        }
        render(analyze(text));
    });

    if (sampleBtn) {
        sampleBtn.addEventListener('click', function () {
            input.value = SAMPLE;
            render(analyze(SAMPLE));
        });
    }
});
