/* Visra Watch client app — zero innerHTML, zero localStorage, zero external requests. */
(function () {
  'use strict';

  const DATA = window.VISRA_WATCH_DATA;
  const state = {
    tab: 'tracker',
    setupId: 'local',
    statusFilter: 'ALL',
    trackFilter: 'all',
    search: '',
    lastScrubbedSummary: '',
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'className') node.className = String(v);
        else if (k === 'text') node.textContent = String(v);
        else if (k.startsWith('on') && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child === null || child === undefined) continue;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function statusBadgeClass(status) {
    switch (status) {
      case 'TESTED': return 'badge badge-tested';
      case 'MOCKED': return 'badge badge-mocked';
      case 'CODE_ONLY': return 'badge badge-code';
      case 'OUT_OF_SCOPE': return 'badge badge-oos';
      default: return 'badge badge-planned';
    }
  }

  function statusLabel(status) {
    return status === 'CODE_ONLY' ? 'CODE ONLY' : status.replaceAll('_', ' ');
  }

  function calcTrackScore(items) {
    const total = items.length || 1;
    let earned = 0;
    const counts = { TESTED: 0, MOCKED: 0, CODE_ONLY: 0, PLANNED: 0 };
    for (const item of items) {
      earned += DATA.credits[item.status] ?? 0;
      counts[item.status] = (counts[item.status] || 0) + 1;
    }
    return {
      total: items.length,
      earned,
      pct: Math.round((earned / total) * 1000) / 10,
      counts,
    };
  }

  function scrubText(raw) {
    return String(raw)
      .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]')
      .replace(/v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[TOKEN_REDACTED]')
      .replace(/\/Users\/[^/\s"'`]+/g, '/Users/[USER]')
      .replace(/\/home\/[^/\s"'`]+/g, '/home/[USER]')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (ip) => (ip === '127.0.0.1' ? ip : '[IP]'));
  }

  function copyText(text, feedbackEl, msg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => { feedbackEl.textContent = msg; },
        () => { feedbackEl.textContent = 'Clipboard unavailable in this context. Copy manually from snippet.'; },
      );
    } else {
      feedbackEl.textContent = 'Clipboard unavailable in this context.';
    }
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('is-active'));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('is-active'));
    const targetView = document.getElementById(`view-${tab}`);
    const targetBtn = document.querySelector(`.nav-btn[data-tab="${tab}"]`);
    if (targetView) targetView.classList.add('is-active');
    if (targetBtn) targetBtn.classList.add('is-active');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderScoresAndHero() {
    const coreItems = DATA.capabilities.filter((c) => c.track === 'core');
    const cloudItems = DATA.capabilities.filter((c) => c.track === 'cloud');
    const core = calcTrackScore(coreItems);
    const cloud = calcTrackScore(cloudItems);
    const overall = calcTrackScore(DATA.capabilities);

    document.getElementById('hero-updated').textContent = `Updated ${DATA.updatedDate}`;
    document.getElementById('live-pill').textContent = `${DATA.latestTag} · ${DATA.testSummary}`;
    document.getElementById('hero-strip').textContent =
      `${DATA.stats.tags} git tags | ${DATA.stats.migrations} PG17 migrations | ${DATA.stats.sourceAndTestFiles} TS/MJS files (${DATA.stats.totalTsLines.toLocaleString()} lines) | ${DATA.stats.requiredDeps} required dep (pg)`;
    document.getElementById('score-overall').textContent = `${overall.pct.toFixed(1)}%`;

    const quick = document.getElementById('quick-grid');
    clear(quick);
    const tiles = [
      { label: 'Ontology & Action Core', badge: 'Track A', cls: 'badge-tested', val: `${core.pct.toFixed(1)}%`, note: `${core.counts.TESTED} tested, ${core.counts.MOCKED} mocked, ${core.counts.PLANNED} planned` },
      { label: 'Cluster & Adoption', badge: 'Track B', cls: 'badge-code', val: `${cloud.pct.toFixed(1)}%`, note: `${cloud.counts.TESTED} tested, ${cloud.counts.CODE_ONLY} code-only, ${cloud.counts.PLANNED} planned` },
      { label: 'Live Verified', badge: 'TESTED', cls: 'badge-tested', val: `${overall.counts.TESTED}/${overall.total}`, note: 'PostgreSQL 17, DuckDB v2.0.1, local HTTP & CI' },
      { label: 'External Gaps', badge: 'HONEST', cls: 'badge-mocked', val: `${overall.counts.MOCKED + overall.counts.CODE_ONLY + overall.counts.PLANNED}`, note: 'Mocked, lint-only, or not built/published yet' },
    ];
    for (const t of tiles) {
      quick.appendChild(
        el('div', { className: 'quick-tile' }, [
          el('div', { className: 'quick-tile-top' }, [
            el('span', { className: 'quick-tile-label', text: t.label }),
            el('span', { className: `badge ${t.cls}`, text: t.badge }),
          ]),
          el('div', { className: 'quick-tile-val', text: t.val }),
          el('div', { className: 'quick-tile-note', text: t.note }),
        ]),
      );
    }

    const kpiGrid = document.getElementById('kpi-grid');
    clear(kpiGrid);
    const kpis = [
      { val: `${overall.counts.TESTED}`, label: 'TESTED (1.0)' },
      { val: `${overall.counts.MOCKED}`, label: 'MOCKED (0.5)' },
      { val: `${overall.counts.CODE_ONLY}`, label: 'CODE ONLY (0.25)' },
      { val: `${overall.counts.PLANNED}`, label: 'PLANNED (0.0)' },
    ];
    for (const k of kpis) {
      kpiGrid.appendChild(
        el('div', { className: 'kpi-tile' }, [
          el('div', { className: 'kpi-val', text: k.val }),
          el('div', { className: 'kpi-label', text: k.label }),
        ]),
      );
    }

    const tracksNode = document.getElementById('tracks-container');
    clear(tracksNode);
    for (const tr of DATA.tracks) {
      const subset = DATA.capabilities.filter((c) => c.track === tr.id);
      const s = calcTrackScore(subset);
      const testedPct = (s.counts.TESTED / s.total) * 100;
      const mockedPct = ((s.counts.MOCKED * 0.5) / s.total) * 100;
      const codePct = ((s.counts.CODE_ONLY * 0.25) / s.total) * 100;
      const segTested = el('div', { className: 'seg-tested' });
      segTested.style.width = `${testedPct.toFixed(2)}%`;
      const segMocked = el('div', { className: 'seg-mocked' });
      segMocked.style.width = `${mockedPct.toFixed(2)}%`;
      const segCode = el('div', { className: 'seg-code' });
      segCode.style.width = `${codePct.toFixed(2)}%`;
      tracksNode.appendChild(
        el('div', { className: 'track-block' }, [
          el('div', { className: 'track-header' }, [
            el('span', { className: 'track-title', text: tr.label }),
            el('span', { className: 'track-score', text: `${s.earned.toFixed(2)} / ${s.total} weighted (${s.pct.toFixed(1)}%)` }),
          ]),
          el('p', { className: 'muted', text: tr.goal }),
          el('div', { className: 'track-bar', role: 'progressbar', 'aria-valuenow': String(s.pct), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': tr.label }, [
            segTested,
            segMocked,
            segCode,
          ]),
          el('div', { className: 'track-legend' }, [
            el('span', { text: `TESTED: ${s.counts.TESTED}` }),
            el('span', { text: `MOCKED: ${s.counts.MOCKED} (+${(s.counts.MOCKED * 0.5).toFixed(1)} credit)` }),
            el('span', { text: `CODE ONLY: ${s.counts.CODE_ONLY} (+${(s.counts.CODE_ONLY * 0.25).toFixed(2)} credit)` }),
            el('span', { text: `PLANNED: ${s.counts.PLANNED}` }),
          ]),
          el('div', { className: 'track-milestones' }, tr.milestones.map((m) => el('span', { text: m }))),
        ]),
      );
    }
  }

  function renderSetupChecker() {
    const pills = document.getElementById('setup-pills');
    const verdict = document.getElementById('setup-verdict');
    clear(pills);
    clear(verdict);
    const active = DATA.setupProfiles.find((p) => p.id === state.setupId) || DATA.setupProfiles[0];

    for (const p of DATA.setupProfiles) {
      pills.appendChild(
        el('button', {
          type: 'button',
          className: `filter-pill${p.id === active.id ? ' is-active' : ''}`,
          text: p.label,
          onclick: () => {
            state.setupId = p.id;
            renderSetupChecker();
          },
        }),
      );
    }

    verdict.appendChild(el('strong', { text: active.verdict }));
    verdict.appendChild(el('ul', null, active.points.map((pt) => el('li', { text: pt }))));
  }

  function renderGoalsAndLimits() {
    const goals = document.getElementById('goals-grid');
    clear(goals);
    goals.appendChild(
      el('div', { className: 'goal-card' }, [
        el('h3', { text: 'Completed so far (v0.1.0 to v1.1.0 + local watch)' }),
        el('ul', { className: 'plain-list' }, DATA.doneSummary.map((item) => el('li', { text: item }))),
      ]),
    );
    goals.appendChild(
      el('div', { className: 'goal-card' }, [
        el('h3', { text: 'Next targets to achieve' }),
        el('ul', { className: 'plain-list' }, DATA.goalSummary.map((item) => el('li', { text: item }))),
      ]),
    );

    const limits = document.getElementById('limits-list');
    clear(limits);
    for (const l of DATA.limits) limits.appendChild(el('li', { text: l }));

    const oos = document.getElementById('oos-list');
    clear(oos);
    for (const o of DATA.outOfScope) oos.appendChild(el('li', { text: o }));

    document.getElementById('ai-disclosure').textContent = DATA.aiDisclosure;
  }

  function renderMatrixFilters() {
    const statusBox = document.getElementById('status-filters');
    clear(statusBox);
    const statuses = [
      { id: 'ALL', label: 'All statuses' },
      { id: 'TESTED', label: 'Tested' },
      { id: 'MOCKED', label: 'Mocked' },
      { id: 'CODE_ONLY', label: 'Code only' },
      { id: 'PLANNED', label: 'Planned' },
    ];
    for (const s of statuses) {
      statusBox.appendChild(
        el('button', {
          type: 'button',
          className: `filter-pill${state.statusFilter === s.id ? ' is-active' : ''}`,
          text: s.label,
          onclick: () => {
            state.statusFilter = s.id;
            renderMatrixFilters();
            renderMatrix();
          },
        }),
      );
    }

    const trackBox = document.getElementById('track-filters');
    clear(trackBox);
    const tracks = [
      { id: 'all', label: 'All tracks' },
      { id: 'core', label: 'Track A' },
      { id: 'cloud', label: 'Track B' },
    ];
    for (const t of tracks) {
      trackBox.appendChild(
        el('button', {
          type: 'button',
          className: `filter-pill${state.trackFilter === t.id ? ' is-active' : ''}`,
          text: t.label,
          onclick: () => {
            state.trackFilter = t.id;
            renderMatrixFilters();
            renderMatrix();
          },
        }),
      );
    }
  }

  function renderMatrix() {
    const tbody = document.getElementById('matrix-tbody');
    clear(tbody);
    const needle = state.search.trim().toLowerCase();
    const filtered = DATA.capabilities.filter((item) => {
      if (state.statusFilter !== 'ALL' && item.status !== state.statusFilter) return false;
      if (state.trackFilter !== 'all' && item.track !== state.trackFilter) return false;
      if (needle) {
        const hay = `${item.name} ${item.proof} ${item.note} ${item.status}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    document.getElementById('matrix-count').textContent = `${filtered.length} of ${DATA.capabilities.length} items shown`;

    if (filtered.length === 0) {
      tbody.appendChild(
        el('tr', null, [
          el('td', { colspan: '6', className: 'muted', text: 'No capabilities match the current filter.' }),
        ]),
      );
      return;
    }

    for (const item of filtered) {
      const proofUrl = `${DATA.repoUrl}/blob/main/${item.proof}`;
      const credit = DATA.credits[item.status] ?? 0;
      tbody.appendChild(
        el('tr', null, [
          el('td', null, [el('div', { className: 'cap-name', text: item.name })]),
          el('td', { className: 'mono', text: item.track === 'core' ? 'Track A' : 'Track B' }),
          el('td', null, [el('span', { className: statusBadgeClass(item.status), text: statusLabel(item.status) })]),
          el('td', { className: 'mono', text: credit.toFixed(2) }),
          el('td', { className: 'mono' }, [
            el('a', { href: proofUrl, target: '_blank', rel: 'noopener noreferrer', text: item.proof }),
          ]),
          el('td', null, [el('div', { className: 'cap-note', text: item.note })]),
        ]),
      );
    }
  }

  function renderReleases() {
    const list = document.getElementById('release-list');
    clear(list);
    for (const r of DATA.releases) {
      const relUrl = `${DATA.repoUrl}/releases/tag/${r.tag}`;
      list.appendChild(
        el('article', { className: 'release-card' }, [
          el('div', { className: 'release-top' }, [
            el('a', { className: 'release-tag', href: relUrl, target: '_blank', rel: 'noopener noreferrer', text: r.tag }),
            el('span', { className: 'release-meta', text: `${r.date} · commit ${r.sha}` }),
          ]),
          el('p', { className: 'release-summary', text: r.summary }),
        ]),
      );
    }
  }

  function renderPlaybook() {
    const actions = document.getElementById('playbook-copy-actions');
    const feedback = document.getElementById('playbook-feedback');
    clear(actions);
    actions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Copy verification commands',
        onclick: () => copyText(DATA.agentSnippet, feedback, 'Copied verification commands.'),
      }),
    );
    actions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-secondary',
        text: 'Copy anti-hype gate',
        onclick: () => copyText('python3 .agents/skills/anti-hype/check.py docs/launch-post.md', feedback, 'Copied anti-hype check command.'),
      }),
    );
    document.getElementById('playbook-snippet').textContent = DATA.agentSnippet;

    const lessons = document.getElementById('lessons-grid');
    clear(lessons);
    for (const l of DATA.lessons) {
      lessons.appendChild(
        el('div', { className: 'info-card' }, [
          el('span', { className: 'badge badge-info', text: l.tag }),
          el('h3', { text: l.title }),
          el('p', { text: l.body }),
        ]),
      );
    }

    const tradeoffs = document.getElementById('tradeoffs-grid');
    clear(tradeoffs);
    for (const t of DATA.tradeoffs) {
      tradeoffs.appendChild(
        el('div', { className: 'info-card' }, [
          el('span', { className: 'badge badge-mocked', text: t.tag }),
          el('h3', { text: t.title }),
          el('p', { text: t.body }),
        ]),
      );
    }
  }

  function analyzeLog(raw) {
    const output = document.getElementById('analyzer-output');
    clear(output);
    const cleaned = scrubText(raw).trim();
    if (!cleaned) {
      output.appendChild(el('p', { className: 'muted', text: 'Input is empty. Paste a log or load a demo above.' }));
      state.lastScrubbedSummary = '';
      return;
    }

    const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const parsedObjects = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') parsedObjects.push(obj);
      } catch {
        // Ignore non-JSON lines for NDJSON parsing.
      }
    }
    if (parsedObjects.length === 0) {
      try {
        const whole = JSON.parse(cleaned);
        if (whole && typeof whole === 'object') parsedObjects.push(whole);
      } catch {
        // Plain text fallback.
      }
    }

    const findings = [];
    let detectedType = 'Plain text / mixed log';

    const watchEntry = parsedObjects.find((o) => o.type === 'snapshot' && o.snapshot);
    const httpEntries = parsedObjects.filter((o) => o.msg === 'http_request' && typeof o.status === 'number');
    const lossEntry = parsedObjects.find((o) => o.lossReport && typeof o.lossReport === 'object');

    if (watchEntry) {
      detectedType = 'Visra Watch NDJSON snapshot';
      const snap = watchEntry.snapshot;
      findings.push(`Health: ${snap.health?.status ?? 'unknown'} (version ${snap.health?.version ?? '-'}, latency ${snap.health?.latencyMs ?? '?'}ms)`);
      if (snap.cluster) {
        findings.push(`Cluster: activeNodes=${snap.cluster.activeNodes ?? 0}, staleNodes=${snap.cluster.staleNodes ?? 0}, fencedEntities=${snap.cluster.fencedEntities ?? 0}`);
        findings.push(`Jobs DLQ: ${snap.cluster.jobCounts?.DEAD_LETTER ?? 0}`);
      }
      findings.push(`Pending approvals: ${Array.isArray(snap.approvals) ? snap.approvals.length : 0}`);
      findings.push(`Frozen UNKNOWN_OUTCOME queue: ${Array.isArray(snap.frozen) ? snap.frozen.length : 0}`);
      if (Array.isArray(watchEntry.events) && watchEntry.events.length > 0) {
        for (const ev of watchEntry.events) {
          findings.push(`Event [${ev.kind}]: ${ev.message}`);
        }
      }
    } else if (httpEntries.length > 0) {
      detectedType = 'Structured JSON HTTP access logs';
      const byStatus = {};
      let maxMs = 0;
      const traces = new Set();
      for (const e of httpEntries) {
        byStatus[e.status] = (byStatus[e.status] || 0) + 1;
        if (typeof e.durationMs === 'number' && e.durationMs > maxMs) maxMs = e.durationMs;
        if (typeof e.traceId === 'string') traces.add(e.traceId);
      }
      findings.push(`Requests parsed: ${httpEntries.length}`);
      findings.push(`Status distribution: ${Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join(', ')}`);
      findings.push(`Peak latency: ${maxMs}ms`);
      findings.push(`Distinct W3C traceIds: ${traces.size}`);
      if ((byStatus[409] || 0) > 0) findings.push('Note: HTTP 409 detected (likely ENTITY_WRITE_FENCED protecting a locked record).');
      if ((byStatus[404] || 0) > 0) findings.push('Note: HTTP 404 detected (expected for missing or policy-hidden objects).');
    } else if (lossEntry) {
      detectedType = 'export-ir LossReport';
      const lr = lossEntry.lossReport;
      findings.push(`requiresAllowLossy: ${String(lr.requiresAllowLossy)}`);
      findings.push(`Structural rules: ${lr.totalStructuralRules ?? 0}`);
      findings.push(`Opaque closures: ${lr.totalOpaqueClosures ?? 0}`);
      if (Array.isArray(lr.actions)) {
        for (const a of lr.actions) {
          findings.push(`Action ${a.actionName}: ${a.opaqueClosures ?? 0} opaque closure(s)`);
        }
      }
    } else {
      findings.push(`Lines scanned: ${lines.length}`);
      findings.push(`Mentions UNKNOWN_OUTCOME: ${(cleaned.match(/UNKNOWN_OUTCOME/g) || []).length}`);
      findings.push(`Mentions ERROR/FAIL: ${(cleaned.match(/\b(ERROR|FAIL|FAILED|DEAD_LETTER)\b/gi) || []).length}`);
    }

    const scrubbedChanged = cleaned !== raw.trim();
    if (scrubbedChanged) {
      findings.push('Privacy scrub applied: redacted Bearer token, user path, or non-loopback IP.');
    }

    state.lastScrubbedSummary = [
      `Visra Watch Local Analysis (${detectedType})`,
      ...findings.map((f) => `- ${f}`),
    ].join('\n');

    output.appendChild(el('div', { className: 'section-head' }, [
      el('h2', { text: detectedType }),
      el('span', { className: scrubbedChanged ? 'badge badge-tested' : 'badge badge-info', text: scrubbedChanged ? 'Redacted locally' : 'Analyzed locally' }),
    ]));
    output.appendChild(el('ul', { className: 'plain-list' }, findings.map((f) => el('li', { text: f }))));
  }

  function initAnalyzer() {
    const demos = document.getElementById('demo-log-buttons');
    const textarea = document.getElementById('log-input');
    const feedback = document.getElementById('analyzer-feedback');
    clear(demos);
    for (const d of DATA.demoLogs) {
      demos.appendChild(
        el('button', {
          type: 'button',
          className: 'filter-pill',
          text: d.label,
          onclick: () => {
            textarea.value = d.content;
            analyzeLog(d.content);
          },
        }),
      );
    }

    document.getElementById('analyze-btn').addEventListener('click', () => analyzeLog(textarea.value));
    document.getElementById('clear-log-btn').addEventListener('click', () => {
      textarea.value = '';
      state.lastScrubbedSummary = '';
      const out = document.getElementById('analyzer-output');
      clear(out);
      out.appendChild(el('p', { className: 'muted', text: 'Cleared. Load a demo log or paste your own.' }));
      feedback.textContent = '';
    });
    document.getElementById('copy-report-btn').addEventListener('click', () => {
      if (!state.lastScrubbedSummary) {
        feedback.textContent = 'Run Analyze log first.';
        return;
      }
      copyText(state.lastScrubbedSummary, feedback, 'Copied scrubbed summary.');
    });
    document.getElementById('log-file-input').addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        textarea.value = String(reader.result || '');
        analyzeLog(textarea.value);
      };
      reader.readAsText(file);
    });
  }

  function initEvents() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab') || 'tracker'));
    });
    document.querySelector('[data-nav="tracker"]').addEventListener('click', (ev) => {
      ev.preventDefault();
      switchTab('tracker');
    });

    const themeBtn = document.getElementById('theme-toggle');
    themeBtn.addEventListener('click', () => {
      const root = document.documentElement;
      const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      root.setAttribute('data-theme', next);
      themeBtn.textContent = next === 'light' ? 'Dark' : 'Light';
    });

    document.getElementById('setup-jump').addEventListener('click', () => {
      const active = DATA.setupProfiles.find((p) => p.id === state.setupId) || DATA.setupProfiles[0];
      state.trackFilter = active.filterTrack;
      state.statusFilter = active.filterStatus;
      renderMatrixFilters();
      renderMatrix();
      document.getElementById('matrix-section').scrollIntoView({ behavior: 'smooth' });
    });

    document.getElementById('setup-copy').addEventListener('click', () => {
      const active = DATA.setupProfiles.find((p) => p.id === state.setupId) || DATA.setupProfiles[0];
      copyText(active.snippet, document.getElementById('setup-feedback'), `Copied ${active.label} command.`);
    });

    document.getElementById('matrix-search').addEventListener('input', (ev) => {
      state.search = ev.target.value || '';
      renderMatrix();
    });
  }

  renderScoresAndHero();
  renderSetupChecker();
  renderGoalsAndLimits();
  renderMatrixFilters();
  renderMatrix();
  renderReleases();
  renderPlaybook();
  initAnalyzer();
  initEvents();
})();
