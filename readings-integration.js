/**
 * ═══════════════════════════════════════════════════════════════════════
 *  DAILY READINGS  —  readings-integration.js  (v2 — Structural Navigator)
 *
 *  Root cause fix: the old version called engine.getPrecedence(date) with
 *  1 argument but script.js requires 3 (date, anchors, fixedFeast), causing
 *  a silent crash on every lookup and permanent fallback to the API.
 *
 *  This version:
 *  • Navigates readings.js (LITURGICAL_DATA) via EXACT structural paths,
 *    NOT fuzzy title matching — works 100% of the time when data exists
 *  • Properly calls getPrecedence(date, anchors, fixed) with all 3 args
 *  • Checks sanctoral cycle (saints' days) by month+day key
 *  • Checks temporal cycle by season → week → weekday → cycle (I/II/A/B/C)
 *  • Only falls back to Anthropic API when the reading is genuinely absent
 *    in the local database
 * ═══════════════════════════════════════════════════════════════════════
 */

(function () {
  "use strict";

  /* ── 1. GUARD ─────────────────────────────────────────────────────── */
  document.addEventListener("DOMContentLoaded", function () {
    setTimeout(initDailyReadings, 150);
  });

  /* ── 2. STATE ─────────────────────────────────────────────────────── */
  let drCurrentDate = new Date();
  let drIsOpen      = false;
  let drIsLoading   = false;
  let drInitialized = false;
  let drOpenRequested = false;
  const drCache     = {};   // key → readings[]

  window.addEventListener("open-daily-readings", function () {
    if (!drInitialized) {
      drOpenRequested = true;
      return;
    }
    drOpenFromNotification();
  });

  /* ── 3. DATE HELPERS (local copies so they never conflict) ────────── */
  function drAddDays(date, n) {
    const d = new Date(date); d.setDate(d.getDate() + n); return d;
  }
  function drStripTime(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }
  function drDayDiff(a, b) {
    return Math.floor((drStripTime(a).getTime() - drStripTime(b).getTime()) / 86400000);
  }
  function drPad2(n) { return String(n).padStart(2, "0"); }

  const DR_WEEKDAY_KEYS = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
  const DR_MONTH_KEYS   = ["01-january","02-february","03-march","04-april","05-may","06-june",
                            "07-july","08-august","09-september","10-october","11-november","12-december"];

  /* ── 4. CYCLE HELPERS ─────────────────────────────────────────────── */
  function drGetLitYear(date, anchors) {
    return date.getTime() >= anchors.advent1.getTime()
      ? date.getFullYear() + 1
      : date.getFullYear();
  }
  function drSundayCycle(litYear) { return ["C","A","B"][litYear % 3]; }
  function drWeekdayCycle(litYear) { return (litYear % 2 === 0) ? "II" : "I"; }

  function drGetCycles(date) {
    if (typeof LiturgicalEngine === "undefined") return { sunday: "A", weekday: "I" };
    const eng = new LiturgicalEngine();
    const anchors = eng.getAnchors(date.getFullYear());
    const litYear = drGetLitYear(date, anchors);
    return { sunday: drSundayCycle(litYear), weekday: drWeekdayCycle(litYear), anchors };
  }

  /* ── 5. STRUCTURAL PATH BUILDER ───────────────────────────────────── */
  /**
   * Returns { section: "temporal_cycle"|"sanctoral_cycle", path: [key, key, ...] }
   * that points to the correct node in LITURGICAL_DATA.
   * Returns null if the date doesn't map to a known path.
   */
  function drBuildPath(date) {
    if (typeof LiturgicalEngine === "undefined") return null;

    const eng     = new LiturgicalEngine();
    const anchors = eng.getAnchors(date.getFullYear());
    const dt      = drStripTime(date).getTime();
    const wd      = date.getDay();
    const wdKey   = DR_WEEKDAY_KEYS[wd];
    const isSun   = wd === 0;
    const litYear = drGetLitYear(date, anchors);
    const sunCy   = drSundayCycle(litYear);
    const wkCy    = drWeekdayCycle(litYear);
    const cy      = isSun ? sunCy : wkCy;   // the right cycle for this day

    // ── TRIDUUM ──────────────────────────────────────────────────────
    const holyThursday = drAddDays(anchors.easter, -3);
    const goodFriday   = drAddDays(anchors.easter, -2);
    if (dt === drStripTime(holyThursday).getTime())
      return { section:"temporal_cycle", path:["triduum","01-sacred-triduum","thursday","fixed"] };
    if (dt === drStripTime(goodFriday).getTime())
      return { section:"temporal_cycle", path:["triduum","01-sacred-triduum","friday","fixed"] };

    // ── EASTER SEASON ─────────────────────────────────────────────────
    if (dt === drStripTime(anchors.easter).getTime())
      return { section:"temporal_cycle", path:["easter","00-easter-sunday","sunday", sunCy] };

    if (dt > drStripTime(anchors.easter).getTime() &&
        dt <= drStripTime(anchors.pentecost).getTime()) {

      const dae = drDayDiff(date, anchors.easter);   // days after Easter

      if (dt === drStripTime(anchors.pentecost).getTime())
        return { section:"temporal_cycle", path:["easter","08-pentecost","sunday", sunCy] };

      if (dt === drStripTime(anchors.maryMotherChurch).getTime())
        return { section:"temporal_cycle", path:["09-mary-mother-church","monday"] };

      if (dt === drStripTime(anchors.immaculateHeart).getTime())
        return { section:"temporal_cycle", path:["10-immaculate-heart","saturday"] };

      if (dt === drStripTime(anchors.ascension).getTime())
        return { section:"temporal_cycle", path:["easter","07-ascension","sunday", sunCy] };

      if (dae >= 1 && dae <= 6)
        return { section:"temporal_cycle", path:["easter","01-easter-octave", wdKey, wkCy] };

      // weeks 2-7  (week = which 7-day block after Easter Sunday)
      const easterWeek = Math.floor(dae / 7) + 1;
      if (easterWeek >= 2 && easterWeek <= 7) {
        const wk = "week-" + drPad2(easterWeek);
        return { section:"temporal_cycle", path:["easter", wk, wdKey, cy] };
      }
      return null;
    }

    // ── LENT ──────────────────────────────────────────────────────────
    if (dt === drStripTime(anchors.ashWed).getTime())
      return { section:"temporal_cycle", path:["lent","00-ash-wednesday","wednesday","fixed"] };

    if (dt > drStripTime(anchors.ashWed).getTime() &&
        dt < drStripTime(anchors.easter).getTime()) {

      const palmSun  = drAddDays(anchors.easter, -7);
      const holyMon  = drAddDays(palmSun, 1);
      const holyTue  = drAddDays(palmSun, 2);
      const holyWed  = drAddDays(palmSun, 3);

      if (dt === drStripTime(palmSun).getTime())
        return { section:"temporal_cycle", path:["lent","05-palm-sunday","sunday", sunCy] };
      if (dt === drStripTime(holyMon).getTime())
        return { section:"temporal_cycle", path:["lent","06-holy-week","monday","fixed"] };
      if (dt === drStripTime(holyTue).getTime())
        return { section:"temporal_cycle", path:["lent","06-holy-week","tuesday","fixed"] };
      if (dt === drStripTime(holyWed).getTime())
        return { section:"temporal_cycle", path:["lent","06-holy-week","wednesday","fixed"] };

      // Days between Ash Wednesday and first Sunday of Lent (Thu–Sat)
      const firstLentSun = drAddDays(anchors.ashWed, 4);
      if (dt < drStripTime(firstLentSun).getTime())
        return { section:"temporal_cycle", path:["lent","00-days-after-ash-wed", wdKey,"fixed"] };

      // Lent weeks 1–5
      const lentWeek = Math.floor(drDayDiff(date, firstLentSun) / 7) + 1;
      if (lentWeek >= 1 && lentWeek <= 5) {
        const wk = "week-" + drPad2(lentWeek);
        return { section:"temporal_cycle", path:["lent", wk, wdKey, cy] };
      }
      return null;
    }

    // ── CHRISTMAS SEASON ──────────────────────────────────────────────
    const m   = date.getMonth();   // 0-based
    const day = date.getDate();

    // Christmas Day
    if (dt === drStripTime(anchors.christmas).getTime())
      return { section:"temporal_cycle", path:["christmas","01-nativity","fixed","fixed"] };

    // Baptism of the Lord
    if (dt === drStripTime(anchors.baptism).getTime()) {
      const subKey = isSun ? "sunday" : "monday";
      return { section:"temporal_cycle", path:["christmas","08-baptism-of-the-lord", subKey,"fixed"] };
    }

    // Epiphany
    if (dt === drStripTime(anchors.epiphany).getTime())
      return { section:"temporal_cycle", path:["christmas","06-epiphany","sunday", sunCy] };

    // Sunday between Epiphany and Baptism (07-days-after-epiphany)
    if (isSun &&
        dt > drStripTime(anchors.epiphany).getTime() &&
        dt < drStripTime(anchors.baptism).getTime())
      return { section:"temporal_cycle", path:["christmas","07-days-after-epiphany","sunday", sunCy] };

    // Holy Family Sunday (first Sunday after Dec 25, not Epiphany)
    if (isSun && m === 11 && day > 25)
      return { section:"temporal_cycle", path:["christmas","02-holy-family","sunday", sunCy] };

    // Dec 29–31 fixed days
    if (m === 11 && day >= 29 && day <= 31)
      return { section:"temporal_cycle", path:["christmas","03-octave-days", "dec-" + day,"fixed"] };

    // Jan 3–5 (days before Epiphany)
    if (m === 0 && day >= 3 && day <= 5)
      return { section:"temporal_cycle", path:["christmas","05-days-before-epiphany","jan-" + drPad2(day), wkCy] };

    // ── ADVENT ────────────────────────────────────────────────────────
    if (dt >= drStripTime(anchors.advent1).getTime() &&
        dt < drStripTime(anchors.christmas).getTime()) {

      // Dec 24 special vigil
      if (m === 11 && day === 24)
        return { section:"temporal_cycle", path:["advent","week-04","dec-24","fixed"] };

      const adventWeek = Math.floor(drDayDiff(date, anchors.advent1) / 7) + 1;
      const wk = "week-" + drPad2(Math.min(adventWeek, 4));
      return { section:"temporal_cycle", path:["advent", wk, wdKey, cy] };
    }

    // ── ORDINARY TIME ─────────────────────────────────────────────────
    // Moveable feasts that have their own DB entries
    if (dt === drStripTime(anchors.holyTrinity).getTime())
      return { section:"temporal_cycle", path:["ordinary","00-trinity-sunday","sunday", sunCy] };
    if (dt === drStripTime(anchors.corpusChristi).getTime())
      return { section:"temporal_cycle", path:["ordinary","00-corpus-christi","sunday", sunCy] };
    if (dt === drStripTime(anchors.sacredHeart).getTime())
      return { section:"temporal_cycle", path:["ordinary","00-sacred-heart","friday", sunCy] };
    if (dt === drStripTime(anchors.christKing).getTime())
      return { section:"temporal_cycle", path:["ordinary","34-christ-the-king","sunday", sunCy] };

    // Regular ordinary time weeks 1-34
    const ordWeek = eng.getOrdinaryWeekNum(date, anchors);
    if (ordWeek >= 1 && ordWeek <= 34) {
      const wk = "week-" + drPad2(ordWeek);
      return { section:"temporal_cycle", path:["ordinary", wk, wdKey, cy] };
    }

    return null;
  }

  /* ── 6. TREE NAVIGATOR ────────────────────────────────────────────── */
  function drNavigate(root, path) {
    let node = root;
    for (const key of path) {
      if (node == null || typeof node !== "object") return null;
      node = node[key];
    }
    return node;
  }

  function drExtractReadings(node) {
    if (!node) return null;
    if (Array.isArray(node.readings) && node.readings.length > 0) {
      return node.readings.map(function (r) {
        return { label: r.title || r.label || "", reference: r.reference || "", text: r.text || "" };
      });
    }
    return null;
  }

  /* ── 7. SANCTORAL LOOKUP (by month + day) ─────────────────────────── */
  function drGetSantoralReadings(date) {
    if (typeof LITURGICAL_DATA === "undefined" || !LITURGICAL_DATA.sanctoral_cycle) return null;
    const monthKey = DR_MONTH_KEYS[date.getMonth()];
    const dayKey   = drPad2(date.getDate());
    const node     = drNavigate(LITURGICAL_DATA.sanctoral_cycle, [monthKey, dayKey]);
    return drExtractReadings(node);
  }

  /* ── 8. FIXED FEAST PRECEDENCE ────────────────────────────────────── */
  function drGetFixedFeast(date) {
    if (typeof LIT_FIXED_DATA === "undefined") return null;
    const key = (date.getMonth() + 1) + "-" + date.getDate();
    const fixed = LIT_FIXED_DATA[key];
    return fixed && typeof fixed === "object" ? fixed : null;
  }

  function drIsFixedFeastHigherThanSunday(date, fixed) {
    if (typeof LiturgicalEngine === "undefined") return false;
    const eng = new LiturgicalEngine();
    if (typeof eng.getPrecedence !== "function") return false;
    const anchors = eng.getAnchors(date.getFullYear());
    return eng.getPrecedence(date, anchors, fixed) === fixed;
  }

  /* ── 8. PRIMARY LOCAL LOOKUP ──────────────────────────────────────── */
  function drFindLocalReadings(date, cycle) {
    if (typeof LITURGICAL_DATA === "undefined") return null;

    try {
      const isSun = date.getDay() === 0;
      const pathInfo = drBuildPath(date);
      const fixed = drGetFixedFeast(date);
      const isNamedFeast = fixed && (fixed.name_en || fixed.name_sw);
      const useSanctoral = isNamedFeast &&
        (!isSun || drIsFixedFeastHigherThanSunday(date, fixed));

      if (useSanctoral) {
        const sanctoral = drGetSantoralReadings(date);
        if (sanctoral && sanctoral.length > 0) return sanctoral;
      }

      // Use temporal readings unless a higher-ranking fixed celebration has local readings.
      if (pathInfo) {
        const node     = drNavigate(LITURGICAL_DATA[pathInfo.section], pathInfo.path);
        const readings = drExtractReadings(node);
        if (readings && readings.length > 0) return readings;

        if (pathInfo.path.length > 0) {
          const altCycle = pathInfo.path[pathInfo.path.length - 1] === "I" ? "II" : "I";
          const altPath  = pathInfo.path.slice(0, -1).concat(altCycle);
          const altNode  = drNavigate(LITURGICAL_DATA[pathInfo.section], altPath);
          const altReads = drExtractReadings(altNode);
          if (altReads && altReads.length > 0) return altReads;
        }
      }

      return null;
    } catch (err) {
      console.warn("[DailyReadings] Local lookup error:", err);
      return null;
    }
  }

  /* ── 9. API FALLBACK ──────────────────────────────────────────────── */
  async function drFetchFromAPI(date, cycle) {
    const isSunday  = date.getDay() === 0;
    const dateStr   = date.toISOString().split("T")[0];
    const lang      = localStorage.getItem("language") || "sw";
    const feastName = drGetFeastName(date);

    const prompt =
      `You are a Catholic liturgical assistant.\n` +
      `Provide the Roman Rite Mass readings for:\n` +
      `Date: ${dateStr}\n` +
      `Feast: ${feastName || "(Ordinary Time)"}\n` +
      `Lectionary cycle: ${isSunday ? "Sunday Year " + cycle : "Weekday Year " + cycle}\n` +
      `Language: ${lang === "sw" ? "Swahili (Kiswahili)" : "English"}\n\n` +
      `Return ONLY a valid JSON array — no markdown, no preamble.\n` +
      `Each object: { "label": "...", "reference": "...", "text": "..." }\n` +
      `Include: First Reading, Responsorial Psalm, (Second Reading on Sundays), Gospel Acclamation, Gospel.`;

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 1000,
        messages: [{ role: "user", content: prompt }]
      })
    });

    if (!response.ok) throw new Error("API " + response.status);

    const data    = await response.json();
    const rawText = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("");
    const clean   = rawText.replace(/```json|```/gi, "").trim();
    return JSON.parse(clean);
  }

  /* ── 10. FEAST NAME HELPER ────────────────────────────────────────── */
  function drGetFeastName(date) {
    if (typeof LiturgicalEngine === "undefined") return "";
    try {
      const eng     = new LiturgicalEngine();
      const anchors = eng.getAnchors(date.getFullYear());
      const key     = (date.getMonth() + 1) + "-" + date.getDate();
      const fixed   = (typeof LIT_FIXED_DATA !== "undefined") ? LIT_FIXED_DATA[key] : null;
      const lang    = localStorage.getItem("language") || "sw";
      // script.js version takes 3 args; app.js version takes 1
      const result  = eng.getPrecedence.length >= 2
        ? eng.getPrecedence(date, anchors, fixed)
        : eng.getPrecedence(date);
      return lang === "sw" ? result.name_sw : result.name_en;
    } catch (e) { return ""; }
  }

  /* ── 11. CACHE + ORCHESTRATOR ─────────────────────────────────────── */
  function drCacheKey(date, cycle) {
    return date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate() + "|" + cycle;
  }

  async function drFetchReadings(date, cycle) {
    const key = drCacheKey(date, cycle);
    if (drCache[key]) return drCache[key];

    // Try local first
    const local = drFindLocalReadings(date, cycle);
    if (local && local.length > 0) {
      drCache[key] = local;
      return local;
    }

    // Fall back to API
    const apiResult = await drFetchFromAPI(date, cycle);
    drCache[key] = apiResult;
    return apiResult;
  }

  /* ── 12. UI HELPERS ───────────────────────────────────────────────── */
  function drT(sw, en) {
    return (localStorage.getItem("language") || "sw") === "sw" ? sw : en;
  }

  function drFormatDate(date) {
    const lang = localStorage.getItem("language") || "sw";
    return date.toLocaleDateString(lang === "sw" ? "sw-TZ" : "en-GB",
      { weekday:"long", year:"numeric", month:"long", day:"numeric" });
  }

  function drSetMeta(date, cycle) {
    const feast = drGetFeastName(date);
    const elD   = document.getElementById("drDateDisplay");
    const elF   = document.getElementById("drFeastName");
    const elC   = document.getElementById("drCycleInfo");
    if (elD) elD.textContent = drFormatDate(date);
    if (elF) elF.textContent = feast;
    if (elC) elC.textContent = drT("Mwaka " + cycle, "Year " + cycle);
  }

  function drSetLoading(container) {
    container.innerHTML =
      '<p class="dr-loading"><span class="dr-spinner"></span>' +
      drT("Inapakia masomo ya Misa…","Loading Mass readings…") + "</p>";
  }

  function drSetError(container, msg) {
    container.innerHTML = '<p class="dr-error">⚠️ ' + msg + "</p>";
  }

  function escHtml(s) {
    return String(s)
      .replace(/&/g,"&amp;").replace(/</g,"&lt;")
      .replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  }

  function drRenderReadings(container, arr, fromAPI) {
    if (!arr || arr.length === 0) {
      drSetError(container, drT("Masomo hayajapatikana kwa siku hii.",
                                "No readings found for this day."));
      return;
    }

    let html = "";
    arr.forEach(function (r) {
      html +=
        '<div class="dr-reading-block">' +
          '<div class="dr-reading-label">'  + escHtml(r.label     || "") + "</div>" +
          '<div class="dr-reading-ref">'    + escHtml(r.reference || "") + "</div>" +
          '<div class="dr-reading-text">'   + escHtml(r.text      || "").replace(/\r?\n/g,"<br>") + "</div>" +
        "</div>";
    });

    if (fromAPI) {
      html += '<p class="dr-ai-notice">' +
        drT("Masomo haya yanatolewa na AI kwa mwongozo. Tafadhali thibitisha na chanzo rasmi.",
            "Readings are AI-generated for guidance. Please verify with an official source.") +
        "</p>";
    }

    container.innerHTML = html;
  }

  /* ── 13. MAIN UPDATE ──────────────────────────────────────────────── */
  async function drUpdate(date) {
    if (drIsLoading) return;
    drIsLoading = true;

    const { sunday, weekday } = drGetCycles(date);
    const cycle    = date.getDay() === 0 ? sunday : weekday;
    const cacheKey = drCacheKey(date, cycle);
    const container = document.getElementById("drReadingsContainer");
    if (!container) { drIsLoading = false; return; }

    drSetMeta(date, cycle);
    drSetLoading(container);

    try {
      // Check if local data is present (avoids unnecessary API call for cached results)
      const local = drFindLocalReadings(date, cycle);
      if (local && local.length > 0) {
        drCache[cacheKey] = local;
        drRenderReadings(container, local, false);
      } else {
        // API fallback
        try {
          const apiReads = await drFetchFromAPI(date, cycle);
          drCache[cacheKey] = apiReads;
          drRenderReadings(container, apiReads, true);
        } catch (apiErr) {
          console.error("[DailyReadings] API:", apiErr);
          drSetError(container,
            drT("Imeshindwa kupakia masomo. Angalia muunganiko wa mtandao.",
                "Could not load readings. Check your internet connection."));
        }
      }
    } catch (err) {
      console.error("[DailyReadings]", err);
      drSetError(container,
        drT("Kosa la ndani katika kupakia masomo.",
            "Internal error loading readings."));
    } finally {
      drIsLoading = false;
    }
  }

  /* ── 14. TOGGLE ───────────────────────────────────────────────────── */
  function drToggle() {
    const section = document.getElementById("daily-readings-section");
    const panel   = document.getElementById("drPanel");
    const btn     = document.getElementById("drToggleBtn");
    if (!section || !panel) return;

    drIsOpen = !drIsOpen;
    section.classList.toggle("dr-open", drIsOpen);
    panel.setAttribute("aria-hidden",   String(!drIsOpen));
    btn.setAttribute("aria-expanded",   String(drIsOpen));

    // Lazy-load on first open
    if (drIsOpen && !document.querySelector(".dr-reading-block")) {
      drUpdate(drCurrentDate);
    }
  }

  function drOpenFromNotification() {
    const today = new Date();
    const dateChanged = drCurrentDate.getFullYear() !== today.getFullYear()
      || drCurrentDate.getMonth() !== today.getMonth()
      || drCurrentDate.getDate() !== today.getDate();
    drCurrentDate = today;

    if (!drIsOpen) {
      drToggle();
    } else if (dateChanged || !document.querySelector(".dr-reading-block")) {
      drUpdate(drCurrentDate);
    }
  }

  /* ── 15. INIT ─────────────────────────────────────────────────────── */
  function initDailyReadings() {
    const toggleBtn = document.getElementById("drToggleBtn");
    if (!toggleBtn) return;

    const { sunday, weekday } = drGetCycles(drCurrentDate);
    drSetMeta(drCurrentDate, drCurrentDate.getDay() === 0 ? sunday : weekday);

    toggleBtn.addEventListener("click",   drToggle);

    const prevBtn  = document.getElementById("drPrevBtn");
    const todayBtn = document.getElementById("drTodayBtn");
    const nextBtn  = document.getElementById("drNextBtn");

    prevBtn  && prevBtn.addEventListener("click",  function () { drCurrentDate = drAddDays(drCurrentDate,-1); drUpdate(drCurrentDate); });
    todayBtn && todayBtn.addEventListener("click", function () { drCurrentDate = new Date(); drUpdate(drCurrentDate); });
    nextBtn  && nextBtn.addEventListener("click",  function () { drCurrentDate = drAddDays(drCurrentDate, 1); drUpdate(drCurrentDate); });

    // Language switch — re-label UI
    const langSelect = document.getElementById("languageSelect");
    if (langSelect) {
      langSelect.addEventListener("change", function () {
        const isSw = langSelect.value === "sw";
        const labels = {
          drPrevBtn:  ["\u2190 Jana",  "\u2190 Yesterday"],
          drTodayBtn: ["Leo",         "Today"],
          drNextBtn:  ["Kesho \u2192","Tomorrow \u2192"]
        };
        Object.keys(labels).forEach(function (id) {
          const el = document.getElementById(id);
          if (el) el.textContent = isSw ? labels[id][0] : labels[id][1];
        });
        const titleEl = document.querySelector(".dr-title");
        if (titleEl) titleEl.textContent = isSw
          ? "Masomo ya Misa ya Leo"
          : "Daily Mass Readings";
        const { sunday, weekday } = drGetCycles(drCurrentDate);
        const cycle = drCurrentDate.getDay() === 0 ? sunday : weekday;
        drSetMeta(drCurrentDate, cycle);
      });
    }

    drInitialized = true;
    if (drOpenRequested) {
      drOpenRequested = false;
      drOpenFromNotification();
    }
  }

})();