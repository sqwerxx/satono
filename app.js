/* Satono mini app — Telegram WebApp frontend (vanilla JS). */
(function () {
  "use strict";

  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const API_BASE = String(window.SATONO_API_BASE || "").replace(/\/+$/, "");
  const view = document.getElementById("view");
  const sheetRoot = document.getElementById("sheet-root");
  const toastRoot = document.getElementById("toast-root");
  const pillValue = document.getElementById("balance-pill-value");

  const CAT_FALLBACK = {
    tg: { short: "Telegram", label: "Telegram-канал", icon: "📢" },
    vk: { short: "ВК", label: "ВКонтакте", icon: "💬" },
    yt: { short: "YouTube", label: "YouTube", icon: "▶️" },
  };

  const STATUS_LABELS = {
    active: "Активна",
    done: "Завершена",
    cancelled: "Отменена",
    pending: "В ожидании",
    confirmed: "Зачислено",
    paid: "Выплачено",
    rejected: "Отклонено",
    finished: "Срок вышел",
    stopped: "Остановлен",
  };

  const KIND_ICONS = {
    deposit: "💳",
    order_lock: "🧾",
    accrual: "💼",
    slot_refund: "↩️",
    order_refund: "↩️",
    withdraw_hold: "💸",
    withdraw_paid: "✅",
    withdraw_reject: "❌",
  };

  const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

  const state = {
    session: null,
    tab: "feed",
    renderSeq: 0,
    feed: { category: "all", sort: "new", items: [] },
    formCategory: "tg",
    depositTimer: null,
    confirmCb: null,
  };

  // ---------- Helpers ----------

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtUsd(cents, opts) {
    opts = opts || {};
    const n = Math.round(Number(cents) || 0);
    const sign = opts.sign && n > 0 ? "+" : n < 0 ? "−" : "";
    const abs = Math.abs(n);
    const whole = Math.floor(abs / 100);
    const frac = abs % 100;
    const wholeStr = whole.toLocaleString("ru-RU");
    if (frac === 0 && !opts.forceCents) return sign + "$" + wholeStr;
    return sign + "$" + wholeStr + "." + String(frac).padStart(2, "0");
  }

  function parseUsd(text) {
    if (typeof text !== "string") text = String(text || "");
    const clean = text.replace(/\s/g, "").replace(",", ".").replace(/\$/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
    return Math.round(parseFloat(clean) * 100);
  }

  function fmtSubs(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    return v.toLocaleString("ru-RU");
  }

  function fmtTon(n, digits) {
    const v = Number(n) || 0;
    return v.toLocaleString("ru-RU", { minimumFractionDigits: digits == null ? 4 : digits, maximumFractionDigits: digits == null ? 4 : digits });
  }

  function parseDate(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtDate(iso) {
    const d = parseDate(iso);
    if (!d) return "—";
    return d.getDate() + " " + MONTHS[d.getMonth()];
  }

  function fmtDateTime(iso) {
    const d = parseDate(iso);
    if (!d) return "—";
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return d.getDate() + " " + MONTHS[d.getMonth()] + ", " + hh + ":" + mm;
  }

  function catInfo(id) {
    const cats = (state.session && state.session.categories) || [];
    const found = cats.find(function (c) { return c.id === id; });
    return found || CAT_FALLBACK[id] || { short: id || "—", label: id || "—", icon: "•" };
  }

  function catBadge(id) {
    const c = catInfo(id);
    return '<span class="badge cat-' + esc(id) + '">' + esc(c.icon) + " " + esc(c.short) + "</span>";
  }

  function statusBadge(status) {
    return '<span class="badge status-' + esc(status) + '">' + esc(STATUS_LABELS[status] || status) + "</span>";
  }

  function subCount(workers, taken) {
    const w = Math.max(0, Number(workers) - Number(taken));
    return w;
  }

  function toast(message, isError) {
    const el = document.createElement("div");
    el.className = "toast" + (isError ? " error" : "");
    el.textContent = message;
    toastRoot.appendChild(el);
    setTimeout(function () {
      el.classList.add("out");
      setTimeout(function () { el.remove(); }, 220);
    }, isError ? 3200 : 2400);
  }

  async function api(path, opts) {
    opts = opts || {};
    const headers = { "Content-Type": "application/json" };
    // Pinggy показывает страницу-предупреждение браузерам; этот заголовок её отключает.
    if (API_BASE) headers["X-Pinggy-No-Screen"] = "1";
    if (tg && tg.initData) headers["X-Tg-Init-Data"] = tg.initData;
    let res;
    try {
      res = await fetch(API_BASE + "/api" + path, {
        method: opts.method || "GET",
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (e) {
      const err = new Error("Нет связи с сервером. Проверь, что бот запущен.");
      err.network = true;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || "Что-то пошло не так");
      err.status = res.status;
      err.data = data || {};
      throw err;
    }
    return data;
  }

  function busy(el, fn) {
    if (!el || el.dataset.busy === "1") return Promise.resolve();
    el.dataset.busy = "1";
    const prevDisabled = el.disabled;
    el.disabled = true;
    return Promise.resolve()
      .then(fn)
      .catch(function (e) { toast(e.message || "Ошибка", true); })
      .finally(function () {
        if (el.isConnected) {
          el.dataset.busy = "";
          el.disabled = prevDisabled;
        }
      });
  }

  // ---------- Sheets ----------

  function openSheet(html) {
    sheetRoot.innerHTML =
      '<div class="sheet-backdrop" data-action="close-sheet"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grab"></div>' + html + "</div>";
    const bd = sheetRoot.querySelector(".sheet-backdrop");
    const sh = sheetRoot.querySelector(".sheet");
    requestAnimationFrame(function () {
      bd.classList.add("open");
      sh.classList.add("open");
    });
    document.body.style.overflow = "hidden";
  }

  function closeSheet() {
    clearDepositPoll();
    state.confirmCb = null;
    sheetRoot.innerHTML = "";
    document.body.style.overflow = "";
  }

  function openConfirm(opts) {
    state.confirmCb = opts.onOk;
    openSheet(
      "<h2>" + esc(opts.title) + "</h2>" +
      '<p class="sheet-sub">' + opts.text + "</p>" +
      '<div class="btn-row">' +
        '<button class="btn btn-soft" data-action="close-sheet">Отмена</button>' +
        '<button class="btn ' + esc(opts.okClass || "btn-primary") + '" data-action="confirm-ok">' + esc(opts.okText || "Подтвердить") + "</button>" +
      "</div>"
    );
  }

  function clearDepositPoll() {
    if (state.depositTimer) {
      clearTimeout(state.depositTimer);
      state.depositTimer = null;
    }
  }

  // ---------- Header / navigation ----------

  function renderHeader() {
    if (!state.session) return;
    pillValue.textContent = fmtUsd(state.session.balance_cents);
  }

  function setActiveTab(name) {
    document.querySelectorAll("#tabbar .tab, #topnav .topnav-link").forEach(function (b) {
      b.classList.toggle("active", b.dataset.tab === name);
    });
  }

  function showTab(name) {
    state.tab = name;
    view.dataset.tab = name;
    setActiveTab(name);
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
    if (name === "feed") return renderFeed();
    if (name === "jobs") return renderJobs();
    if (name === "vacancies") return renderVacancies();
    if (name === "balance") return renderBalance();
  }

  async function refreshSession() {
    try {
      state.session = await api("/session");
      renderHeader();
    } catch (e) { /* тихо: баланс обновится при следующем действии */ }
  }

  // ---------- Feed ----------

  function feedSkeletons() {
    let h = '<div class="skeleton sk-card"></div><div class="skeleton sk-card"></div>';
    return h;
  }

  function feedShell() {
    const s = state.session;
    const cats = [{ id: "all", short: "Все", icon: "✦" }].concat(s.categories);
    const chips = cats.map(function (c) {
      const active = state.feed.category === c.id ? " active" : "";
      return '<button class="chip' + active + '" data-action="feed-cat" data-cat="' + esc(c.id) + '">' +
        (c.id === "all" ? "" : '<span class="cat-emoji">' + esc(c.icon) + "</span>") +
        esc(c.id === "all" ? "Все площадки" : c.short) + "</button>";
    }).join("");
    const opts = s.sorts.map(function (o) {
      return '<option value="' + esc(o.id) + '"' + (state.feed.sort === o.id ? " selected" : "") + ">" + esc(o.label) + "</option>";
    }).join("");

    return (
      '<div class="feed-hero">' +
        '<section class="hero">' +
          '<div class="hero-kicker">Эскроу · выплаты каждый день</div>' +
          "<h1>Работа в каналах.<br><em>Оплата каждый день.</em></h1>" +
          "<p>Выбирай площадку, бери слот и получай зарплату на баланс. Бюджет заказчика заморожен в эскроу.</p>" +
        "</section>" +
        '<div class="stats-strip" id="feed-stats">' +
          '<div class="stat"><div class="stat-value">…</div><div class="stat-label">Вакансий</div></div>' +
          '<div class="stat"><div class="stat-value">…</div><div class="stat-label">Свободных мест</div></div>' +
          '<div class="stat"><div class="stat-value">…</div><div class="stat-label">Средняя ЗП</div></div>' +
        "</div>" +
      "</div>" +
      '<div class="chips-row">' + chips + "</div>" +
      '<div class="feed-toolbar">' +
        '<div class="feed-count" id="feed-count">Загружаем вакансии…</div>' +
        '<div class="select-wrap"><select data-role="sort" aria-label="Сортировка">' + opts + "</select></div>" +
      "</div>" +
      '<div class="feed-list" id="feed-list">' + feedSkeletons() + "</div>"
    );
  }

  function vacCard(o, idx) {
    const c = catInfo(o.category);
    const low = o.free <= 1;
    const seats = low ? "Осталось " + o.free : "Свободно " + o.free + " из " + o.workers;
    return (
      '<button class="vac-card" data-action="open-vacancy" data-id="' + o.id + '" style="animation-delay:' + Math.min(idx * 35, 210) + 'ms">' +
        '<div class="vac-top">' +
          '<span class="badge cat-' + esc(o.category) + '">' + esc(c.icon) + " " + esc(c.short) + "</span>" +
          '<span class="badge subs">👁 ' + fmtSubs(o.subscribers) + " ПДП</span>" +
          '<span class="vac-date">' + fmtDate(o.created_at) + "</span>" +
        "</div>" +
        '<div class="vac-title">' + esc(o.title) + "</div>" +
        '<div class="vac-channel">' + esc(o.channel) + "</div>" +
        '<div class="vac-desc">' + esc(o.description) + "</div>" +
        '<div class="vac-foot">' +
          "<div>" +
            '<div class="pay-now"><span class="amount">' + fmtUsd(o.salary_cents) + '</span><span class="per">/ 30 дней</span></div>' +
            '<div class="pay-meta"><span><span class="mono">' + fmtUsd(o.daily_cents) + " в день</span></span>" +
            '<span><span class="mono">' + o.term_days + " дн.</span></span></div>" +
          "</div>" +
          '<div class="vac-right">' +
            '<span class="seats ' + (low ? "low" : "ok") + '">' + esc(seats) + "</span>" +
            '<span class="arrow-circle"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span>' +
          "</div>" +
        "</div>" +
      "</button>"
    );
  }

  async function renderFeed() {
    const seq = ++state.renderSeq;
    view.innerHTML = feedShell();
    let data;
    try {
      data = await api("/feed?category=" + encodeURIComponent(state.feed.category) + "&sort=" + encodeURIComponent(state.feed.sort));
    } catch (e) {
      if (seq !== state.renderSeq) return;
      document.getElementById("feed-list").innerHTML = errorBox(e.message);
      document.getElementById("feed-count").textContent = "";
      return;
    }
    if (seq !== state.renderSeq) return;
    state.feed.items = data.items;
    const st = data.stats;
    document.getElementById("feed-stats").innerHTML =
      '<div class="stat"><div class="stat-value">' + st.orders + '</div><div class="stat-label">Вакансий</div></div>' +
      '<div class="stat"><div class="stat-value">' + st.free + '</div><div class="stat-label">Свободных мест</div></div>' +
      '<div class="stat"><div class="stat-value">' + (st.orders ? fmtUsd(st.avg_salary_cents) : "—") + '</div><div class="stat-label">Средняя ЗП</div></div>';

    const countEl = document.getElementById("feed-count");
    const listEl = document.getElementById("feed-list");
    if (!data.items.length) {
      countEl.innerHTML = "<b>0</b> вакансий";
      const isWorker = state.session.user.role === "worker";
      listEl.innerHTML =
        '<div class="empty">' +
          '<div class="empty-ico">🔎</div>' +
          "<h3>Свободных вакансий нет</h3>" +
          "<p>Заходи позже — новые появятся здесь. Или создай вакансию сам как заказчик.</p>" +
          '<button class="btn btn-primary" data-action="go-create">Создать вакансию</button>' +
        "</div>";
    } else {
      countEl.innerHTML = "Найдено <b>" + data.items.length + "</b> " + plural(data.items.length, ["вакансия", "вакансии", "вакансий"]);
      listEl.innerHTML = data.items.map(vacCard).join("");
    }
  }

  function plural(n, forms) {
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return forms[0];
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
    return forms[2];
  }

  function errorBox(message) {
    return '<div class="empty"><div class="empty-ico">⚠️</div><h3>Не получилось загрузить</h3><p>' + esc(message) + '</p><button class="btn btn-primary" data-action="retry-tab">Повторить</button></div>';
  }

  function openVacancySheet(id) {
    const o = state.feed.items.find(function (x) { return x.id === Number(id); });
    if (!o) return;
    const c = catInfo(o.category);
    openSheet(
      '<h2>' + esc(o.title) + "</h2>" +
      '<p class="sheet-sub">' + esc(o.channel) + "</p>" +
      '<div class="detail-badges">' +
        '<span class="badge cat-' + esc(o.category) + '">' + esc(c.icon) + " " + esc(c.label) + "</span>" +
        '<span class="badge subs">👁 ' + fmtSubs(o.subscribers) + " ПДП</span>" +
      "</div>" +
      '<div class="detail-grid">' +
        '<div class="detail-cell"><div class="k">Зарплата</div><div class="v">' + fmtUsd(o.salary_cents) + " <small>/ 30 дн.</small></div></div>" +
        '<div class="detail-cell"><div class="k">В день</div><div class="v">' + fmtUsd(o.daily_cents) + "</div></div>" +
        '<div class="detail-cell"><div class="k">Срок</div><div class="v">' + o.term_days + " <small>дн.</small></div></div>" +
        '<div class="detail-cell"><div class="k">Свободно</div><div class="v">' + o.free + " <small>из " + o.workers + "</small></div></div>" +
      "</div>" +
      '<div class="detail-desc">' + esc(o.description) + "</div>" +
      '<div class="detail-row"><span class="k">Площадка</span><span class="v">' + esc(o.channel) + "</span></div>" +
      '<div class="detail-row"><span class="k">Подписчиков (ПДП)</span><span class="v">' + fmtSubs(o.subscribers) + "</span></div>" +
      '<div class="detail-row"><span class="k">Опубликовано</span><span class="v">' + fmtDate(o.created_at) + "</span></div>" +
      '<div class="note">💼 Зарплата капает на баланс каждый полный день. Заказчик может остановить работу — за отработанные дни ты всё равно получишь.</div>' +
      '<div style="margin-top:14px"><button class="btn btn-accent btn-block" data-action="take" data-id="' + o.id + '">Взять слот · ' + fmtUsd(o.daily_cents) + " в день</button></div>"
    );
  }

  async function takeOrder(id, btn) {
    await busy(btn, async function () {
      await api("/orders/" + id + "/take", { method: "POST" });
      closeSheet();
      toast("Ты в деле! 🚀");
      await refreshSession();
      await renderFeed();
    });
  }

  // ---------- Jobs ----------

  async function renderJobs() {
    const seq = ++state.renderSeq;
    view.innerHTML =
      '<div class="section-head"><div><h1>Мои работы</h1><p>Зарплата начисляется каждый полный день</p></div></div>' +
      '<div class="stack" id="jobs-list"><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div></div>';
    let data;
    try {
      data = await api("/jobs");
    } catch (e) {
      if (seq !== state.renderSeq) return;
      document.getElementById("jobs-list").innerHTML = errorBox(e.message);
      return;
    }
    if (seq !== state.renderSeq) return;
    const list = document.getElementById("jobs-list");
    if (!data.items.length) {
      list.innerHTML =
        '<div class="empty">' +
          '<div class="empty-ico">💼</div>' +
          "<h3>Пока нет работ</h3>" +
          "<p>Загляни в ленту вакансий и возьми слот. Зарплата начнёт капать после первого полного дня.</p>" +
          '<button class="btn btn-accent" data-action="tab" data-tab="feed">Смотреть ленту</button>' +
        "</div>";
      return;
    }
    list.innerHTML = data.items.map(function (j) {
      const c = catInfo(j.category);
      const pct = Math.max(0, Math.min(100, Math.round((j.accrued_days / Math.max(1, j.term_days)) * 100)));
      const active = j.status === "active";
      return (
        '<div class="job-card">' +
          '<div class="job-top">' +
            '<span class="badge cat-' + esc(j.category) + '">' + esc(c.icon) + " " + esc(c.short) + "</span>" +
            statusBadge(j.status) +
            '<span class="vac-date">с ' + fmtDate(j.started_at) + "</span>" +
          "</div>" +
          '<div class="job-title">' + esc(j.title) + "</div>" +
          '<div class="job-channel">' + esc(j.channel) + "</div>" +
          '<div class="progress' + (active ? "" : " done") + '"><i style="width:' + pct + '%"></i></div>' +
          '<div class="job-stats">' +
            '<div><div class="jstat-value green">' + fmtUsd(j.earned_cents) + '</div><div class="jstat-label">Заработано</div></div>' +
            '<div><div class="jstat-value">' + fmtUsd(j.daily_cents) + '</div><div class="jstat-label">В день</div></div>' +
            '<div><div class="jstat-value">' + j.accrued_days + " / " + j.term_days + '</div><div class="jstat-label">Дней</div></div>' +
          "</div>" +
          (active
            ? '<div class="job-actions"><button class="btn btn-danger btn-sm" data-action="leave-slot" data-id="' + j.id + '">Уйти с заказа</button></div>'
            : "") +
        "</div>"
      );
    }).join("");
  }

  function confirmLeave(id, btn) {
    // Найдём карточку в DOM не нужно: текст универсальный, сумму уточним из DOM-данных
    const card = btn.closest(".job-card");
    let earned = "";
    let days = "";
    if (card) {
      const vals = card.querySelectorAll(".jstat-value");
      if (vals.length >= 3) {
        earned = vals[0].textContent;
        days = vals[2].textContent;
      }
    }
    openConfirm({
      title: "Уйти с заказа?",
      text: "Ты получишь заработанное" + (earned ? " — <b>" + esc(earned) + "</b> за " + esc(days) + " дн." : "") +
        " Остаток бюджета вернётся заказчику. Вернуться на этот заказ больше нельзя.",
      okText: "Да, уйти",
      okClass: "btn-danger",
      onOk: async function (b) {
        await busy(b, async function () {
          const res = await api("/slots/" + id + "/leave", { method: "POST" });
          closeSheet();
          toast("Ты ушёл с заказа. Начислено " + fmtUsd(res.earned_cents));
          await refreshSession();
          await renderJobs();
        });
      },
    });
  }

  // ---------- Client vacancies ----------

  async function renderVacancies() {
    const seq = ++state.renderSeq;
    view.innerHTML =
      '<div class="section-head">' +
        "<div><h1>Мои вакансии</h1><p>Бюджет в эскроу · стоп-найм в один клик</p></div>" +
        '<button class="btn btn-accent btn-sm" data-action="open-create">＋ Новая</button>' +
      "</div>" +
      '<div class="stack" id="orders-list"><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div></div>';
    let data;
    try {
      data = await api("/vacancies");
    } catch (e) {
      if (seq !== state.renderSeq) return;
      document.getElementById("orders-list").innerHTML = errorBox(e.message);
      return;
    }
    if (seq !== state.renderSeq) return;
    const list = document.getElementById("orders-list");
    if (!data.items.length) {
      list.innerHTML =
        '<div class="empty">' +
          '<div class="empty-ico">🧾</div>' +
          "<h3>Пока нет вакансий</h3>" +
          "<p>Создай первую вакансию: опиши задачи, укажи площадку и зарплату. Бюджет и комиссия спишутся с баланса.</p>" +
          '<button class="btn btn-accent" data-action="open-create">＋ Новая вакансия</button>' +
        "</div>";
      return;
    }
    list.innerHTML = data.items.map(function (o) {
      const c = catInfo(o.category);
      return (
        '<button class="order-card" data-action="open-my-order" data-id="' + o.id + '">' +
          '<div class="order-top">' +
            '<span class="badge cat-' + esc(o.category) + '">' + esc(c.icon) + " " + esc(c.short) + "</span>" +
            statusBadge(o.status) +
            '<span class="vac-date">' + fmtDate(o.created_at) + "</span>" +
          "</div>" +
          '<div class="order-title">' + esc(o.title) + "</div>" +
          '<div class="order-channel">' + esc(o.channel) + " · 👁 " + fmtSubs(o.subscribers) + " ПДП</div>" +
          '<div class="order-meta-row">' +
            "<span>Работники: <b>" + o.taken + "/" + o.workers + "</b></span>" +
            "<span>ЗП: <b>" + fmtUsd(o.salary_cents) + "</b></span>" +
            "<span>Срок: <b>" + o.term_days + "</b> дн.</span>" +
            "<span>Бюджет: <b>" + fmtUsd(o.total_budget_cents) + "</b></span>" +
          "</div>" +
        "</button>"
      );
    }).join("");
  }

  async function openMyOrderSheet(id, btn) {
    await busy(btn, async function () {
      const data = await api("/vacancies/" + id);
      const o = data.order;
      const c = catInfo(o.category);
      const slotsHtml = o.slots.length
        ? o.slots.map(function (s) {
            const st = s.status === "active" ? "работает" : s.status === "stopped" ? "остановлен" : "срок вышел";
            const initial = esc((s.worker_name || "?").trim().charAt(0).toUpperCase() || "?");
            return (
              '<div class="worker-row">' +
                '<div class="worker-ava">' + initial + "</div>" +
                '<div style="min-width:0;flex:1"><div class="worker-name">' + esc(s.worker_name) + "</div>" +
                '<div class="worker-sub">' + st + " · " + s.accrued_days + "/" + o.term_days + " дн. · " + fmtUsd(s.earned_cents) + "</div></div>" +
                (s.status === "active" && o.status === "active"
                  ? '<button class="btn btn-danger btn-sm" data-action="stop-slot" data-id="' + s.id + '">Стоп</button>'
                  : "") +
              "</div>"
            );
          }).join("")
        : '<div class="note">Работников пока нет. Как только кто-то возьмёт слот, он появится здесь.</div>';

      openSheet(
        '<h2>' + esc(o.title) + "</h2>" +
        '<p class="sheet-sub">' + esc(o.channel) + "</p>" +
        '<div class="detail-badges">' +
          '<span class="badge cat-' + esc(o.category) + '">' + esc(c.icon) + " " + esc(c.label) + "</span>" +
          statusBadge(o.status) +
          '<span class="badge subs">👁 ' + fmtSubs(o.subscribers) + " ПДП</span>" +
        "</div>" +
        '<div class="detail-desc">' + esc(o.description) + "</div>" +
        '<div class="detail-grid">' +
          '<div class="detail-cell"><div class="k">Зарплата</div><div class="v">' + fmtUsd(o.salary_cents) + " <small>/ 30 дн.</small></div></div>" +
          '<div class="detail-cell"><div class="k">В день</div><div class="v">' + fmtUsd(o.daily_cents) + "</div></div>" +
          '<div class="detail-cell"><div class="k">Работники</div><div class="v">' + o.taken + " <small>из " + o.workers + "</small></div></div>" +
          '<div class="detail-cell"><div class="k">Срок</div><div class="v">' + o.term_days + " <small>дн.</small></div></div>" +
        "</div>" +
        '<div class="detail-row"><span class="k">В эскроу осталось</span><span class="v mono">' + fmtUsd(o.escrow_cents) + "</span></div>" +
        '<div class="detail-row"><span class="k">Бюджет вакансии</span><span class="v mono">' + fmtUsd(o.total_budget_cents) + "</span></div>" +
        '<div class="detail-row"><span class="k">Комиссия (не возвращается)</span><span class="v mono">' + fmtUsd(o.fee_cents) + "</span></div>" +
        '<div class="detail-row"><span class="k">Свободно мест</span><span class="v">' + o.free + "</span></div>" +
        '<div class="block-title" style="margin:16px 2px 4px">Работники</div>' +
        '<div class="panel" style="padding:2px 12px">' + slotsHtml + "</div>" +
        (o.status === "active"
          ? '<div class="btn-row" style="margin-top:16px">' +
              '<button class="btn btn-outline btn-sm" data-action="cancel-order" data-id="' + o.id + '" data-fee="' + o.fee_cents + '" data-escrow="' + o.escrow_cents + '">Отменить заказ</button>' +
            "</div>"
          : "")
      );
    });
  }

  function confirmStop(slotId, btn) {
    const row = btn.closest(".worker-row");
    const sub = row ? row.querySelector(".worker-sub").textContent : "";
    openConfirm({
      title: "Остановить работника?",
      text: "Работник получит зарплату за отработанные дни" + (sub ? " (" + esc(sub) + ")" : "") +
        ". Начисление за следующие дни прекратится, остаток бюджета вернётся тебе на баланс. Действие не отменить.",
      okText: "Да, остановить",
      okClass: "btn-danger",
      onOk: async function (b) {
        await busy(b, async function () {
          const res = await api("/slots/" + slotId + "/stop", { method: "POST" });
          closeSheet();
          toast("Работник остановлен. Вернулось " + fmtUsd(res.refund_cents));
          await refreshSession();
          await renderVacancies();
        });
      },
    });
  }

  function confirmCancelOrder(id, btn) {
    const fee = Number(btn.dataset.fee || 0);
    const escrow = Number(btn.dataset.escrow || 0);
    openConfirm({
      title: "Отменить заказ?",
      text: "Сейчас в эскроу <b>" + fmtUsd(escrow) + "</b>. Активные работники получат заработанное, остаток вернётся тебе на баланс. Комиссия <b>" + fmtUsd(fee) + "</b> не возвращается. Действие не отменить.",
      okText: "Да, отменить заказ",
      okClass: "btn-danger",
      onOk: async function (b) {
        await busy(b, async function () {
          const res = await api("/vacancies/" + id + "/cancel", { method: "POST" });
          closeSheet();
          toast("Заказ отменён. Возвращено " + fmtUsd(res.refund_cents));
          await refreshSession();
          await renderVacancies();
        });
      },
    });
  }

  // ---------- Create vacancy ----------

  function openCreateSheet() {
    state.formCategory = "tg";
    const s = state.session;
    const cats = s.categories.map(function (c) {
      return '<button type="button" data-action="set-form-cat" data-cat="' + esc(c.id) + '" class="' + (c.id === "tg" ? "active" : "") + '"><span class="em">' + esc(c.icon) + "</span>" + esc(c.short) + "</button>";
    }).join("");
    openSheet(
      "<h2>Новая вакансия</h2>" +
      '<p class="sheet-sub">Бюджет и комиссия спишутся с баланса и уйдут в эскроу</p>' +
      '<div id="fv-form">' +
        '<div class="form-error" id="fv-error"></div>' +
        '<div class="field"><label>Должность</label><input id="fv-title" maxlength="60" placeholder="Администратор канала" autocomplete="off"></div>' +
        '<div class="field"><label>Задачи работника</label><textarea id="fv-desc" maxlength="600" placeholder="Что делать, сколько времени занимает, что важно"></textarea></div>' +
        '<div class="field"><label>Категория</label><div class="seg-cat" id="fv-cats">' + cats + '</div></div>' +
        '<div class="field"><label>Ссылка на площадку</label><input id="fv-channel" maxlength="120" placeholder="@my_channel или https://…" autocomplete="off"></div>' +
        '<div class="field"><label>Подписчиков (ПДП)</label><input id="fv-subs" inputmode="numeric" placeholder="12500" autocomplete="off"><div class="field-hint">Помогает исполнителям выбрать канал, по нему работает сортировка в ленте.</div></div>' +
        '<div class="field-row">' +
          '<div class="field"><label>Зарплата, $ / 30 дн.</label><input id="fv-salary" inputmode="decimal" placeholder="25" autocomplete="off"><div class="field-hint">Минимум ' + fmtUsd(s.settings.min_salary_cents) + "</div></div>" +
          '<div class="field"><label>Работников</label><input id="fv-workers" inputmode="numeric" value="1" autocomplete="off"></div>' +
        "</div>" +
        '<div class="field"><label>Срок, дней</label><input id="fv-term" inputmode="numeric" value="30" autocomplete="off"><div class="field-hint">От 1 до 365 дней. Зарплата капает каждый полный день.</div></div>' +
        '<div class="calc-panel" id="fv-calc"></div>' +
        '<button type="button" class="btn btn-accent btn-block" data-action="publish-vacancy">🚀 Опубликовать вакансию</button>' +
      "</div>"
    );
    updateCreateCalc();
  }

  function readCreateForm() {
    const val = function (id) { const el = document.getElementById(id); return el ? el.value : ""; };
    const salary = parseUsd(val("fv-salary"));
    const workersStr = val("fv-workers").trim();
    const termStr = val("fv-term").trim();
    const subsStr = val("fv-subs").replace(/\s/g, "");
    return {
      title: val("fv-title").trim(),
      description: val("fv-desc").trim(),
      category: state.formCategory,
      channel: val("fv-channel").trim(),
      subscribers: /^\d+$/.test(subsStr) ? parseInt(subsStr, 10) : 0,
      salary_cents: salary,
      workers: /^\d+$/.test(workersStr) ? parseInt(workersStr, 10) : NaN,
      term_days: /^\d+$/.test(termStr) ? parseInt(termStr, 10) : NaN,
    };
  }

  function updateCreateCalc() {
    const box = document.getElementById("fv-calc");
    if (!box || !state.session) return;
    const f = readCreateForm();
    const s = state.session.settings;
    if (!f.salary_cents || !f.workers || !f.term_days || f.salary_cents <= 0 || f.workers <= 0 || f.term_days <= 0) {
      box.innerHTML = '<div class="calc-row"><span>Введи зарплату, число работников и срок — покажу расчёт</span></div>';
      return;
    }
    const daily = Math.floor(f.salary_cents / 30);
    const total = daily * f.term_days * f.workers;
    const threshold = Math.round(s.fee_threshold_ton * s.ton_rate * 100);
    const fee = total < threshold ? s.fee_fixed_cents : Math.round(total * s.fee_pct / 100);
    const need = total + fee;
    const bal = state.session.balance_cents;
    const left = bal - need;
    box.innerHTML =
      '<div class="calc-row"><span>В день одному работнику</span><b>' + fmtUsd(daily) + "</b></div>" +
      '<div class="calc-row"><span>Бюджет в эскроу (' + f.workers + " × " + f.term_days + " дн.)</span><b>" + fmtUsd(total) + "</b></div>" +
      '<div class="calc-row"><span>Комиссия сервиса</span><b>' + fmtUsd(fee) + "</b></div>" +
      '<div class="calc-row total"><span>Итого спишется</span><b>' + fmtUsd(need) + "</b></div>" +
      '<div class="calc-row"><span>Баланс сейчас</span><b>' + fmtUsd(bal) + "</b></div>" +
      (left < 0
        ? '<div class="calc-row warn"><span>Не хватает</span><b>' + fmtUsd(-left) + "</b></div>"
        : '<div class="calc-row ok"><span>Останется на балансе</span><b>' + fmtUsd(left) + "</b></div>");
  }

  async function publishVacancy(btn) {
    const f = readCreateForm();
    const errEl = document.getElementById("fv-error");
    const showErr = function (msg) {
      if (!errEl) { toast(msg, true); return; }
      errEl.innerHTML = msg;
      errEl.classList.add("show");
      errEl.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    if (errEl) errEl.classList.remove("show");
    if (!f.title || f.title.length < 3) return showErr("Название: от 3 до 60 символов.");
    if (!f.description || f.description.length < 10) return showErr("Описание: от 10 до 600 символов.");
    if (!f.channel || f.channel.length < 4) return showErr("Укажи ссылку на площадку.");
    if (!f.salary_cents) return showErr("Напиши зарплату числом, например 25.");
    if (f.salary_cents < state.session.settings.min_salary_cents) return showErr("Минимальная зарплата — " + fmtUsd(state.session.settings.min_salary_cents) + ".");
    if (!f.workers || f.workers < 1 || f.workers > 50) return showErr("Работников: от 1 до 50.");
    if (!f.term_days || f.term_days < 1 || f.term_days > 365) return showErr("Срок: от 1 до 365 дней.");

    await busy(btn, async function () {
      try {
        await api("/vacancies", {
          method: "POST",
          body: {
            title: f.title,
            description: f.description,
            channel: f.channel,
            category: f.category,
            subscribers: f.subscribers,
            salary_cents: f.salary_cents,
            workers: f.workers,
            term_days: f.term_days,
          },
        });
      } catch (e) {
        if (e.data && e.data.code === "insufficient") {
          showErr("Не хватает <b>" + fmtUsd(e.data.need_cents - e.data.have_cents) + "</b>: нужно " + fmtUsd(e.data.need_cents) + ", на балансе " + fmtUsd(e.data.have_cents) + ". Пополни баланс и нажми «Опубликовать» ещё раз.");
          return;
        }
        showErr(e.message);
        return;
      }
      closeSheet();
      toast("Вакансия опубликована 🚀");
      await refreshSession();
      await showTab("vacancies");
    });
  }

  // ---------- Balance ----------

  async function renderBalance() {
    const seq = ++state.renderSeq;
    const role = state.session.user.role;
    view.innerHTML =
      '<div class="section-head"><div><h1>Баланс</h1><p>Пополнение в TON · вывод на TON-кошелёк</p></div></div>' +
      '<div class="role-seg">' +
        '<button class="' + (role === "client" ? "active" : "") + '" data-action="set-role" data-role="client">🧑‍💼 Я заказчик</button>' +
        '<button class="' + (role === "worker" ? "active" : "") + '" data-action="set-role" data-role="worker">🛠 Я исполнитель</button>' +
      "</div>" +
      '<div class="skeleton" style="height:190px;border-radius:24px"></div>';
    let data;
    try {
      data = await api("/balance");
    } catch (e) {
      if (seq !== state.renderSeq) return;
      view.innerHTML = errorBox(e.message);
      return;
    }
    if (seq !== state.renderSeq) return;

    const reqRows = [];
    data.deposits.forEach(function (d) {
      reqRows.push({
        t: d.created_at,
        title: "Пополнение " + fmtUsd(d.usd_cents || 0),
        sub: fmtDate(d.created_at) + " · " + fmtTon(d.expected_ton) + " TON",
        badge: statusBadge(d.status),
      });
    });
    data.withdrawals.forEach(function (w) {
      reqRows.push({
        t: w.created_at,
        title: "Вывод " + fmtUsd(w.usd_cents),
        sub: fmtDate(w.created_at) + " · " + fmtTon(w.ton_amount) + " TON",
        badge: statusBadge(w.status),
      });
    });
    reqRows.sort(function (a, b) { return String(b.t).localeCompare(String(a.t)); });

    const historyHtml = data.history.length
      ? data.history.map(function (h) {
          const plus = h.amount_cents > 0;
          return (
            '<div class="hist-row">' +
              '<div class="hist-ico">' + esc(KIND_ICONS[h.kind] || "•") + "</div>" +
              '<div><div class="hist-name">' + esc(h.label) + '</div><div class="hist-date">' + fmtDateTime(h.created_at) + "</div></div>" +
              '<div class="hist-amount' + (plus ? " plus" : "") + '">' + fmtUsd(h.amount_cents, { sign: true }) + "</div>" +
            "</div>"
          );
        }).join("")
      : '<div class="note" style="margin:10px 0">Операций пока нет. Пополни баланс, чтобы начать.</div>';

    view.innerHTML =
      '<div class="section-head"><div><h1>Баланс</h1><p>Пополнение в TON · вывод на TON-кошелёк</p></div></div>' +
      '<div class="balance-layout">' +
        '<div class="balance-main">' +
          '<div class="role-seg">' +
            '<button class="' + (role === "client" ? "active" : "") + '" data-action="set-role" data-role="client">🧑‍💼 Я заказчик</button>' +
            '<button class="' + (role === "worker" ? "active" : "") + '" data-action="set-role" data-role="worker">🛠 Я исполнитель</button>' +
          "</div>" +
          '<div class="balance-card">' +
            '<div class="balance-label">Доступно на балансе</div>' +
            '<div class="balance-value">' + fmtUsd(data.balance_cents) + "</div>" +
            '<div class="balance-rate"><span class="dot"></span>1 TON = $' + Number(data.ton_rate).toFixed(2) + " · минимум к выводу " + fmtUsd(data.min_withdraw_cents) + "</div>" +
          "</div>" +
          '<div class="balance-actions">' +
            '<button class="btn btn-accent" data-action="open-deposit">＋ Пополнить</button>' +
            '<button class="btn btn-on-light-outline" data-action="open-withdraw">↓ Вывести</button>' +
          "</div>" +
        "</div>" +
        '<div class="balance-side">' +
          (reqRows.length
            ? '<div class="block"><div class="block-head"><div class="block-title">Заявки</div></div><div class="panel">' +
                reqRows.slice(0, 6).map(function (r) {
                  return '<div class="req-row"><div class="req-main"><div class="req-title">' + esc(r.title) + '</div><div class="req-sub">' + esc(r.sub) + "</div></div>" + r.badge + "</div>";
                }).join("") +
              "</div></div>"
            : "") +
          '<div class="block"><div class="block-head"><div class="block-title">История операций</div></div><div class="panel">' + historyHtml + "</div></div>" +
        "</div>" +
      "</div>";
  }

  async function setRole(role, btn) {
    await busy(btn, async function () {
      const res = await api("/role", { method: "POST", body: { role: role } });
      state.session.user.role = res.role;
      toast(res.role === "client" ? "Роль: заказчик 🧑‍💼" : "Роль: исполнитель 🛠");
      if (state.tab === "balance") await renderBalance();
    });
  }

  // ---------- Deposit flow ----------

  function openDepositSheet() {
    const s = state.session;
    if (!s.settings.wallet_configured) {
      openSheet(
        "<h2>Пополнение</h2>" +
        '<p class="sheet-sub">Приём TON пока не настроен</p>' +
        '<div class="note">Кошелёк для приёма TON ещё не добавлен в настройки бота. Напиши админу, чтобы он указал TON_WALLET, — и пополнение заработает.</div>' +
        '<button class="btn btn-soft btn-block" style="margin-top:14px" data-action="close-sheet">Понятно</button>'
      );
      return;
    }
    openSheet(
      "<h2>Пополнить баланс</h2>" +
      '<p class="sheet-sub">Курс: 1 TON = $' + Number(s.settings.ton_rate).toFixed(2) + " · минимум " + fmtUsd(s.settings.deposit_min_cents) + "</p>" +
      '<div class="form-error" id="dep-error"></div>' +
      '<div class="field"><label>Сумма в долларах</label><input id="dep-amount" inputmode="decimal" placeholder="20" autocomplete="off"></div>' +
      '<div class="quick-row">' +
        [10, 20, 50, 100].map(function (v) { return '<button type="button" data-action="dep-quick" data-v="' + v + '">$' + v + "</button>"; }).join("") +
      "</div>" +
      '<button class="btn btn-accent btn-block" data-action="deposit-create">Продолжить</button>'
    );
  }

  async function depositCreate(btn) {
    const amountEl = document.getElementById("dep-amount");
    const errEl = document.getElementById("dep-error");
    const cents = parseUsd(amountEl ? amountEl.value : "");
    const fail = function (msg) {
      if (errEl) { errEl.textContent = msg; errEl.classList.add("show"); } else toast(msg, true);
    };
    if (!cents || cents < state.session.settings.deposit_min_cents) return fail("Минимальная сумма — " + fmtUsd(state.session.settings.deposit_min_cents) + ".");
    if (cents > state.session.settings.deposit_max_cents) return fail("Максимум — " + fmtUsd(state.session.settings.deposit_max_cents) + ".");
    if (errEl) errEl.classList.remove("show");

    await busy(btn, async function () {
      let res;
      try {
        res = await api("/deposits", { method: "POST", body: { amount_cents: cents } });
      } catch (e) {
        fail(e.message);
        return;
      }
      renderDepositStep2(res.deposit);
    });
  }

  function renderDepositStep2(dep) {
    openSheet(
      "<h2>Перевод TON</h2>" +
      '<p class="sheet-sub">' + fmtUsd(dep.usd_cents) + " ≈ " + fmtTon(dep.expected_ton) + " TON · курс $" + Number(dep.ton_rate).toFixed(2) + "</p>" +
      '<div class="steps">' +
        '<div class="step-item"><div class="step-num">1</div><div class="step-text">Отправь <b>' + fmtTon(dep.expected_ton) + " TON</b> на кошелёк:</div></div>" +
        '<div class="copy-box"><div class="text">' + esc(dep.wallet) + '</div><button class="copy-btn" data-action="copy" data-copy="' + esc(dep.wallet) + '">Копировать</button></div>' +
        '<div class="step-item"><div class="step-num">2</div><div class="step-text">В комментарии к переводу обязательно напиши этот код:</div></div>' +
        '<div class="copy-box"><div class="text">' + esc(dep.memo) + '</div><button class="copy-btn" data-action="copy" data-copy="' + esc(dep.memo) + '">Копировать</button></div>' +
      "</div>" +
      '<div class="note">Без комментария платёж не найдём. Переводи точно сумму или чуть больше (не меньше 97%).</div>' +
      '<div class="btn-row" style="margin-top:14px">' +
        '<button class="btn btn-soft" data-action="deposit-cancel" data-id="' + dep.id + '">Отмена</button>' +
        '<button class="btn btn-accent" data-action="deposit-paid" data-id="' + dep.id + '">Я перевёл</button>' +
      "</div>"
    );
  }

  async function depositPaid(id, btn) {
    await busy(btn, async function () {
      await api("/deposits/" + id + "/paid", { method: "POST" });
      renderDepositWaiting(id);
      startDepositPoll(id);
    });
  }

  function renderDepositWaiting(id) {
    openSheet(
      "<h2>Ждём подтверждения</h2>" +
      '<p class="sheet-sub">Заявка отправлена админу</p>' +
      '<div class="note ok" id="dep-status">Проверяем перевод… Обычно это быстро. Деньги придут на баланс автоматически.</div>' +
      '<div class="btn-row" style="margin-top:14px">' +
        '<button class="btn btn-soft" data-action="close-sheet">Закрыть</button>' +
      "</div>"
    );
  }

  function startDepositPoll(id) {
    clearDepositPoll();
    const tick = async function () {
      if (!document.getElementById("dep-status")) return;
      let dep;
      try {
        dep = await api("/deposits/" + id);
      } catch (e) {
        state.depositTimer = setTimeout(tick, 5000);
        return;
      }
      if (dep.status === "confirmed") {
        const s = document.getElementById("dep-status");
        if (s) {
          s.className = "note ok";
          s.innerHTML = "✅ Депозит зачислен: <b>" + fmtUsd(dep.usd_cents) + "</b> на баланс!";
        }
        toast("Депозит зачислен: " + fmtUsd(dep.usd_cents));
        await refreshSession();
        state.depositTimer = null;
        if (state.tab === "balance") renderBalance();
        return;
      }
      if (dep.status === "cancelled") {
        const s = document.getElementById("dep-status");
        if (s) { s.className = "note err"; s.textContent = "Заявка отменена. Если ты уже перевёл — напиши админу."; }
        state.depositTimer = null;
        return;
      }
      state.depositTimer = setTimeout(tick, 4000);
    };
    state.depositTimer = setTimeout(tick, 4000);
  }

  async function depositCancel(id, btn) {
    await busy(btn, async function () {
      try { await api("/deposits/" + id + "/cancel", { method: "POST" }); } catch (e) { /* всё равно закрываем */ }
      closeSheet();
      toast("Заявка отменена");
      if (state.tab === "balance") renderBalance();
    });
  }

  // ---------- Withdraw flow ----------

  function openWithdrawSheet() {
    const s = state.session;
    const bal = s.balance_cents;
    const minWd = s.settings.min_withdraw_cents;
    if (bal < minWd) {
      openSheet(
        "<h2>Вывод средств</h2>" +
        '<p class="sheet-sub">Минимальный вывод — ' + fmtUsd(minWd) + "</p>" +
        '<div class="note">На балансе <b>' + fmtUsd(bal) + '</b>. Осталось заработать <b>' + fmtUsd(minWd - bal) + "</b>.</div>" +
        '<button class="btn btn-soft btn-block" style="margin-top:14px" data-action="close-sheet">Понятно</button>'
      );
      return;
    }
    const saved = s.user.wallet || "";
    openSheet(
      "<h2>Вывести средства</h2>" +
      '<p class="sheet-sub">Доступно ' + fmtUsd(bal) + " · минимум " + fmtUsd(minWd) + "</p>" +
      '<div class="form-error" id="wd-error"></div>' +
      '<div class="field"><label>Сумма в долларах</label><input id="wd-amount" inputmode="decimal" placeholder="' + fmtUsd(minWd).replace("$", "") + '" autocomplete="off"></div>' +
      '<div class="quick-row"><button type="button" data-action="wd-quick" data-v="all">Всё (' + fmtUsd(bal) + ')</button>' +
        '<button type="button" data-action="wd-quick" data-v="min">' + fmtUsd(minWd) + "</button></div>" +
      '<div class="field"><label>Кошелёк TON</label><input id="wd-wallet" value="' + esc(saved) + '" placeholder="EQ… или UQ…" autocomplete="off" spellcheck="false"><div class="field-hint">Проверь адрес: перевод уйдёт безвозвратно.</div></div>' +
      '<div class="calc-panel" id="wd-calc"></div>' +
      '<div class="note">Сумма сразу спишется с баланса. Если админ отклонит заявку — деньги вернутся.</div>' +
      '<button class="btn btn-accent btn-block" style="margin-top:14px" data-action="withdraw-create">Подтвердить вывод</button>'
    );
    updateWithdrawCalc();
  }

  function updateWithdrawCalc() {
    const box = document.getElementById("wd-calc");
    const el = document.getElementById("wd-amount");
    if (!box || !el || !state.session) return;
    const cents = parseUsd(el.value);
    if (!cents || cents <= 0) {
      box.innerHTML = '<div class="calc-row"><span>Введи сумму — покажу, сколько получишь в TON</span></div>';
      return;
    }
    const rate = state.session.settings.ton_rate;
    const ton = (cents / 100) / rate;
    box.innerHTML =
      '<div class="calc-row"><span>Сумма вывода</span><b>' + fmtUsd(cents) + "</b></div>" +
      '<div class="calc-row total"><span>Получишь примерно</span><b>' + fmtTon(ton) + " TON</b></div>";
  }

  async function withdrawCreate(btn) {
    const amountEl = document.getElementById("wd-amount");
    const walletEl = document.getElementById("wd-wallet");
    const errEl = document.getElementById("wd-error");
    const cents = parseUsd(amountEl ? amountEl.value : "");
    const wallet = walletEl ? walletEl.value.trim() : "";
    const fail = function (msg) {
      if (errEl) { errEl.textContent = msg; errEl.classList.add("show"); errEl.scrollIntoView({ behavior: "smooth", block: "center" }); }
      else toast(msg, true);
    };
    if (!cents || cents < state.session.settings.min_withdraw_cents) return fail("Минимальный вывод — " + fmtUsd(state.session.settings.min_withdraw_cents) + ".");
    if (cents > state.session.balance_cents) return fail("На балансе только " + fmtUsd(state.session.balance_cents) + ".");
    if (!wallet) {
      fail("Укажи кошелёк TON, куда отправить деньги.");
      if (walletEl) walletEl.focus();
      return;
    }
    if (errEl) errEl.classList.remove("show");

    await busy(btn, async function () {
      let res;
      try {
        res = await api("/withdrawals", { method: "POST", body: { amount_cents: cents, wallet: wallet } });
      } catch (e) {
        fail(e.message);
        if (e.data && e.data.code === "wallet_required" && walletEl) walletEl.focus();
        return;
      }
      const w = res.withdrawal;
      openSheet(
        "<h2>Заявка создана</h2>" +
        '<p class="sheet-sub">Обычно выплата занимает немного времени</p>' +
        '<div class="detail-grid">' +
          '<div class="detail-cell"><div class="k">Сумма</div><div class="v">' + fmtUsd(w.usd_cents) + "</div></div>" +
          '<div class="detail-cell"><div class="k">В TON</div><div class="v">' + fmtTon(w.ton_amount) + "</div></div>" +
        "</div>" +
        '<div class="detail-row"><span class="k">Кошелёк</span><span class="v mono" style="font-size:12px">' + esc(w.wallet) + "</span></div>" +
        '<div class="note">Админ отправит TON и отметит выплату. Статус виден в разделе «Баланс» → «Заявки».</div>' +
        '<button class="btn btn-primary btn-block" style="margin-top:14px" data-action="close-sheet">Готово</button>'
      );
      toast("Заявка на вывод создана ✅");
      await refreshSession();
      if (state.tab === "balance") renderBalance();
    });
  }

  // ---------- Global click handler ----------

  document.addEventListener("click", function (e) {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.dataset.action;

    switch (action) {
      case "tab":
        closeSheet();
        showTab(el.dataset.tab);
        break;
      case "go-feed":
        closeSheet();
        showTab("feed");
        break;
      case "close-sheet":
        closeSheet();
        break;
      case "retry-tab":
      case "reload":
        if (action === "reload") window.location.reload();
        else showTab(state.tab);
        break;
      case "feed-cat":
        state.feed.category = el.dataset.cat || "all";
        renderFeed();
        break;
      case "open-vacancy":
        openVacancySheet(el.dataset.id);
        break;
      case "take":
        takeOrder(el.dataset.id, el);
        break;
      case "leave-slot":
        confirmLeave(el.dataset.id, el);
        break;
      case "open-create":
      case "go-create":
        busy(el, async function () {
          if (state.session.user.role !== "client") {
            const res = await api("/role", { method: "POST", body: { role: "client" } });
            state.session.user.role = res.role;
          }
          openCreateSheet();
        });
        break;
      case "set-form-cat":
        state.formCategory = el.dataset.cat;
        document.querySelectorAll("#fv-cats button").forEach(function (b) {
          b.classList.toggle("active", b.dataset.cat === state.formCategory);
        });
        break;
      case "publish-vacancy":
        publishVacancy(el);
        break;
      case "open-my-order":
        openMyOrderSheet(el.dataset.id, el);
        break;
      case "stop-slot":
        confirmStop(el.dataset.id, el);
        break;
      case "cancel-order":
        confirmCancelOrder(el.dataset.id, el);
        break;
      case "confirm-ok": {
        const cb = state.confirmCb;
        if (!cb) break;
        state.confirmCb = null;
        busy(el, cb);
        break;
      }
      case "set-role":
        setRole(el.dataset.role, el);
        break;
      case "open-deposit":
        openDepositSheet();
        break;
      case "dep-quick": {
        const amt = document.getElementById("dep-amount");
        if (amt) { amt.value = el.dataset.v; amt.focus(); }
        break;
      }
      case "deposit-create":
        depositCreate(el);
        break;
      case "deposit-paid":
        depositPaid(el.dataset.id, el);
        break;
      case "deposit-cancel":
        depositCancel(el.dataset.id, el);
        break;
      case "open-withdraw":
        openWithdrawSheet();
        break;
      case "wd-quick": {
        const amt = document.getElementById("wd-amount");
        if (amt) {
          const s = state.session;
          const cents = el.dataset.v === "all" ? s.balance_cents : s.settings.min_withdraw_cents;
          amt.value = String(cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2));
          updateWithdrawCalc();
        }
        break;
      }
      case "withdraw-create":
        withdrawCreate(el);
        break;
      case "copy": {
        const text = el.dataset.copy || "";
        const done = function () { toast("Скопировано"); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
        } else {
          fallbackCopy(text, done);
        }
        break;
      }
      default:
        break;
    }
  });

  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      done();
    } catch (e) {
      toast("Не удалось скопировать", true);
    }
  }

  document.addEventListener("change", function (e) {
    const sel = e.target.closest('[data-role="sort"]');
    if (sel) {
      state.feed.sort = sel.value;
      renderFeed();
    }
  });

  document.addEventListener("input", function (e) {
    const t = e.target;
    if (!t || !t.id) return;
    if (t.id.indexOf("fv-") === 0) updateCreateCalc();
    if (t.id === "wd-amount") updateWithdrawCalc();
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && sheetRoot.children.length) closeSheet();
  });

  // ---------- Boot ----------

  function renderFatal(err) {
    const isAuth = err && err.status === 401;
    view.innerHTML =
      '<div class="fatal">' +
        "<h2>" + (isAuth ? "Открой через Telegram" : "Нет связи") + "</h2>" +
        "<p>" + (isAuth
          ? "Это приложение работает внутри Telegram. Запусти бота @satonoapp_bot, нажми «Открыть биржу» — и всё откроется."
          : esc((err && err.message) || "Проверь, что бот запущен, и попробуй ещё раз.")) + "</p>" +
        (isAuth ? "" : '<button class="btn btn-primary" data-action="reload">Попробовать снова</button>') +
      "</div>";
  }

  async function boot() {
    try {
      if (tg) {
        tg.ready();
        tg.expand();
        try { tg.setHeaderColor("#ebebe6"); } catch (e) { /* старые версии */ }
        try { tg.setBackgroundColor("#ebebe6"); } catch (e) { /* старые версии */ }
      }
      state.session = await api("/session");
      renderHeader();
      setActiveTab("feed");
      await showTab("feed");
    } catch (err) {
      renderFatal(err);
    }
  }

  boot();
})();
