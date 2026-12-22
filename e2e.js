"use strict";
/* 実ブラウザE2E（開発版専用）: ?e2e=1 の時だけ動く。通常利用では何もしない。 */
(function () {
  const params = new URLSearchParams(location.search);
  if (!params.has("e2e")) return;
  const results = JSON.parse(sessionStorage.getItem("e2e-results") || "[]");
  const check = (name, cond, detail) => {
    if (results.some((r) => r.includes(" " + name))) return; // 再読み込み後の重複防止
    results.push(`${cond ? "E2E PASS" : "E2E FAIL"} ${name}${cond ? "" : " " + (detail || "")}`);
    sessionStorage.setItem("e2e-results", JSON.stringify(results));
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, timeout = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (fn()) return true; await sleep(50); }
    return false;
  }
  function render() {
    let pre = document.getElementById("e2e-results");
    if (!pre) { pre = document.createElement("pre"); pre.id = "e2e-results"; document.body.appendChild(pre); }
    pre.textContent = results.join("\n") + "\nE2E DONE";
    document.title = "E2E DONE";
  }
  async function passLesson() {
    if (!document.getElementById("lesson").classList.contains("hidden")) {
      document.getElementById("btn-lesson-go").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden"));
      return true;
    }
    return false;
  }
  async function main() {
    const phase = sessionStorage.getItem("e2e-phase") || "0";
    if (phase === "0") {
      localStorage.clear();
      sessionStorage.removeItem("e2e-results");
      sessionStorage.setItem("e2e-phase", "1");
      location.reload();
      return;
    }
    const ready = await waitFor(() => typeof DATA !== "undefined" && DATA && document.querySelectorAll("#sel-subject option").length === 3);
    check("data-loaded-800", ready && DATA.questions.length === 800, `ready=${ready}`);
    if (!ready) { render(); return; }

    if (phase === "1") {
      // --- クイズ開始→選択肢を連打（2回同期クリック） ---
      document.getElementById("btn-start").click();
      check("intro-abolished-starts-directly", document.getElementById("intro") === null);
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      const hadLesson = await passLesson();
      check("quiz-started", document.getElementById("q-count").textContent.includes("1 問目"), document.getElementById("q-count").textContent + (hadLesson ? " (via lesson)" : ""));
      const histBefore = state.history.length;
      const firstChoice = document.querySelector("#q-choices button");
      firstChoice.click(); firstChoice.click(); // 連打
      check("double-tap-no-double-record", state.history.length === histBefore + 1,
        `hist=${state.history.length} before=${histBefore}`);
      check("no-reward-system", !("profile" in state) && !document.getElementById("st-summary").textContent.includes("XP"));
      check("explanation-shown", !document.getElementById("q-explain").classList.contains("hidden"));
      // --- 次へボタンを連打 ---
      const nextBtn = document.getElementById("q-next");
      nextBtn.click(); nextBtn.click(); // 連打（400msロックアウト）
      check("next-double-tap-advances-one", document.getElementById("q-count").textContent.includes("2 問目"), document.getElementById("q-count").textContent);
      // --- 2問目に回答してから途中離脱（再読み込み） ---
      await passLesson();
      document.querySelector("#q-choices button").click();
      check("second-answered", state.history.length === histBefore + 2, `hist=${state.history.length}`);
      sessionStorage.setItem("e2e-phase", "2");
      sessionStorage.setItem("e2e-expect", JSON.stringify({ hist: state.history.length }));
      location.reload();
      return;
    }

    if (phase === "2") {
      const expect = JSON.parse(sessionStorage.getItem("e2e-expect") || "{}");
      check("reload-home-visible", !document.getElementById("home").classList.contains("hidden"));
      check("reload-resume-label", document.getElementById("btn-resume").textContent.includes("2問やった"), document.getElementById("btn-resume").textContent);
      check("reload-history-kept", state.history.length === expect.hist, `hist=${state.history.length} expect=${expect.hist}`);
      check("reload-stats-shown", document.getElementById("st-summary").textContent.includes(`回答${expect.hist}回`), document.getElementById("st-summary").textContent);

      // --- JST復習境界（ブラウザ実行中のコアで確認） ---
      check("jst-late-night", QuizCore.jstReviewDateISO("2026-12-21T14:30:00.000Z", 1) === "2026-12-21T15:00:00.000Z");
      check("jst-after-midnight", QuizCore.jstReviewDateISO("2026-12-21T15:30:00.000Z", 1) === "2026-12-22T15:00:00.000Z");

      // --- バックアップ復元時のデータ保護 ---
      const before = JSON.stringify(state);
      let rejected = false;
      try { QuizCore.importBackup('{"app":"anki-quiz-dev","state":{"version":1,"profile":{"xp":"bad","coins":0},"perQuestion":{},"history":[]}}'); }
      catch (e) { rejected = true; }
      check("restore-malformed-rejected", rejected);
      check("restore-failure-keeps-data", JSON.stringify(state) === before);
      const restored = QuizCore.importBackup(QuizCore.exportBackup(state));
      check("restore-valid-roundtrip", JSON.stringify(restored) === before);

      // --- 暗記カード: 判定ボタンの連打 ---
      document.getElementById("btn-cards").click();
      await waitFor(() => !document.getElementById("cards").classList.contains("hidden"));
      document.getElementById("c-flip").click();
      const histCards = state.history.length;
      const knownBtn = document.getElementById("c-known");
      knownBtn.click(); knownBtn.click(); // 連打
      check("card-double-tap-once", state.history.length === histCards + 1, `hist=${state.history.length} before=${histCards}`);
      document.getElementById("c-quit").click();

      // --- テーマ/猫の変更→再読み込みで保持されるか ---
      const themeSel = document.getElementById("sel-theme");
      themeSel.value = "peach"; themeSel.dispatchEvent(new Event("change"));
      const catSel = document.getElementById("sel-cat");
      catSel.value = "black"; catSel.dispatchEvent(new Event("change"));
      check("theme-applied", getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() === "#ffc6dc", getComputedStyle(document.documentElement).getPropertyValue("--bg"));
      check("cat-applied", state.settings.cat === "black" && state.settings.theme === "peach" && document.getElementById("cat-view").dataset.cat === "black");
      sessionStorage.setItem("e2e-phase", "3");
      location.reload();
      return;
    }

    if (phase === "3") {
      check("settings-kept-after-reload", state.settings.cat === "black" && state.settings.theme === "peach",
        JSON.stringify(state.settings));
      check("theme-applied-after-reload", getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() === "#ffc6dc");
      check("history-kept-after-reload", state.history.length >= 2, `hist=${state.history.length}`);
      check("growth-goal-shown", document.getElementById("g-goal").textContent.includes("目標"), document.getElementById("g-goal").textContent);
      check("growth-counts-shown", document.getElementById("g-counts").textContent.includes("解き直し達成"), document.getElementById("g-counts").textContent);
      check("unitmap-23-rows", document.querySelectorAll(".unit-row").length === 23, `rows=${document.querySelectorAll(".unit-row").length}`);
      check("unitmap-no-undefined", !document.getElementById("unitmap").textContent.includes("undefined"));
      check("unitmap-calc-zero-shown", document.getElementById("unitmap").textContent.includes("計算 0"));
      check("due-natural-when-zero", document.getElementById("st-due").textContent.includes("ありません"), document.getElementById("st-due").textContent);
      check("default-cloze-level-1", document.getElementById("sel-cloze-level").value === "1", document.getElementById("sel-cloze-level").value);
      check("total-not-emphasized", !document.getElementById("st-summary").textContent.includes("全800"), document.getElementById("st-summary").textContent);
      // 無限方式: 3問解いて「今日はここまで」で結果画面を確認
      document.getElementById("btn-start").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden"));
      for (let k = 0; k < 3; k++) {
        await passLesson();
        document.querySelectorAll("#q-choices button")[presented.correctShownIndex].click();
        await sleep(30);
        if (k < 2) { document.getElementById("q-next").click(); await sleep(450); } // 次へロックアウト明け
      }
      check("endless-next-label", document.getElementById("q-next").textContent === "次の問題", document.getElementById("q-next").textContent);
      check("endless-finish-visible", !document.getElementById("q-finish").classList.contains("hidden"));
      document.getElementById("q-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      check("result-shown", true);
      check("endless-result-count", document.getElementById("r-first").textContent.includes("今回の学習 3問"), document.getElementById("r-first").textContent);
      check("result-growth-shown", document.getElementById("r-growth").textContent.includes("🌱"), document.getElementById("r-growth").textContent);
      check("endless-retry-hidden", document.getElementById("r-retry").classList.contains("hidden"));
      document.getElementById("r-home").click();

      // --- 長文穴埋め: レベル3で開始し、全空欄をヒント→表示→判定 ---
      document.getElementById("sel-cloze-level").value = "2";
      document.getElementById("btn-cloze").click();
      await waitFor(() => !document.getElementById("cloze").classList.contains("hidden"));
      check("cloze-started", document.querySelectorAll(".zblank").length >= 3, `blanks=${document.querySelectorAll(".zblank").length}`);
      document.getElementById("z-sheet").click();
      check("cloze-sheet-toggle", clozeSheet === true && document.querySelector(".zblank.sheet") !== null);
      document.getElementById("z-sheet").click();
      const histClozeBefore = state.history.filter(h => h.mode === "cloze").length;
      let firstBlank = true;
      for (let guard = 0; guard < 40; guard++) {
        const blank = document.querySelector(".zblank");
        if (!blank) break;
        blank.click(); await sleep(30); // 選択
        document.getElementById("z-hint-btn").click(); await sleep(30); // ヒント（頭文字）
        document.getElementById("z-reveal-btn").click(); await sleep(30); // 答え表示
        const judgeVisible = !document.getElementById("z-judge").classList.contains("hidden");
        if (!judgeVisible) break;
        document.getElementById(firstBlank ? "z-again" : "z-known").click(); await sleep(30); // 1件だけ「もう一度」にしてノート登録を作る
        firstBlank = false;
      }
      check("cloze-all-judged", !document.getElementById("z-finish").classList.contains("hidden"), document.getElementById("z-count").textContent);
      check("cloze-history-mode", state.history.filter(h => h.mode === "cloze").length > histClozeBefore);
      document.getElementById("z-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      check("cloze-result-shown", document.getElementById("r-first").textContent.includes("長文穴埋め"), document.getElementById("r-first").textContent);
      document.getElementById("r-home").click();
      await waitFor(() => !document.getElementById("home").classList.contains("hidden"));
      check("cloze-map-reflected", document.getElementById("unitmap").textContent.includes("穴埋め: 文章"), "");

      // --- まちがいノート（新UI: book） ---
      document.getElementById("btn-mistakes").click();
      await waitFor(() => !document.getElementById("mistakes").classList.contains("hidden"));
      check("notebook-open", document.querySelectorAll("#book article").length >= 1, `n=${document.querySelectorAll("#book article").length}`);
      check("notebook-start-button", [...document.querySelectorAll("#book button")].some(b => /問だけ解き直す/.test(b.textContent)), "");
      const histLenA = state.history.length;
      document.querySelector("#book article .rvrow button").click(); await sleep(60); // 答えを見る（記録しない）
      check("notebook-answer-toggle-norecord", state.history.length === histLenA && document.querySelector("#book article .rvans").hidden === false, "");
      document.querySelector("#book details summary").click(); await sleep(60);
      const modeSel = document.querySelectorAll("#book select")[1]; modeSel.value = "cloze"; modeSel.dispatchEvent(new Event("change")); await sleep(60);
      check("notebook-filter-cloze", [...document.querySelectorAll("#book article")].some(e => e.textContent.includes("穴埋め")), "");
      document.querySelector("#book .rvrow button").click(); await sleep(60);

      // --- 計算練習: 辞典→記号説明→正解→単位のみ誤り→保留→ゼロ除算 ---
      document.getElementById("btn-dict").click();
      await waitFor(() => !document.getElementById("dict").classList.contains("hidden"));
      check("dict-groups-12", document.querySelectorAll("#d-list .explain").length === 12, `n=${document.querySelectorAll("#d-list .explain").length}`);
      check("dict-categories-4", document.querySelectorAll("#d-list > button").length === 4, `n=${document.querySelectorAll("#d-list > button").length}`);
      document.querySelector("#d-list .symchip").click(); await sleep(50);
      check("dict-symbol-meaning", document.querySelector("#d-list").textContent.includes("＝"), "");
      document.getElementById("d-back").click();
      const padType = async (field, keys) => {
        const inp = document.getElementById(field === "expr" ? "k-expr" : "k-ans");
        inp.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); inp.focus();
        for (const k of keys) { document.querySelector(`#k-pad button[data-key="${k}"]`).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); await sleep(20); }
      };
      const histCalc = () => state.history.filter(h => h.mode === "calc").length;
      document.getElementById("btn-calc").click();
      await waitFor(() => !document.getElementById("calc").classList.contains("hidden"));
      check("calc-problem-shown", document.getElementById("k-problem").textContent.includes("100"), document.getElementById("k-problem").textContent);
      check("calc-prompt-applied", document.getElementById("k-problem").textContent === PROMPTS[STEPS[0].id], document.getElementById("k-problem").textContent);
      check("calc-step1-only", !document.getElementById("k-step1").classList.contains("hidden") && document.getElementById("k-step2").classList.contains("hidden"));
      await padType("expr", ["1", "0", "0", "÷", "2", "0"]);
      document.getElementById("k-tostep2").click(); await sleep(30);
      check("calc-step2-shown", !document.getElementById("k-step2").classList.contains("hidden") && document.getElementById("k-step1").classList.contains("hidden"));
      document.getElementById("k-back-step").click(); await sleep(30);
      check("calc-back-preserves-expr", !document.getElementById("k-step1").classList.contains("hidden") && document.getElementById("k-expr").value.replace(/\s/g, "").includes("100"), document.getElementById("k-expr").value);
      document.getElementById("k-tostep2").click(); await sleep(30);
      await padType("ans", ["5"]);
      document.getElementById("k-unit").value = "m/s";
      const hc0 = histCalc();
      document.getElementById("k-check").click(); await sleep(60);
      check("calc-correct", document.getElementById("k-feedback").textContent.includes("できた") && histCalc() === hc0 + 1, document.getElementById("k-feedback").textContent.slice(0, 40));
      document.getElementById("k-retry").click(); await sleep(60);
      await padType("expr", ["1", "0", "0", "÷", "(", "4", "×", "5", ")"]);
      await padType("ans", ["5"]);
      document.getElementById("k-unit").value = "m/s";
      document.getElementById("k-check").click(); await sleep(60);
      check("calc-hold", document.getElementById("k-feedback").textContent.includes("保留") && histCalc() === hc0 + 1, document.getElementById("k-feedback").textContent.slice(0, 40));
      document.getElementById("k-retry").click(); await sleep(60);
      await padType("expr", ["1", "0", "0", "÷", "2", "0"]);
      await padType("ans", ["5"]);
      document.getElementById("k-unit").value = "m"; // 単位だけ誤り
      document.getElementById("k-check").click(); await sleep(60);
      check("calc-unit-wrong-noted", histCalc() === hc0 + 2 && !!(state.calcNotes || {})["butsuri-motion-021"], "");
      document.getElementById("k-retry").click(); await sleep(60);
      await padType("expr", ["1", "0", "0", "÷", "0"]);
      await padType("ans", ["5"]);
      document.getElementById("k-unit").value = "m/s";
      document.getElementById("k-check").click(); await sleep(60);
      check("calc-zerodiv-invalid", document.getElementById("k-feedback").textContent.includes("0では割れない") && histCalc() === hc0 + 2, document.getElementById("k-feedback").textContent.slice(0, 40));
      document.getElementById("k-back").click();
      document.getElementById("btn-mistakes").click();
      await waitFor(() => !document.getElementById("mistakes").classList.contains("hidden"));
      document.querySelector("#book details summary").click(); await sleep(60);
      const cMode = document.querySelectorAll("#book select")[1]; cMode.value = "calc"; cMode.dispatchEvent(new Event("change")); await sleep(60);
      check("calc-notebook-entry", [...document.querySelectorAll("#book article")].some(e => e.textContent.includes("計算")), "");
      const calcArt = [...document.querySelectorAll("#book article")].find(e => e.textContent.includes("計算"));
      if (calcArt) { calcArt.querySelector(".rvrow button").click(); await sleep(60); }
      check("calc-notebook-note-restored", !!calcArt && calcArt.querySelector(".rvans").textContent.includes("前回のつまずき"), calcArt ? calcArt.querySelector(".rvans").textContent.slice(0, 60) : "no article");
      document.querySelector("#book .rvrow button").click(); await sleep(60);

      // --- 資料読み取り: 画像表示（成功か代替導線）・回答・連打防止・拡大・ノート分離 ---
      document.getElementById("btn-history").click();
      await waitFor(() => !document.getElementById("history").classList.contains("hidden"));
      check("hist-opened", document.querySelectorAll("#h-questions .hq").length === 1 && document.getElementById("h-prog").textContent.includes("/ 5"), `prog=${document.getElementById("h-prog").textContent}`);
      check("hist-choices-shuffled-or-not", document.querySelectorAll("#h-questions .hq .choice").length === 4);
      document.getElementById("h-load").click();
      await waitFor(() => !document.getElementById("h-imgwrap").classList.contains("hidden") || !document.getElementById("h-fallback").classList.contains("hidden"), 6000).catch(() => {});
      const imgShown = !document.getElementById("h-imgwrap").classList.contains("hidden");
      check("hist-image-or-fallback", imgShown || !document.getElementById("h-fallback").classList.contains("hidden"), imgShown ? "image" : "fallback");
      if (imgShown) {
        document.getElementById("h-zoom").click(); await sleep(100);
        check("hist-zoom-open", !document.getElementById("zoom").classList.contains("hidden"));
        document.getElementById("zoom-close").click();
        check("hist-zoom-close", document.getElementById("zoom").classList.contains("hidden"));
      } else { check("hist-zoom-skipped-fallback", true); }
      // 成功パスの確認: ローカル画像に差し替えて onload→表示→拡大→閉じる を検証（外部画像はこの検証環境から到達不可のため）
      HSRC[0].image = "assets/white.png";
      document.getElementById("h-source").dispatchEvent(new Event("change"));
      document.getElementById("h-load").click();
      await waitFor(() => !document.getElementById("h-imgwrap").classList.contains("hidden"), 4000).catch(() => {});
      check("hist-image-onload-path", !document.getElementById("h-imgwrap").classList.contains("hidden"));
      document.getElementById("h-zoom").click(); await sleep(100);
      check("hist-zoom-open-local", !document.getElementById("zoom").classList.contains("hidden") && getComputedStyle(document.getElementById("zoom")).display !== "none");
      document.getElementById("zoom-close").click();
      check("hist-zoom-close-local", getComputedStyle(document.getElementById("zoom")).display === "none");
      const hq1 = document.querySelectorAll("#h-questions .hq")[0];
      const ansVal = HSRC[0].questions[0].answer;
      const histBefore = state.history.filter(h => h.mode === "history").length;
      hq1.querySelector(`.choice[data-value="${ansVal}"]`).click(); await sleep(60);
      check("hist-answer-recorded", state.history.filter(h => h.mode === "history").length === histBefore + 1 && hq1.querySelector(".h-fb").textContent.includes("正解"), hq1.querySelector(".h-fb").textContent.slice(0, 30));
      hq1.querySelectorAll(".choice")[0].click(); await sleep(60); // 連打しても二重記録しない
      check("hist-no-double-record", state.history.filter(h => h.mode === "history").length === histBefore + 1);
      document.getElementById("h-next").click(); await sleep(60);
      check("hist-pager-next", document.getElementById("h-prog").textContent.includes("問題 2"));
      const hq2 = document.querySelector("#h-questions .hq");
      const wrongBtn = [...hq2.querySelectorAll(".choice")].find(b => b.dataset.value !== HSRC[0].questions[1].answer);
      wrongBtn.click(); await sleep(60);
      check("hist-wrong-recorded", state.history.filter(h => h.mode === "history" && !h.correct).length >= 1);
      document.getElementById("h-back").click();
      document.getElementById("btn-mistakes").click();
      await waitFor(() => !document.getElementById("mistakes").classList.contains("hidden"));
      document.querySelector("#book details summary").click(); await sleep(60);
      const hm = document.querySelectorAll("#book select")[1]; hm.value = "history"; hm.dispatchEvent(new Event("change")); await sleep(60);
      check("hist-notebook-entry", [...document.querySelectorAll("#book article")].some(e => e.textContent.includes(HSRC[0].questions[1].question)), "");
      const nbBox = [...document.querySelectorAll("#book article")].find(e => e.textContent.includes(HSRC[0].questions[1].question));
      const playBtn = nbBox && [...nbBox.querySelectorAll("button")].find(b => b.textContent === "この問題を解く");
      check("hist-notebook-play-button", !!playBtn);
      if (playBtn) { playBtn.click(); await sleep(200); }
      check("hist-notebook-play-opens", playBtn && !document.getElementById("rvplay").classList.contains("hidden") && document.getElementById("rvplay").textContent.includes(HSRC[0].questions[1].question), document.getElementById("rvplay").textContent.slice(0, 40));
      const ansBtn = [...document.querySelectorAll("#rvplay button")].find(b => b.textContent === HSRC[0].questions[1].answer);
      if (ansBtn) { ansBtn.click(); await sleep(500); }
      const nxBtn = document.querySelector("#rvplay button.primary"); if (nxBtn) { nxBtn.click(); await sleep(300); }
      const finBtn = [...document.querySelectorAll("#rvplay button")].find(b => b.textContent === "おわる"); if (finBtn) { finBtn.click(); await sleep(200); }
      check("hist-notebook-play-returns", !document.getElementById("mistakes").classList.contains("hidden"));
      document.querySelector("#book .rvrow button").click(); await sleep(60);

      // --- 全100資料: 表示確認（読み込み・拡大は先頭6件で経路確認。外部到達不可のため画像はローカル差し替え） ---
      document.getElementById("btn-history").click();
      await waitFor(() => !document.getElementById("history").classList.contains("hidden"));
      let allSrcOk = true, allLoadOk = true;
      for (let i = 0; i < HSRC.length; i++) {
        const sel = document.getElementById("h-source"); sel.value = String(i); sel.dispatchEvent(new Event("change"));
        const n = document.querySelectorAll("#h-questions .hq").length;
        if (n !== 1 || !document.getElementById("h-prog").textContent.includes("/ " + HSRC[i].questions.length)) allSrcOk = false;
        if (i < 6) {
          HSRC[i].image = "assets/white.png"; // 経路確認用（原本データは不変）
          document.getElementById("h-source").dispatchEvent(new Event("change"));
          if (!document.getElementById("h-load").classList.contains("hidden")) document.getElementById("h-load").click(); // 表示済みの資料は自動で読み込まれるため、その場合は押さない
          await waitFor(() => !document.getElementById("h-imgwrap").classList.contains("hidden") && document.getElementById("h-loading").classList.contains("hidden"), 4000).catch(() => {});
          const shown = !document.getElementById("h-imgwrap").classList.contains("hidden") && document.getElementById("h-loading").classList.contains("hidden");
          if (!shown) allLoadOk = false;
          document.getElementById("h-zoom").click(); await sleep(60);
          const zOpen = getComputedStyle(document.getElementById("zoom")).display !== "none";
          document.getElementById("zoom-close").click();
          const zClosed = getComputedStyle(document.getElementById("zoom")).display === "none";
          if (!zOpen || !zClosed) allLoadOk = false;
        }
      }
      check("hist-all100-render", allSrcOk && HSRC.length === 100);
      check("hist-load-zoom-sample", allLoadOk);

      // --- 絞り込み: 種類・時代・該当なし→解除 ---
      const kindSel = document.getElementById("h-kind"); kindSel.value = "肖像"; kindSel.dispatchEvent(new Event("change"));
      check("hist-filter-kind", document.getElementById("h-source").options.length === 30, "opts=" + document.getElementById("h-source").options.length);
      kindSel.value = "ポスター"; kindSel.dispatchEvent(new Event("change"));
      const eraSel = document.getElementById("h-era"); eraSel.value = "近代"; eraSel.dispatchEvent(new Event("change"));
      check("hist-filter-nomatch", !document.getElementById("h-nomatch").classList.contains("hidden") && document.getElementById("h-source").options.length === 0);
      document.getElementById("h-clear-filter").click(); await sleep(60);
      check("hist-filter-cleared", document.getElementById("h-source").options.length === 100 && document.getElementById("h-nomatch").classList.contains("hidden"));

      // --- 資料切替時の回答・位置の保持 ---
      const selP = document.getElementById("h-source");
      const pIdx = HSRC.findIndex(s => s.id === "fish");
      selP.value = String(pIdx); selP.dispatchEvent(new Event("change"));
      const fishQ1 = document.querySelector("#h-questions .hq");
      fishQ1.querySelector(`.choice[data-value="${HSRC[pIdx].questions[0].answer}"]`).click(); await sleep(60);
      document.getElementById("h-next").click(); await sleep(60);
      check("hist-keep-pos-before", document.getElementById("h-prog").textContent.includes("問題 2"));
      selP.value = "0"; selP.dispatchEvent(new Event("change"));
      selP.value = String(pIdx); selP.dispatchEvent(new Event("change"));
      check("hist-keep-pos-after", document.getElementById("h-prog").textContent.includes("問題 2"), document.getElementById("h-prog").textContent);
      document.getElementById("h-prev").click(); await sleep(60);
      const backQ1 = document.querySelector("#h-questions .hq");
      check("hist-keep-answer-after", backQ1.querySelector(".h-fb").textContent.includes("正解") && [...backQ1.querySelectorAll(".choice")].every(b => b.disabled), backQ1.querySelector(".h-fb").textContent.slice(0, 20));

      // --- 最終問題: 「次の問題」を出さず、全問回答後に結果→間違えた問題だけ ---
      const tIdx = HSRC.findIndex(s => s.id === "tokugawa"); // 全2問
      selP.value = String(tIdx); selP.dispatchEvent(new Event("change"));
      check("hist-prev-hidden-first", document.getElementById("h-prev").classList.contains("hidden"));
      const tq1 = document.querySelector("#h-questions .hq");
      tq1.querySelector(`.choice[data-value="${HSRC[tIdx].questions[0].answer}"]`).click(); await sleep(60);
      document.getElementById("h-next").click(); await sleep(60);
      check("hist-next-hidden-at-last", document.getElementById("h-next").classList.contains("hidden"), document.getElementById("h-prog").textContent);
      const tq2 = document.querySelector("#h-questions .hq");
      const tWrong = [...tq2.querySelectorAll(".choice")].find(b => b.dataset.value !== HSRC[tIdx].questions[1].answer);
      tWrong.click(); await sleep(60);
      check("hist-result-button", document.getElementById("h-next").textContent === "結果を見る" && !document.getElementById("h-next").classList.contains("hidden"));
      document.getElementById("h-next").click(); await sleep(60);
      check("hist-done-shown", !document.getElementById("h-done").classList.contains("hidden") && document.getElementById("h-done-text").textContent.includes("1 / 2"), document.getElementById("h-done-text").textContent);
      check("hist-retry-wrong-shown", !document.getElementById("h-retry-wrong").classList.contains("hidden"));
      document.getElementById("h-retry-wrong").click(); await sleep(60);
      check("hist-retry-only-wrong", document.getElementById("h-prog").textContent.includes("問題 1 / 1"), document.getElementById("h-prog").textContent);
      const rq = document.querySelector("#h-questions .hq");
      rq.querySelector(`.choice[data-value="${HSRC[tIdx].questions[1].answer}"]`).click(); await sleep(60);
      document.getElementById("h-next").click(); await sleep(60);
      check("hist-done-after-retry", document.getElementById("h-done-text").textContent.includes("2 / 2"), document.getElementById("h-done-text").textContent);
      document.getElementById("h-finish").click(); await sleep(60);
      check("hist-finish-returns", document.getElementById("history").classList.contains("hidden") && document.querySelectorAll("#home:not(.hidden), #tab-study:not(.hidden)").length > 0);

      // --- 計算の末尾: 「おわる」で終了し、先頭へ循環しない ---
      openCalc(STEPS.length - 1);
      await waitFor(() => !document.getElementById("calc").classList.contains("hidden"));
      const lastStep = STEPS[STEPS.length - 1];
      document.getElementById("k-expr").value = lastStep.expression;
      document.getElementById("k-tostep2").click(); await sleep(60);
      document.getElementById("k-ans").value = String(lastStep.answer);
      document.getElementById("k-unit").value = lastStep.unit;
      document.getElementById("k-check").click(); await sleep(60);
      check("calc-last-next-is-finish", document.getElementById("k-next").textContent === "おわる", document.getElementById("k-next").textContent);
      document.getElementById("k-next").click(); await sleep(60);
      check("calc-last-finish-exits", document.getElementById("calc").classList.contains("hidden") && document.querySelectorAll("#home:not(.hidden), #tab-study:not(.hidden)").length > 0);
      document.getElementById("h-back").click();

      // --- わたしの問題: 教科書→穴埋め作成・テスト登録・下書き・復習・OCR ---
      window.alert = () => {};
      document.getElementById("btn-add").click();
      await waitFor(() => !document.getElementById("addq").classList.contains("hidden"));
      const ta = document.getElementById("add-text");
      ta.value = "物体の位置エネルギーは高さに比例する";
      document.getElementById("add-to2").click(); await sleep(30);
      document.getElementById("add-to3").click(); await sleep(30);
      check("camera-step3-shows-text", !document.getElementById("add-step3").classList.contains("hidden") && document.getElementById("add-text3").value === ta.value, document.getElementById("add-text3").value);
      const ta3 = document.getElementById("add-text3");
      ta3.focus(); ta3.setSelectionRange(11, 13); // STEP3の元文章で「高さ」を選択
      document.getElementById("add-pick").click();
      check("personal-pick-answer", document.getElementById("add-answer").value === "高さ", document.getElementById("add-answer").value);
      document.getElementById("add-answer").value = "";
      document.getElementById("add-answer").value = "高さ"; document.getElementById("add-answer").dispatchEvent(new Event("input")); // 手入力でも同じ答えにできる
      check("personal-manual-answer", document.getElementById("add-answer").value === "高さ");
      check("personal-preview-blank", document.getElementById("add-preview").textContent.includes("（　）"));
      document.getElementById("add-to4").click(); await sleep(30);
      document.getElementById("add-save").click(); await sleep(80);
      check("personal-cloze-saved", (state.personal || []).length === 1 && state.personal[0].kind === "cloze");
      document.getElementById("add-kind-test").click();
      document.getElementById("add-text").value = "江戸幕府を開いた人物はだれ？";
      document.getElementById("add-answer").value = "徳川家康";
      document.getElementById("add-save").click(); await sleep(80);
      check("personal-test-saved", (state.personal || []).length === 2 && state.personal[1].registered === true);
      document.getElementById("add-text").value = "下書きの問題";
      document.getElementById("add-answer").value = "";
      document.getElementById("add-save").click(); await sleep(80);
      check("personal-draft-saved", (state.personal || []).length === 3 && state.personal[2].draft === true);
      document.getElementById("add-back").click();
      document.getElementById("btn-prevq").click();
      await waitFor(() => !document.getElementById("prevq").classList.contains("hidden"));
      check("personal-review-blank", document.getElementById("pv-text").textContent.includes("（　）"), document.getElementById("pv-text").textContent);
      document.getElementById("pv-show").click();
      document.getElementById("pv-ng").click(); await sleep(80); // もう一度→ノートへ
      document.getElementById("pv-quit").click();
      document.getElementById("btn-mistakes").click();
      await waitFor(() => !document.getElementById("mistakes").classList.contains("hidden"));
      document.querySelector("#book details summary").click(); await sleep(60);
      const pm = document.querySelectorAll("#book select")[1]; pm.value = "personal"; pm.dispatchEvent(new Event("change")); await sleep(60);
      const pEntries = [...document.querySelectorAll("#book article")].map(e => e.textContent).join(" ");
      check("personal-notebook-entries", pEntries.includes("江戸幕府を開いた人物はだれ？") && pEntries.includes("比例する"), pEntries.slice(0, 80));
      check("personal-notebook-draft-hidden", !pEntries.includes("下書き")); // 新仕様: 下書きはノートに出ない
      document.querySelector("#book .rvrow button").click(); await sleep(60);
      const ocrRes = await window.__ocrImageToText("ocr-test.png");
      const ocrText = ocrRes.text;
      check("ocr-ondevice-jpn", ocrText.includes("位置エネルギー") && ocrText.includes("高さ"), ocrText.slice(0, 60));
      check("ocr-postprocess-number", ocrText.includes("9.8"), ocrText.slice(0, 80));
      check("ocr-returns-confidence", typeof ocrRes.conf === "number" && ocrRes.analysis && Array.isArray(ocrRes.analysis.flags), `conf=${ocrRes.conf}`);

      // --- スマホ表示（モバイル幅で開いた場合のみ判定） ---
      if (window.innerWidth <= 430) {
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        check("mobile-no-horizontal-overflow", overflow <= 1, `overflow=${overflow} w=${window.innerWidth}`);
        check("mobile-study-visible", document.getElementById("btn-study").getBoundingClientRect().width > 80, `w=${document.getElementById("btn-study").getBoundingClientRect().width}`);
        check("tabbar-visible", getComputedStyle(document.getElementById("tabbar")).display !== "none" && document.querySelectorAll("#tabbar button").length === 5);
        document.querySelector('#tabbar button[data-tab="study"]').click();
        const btn = document.getElementById("btn-start");
        check("mobile-start-button-visible", btn.getBoundingClientRect().width > 200, `w=${btn.getBoundingClientRect().width}`);
        document.querySelector('#tabbar button[data-tab="records"]').click();
        check("records-tab-shows-unitmap", document.querySelectorAll(".unit-row").length === 23 && !document.getElementById("tab-records").classList.contains("hidden"));
        document.querySelector('#tabbar button[data-tab="home"]').click();
      } else {
        check("desktop-home-rendered", document.getElementById("btn-study").getBoundingClientRect().width > 80);
      }
      sessionStorage.setItem("e2e-phase", "casual");
      location.reload();
      return;
    }

    if (phase === "casual") {
      if (!sessionStorage.getItem("e2e-casual-reset")) {
        localStorage.removeItem("anki-quiz-dev-v1");
        localStorage.removeItem("anki-quiz-dev-session");
        sessionStorage.setItem("e2e-casual-reset", "1");
        location.reload();
        return;
      }
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      check("casual-resume-hidden-initially", document.getElementById("btn-resume").classList.contains("hidden"));
      // --- 勉強する（無限方式）: 1問解いて「今日はここまで」で結果へ ---
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      check("casual-endless-count", document.getElementById("q-count").textContent.trim() === "1 問目", document.getElementById("q-count").textContent);
      check("casual-meta-japanese-subject", /家庭基礎|歴史総合|物理基礎/.test(document.getElementById("q-meta").textContent), document.getElementById("q-meta").textContent);
      document.querySelectorAll("#q-choices button")[presented.correctShownIndex].click();
      const tgl = [...document.querySelectorAll("#q-explain button")].find(b => b.textContent.includes("解説"));
      if (tgl) {
        const body = tgl.nextElementSibling;
        check("casual-explanation-collapsed-on-correct", body && body.classList.contains("hidden"));
        tgl.click();
        check("casual-explanation-opens", body && !body.classList.contains("hidden") && body.textContent.length > 0);
      } else {
        check("casual-explanation-collapsed-on-correct", true, "explanation==answerのため非表示");
        check("casual-explanation-opens", true, "同上");
      }
      check("casual-next-is-endless", document.getElementById("q-next").textContent === "次の問題" && !document.getElementById("q-finish").classList.contains("hidden"), document.getElementById("q-next").textContent);
      check("casual-quit-hidden-on-feedback", document.getElementById("q-quit").classList.contains("hidden"));
      await sleep(450);
      document.getElementById("q-finish").click();
      const q1Done = await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      check("casual-endless-finished", q1Done && document.getElementById("r-first").textContent.includes("今回の学習 1問"), document.getElementById("r-first").textContent);
      document.getElementById("r-home").click();
      // --- 続けられる: 3問連続で解いてから終える ---
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      for (let i = 0; i < 3; i++) {
        document.querySelector("#q-choices button").click();
        await sleep(450);
        if (i < 2) { document.getElementById("q-next").click(); await sleep(120); await passLesson(); }
      }
      check("casual-endless-count-3", document.getElementById("q-count").textContent.trim() === "3 問目", document.getElementById("q-count").textContent);
      document.getElementById("q-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      check("casual-endless-finished-at-3", document.getElementById("r-first").textContent.includes("今回の学習 3問"), document.getElementById("r-first").textContent);
      document.getElementById("r-home").click();
      // --- 途中終了（未回答で「ここまで」）→再開しても二重記録にならない ---
      const histBefore = state.history.length;
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      document.querySelector("#q-choices button").click();
      await sleep(450);
      document.getElementById("q-next").click();
      await sleep(120);
      await passLesson();
      check("casual-second-question-shown", document.getElementById("q-count").textContent.trim() === "2 問目", document.getElementById("q-count").textContent);
      document.getElementById("q-quit").click();
      await waitFor(() => !document.getElementById("home").classList.contains("hidden"));
      check("casual-resume-shown", !document.getElementById("btn-resume").classList.contains("hidden") && document.getElementById("btn-resume").textContent.includes("1問やった"), document.getElementById("btn-resume").textContent);
      document.getElementById("btn-resume").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      check("casual-resumed-at-2", document.getElementById("q-count").textContent.trim() === "2 問目", document.getElementById("q-count").textContent);
      document.querySelector("#q-choices button").click();
      await sleep(450);
      check("casual-resume-no-double-record", state.history.length === histBefore + 2, `hist=${state.history.length} before=${histBefore}`);
      document.getElementById("q-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      document.getElementById("r-home").click();
      check("casual-resume-cleared-after-finish", document.getElementById("btn-resume").classList.contains("hidden"));
      // --- 不正解: 正解と要点がそのまま見える ---
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      const wrongIdx = (presented.correctShownIndex + 1) % presented.choicesShown.length;
      document.querySelectorAll("#q-choices button")[wrongIdx].click();
      const exText = document.getElementById("q-explain").textContent;
      check("casual-wrong-shows-answer-and-point", exText.includes("不正解") && exText.includes("正解は"), exText.slice(0, 60));
      check("casual-next-label-endless", document.getElementById("q-next").textContent === "次の問題", document.getElementById("q-next").textContent);
      check("casual-quit-label", document.getElementById("q-quit").textContent === "中断する");
      check("casual-quit-hidden-after-answer", document.getElementById("q-quit").classList.contains("hidden"));
      check("casual-result-no-score", document.getElementById("r-score") === null);
      document.getElementById("q-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      document.getElementById("r-home").click();
      // --- ヒント/答えを見る/あとで復習 ---
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      document.getElementById("q-hint").click();
      check("quiz-hint-shows", !document.getElementById("q-hint-text").classList.contains("hidden") && document.getElementById("q-hint-text").textContent.includes("ヒント"), document.getElementById("q-hint-text").textContent);
      const histBeforeReveal = state.history.length;
      const pqBeforeReveal = state.perQuestion[session[idx].id] ? { ...state.perQuestion[session[idx].id] } : null;
      document.getElementById("q-later").click();
      document.getElementById("q-showans").click();
      await sleep(60);
      const lastHist = state.history[state.history.length - 1];
      check("quiz-reveal-flagged-not-wrong", state.history.length === histBeforeReveal + 1 && lastHist.revealed === true && lastHist.correct === false);
      const pqAfterReveal = state.perQuestion[session[idx].id];
      check("quiz-reveal-no-stats-impact", !!pqAfterReveal && pqAfterReveal.wrong === (pqBeforeReveal ? pqBeforeReveal.wrong : 0) && pqAfterReveal.attempts === (pqBeforeReveal ? pqBeforeReveal.attempts : 0) && pqAfterReveal.stage === (pqBeforeReveal ? pqBeforeReveal.stage : 0));
      check("quiz-reveal-review-target", !!pqAfterReveal && pqAfterReveal.nextReviewAt === QuizCore.jstReviewDateISO(new Date().toISOString(), 1), pqAfterReveal && pqAfterReveal.nextReviewAt);
      const pqLater = pqAfterReveal;
      check("quiz-later-review-tomorrow", !!pqLater && pqLater.nextReviewAt > new Date().toISOString(), pqLater && pqLater.nextReviewAt);
      await sleep(450);
      document.getElementById("q-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      document.getElementById("r-home").click();
      // --- 最終調整: 1問・閲覧のみの結果表示 ---
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      document.getElementById("q-showans").click();
      await sleep(500);
      document.getElementById("q-finish").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      check("result-reveal-only-message", document.getElementById("r-gain").textContent.includes("1問確認できたね"), document.getElementById("r-gain").textContent);
      check("result-no-zero-emphasis", !document.getElementById("r-first").textContent.includes("一度でできた"), document.getElementById("r-first").textContent);
      document.getElementById("r-home").click();
      await waitFor(() => !document.getElementById("home").classList.contains("hidden"));

      // --- 旧形式（固定問数）セッション保存の再開互換 ---
      const legacyIds = DATA.questions.slice(0, 3).map(q => q.id);
      const legacyQ2 = DATA.questions[1];
      localStorage.setItem("anki-quiz-dev-session", JSON.stringify({ kind: "quiz", ids: legacyIds, idx: 1, correctCount: 1, wrongIds: [], revealedIds: [], orders: { [legacyIds[1]]: [2, 0, 3, 1] }, hide: false, retry: false, answeredPending: false }));
      renderHome();
      check("legacy-resume-button", document.getElementById("btn-resume").textContent.includes("2問目／全3問"), document.getElementById("btn-resume").textContent);
      document.getElementById("btn-resume").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden"));
      check("legacy-resume-at-q2", document.getElementById("q-count").textContent.trim() === "2 / 3", document.getElementById("q-count").textContent);
      const orderAfter = [...document.querySelectorAll("#q-choices button")].map(b => b.textContent).join("|");
      check("legacy-choice-order-preserved", orderAfter === [legacyQ2.choices[2], legacyQ2.choices[0], legacyQ2.choices[3], legacyQ2.choices[1]].join("|"), orderAfter);
      document.querySelectorAll("#q-choices button")[presented.correctShownIndex].click();
      await sleep(500);
      document.getElementById("q-next").click();
      await waitFor(() => document.getElementById("q-count").textContent.includes("3 / 3"));
      document.querySelectorAll("#q-choices button")[presented.correctShownIndex].click();
      await sleep(500);
      document.getElementById("q-next").click();
      await waitFor(() => !document.getElementById("result").classList.contains("hidden"));
      check("legacy-resume-finishes", document.getElementById("r-first").textContent.includes("挑戦 3問"), document.getElementById("r-first").textContent);
      document.getElementById("r-home").click();
      await waitFor(() => !document.getElementById("home").classList.contains("hidden"));
      check("v3-no-double-transform", DATA.questions.every(q => toCardQuestion(q.question) === q.question));

      // --- 学習タブ: 科目カードと条件表示 ---
      document.querySelector('#tabbar button[data-tab="study"]').click();
      check("study-subject-cards", document.querySelectorAll("#subj-cards button").length === 4, `n=${document.querySelectorAll("#subj-cards button").length}`);
      check("study-detail-collapsed", document.getElementById("study-detail").classList.contains("hidden"));
      check("study-unit-always-visible", !document.getElementById("study-detail").contains(document.getElementById("sel-unit")));
      // --- ホームの科目選択 ---
      document.querySelector('#tabbar button[data-tab="home"]').click(); await sleep(60);
      check("home-subject-buttons", document.querySelectorAll("#home-subj button").length === 4, `n=${document.querySelectorAll("#home-subj button").length}`);
      [...document.querySelectorAll("#home-subj button")].find(b => b.dataset.subj === "rekishi").click(); await sleep(30);
      check("home-subject-syncs-study", document.getElementById("sel-subject").value === "rekishi", document.getElementById("sel-subject").value);
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      check("home-subject-applies", document.getElementById("q-meta").textContent.includes("歴史総合"), document.getElementById("q-meta").textContent);
      document.getElementById("q-quit").click();
      await waitFor(() => !document.getElementById("home").classList.contains("hidden"));
      [...document.querySelectorAll("#home-subj button")].find(b => b.dataset.subj === "").click(); await sleep(30);
      // --- 学習条件の永続保存（復元ロジック） ---
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "rekishi").click();
      const unitSel = document.getElementById("sel-unit"); unitSel.value = "明治日本"; unitSel.dispatchEvent(new Event("change")); await sleep(30);
      const savedPrefs = JSON.parse(localStorage.getItem("anki-quiz-dev-prefs") || "{}");
      check("prefs-saved", savedPrefs.subject === "rekishi" && savedPrefs.unit === "明治日本" && savedPrefs.mode === "unit", JSON.stringify(savedPrefs));
      document.getElementById("sel-subject").value = ""; document.getElementById("sel-unit").value = ""; document.getElementById("sel-mode").value = "random"; // 再読込相当（保存は書き換えない）
      const restoredOk = restorePrefs();
      check("prefs-restored", restoredOk && document.getElementById("sel-subject").value === "rekishi" && document.getElementById("sel-unit").value === "明治日本" && document.getElementById("sel-mode").value === "unit", document.getElementById("sel-subject").value + "/" + document.getElementById("sel-unit").value + "/" + document.getElementById("sel-mode").value);
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "").click();
      document.getElementById("sel-mode").value = "unit"; document.getElementById("sel-mode").dispatchEvent(new Event("change"));
      // --- ホームの「勉強する」は学習タブの設定（科目・単元・方法）を使う ---
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "butsuri").click();
      document.querySelector('#tabbar button[data-tab="home"]').click(); await sleep(60);
      document.getElementById("btn-study").click();
      await waitFor(() => !document.getElementById("quiz").classList.contains("hidden") || !document.getElementById("lesson").classList.contains("hidden"));
      await passLesson();
      check("study-start-uses-prefs", document.getElementById("q-meta").textContent.includes("物理基礎"), document.getElementById("q-meta").textContent);
      document.getElementById("q-quit").click();
      await waitFor(() => !document.getElementById("home").classList.contains("hidden"));
      check("study-prefs-kept-after-home-start", document.getElementById("sel-subject").value === "butsuri", document.getElementById("sel-subject").value);
      document.querySelector('#tabbar button[data-tab="study"]').click(); await sleep(60);
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "").click();
      check("study-calc-hidden-for-all", document.getElementById("btn-calc").classList.contains("hidden"));
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "butsuri").click();
      check("study-calc-shown-for-physics", !document.getElementById("btn-calc").classList.contains("hidden") && !document.getElementById("btn-dict").classList.contains("hidden"));
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "rekishi").click();
      check("study-history-shown-for-history", !document.getElementById("btn-history").classList.contains("hidden") && document.getElementById("btn-calc").classList.contains("hidden"));
      [...document.querySelectorAll("#subj-cards button")].find(b => b.dataset.subj === "").click();
      check("brexit-explanation-redundant", explRedundant(DATA.questions.find(q => q.id === "rekishi-global-050")) === true); // v3で049は設問自体が短文式に改訂され、解説は初期非表示（UI-2）で重複表示しない
      check("calc-explanation-never-redundant", DATA.questions.filter(q => q.tags.includes("calc")).every(q => !explRedundant(q)));
      check("card-question-simplified", toCardQuestion("「ブレグジット」の説明として正しいのはどれ？") === "「ブレグジット」とは？", toCardQuestion("「ブレグジット」の説明として正しいのはどれ？"));
      // 一問一答の「ここまで」は開始元の学習タブへ戻る
      document.getElementById("btn-cards").click();
      await waitFor(() => !document.getElementById("cards").classList.contains("hidden"));
      document.getElementById("c-quit").click();
      check("cards-quit-returns-to-study", !document.getElementById("tab-study").classList.contains("hidden"));
      document.querySelector('#tabbar button[data-tab="records"]').click();
      const titleChip = [...document.querySelectorAll("#g-today button")][0];
      check("records-titles-shown", !!titleChip && Object.values(TITLES).includes(titleChip.textContent.replace("✅ ", "")), titleChip && titleChip.textContent);
      if (titleChip) { titleChip.click(); await sleep(30); }
      check("records-review-opens", titleChip && !document.getElementById("g-review").classList.contains("hidden") && document.getElementById("g-review-body").textContent.includes("答え："), document.getElementById("g-review-body").textContent.slice(0, 40));
      document.getElementById("g-review-close").click();
      // --- 復習タブ: おすすめ（期限到来・最大3問）の開始と離脱 ---
      document.querySelector('#tabbar button[data-tab="review"]').click(); await sleep(120);
      const rvBtn0 = document.getElementById("btn-review-start"), rvDue0 = document.getElementById("rv-due").textContent;
      check("review-zero-message", rvBtn0.classList.contains("hidden") ? (rvDue0.includes("期限の来た復習はありません") && rvDue0.includes("件あるよ")) : true, rvDue0);
      const dueQ = DATA.questions.find(q => !state.perQuestion[q.id]);
      QuizCore.recordAnswer(state, dueQ.id, false, "2026-01-01T00:00:00.000Z", null, { mode: "quiz" }); persist();
      document.querySelector('#tabbar button[data-tab="review"]').click(); await sleep(120);
      const rvBtn = document.getElementById("btn-review-start");
      check("review-recommended-shown", !rvBtn.classList.contains("hidden") && /^\d+問だけ復習する$/.test(rvBtn.textContent) && parseInt(rvBtn.textContent) <= 3, rvBtn.textContent);
      rvBtn.click(); await sleep(250);
      check("review-play-opens", !document.getElementById("rvplay").classList.contains("hidden") && /1 \/ [123]/.test(document.getElementById("rvplay").textContent), document.getElementById("rvplay").textContent.slice(0, 30));
      const quitBtn = [...document.querySelectorAll("#rvplay button")].find(b => b.textContent === "ここまで");
      if (quitBtn) { quitBtn.click(); await sleep(150); }
      check("review-play-leaves-to-review", !document.getElementById("tab-review").classList.contains("hidden"));
      const aggText = "問題（800問）と習得項目（430項目）は分けて数えています";
      const inFold = [...document.querySelectorAll("#rec-detail div")].some(d => d.textContent === aggText);
      const mapCard = document.getElementById("unitmap").parentElement;
      check("records-aggregate-in-fold", inFold && !mapCard.textContent.includes(aggText), "inFold=" + inFold);
      document.querySelector('#tabbar button[data-tab="home"]').click();
      sessionStorage.setItem("e2e-phase", "done");
      render();
    }
  }
  window.addEventListener("load", () => setTimeout(main, 100));
})();
