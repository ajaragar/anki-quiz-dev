"use strict";
/* 暗記系クイズ 先行開発コアロジック（開発環境専用・本番未反映）
   ブラウザでは window.QuizCore、Nodeテストでは module.exports として使う。 */
(function (global) {
  const STORAGE_KEY = "anki-quiz-dev-v1";
  const REVIEW_INTERVALS_DAYS = [1, 3, 7, 14]; // 翌日・3日後・7日後・14日後
  // 仕様変更（2026-12-21 運用者承認）: XP/レベル/コイン等の報酬・育成システムは廃止。
  // 猫の見た目と背景テーマは全て初期状態から解放し、自由に選べる。
  const CATS = [
    { id: "white", name: "白猫（相棒）" },
    { id: "black", name: "黒猫" },
    { id: "calico", name: "三毛猫" },
    { id: "gray", name: "グレー猫" },
  ];
  const THEMES = [
    { id: "lemon", name: "レモン", bg: "#ffe456", accent: "#e51626" },
    { id: "peach", name: "ピーチ", bg: "#ffc6dc", accent: "#c40c50" },
    { id: "soda", name: "ソーダ", bg: "#a8dfff", accent: "#1548bf" },
    { id: "grape", name: "グレープ", bg: "#dcc7ff", accent: "#7325ae" },
  ];
  const DEFAULT_SETTINGS = { cat: "white", theme: "lemon" };

  function shuffle(arr, rng) {
    const a = arr.slice();
    const rand = rng || Math.random;
    for (let i = a.length - 1; i > 0; i--) {
      const k = Math.floor(rand() * (i + 1));
      [a[i], a[k]] = [a[k], a[i]];
    }
    return a;
  }

  /* 表示用に選択肢をシャッフルし、正解の追跡情報を保持する。
     採点は「選んだ選択肢の文字列」ではなく元の answerIndex との対応で行う。 */
  function presentQuestion(q, rng) {
    const order = shuffle(q.choices.map((_, i) => i), rng);
    return {
      id: q.id,
      choicesShown: order.map((i) => q.choices[i]),
      correctShownIndex: order.indexOf(q.answerIndex),
      originalAnswerIndex: q.answerIndex,
    };
  }
  function grade(presented, chosenShownIndex) {
    return chosenShownIndex === presented.correctShownIndex;
  }

  function emptyState() {
    return {
      version: 1,
      perQuestion: {}, // id -> {attempts, correct, wrong, streak, stage, lastAnsweredAt, nextReviewAt}
      history: [],     // {id, correct, at}
      processedTokens: [],
      calcNotes: {}, // 計算練習の直近の誤答 {id -> {expr, ans, unit, why, at}}（まちがいノート表示用）
      personal: [], // わたしの問題 {id:"my-...", kind:"cloze"|"test", text, answer, draft, registered, createdAt}（標準問題とは別集計）
      settings: { ...DEFAULT_SETTINGS },
    };
  }
  /* 復習日は「日本時間の暦日」で切り替える。
     回答したJST日付に interval 日を足した日の 00:00 JST を期限にする
     （回答時刻から24時間後ではない）。00:00 JST = 前日15:00 UTC。 */
  function jstReviewDateISO(iso, days) {
    const JST_MS = 9 * 60 * 60 * 1000;
    const jst = new Date(Date.parse(iso) + JST_MS);
    const y = jst.getUTCFullYear(), m = jst.getUTCMonth(), d = jst.getUTCDate();
    return new Date(Date.UTC(y, m, d + days) - JST_MS).toISOString();
  }
  const addDaysISO = jstReviewDateISO;

  /* 1回答を記録し、習得状況・復習予定を更新する（報酬は付かない）。
     answerToken（1表示ごとの一意キー）を渡すと、同じ回答の二重記録
     （連打・二重イベント）を弾く。トークンなしの呼び出しは従来どおり。 */
  const MODES = ["quiz", "card", "cloze", "calc", "history", "personal"]; // quiz=4択 / card=一問一答 / cloze=長文穴埋め / calc=計算練習 / history=資料読み取り
  function recordAnswer(state, qid, correct, nowISO, answerToken, opts) {
    if (answerToken) {
      state.processedTokens = state.processedTokens || [];
      if (state.processedTokens.includes(answerToken)) {
        const pq0 = state.perQuestion[qid];
        return { nextReviewAt: pq0 ? pq0.nextReviewAt : null, duplicate: true };
      }
      state.processedTokens.push(answerToken);
      if (state.processedTokens.length > 500) state.processedTokens = state.processedTokens.slice(-500);
    }
    const now = nowISO || new Date().toISOString();
    const pq = state.perQuestion[qid] ||
      (state.perQuestion[qid] = { attempts: 0, correct: 0, wrong: 0, streak: 0, stage: 0, lastAnsweredAt: null, nextReviewAt: null });
    if (opts && opts.revealed) {
      /* 「答えを見る」: 誤答とは区別する。正答率・習得判定（attempts/correct/wrong/stage）には
         一切影響させず、復習対象として翌日を期限に設定するだけ。 */
      pq.nextReviewAt = jstReviewDateISO(now, REVIEW_INTERVALS_DAYS[0]);
      const rmode = MODES.includes(opts.mode) ? opts.mode : null;
      state.history.push({ id: qid, correct: false, revealed: true, at: now, ...(rmode ? { mode: rmode } : {}) });
      return { nextReviewAt: pq.nextReviewAt, duplicate: false };
    }
    pq.attempts++; pq.lastAnsweredAt = now;
    if (correct) {
      pq.correct++; pq.streak++;
      /* 段階が進むのは「期限が来た復習」か「初回（stage 0→1）」の正解だけ。
         同じ日の即時再挑戦・解き直しの正解は、間隔を空けた復習に含めない。
         さらに段階の前進は1日に1回まで（lastStageUpDateで管理）。 */
      const todayStr = jstDateStr(now);
      const due = !pq.nextReviewAt || now >= pq.nextReviewAt;
      const canAdvance = pq.lastStageUpDate !== todayStr && (pq.stage === 0 || due);
      if (canAdvance) {
        pq.stage = Math.min(pq.stage + 1, REVIEW_INTERVALS_DAYS.length);
        pq.lastStageUpDate = todayStr;
        pq.nextReviewAt = jstReviewDateISO(now, REVIEW_INTERVALS_DAYS[Math.min(pq.stage, REVIEW_INTERVALS_DAYS.length) - 1]);
        if (pq.stage >= REVIEW_INTERVALS_DAYS.length) {
          if (!pq.masteredAt) pq.masteredAt = now;
          if (!pq.firstMasteredAt) pq.firstMasteredAt = now; // 初回到達日は保持し、再習得で二重計上しない
        }
      }
    } else {
      pq.wrong++; pq.streak = 0; pq.stage = 0; pq.masteredAt = null; // 後日の復習結果も習得判定に反映（firstMasteredAtは保持）
      pq.nextReviewAt = jstReviewDateISO(now, REVIEW_INTERVALS_DAYS[0]); // 翌日に再復習（ペナルティなし）
    }
    const mode = opts && MODES.includes(opts.mode) ? opts.mode : null;
    state.history.push({ id: qid, correct: !!correct, at: now, ...(mode ? { mode } : {}) });
    return { nextReviewAt: pq.nextReviewAt, duplicate: false };
  }

  function pairKey(q) {
    const t = (q.tags || []).find((x) => x.startsWith("pair-"));
    return t || null;
  }
  /* ペア制約: 同じ pair-* タグの問題は1セッションに原則1問だけ */
  function applyPairConstraint(list, rng) {
    const seen = new Set(), out = [];
    for (const q of shuffle(list, rng)) {
      const pk = pairKey(q);
      if (pk && seen.has(pk)) continue;
      if (pk) seen.add(pk);
      out.push(q);
    }
    return out;
  }

  /* セッション構築。mode: unit|random|weak|unlearned|review
     opts: {subject, unit, count(5/10/15), nowISO, rng} */
  function buildSession(questions, state, mode, opts) {
    const o = opts || {};
    const count = Number.isInteger(o.count) && o.count > 0 ? o.count : 10;
    const now = o.nowISO || new Date().toISOString();
    let pool = questions.filter((q) => q.enabled !== false);
    if (o.subject) pool = pool.filter((q) => q.subject === o.subject);
    if (mode === "unit") {
      if (o.unit) pool = pool.filter((q) => q.unit === o.unit);
    } else if (mode === "unlearned") {
      pool = pool.filter((q) => !state.perQuestion[q.id]);
    } else if (mode === "weak") {
      pool = pool.filter((q) => {
        const pq = state.perQuestion[q.id];
        return pq && pq.wrong > 0;
      }).sort((a, b) => {
        const pa = state.perQuestion[a.id], pb = state.perQuestion[b.id];
        return (pb.wrong / pb.attempts) - (pa.wrong / pa.attempts) || pb.wrong - pa.wrong;
      });
    } else if (mode === "review") {
      pool = pool.filter((q) => {
        const pq = state.perQuestion[q.id];
        return pq && pq.nextReviewAt && pq.nextReviewAt <= now;
      }).sort((a, b) => state.perQuestion[a.id].nextReviewAt.localeCompare(state.perQuestion[b.id].nextReviewAt));
    }
    // random / unit / unlearned はペア制約つきでシャッフル、weak / review は優先度順を保ちつつペア重複を除く
    let picked;
    if (mode === "weak" || mode === "review") {
      const seen = new Set(); picked = [];
      for (const q of pool) {
        const pk = pairKey(q);
        if (pk && seen.has(pk)) continue;
        if (pk) seen.add(pk);
        picked.push(q);
      }
    } else {
      picked = applyPairConstraint(pool, o.rng);
    }
    return picked.slice(0, count);
  }

  const DAILY_GOAL = 5; // 初期目標: 1日5問（未達成でも罰則なし）
  function jstDateStr(iso) {
    return new Date(Date.parse(iso) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
  /* 習得状態: 未学習 / 学習中 / 復習中 / 習得済み。
     1回の正解では習得済みにしない（stage4 = 間隔を空けた4回の正解で初めて習得）。 */
  function masteryStatus(pq) {
    if (!pq || !pq.attempts) return "unlearned";
    if (pq.stage >= REVIEW_INTERVALS_DAYS.length) return "mastered";
    if (pq.stage >= 2) return "reviewing";
    return "learning";
  }
  /* pair（用語⇔意味）は1単位として数える。グループの状態は弱い方に合わせる
     （片方だけ正解でも習得に数えない＝重複カウント防止）。 */
  function pairGroups(questions) {
    const groups = new Map();
    for (const q of questions) {
      if (q.enabled === false) continue;
      const key = pairKey(q) || q.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(q);
    }
    return [...groups.values()];
  }
  function groupStatus(members, state) {
    let worst = "mastered";
    const rank = { unlearned: 0, learning: 1, reviewing: 2, mastered: 3 };
    for (const q of members) {
      const st = masteryStatus(state.perQuestion[q.id]);
      if (rank[st] < rank[worst]) worst = st;
    }
    return worst;
  }
  /* 再挑戦は「間違えた問題そのもの」を対象にするため、ペア制約の例外とする
     （通常セッションでは原則ペア片方だけ、再挑戦では両方出す）。 */
  /* ===== 長文穴埋め（passages.json 仕様 v0.1） ===== */
  function parsePassageText(passage) {
    // {{key}} を穴、**...** を強調として分割する
    const segs = [];
    const re = /\{\{([^{}]+)\}\}|\*\*([^*]+)\*\*/g;
    let last = 0, m;
    while ((m = re.exec(passage.text)) !== null) {
      if (m.index > last) segs.push({ type: "text", value: passage.text.slice(last, m.index) });
      if (m[1]) segs.push({ type: "blank", key: m[1] });
      else segs.push({ type: "em", value: m[2] });
      last = m.index + m[0].length;
    }
    if (last < passage.text.length) segs.push({ type: "text", value: passage.text.slice(last) });
    return segs;
  }
  function chooseClozeBlanks(passage, level, rng) {
    const keys = passage.blanks.map((b) => b.key);
    if (level >= 3) return keys.slice();
    const n = level === 1 ? 1 : Math.ceil(keys.length / 2);
    return shuffle(keys.slice(), rng).slice(0, n);
  }
  function clozeHint(blank) {
    if (blank.hint) return blank.hint + "＿".repeat(Math.max(0, blank.answer.length - 1));
    return blank.answer.slice(0, 1) + "＿".repeat(Math.max(0, blank.answer.length - 1));
  }
  function clozeStats(passages, state) {
    const rows = new Map(); const out = [];
    let blanks = 0, learned = 0, mastered = 0;
    for (const p of passages) {
      if (p.enabled === false) continue;
      const key = p.subject + "||" + p.unit;
      if (!rows.has(key)) { rows.set(key, { subject: p.subject, unit: p.unit, passages: 0, blanks: 0, learned: 0, mastered: 0 }); out.push(rows.get(key)); }
      const row = rows.get(key); row.passages++;
      for (const b of p.blanks) {
        const pq = state.perQuestion[p.id + "#" + b.key];
        row.blanks++; blanks++;
        if (pq && pq.attempts) { row.learned++; learned++; }
        if (masteryStatus(pq) === "mastered") { row.mastered++; mastered++; }
      }
    }
    return { passageTotal: out.reduce((a, r) => a + r.passages, 0), blanks, learned, mastered, rows: out };
  }

  /* ===== まちがいノート（既存の学習記録から導出。二重管理しない） =====
     登録は recordAnswer の誤答がそのまま効く（4択の誤答／一問一答の「もう一度」／穴埋めの「もう一度」）。
     克服 = 誤答経験があり、その後2回連続正解。再度間違えると streak が 0 に戻り自動で未克服へ戻る。 */
  /* ===== 歴史 資料読み取り（history_sources.json。800問・430項目とは別集計） ===== */
  function historyStats(sources, state) {
    let total = 0, learned = 0, mastered = 0; const rows = [];
    for (const s of sources || []) {
      const row = { sourceId: s.id, title: s.title, total: s.questions.length, learned: 0, mastered: 0 };
      for (const q of s.questions) {
        const pq = state.perQuestion[q.id];
        if (pq && pq.attempts) row.learned++;
        if (masteryStatus(pq) === "mastered") row.mastered++;
      }
      total += row.total; learned += row.learned; mastered += row.mastered;
      rows.push(row);
    }
    return { total, learned, mastered, rows };
  }

  function mistakeNotebook(questions, passages, state, steps, histSources) {
    const lastWrongAt = new Map(); const wrongModes = new Map();
    for (const h of state.history) {
      if (h.correct) continue;
      lastWrongAt.set(h.id, h.at);
      if (h.mode) { if (!wrongModes.has(h.id)) wrongModes.set(h.id, new Set()); wrongModes.get(h.id).add(h.mode); }
    }
    const entries = [];
    const qById = new Map(questions.map((q) => [q.id, q]));
    const stepById = new Map((steps || []).map((s) => [s.id, s]));
    for (const [id, pq] of Object.entries(state.perQuestion)) {
      if (!pq || !pq.wrong) continue;
      const base = { wrong: pq.wrong, streak: pq.streak || 0, overcome: (pq.streak || 0) >= 2,
        lastWrongAt: lastWrongAt.get(id) || pq.lastAnsweredAt || null, modes: [...(wrongModes.get(id) || [])] };
      if (id.startsWith("hist-")) {
        let found = null;
        for (const s of histSources || []) { const q = s.questions.find((x) => x.id === id); if (q) { found = { s, q }; break; } }
        if (!found) continue;
        entries.push({ kind: "history", id, subject: "rekishi", unit: found.s.title, question: found.q.question,
          answer: found.q.answer, explanation: found.q.explanation, mnemonic: "", sourceId: found.s.id, ...base });
      } else if (id.startsWith("my-")) {
        const item = (state.personal || []).find((x) => x.id === id);
        if (!item) continue;
        entries.push({ kind: "personal", id, subject: "personal", unit: item.kind === "test" ? "テストから" : "教科書から",
          question: item.kind === "cloze" ? item.text.replace(item.answer, "（　）") : item.text,
          answer: item.answer, explanation: "", mnemonic: "", personalKind: item.kind, draft: false, ...base });
      } else if (id.includes("#")) {
        const [pid, key] = id.split("#");
        const p = (passages || []).find((x) => x.id === pid);
        const b = p && p.blanks.find((x) => x.key === key);
        if (!p || !b) continue;
        entries.push({ kind: "cloze", id, passageId: pid, key, subject: p.subject, unit: p.unit, title: p.title, answer: b.answer, ...base });
      } else {
        const q = qById.get(id);
        if (!q) continue;
        const step = stepById.get(id);
        entries.push({ kind: "question", id, subject: q.subject, unit: q.unit, question: q.question,
          answer: q.choices[q.answerIndex], explanation: q.explanation, mnemonic: q.mnemonic || "",
          calcNote: (state.calcNotes || {})[id] || null,
          stepExpression: step ? step.expression : null, stepFormula: step ? step.formula : null, ...base });
      }
    }
    for (const item of state.personal || []) {
      if (!item.draft) continue;
      if (entries.some((e) => e.id === item.id)) continue;
      entries.push({ kind: "personal", id: item.id, subject: "personal", unit: item.kind === "test" ? "テストから" : "教科書から",
        question: item.kind === "cloze" ? item.text.replace(item.answer, "（　）") : item.text,
        answer: item.answer || "", explanation: "", mnemonic: "", personalKind: item.kind, draft: true,
        wrong: 0, streak: 0, overcome: false, lastWrongAt: item.createdAt || null, modes: [] });
    }
    entries.sort((a, b) => String(b.lastWrongAt || "").localeCompare(String(a.lastWrongAt || "")));
    return entries;
  }

  /* ===== 物理 計算練習（physics_steps.json 連携） =====
     式は数字・四則・括弧・²・√のみを許可する専用パーサで評価する（任意コード実行はしない）。 */
  function evalExpr(input) {
    let s = String(input).replaceAll("²", "^2").normalize("NFKC").replace(/[xX×]/g, "*").replaceAll("÷", "/").replaceAll("−", "-").trim();
    if (s.length > 120 || /\d\s+\d/.test(s)) throw new Error("invalid expression");
    s = s.replace(/\s/g, "");
    let i = 0, ops = 0; const nums = [];
    function atom() { const c = s[i];
      if (c === "-" || c === "+") { i++; return (c === "-" ? -1 : 1) * pow(); }
      if (c === "√") { i++; ops++; return Math.sqrt(atom()); }
      if (c === "(") { i++; const a = sum(); if (s[i++] !== ")") throw new Error("paren"); return a; }
      const m = s.slice(i).match(/^(?:\d+\.?\d*|\.\d+)/); if (!m) throw new Error("number");
      i += m[0].length; nums.push(+m[0]); return +m[0]; }
    function pow() { let a = atom(); if (s.slice(i, i + 2) === "^2") { i += 2; ops++; a *= a; } return a; }
    function mul() { let a = pow(); while (s[i] === "*" || s[i] === "/") { const c = s[i++], b = pow(); ops++; if (c === "/" && !b) throw new Error("zero division"); a = c === "*" ? a * b : a / b; } return a; }
    function sum() { let a = mul(); while (s[i] === "+" || s[i] === "-") { const c = s[i++], b = mul(); ops++; a = c === "+" ? a + b : a - b; } return a; }
    const v = sum();
    if (i !== s.length || !Number.isFinite(v)) throw new Error("invalid expression");
    return { v, ops, s, nums };
  }
  // 手本と同一視する入力（試作の特例をID指定で移植）: 時速→m/s の 72/3.6
  const CALC_SAME_ALIASES = { "butsuri-motion-023": ["72/3.6"] };
  function gradeCalc(step, exprInput, ansInput, unitInput) {
    let r;
    try { r = evalExpr(exprInput); } catch { return { status: "invalid", reason: "parse" }; }
    if (!r.ops) return { status: "invalid", reason: "no-ops" };
    const a = String(ansInput).normalize("NFKC").replaceAll("−", "-").trim();
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(a) || !unitInput) return { status: "invalid", reason: "missing-answer" };
    const ref = evalExpr(step.expression);
    const prodOnly = (x) => /^[0-9.]+([*][0-9.]+)+$/.test(x.s);
    const same = r.s === ref.s
      || (CALC_SAME_ALIASES[step.id] || []).includes(r.s)
      || (prodOnly(r) && prodOnly(ref) && r.nums.slice().sort((x, y) => x - y).join() === ref.nums.slice().sort((x, y) => x - y).join());
    const fit = Math.abs(r.v - step.answer) < 1e-7;
    const ansOk = +a === step.answer;
    const unitOk = unitInput === step.unit;
    const pass = fit && ansOk && unitOk;
    const why = [!fit ? "式" : "", !ansOk ? "答え" : "", !unitOk ? "単位" : ""].filter(Boolean).join("・");
    if (pass && same) return { status: "correct", fit, ansOk, unitOk, value: r.v };
    if (pass) return { status: "hold", fit, ansOk, unitOk, value: r.v }; // 値は一致したが別解: 記録・習得は更新しない
    return { status: "wrong", fit, ansOk, unitOk, value: r.v, why };
  }
  function recordCalcResult(state, step, grade, inputs, nowISO) {
    if (grade.status === "correct") { recordAnswer(state, step.id, true, nowISO, null, { mode: "calc" }); return; }
    if (grade.status === "wrong") {
      recordAnswer(state, step.id, false, nowISO, null, { mode: "calc" });
      state.calcNotes = state.calcNotes || {};
      state.calcNotes[step.id] = { expr: String(inputs.expr), ans: String(inputs.ans), unit: String(inputs.unit), why: grade.why, at: nowISO || new Date().toISOString() };
    }
    // hold / invalid は記録しない
  }

  function buildRetrySession(questions, ids, rng) {
    const set = new Set(ids);
    return shuffle(questions.filter((q) => set.has(q.id)), rng);
  }
  function unitMap(questions, state) {
    const out = [];
    const byKey = new Map();
    for (const q of questions) {
      if (q.enabled === false) continue;
      const key = q.subject + "||" + q.unit;
      if (!byKey.has(key)) { byKey.set(key, { subject: q.subject, unit: q.unit, total: 0, learned: 0, mastered: 0, itemTotal: 0, itemMastered: 0, byMode: { quiz: 0, card: 0, cloze: 0, calc: 0 } }); out.push(byKey.get(key)); }
      const row = byKey.get(key); row.total++;
      const st = masteryStatus(state.perQuestion[q.id]);
      if (st !== "unlearned") row.learned++;
      if (st === "mastered") row.mastered++;
    }
    // モード別の学習済み問題数（履歴のモードから集計）
    const seenByUnitMode = new Map();
    for (const h of state.history) {
      if (!h.mode || h.revealed) continue;
      const q = questions.find((x) => x.id === h.id);
      if (!q) continue;
      const k = q.subject + "||" + q.unit + "||" + h.mode;
      if (!seenByUnitMode.has(k)) {
        seenByUnitMode.set(k, true);
        const row = byKey.get(q.subject + "||" + q.unit);
        if (row && h.mode in row.byMode) row.byMode[h.mode]++;
      }
    }
    // 項目ベース集計（ペアは1項目）は問題ベースと混ぜず、別フィールドで返す
    for (const g of pairGroups(questions)) {
      const head = g[0];
      const row = byKey.get(head.subject + "||" + head.unit);
      if (!row) continue;
      row.itemTotal++;
      if (groupStatus(g, state) === "mastered") row.itemMastered++;
    }
    return out;
  }

  function stats(questions, state, nowISO) {
    const total = questions.filter((q) => q.enabled !== false).length;
    const learned = Object.values(state.perQuestion).filter((p) => p.attempts > 0).length;
    const mastered = Object.values(state.perQuestion).filter((p) => p.stage >= REVIEW_INTERVALS_DAYS.length).length;
    const attempts = state.history.filter((h) => !h.revealed).length;
    const correct = state.history.filter((h) => h.correct).length;
    const byMode = {};
    for (const m of MODES) byMode[m] = { attempts: 0, correct: 0, learnedIds: new Set() };
    for (const h of state.history) {
      if (!h.mode || !byMode[h.mode] || h.revealed) continue;
      byMode[h.mode].attempts++;
      if (h.correct) byMode[h.mode].correct++;
      byMode[h.mode].learnedIds.add(h.id);
    }
    for (const m of MODES) { byMode[m].learned = byMode[m].learnedIds.size; delete byMode[m].learnedIds; }
    const byStatus = { unlearned: 0, learning: 0, reviewing: 0, mastered: 0 };
    for (const q of questions) {
      if (q.enabled === false) continue;
      byStatus[masteryStatus(state.perQuestion[q.id])]++;
    }
    const groups = pairGroups(questions);
    const groupByStatus = { unlearned: 0, learning: 0, reviewing: 0, mastered: 0 };
    for (const g of groups) groupByStatus[groupStatus(g, state)]++;
    const overcome = Object.values(state.perQuestion).filter((p) => p.wrong > 0 && p.streak >= 2).length;
    // 今日（JST）の成長
    const today = jstDateStr(nowISO || new Date().toISOString());
    const todayHist = state.history.filter((h) => !h.revealed && jstDateStr(h.at) === today);
    const firstCorrect = new Map();
    for (const h of state.history) if (h.correct && !firstCorrect.has(h.id)) firstCorrect.set(h.id, h.at);
    const todayFirstCorrectIds = [...firstCorrect.entries()].filter(([, at]) => jstDateStr(at) === today).map(([id]) => id);
    const todayMasteredIds = Object.entries(state.perQuestion)
      .filter(([, p]) => p.masteredAt && jstDateStr(p.masteredAt) === today).map(([id]) => id);
    return {
      total, learned, mastered,
      masteryRate: total ? learned / total : 0,
      attempts, correct,
      accuracy: attempts ? correct / attempts : 0,
      byStatus, byMode, groupTotal: groups.length, groupByStatus,
      overcomeCount: overcome,
      cumulativeMasteredCount: groupByStatus.mastered, // 累計習得数（項目ベース、全430項目）
      newlyMasteredCount: groups.filter((g) => {
        const dates = g.map((q) => (state.perQuestion[q.id] || {}).firstMasteredAt);
        if (dates.some((d) => !d)) return false; // 初回日が不明な項目は推定加算しない
        return jstDateStr(dates.sort().slice(-1)[0]) === today;
      }).length, // 新規習得数: JST当日に初めて習得へ到達した項目のみ
      today: {
        date: today, answered: todayHist.length, goal: DAILY_GOAL,
        goalAchieved: todayHist.length >= DAILY_GOAL,
        firstCorrectIds: todayFirstCorrectIds, masteredIds: todayMasteredIds,
      },
    };
  }

  /* 旧データ移行: 廃止した profile（XP/コイン）は捨て、学習履歴・習得状況・
     設定はそのまま保持する。不足フィールドは初期値で補う。 */
  function migrateState(raw) {
    if (raw && raw.perQuestion) {
      for (const pq of Object.values(raw.perQuestion)) {
        if (pq && pq.masteredAt && !pq.firstMasteredAt) pq.firstMasteredAt = pq.masteredAt;
      }
    }
    if (!raw || typeof raw !== "object") return emptyState();
    const s = emptyState();
    if (raw.perQuestion && typeof raw.perQuestion === "object" && !Array.isArray(raw.perQuestion)) s.perQuestion = raw.perQuestion;
    if (Array.isArray(raw.history)) s.history = raw.history;
    if (Array.isArray(raw.processedTokens)) s.processedTokens = raw.processedTokens;
    if (raw.calcNotes && typeof raw.calcNotes === "object" && !Array.isArray(raw.calcNotes)) s.calcNotes = raw.calcNotes;
    if (Array.isArray(raw.personal)) s.personal = raw.personal.filter((x) => x && typeof x.id === "string" && x.id.startsWith("my-") && (x.kind === "cloze" || x.kind === "test") && typeof x.text === "string");
    s.settings = normalizeSettings(raw.settings);
    return s; // raw.profile は移行しない（廃止）
  }
  function normalizeSettings(v) {
    const out = { ...DEFAULT_SETTINGS };
    if (v && typeof v === "object") {
      if (CATS.some((c) => c.id === v.cat)) out.cat = v.cat;
      if (THEMES.some((th) => th.id === v.theme)) out.theme = v.theme;
    }
    return out;
  }
  function setSettings(state, patch) {
    state.settings = normalizeSettings({ ...(state.settings || {}), ...(patch || {}) });
    return state.settings;
  }

  function exportBackup(state) {
    return JSON.stringify({ app: "anki-quiz-dev", version: 1, exportedAt: new Date().toISOString(), state }, null, 2);
  }
  function importBackup(text) {
    const j = JSON.parse(text);
    if (j.app !== "anki-quiz-dev" || !j.state || j.state.version !== 1) throw new Error("invalid backup");
    const s = j.state;
    const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
    if (s.profile !== undefined && (!s.profile || !isNum(s.profile.xp) || !isNum(s.profile.coins))) throw new Error("invalid backup: profile");
    if (!s.perQuestion || typeof s.perQuestion !== "object" || Array.isArray(s.perQuestion)) throw new Error("invalid backup: perQuestion");
    if (!Array.isArray(s.history)) throw new Error("invalid backup: history");
    for (const h of s.history) {
      if (!h || typeof h.id !== "string" || typeof h.correct !== "boolean") throw new Error("invalid backup: history entry");
    }
    for (const pq of Object.values(s.perQuestion)) {
      if (!pq || !isNum(pq.attempts) || !isNum(pq.correct) || !isNum(pq.wrong)) throw new Error("invalid backup: perQuestion entry");
    }
    if (s.processedTokens !== undefined && !Array.isArray(s.processedTokens)) throw new Error("invalid backup: processedTokens");
    if (s.calcNotes !== undefined && (!s.calcNotes || typeof s.calcNotes !== "object" || Array.isArray(s.calcNotes))) throw new Error("invalid backup: calcNotes");
    return migrateState(s);
  }
  function saveState(storage, state) { storage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  function loadState(storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      return raw ? migrateState(JSON.parse(raw)) : emptyState();
    } catch (e) { return emptyState(); }
  }

  const QuizCore = { STORAGE_KEY, REVIEW_INTERVALS_DAYS, CATS, THEMES, DEFAULT_SETTINGS, shuffle, presentQuestion, grade,
    emptyState, recordAnswer, buildSession, stats, exportBackup, importBackup, saveState, loadState,
    jstReviewDateISO, migrateState, normalizeSettings, setSettings,
    DAILY_GOAL, jstDateStr, masteryStatus, pairGroups, groupStatus, buildRetrySession, unitMap, MODES,
    parsePassageText, chooseClozeBlanks, clozeHint, clozeStats, mistakeNotebook,
    evalExpr, gradeCalc, recordCalcResult, historyStats };
  if (typeof module !== "undefined" && module.exports) module.exports = QuizCore;
  global.QuizCore = QuizCore;
})(typeof window !== "undefined" ? window : globalThis);
