(() => {
  "use strict";

  const PROFILE_KEY = "trivial_online_profile_v1";
  const SOLO_KEY = "trivial_online_solo_v1";
  const BANK_KEY = "trivial_online_bank_v1";
  const VALID_BANKS = ["onenote", "onenote_science", "electrical"];
  const BANK_LABELS = {
    onenote: "🌍 Cultura General (780)",
    onenote_science: "🔬 Cultura + Ciencia (1.380)",
    electrical: "⚡ Electricidad y Subestaciones (360)",
  };
  const TOPIC_PREFIX = "aritzabizkaia/trivial-v1/";
  const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const AVATARS = ["🦊", "🐻", "🦉", "🚀", "⚡", "🎯", "🧠", "🐙", "🐼", "🦁"];
  const LETTERS = ["A", "B", "C", "D"];
  const DIFF_LABELS = { facil: "Fácil", media: "Media", dificil: "Difícil" };
  const MAX_PLAYERS = 6;
  const QUESITO_TARGET = 2;

  const BROKERS = [
    { host: "broker.emqx.io", port: 8084, path: "/mqtt" },
    { host: "broker.hivemq.com", port: 8884, path: "/mqtt" },
    { host: "test.mosquitto.org", port: 8081, path: "/" },
  ];

  let ACTIVE_BANK = (() => {
    try {
      const saved = localStorage.getItem(BANK_KEY);
      if (VALID_BANKS.includes(saved)) return saved;
    } catch (_e) {}
    return "onenote";
  })();
  const RAW_FILE_CACHE = {};
  const BANK_CACHE = {};
  let BANK = null;
  let CAT_MAP = {};
  let Q_MAP = {};
  let PROFILE = loadProfile();
  let SELECTED_CATEGORIES = new Set(["all"]);
  let SOLO_STATS = loadSoloStats();
  let ROOM_MODE_SELECTED = "simultaneous";

  // Estado de red online
  let MQTT_CLIENT = null;
  let BROKER_IDX = 0;
  let ROOM_CODE = "";
  let IS_HOST = false;
  let ROOM = null;
  let HOST_USED_IDS = new Set();
  let HOST_SEEN_ACTIONS = new Set();
  let HOST_ROUND_CHOICES = {};
  let HOST_TIMER = null;
  let UI_TIMER = null;
  let HEARTBEAT_TIMER = null;
  let JOIN_TIMEOUT = null;
  let ACTION_SEQ = 0;
  let MY_LOCAL_CHOICE = null;
  let MANUAL_DISCONNECT = false;
  let ACTIVE_VIEW = "home";

  // Estado modo solo
  let SOLO = null;

  const $ = (id) => document.getElementById(id);

  const views = {
    home: $("viewHome"),
    lobby: $("viewLobby"),
    wheel: $("viewWheel"),
    question: $("viewQuestion"),
    results: $("viewResults"),
  };

  function getPahoNS() {
    if (window.Paho && window.Paho.Client) return window.Paho;
    if (window.Paho && window.Paho.MQTT) return window.Paho.MQTT;
    return null;
  }

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function randId(len = 8) {
    let s = "";
    for (let i = 0; i < len; i++) {
      s += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    return s;
  }

  function shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function loadProfile() {
    try {
      const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
      if (raw && typeof raw.playerId === "string") {
        return {
          playerId: raw.playerId,
          name: String(raw.name || "").slice(0, 18),
          avatar: AVATARS.includes(raw.avatar) ? raw.avatar : AVATARS[0],
        };
      }
    } catch (_e) {}
    const fresh = { playerId: "p_" + randId(10), name: "", avatar: AVATARS[0] };
    saveProfile(fresh);
    return fresh;
  }

  function saveProfile(p = PROFILE) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
    } catch (_e) {}
  }

  function loadSoloStats() {
    try {
      const raw = JSON.parse(localStorage.getItem(SOLO_KEY) || "null");
      if (raw && typeof raw === "object") {
        return {
          answered: Number(raw.answered) || 0,
          correct: Number(raw.correct) || 0,
          bestStreak: Number(raw.bestStreak) || 0,
          seen: raw.seen && typeof raw.seen === "object" ? raw.seen : {},
        };
      }
    } catch (_e) {}
    return { answered: 0, correct: 0, bestStreak: 0, seen: {} };
  }

  function saveSoloStats() {
    try {
      localStorage.setItem(SOLO_KEY, JSON.stringify(SOLO_STATS));
    } catch (_e) {}
    renderSoloBadge();
  }

  function renderSoloBadge() {
    const pct = SOLO_STATS.answered > 0 ? Math.round((SOLO_STATS.correct / SOLO_STATS.answered) * 100) : 0;
    $("soloStatsBadge").textContent =
      SOLO_STATS.answered > 0 ? `${SOLO_STATS.correct}/${SOLO_STATS.answered} (${pct}%)` : "0 aciertos";
  }

  function showView(name) {
    ACTIVE_VIEW = name;
    Object.entries(views).forEach(([k, el]) => {
      if (el) el.classList.toggle("hidden", k !== name);
    });
    $("btnHomeTop").classList.toggle("hidden", name === "home");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function setBanner(type, text) {
    const el = type === "error" ? $("errorBanner") : $("infoBanner");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("hidden", !text);
  }

  let TOAST_TIMER = null;
  function showToast(text) {
    const el = $("toastBox");
    el.textContent = text;
    el.classList.remove("hidden");
    if (TOAST_TIMER) clearTimeout(TOAST_TIMER);
    TOAST_TIMER = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  function setConnStatus(mode, text) {
    const pill = $("connPill");
    if (!text) {
      pill.classList.add("hidden");
      return;
    }
    pill.textContent = text;
    pill.className = "conn-pill" + (mode ? ` ${mode}` : "");
  }

  function getValidatedName() {
    const name = $("playerNameInput").value.trim().slice(0, 18);
    if (!name) {
      setBanner("error", "Escribe tu nombre antes de crear o unirte a una sala.");
      $("playerNameInput").focus();
      return null;
    }
    PROFILE.name = name;
    saveProfile();
    setBanner("error", "");
    return name;
  }

  function emptyQuesitos() {
    const q = {};
    const h = {};
    BANK.categories.forEach((c) => {
      q[c.id] = false;
      h[c.id] = 0;
    });
    return { quesitos: q, quesitoHits: h };
  }

  function makePlayer(id, name, avatar) {
    const { quesitos, quesitoHits } = emptyQuesitos();
    return {
      id,
      name: String(name || "Jugador").slice(0, 18),
      avatar: AVATARS.includes(avatar) ? avatar : AVATARS[0],
      score: 0,
      streak: 0,
      bestStreak: 0,
      correct: 0,
      answered: 0,
      quesitos,
      quesitoHits,
      lastSeen: Date.now(),
    };
  }

  function resetPlayerScores(p) {
    const { quesitos, quesitoHits } = emptyQuesitos();
    p.score = 0;
    p.streak = 0;
    p.bestStreak = 0;
    p.correct = 0;
    p.answered = 0;
    p.quesitos = quesitos;
    p.quesitoHits = quesitoHits;
  }

  // ---- Inicialización y carga de bancos ----
  async function fetchJsonCached(path) {
    if (RAW_FILE_CACHE[path]) return RAW_FILE_CACHE[path];
    const resp = await fetch(path, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} cargando ${path}`);
    const data = await resp.json();
    RAW_FILE_CACHE[path] = data;
    return data;
  }

  function mergeOneNoteScience(base, extra) {
    const extraCounts = {};
    (extra.categories || []).forEach((c) => { extraCounts[c.id] = c.count || 0; });
    return {
      meta: {
        ...base.meta,
        bank: "onenote_science",
        total: base.questions.length + extra.questions.length,
      },
      categories: base.categories.map((c) => ({ ...c, count: (c.count || 0) + (extraCounts[c.id] || 0) })),
      topics: [...base.topics, ...extra.topics],
      questions: [...base.questions, ...extra.questions],
    };
  }

  function appendCategoryBank(base, extra) {
    return {
      meta: {
        ...base.meta,
        total: base.questions.length + extra.questions.length,
      },
      categories: [...base.categories, ...extra.categories],
      topics: [...base.topics, ...extra.topics],
      questions: [...base.questions, ...extra.questions],
    };
  }

  async function ensureBankLoaded(bankId = ACTIVE_BANK) {
    const id = VALID_BANKS.includes(bankId) ? bankId : "onenote";
    if (!BANK_CACHE[id]) {
      if (id === "onenote") {
        const [base, caps] = await Promise.all([
          fetchJsonCached("./questions.json"),
          fetchJsonCached("./questions_capitals.json"),
        ]);
        BANK_CACHE[id] = appendCategoryBank(base, caps);
      } else if (id === "onenote_science") {
        const [base, extra, caps] = await Promise.all([
          fetchJsonCached("./questions.json"),
          fetchJsonCached("./questions_science_extra.json"),
          fetchJsonCached("./questions_capitals.json"),
        ]);
        BANK_CACHE[id] = appendCategoryBank(mergeOneNoteScience(base, extra), caps);
      } else {
        BANK_CACHE[id] = await fetchJsonCached("./questions_electrical.json");
      }
    }
    ACTIVE_BANK = id;
    BANK = BANK_CACHE[id];
    CAT_MAP = {};
    Q_MAP = {};
    BANK.categories.forEach((c) => (CAT_MAP[c.id] = c));
    BANK.questions.forEach((q) => (Q_MAP[q.id] = q));
    applyBankToUI();
  }

  function getSelectedCategoriesArray() {
    if (SELECTED_CATEGORIES.has("all") || SELECTED_CATEGORIES.size === 0) return ["all"];
    return [...SELECTED_CATEGORIES];
  }

  function formatCategoriesSummary(cats) {
    if (!cats || (Array.isArray(cats) && (cats.length === 0 || cats.includes("all")))) {
      return "Todas";
    }
    const list = Array.isArray(cats) ? cats : [cats];
    if (list.length === 1 && list[0] === "all") return "Todas";
    const names = list.map((id) => (CAT_MAP[id] ? CAT_MAP[id].short : id));
    return names.join(", ");
  }

  function toggleCategoryChip(catId) {
    if (!BANK) return;
    if (catId === "all") {
      SELECTED_CATEGORIES = new Set(["all"]);
    } else {
      if (SELECTED_CATEGORIES.has("all")) {
        SELECTED_CATEGORIES = new Set([catId]);
      } else if (SELECTED_CATEGORIES.has(catId)) {
        SELECTED_CATEGORIES.delete(catId);
        if (SELECTED_CATEGORIES.size === 0) SELECTED_CATEGORIES = new Set(["all"]);
      } else {
        SELECTED_CATEGORIES.add(catId);
        if (SELECTED_CATEGORIES.size >= BANK.categories.length) {
          SELECTED_CATEGORIES = new Set(["all"]);
        }
      }
    }
    renderCategoryChips();
  }

  function renderCategoryChips() {
    const wrap = $("cfgCategoriesChips");
    const hint = $("cfgCatHint");
    if (!wrap || !BANK) return;
    wrap.innerHTML = "";

    const isAll = SELECTED_CATEGORIES.has("all") || SELECTED_CATEGORIES.size === 0;
    const totalAll = BANK.questions.length;

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "cat-chip-btn" + (isAll ? " active" : "");
    allBtn.innerHTML = `<span>✨ Todas</span><span class="chip-count">${totalAll}</span>`;
    allBtn.addEventListener("click", () => toggleCategoryChip("all"));
    wrap.appendChild(allBtn);

    let selectedTotal = 0;
    BANK.categories.forEach((c) => {
      const isActive = !isAll && SELECTED_CATEGORIES.has(c.id);
      if (isActive) selectedTotal += c.count || 0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cat-chip-btn" + (isActive ? " active" : "");
      if (isActive) {
        btn.style.borderColor = `${c.color}aa`;
        btn.style.background = `${c.color}28`;
      }
      btn.innerHTML = `<span>${c.icon} ${esc(c.short)}</span><span class="chip-count">${c.count}</span>`;
      btn.addEventListener("click", () => toggleCategoryChip(c.id));
      wrap.appendChild(btn);
    });

    if (hint) {
      hint.textContent = isAll
        ? `(Todas · ${totalAll})`
        : `(${formatCategoriesSummary(getSelectedCategoriesArray())} · ${selectedTotal})`;
    }
  }

  function applyBankToUI() {
    if (!BANK) return;
    $("headerSubtitle").textContent = `${BANK_LABELS[ACTIVE_BANK]} · ${BANK.categories.length} categorías`;
    renderCategoryChips();
    const sel = $("bankSelector");
    if (sel) {
      sel.querySelectorAll(".bank-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.bank === ACTIVE_BANK);
      });
    }
    renderSoloBadge();
  }

  async function selectBank(bankId) {
    if (!VALID_BANKS.includes(bankId)) return;
    try { localStorage.setItem(BANK_KEY, bankId); } catch (_e) {}
    SELECTED_CATEGORIES = new Set(["all"]);
    try {
      setBanner("error", "");
      await ensureBankLoaded(bankId);
    } catch (err) {
      setBanner("error", `No se pudo cargar el banco ${bankId}: ${err.message}`);
    }
  }

  async function loadBank() {
    try {
      await ensureBankLoaded(ACTIVE_BANK);
    } catch (err) {
      setBanner("error", `No se pudo cargar questions.json: ${err.message}`);
    }
  }

  function renderAvatarPicker() {
    const wrap = $("avatarPicker");
    wrap.innerHTML = "";
    AVATARS.forEach((emo) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "avatar-btn" + (PROFILE.avatar === emo ? " active" : "");
      btn.textContent = emo;
      btn.setAttribute("aria-label", `Avatar ${emo}`);
      btn.addEventListener("click", () => {
        PROFILE.avatar = emo;
        saveProfile();
        wrap.querySelectorAll(".avatar-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
      wrap.appendChild(btn);
    });
  }

  function checkInviteUrl() {
    const params = new URLSearchParams(window.location.search);
    const code = (params.get("sala") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
    const bParam = params.get("b");
    if (bParam !== null) {
      const bIdx = Number(bParam);
      if (Number.isInteger(bIdx) && bIdx >= 0 && bIdx < BROKERS.length) {
        BROKER_IDX = bIdx;
      }
    }
    if (code.length === 5) {
      $("joinCodeInput").value = code;
      $("homeGrid").classList.add("join-priority");
      $("joinCard").classList.add("highlight");
      $("joinHint").textContent = `Invitación recibida para la sala ${code}. Escribe tu nombre y pulsa Unirse.`;
      setBanner("info", `Tienes una invitación para la sala ${code}.`);
    }
  }

  // ---- MQTT sobre WSS ----
  function cleanupNetwork() {
    MANUAL_DISCONNECT = true;
    clearTimers();
    if (MQTT_CLIENT) {
      try {
        if (MQTT_CLIENT.isConnected()) MQTT_CLIENT.disconnect();
      } catch (_e) {}
      MQTT_CLIENT = null;
    }
    setConnStatus("", "");
  }

  function clearTimers() {
    if (HOST_TIMER) {
      clearTimeout(HOST_TIMER);
      HOST_TIMER = null;
    }
    if (UI_TIMER) {
      clearInterval(UI_TIMER);
      UI_TIMER = null;
    }
    if (HEARTBEAT_TIMER) {
      clearInterval(HEARTBEAT_TIMER);
      HEARTBEAT_TIMER = null;
    }
    if (JOIN_TIMEOUT) {
      clearTimeout(JOIN_TIMEOUT);
      JOIN_TIMEOUT = null;
    }
  }

  function connectBroker(brokerIdx, onConnected, onError) {
    const PahoNS = getPahoNS();
    if (!PahoNS) {
      onError(new Error("Librería MQTT no cargada"));
      return;
    }
    const b = BROKERS[brokerIdx];
    const clientId = `trv_${PROFILE.playerId}_${Math.floor(Math.random() * 99999)}`;
    const client = new PahoNS.Client(b.host, b.port, b.path, clientId);
    MQTT_CLIENT = client;
    MANUAL_DISCONNECT = false;

    client.onConnectionLost = (resp) => {
      if (MANUAL_DISCONNECT) return;
      setConnStatus("warn", "● Reconectando…");
      if (resp && resp.errorCode !== 0) {
        setTimeout(() => {
          if (!MANUAL_DISCONNECT && ROOM_CODE) {
            tryReconnectCurrent();
          }
        }, 1800);
      }
    };

    client.onMessageArrived = (msg) => {
      handleMqttMessage(msg.destinationName, msg.payloadString);
    };

    let finished = false;
    const guard = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { client.disconnect(); } catch (_e) {}
      onError(new Error(`Timeout conectando a ${b.host}`));
    }, 6500);

    client.connect({
      useSSL: true,
      timeout: 6,
      keepAliveInterval: 25,
      cleanSession: true,
      onSuccess: () => {
        if (finished) return;
        finished = true;
        clearTimeout(guard);
        BROKER_IDX = brokerIdx;
        setConnStatus("ok", `● ${ROOM_CODE}`);
        onConnected(client);
      },
      onFailure: (err) => {
        if (finished) return;
        finished = true;
        clearTimeout(guard);
        onError(new Error((err && err.errorMessage) || `Error en ${b.host}`));
      },
    });
  }

  function tryReconnectCurrent() {
    if (MANUAL_DISCONNECT || !ROOM_CODE) return;
    connectBroker(
      BROKER_IDX,
      (client) => {
        if (IS_HOST) {
          client.subscribe(`${TOPIC_PREFIX}${ROOM_CODE}/actions`, { qos: 1 });
          publishState();
        } else {
          client.subscribe(`${TOPIC_PREFIX}${ROOM_CODE}/state`, { qos: 1 });
          sendAction("ping");
        }
      },
      () => {
        setConnStatus("warn", "● Sin conexión");
      }
    );
  }

  function publishJson(topic, obj, retained = false) {
    const PahoNS = getPahoNS();
    if (!PahoNS || !MQTT_CLIENT || !MQTT_CLIENT.isConnected()) return false;
    const message = new PahoNS.Message(JSON.stringify(obj));
    message.destinationName = topic;
    message.qos = 1;
    message.retained = retained;
    MQTT_CLIENT.send(message);
    return true;
  }

  function publishState() {
    if (!IS_HOST || !ROOM) return;
    ROOM.seq += 1;
    ROOM.updatedAt = Date.now();
    publishJson(`${TOPIC_PREFIX}${ROOM_CODE}/state`, ROOM, true);
    renderOnlineRoom();
  }

  function sendAction(type, payload = {}) {
    if (!ROOM_CODE || IS_HOST) return;
    ACTION_SEQ += 1;
    publishJson(
      `${TOPIC_PREFIX}${ROOM_CODE}/actions`,
      {
        type,
        actionId: randId(8),
        playerId: PROFILE.playerId,
        name: PROFILE.name,
        avatar: PROFILE.avatar,
        roundIdx: ROOM ? ROOM.roundIdx : 0,
        seq: ACTION_SEQ,
        payload,
      },
      false
    );
  }

  function handleMqttMessage(topic, raw) {
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch (_e) {
      return;
    }
    if (!data || typeof data !== "object") return;

    if (topic.endsWith("/state") && !IS_HOST) {
      if (JOIN_TIMEOUT) {
        clearTimeout(JOIN_TIMEOUT);
        JOIN_TIMEOUT = null;
      }
      if (data.phase === "closed") {
        cleanupNetwork();
        ROOM = null;
        ROOM_CODE = "";
        setBanner("info", "El anfitrión ha cerrado la sala.");
        showView("home");
        return;
      }
      if (ROOM && data.seq <= ROOM.seq && data.hostId === ROOM.hostId) return;
      const prevRound = ROOM ? `${ROOM.phase}:${ROOM.roundIdx}:${ROOM.questionId}` : "";
      ROOM = data;
      const nextRound = `${ROOM.phase}:${ROOM.roundIdx}:${ROOM.questionId}`;
      if (prevRound !== nextRound) {
        MY_LOCAL_CHOICE = null;
      }
      const inList = ROOM.players.some((p) => p.id === PROFILE.playerId);
      if (!inList) {
        sendAction("join");
      }
      setBanner("error", "");
      setBanner("info", "");
      const roomBank = data.settings && data.settings.bank;
      if (roomBank && VALID_BANKS.includes(roomBank) && roomBank !== ACTIVE_BANK) {
        ensureBankLoaded(roomBank)
          .then(() => renderOnlineRoom())
          .catch((err) => setBanner("error", `Error cargando banco de la sala: ${err.message}`));
        return;
      }
      renderOnlineRoom();
    } else if (topic.endsWith("/actions") && IS_HOST) {
      handleHostAction(data);
    }
  }

  // ---- Flujo Host ----
  function createRoom() {
    if (!BANK) return;
    const name = getValidatedName();
    if (!name) return;

    cleanupNetwork();
    SOLO = null;
    IS_HOST = true;
    ROOM_CODE = randId(5);
    HOST_USED_IDS = new Set();
    HOST_SEEN_ACTIONS = new Set();
    HOST_ROUND_CHOICES = {};
    MY_LOCAL_CHOICE = null;

    const selCats = getSelectedCategoriesArray();
    const settings = {
      bank: ACTIVE_BANK,
      totalRounds: Number($("cfgRounds").value) || 15,
      categories: selCats,
      category: selCats.length === 1 ? selCats[0] : "all",
      difficulty: $("cfgDifficulty").value || "all",
      timeLimit: Number($("cfgTime").value) || 0,
    };

    ROOM = {
      v: 1,
      seq: 0,
      hostId: PROFILE.playerId,
      roomCode: ROOM_CODE,
      phase: "lobby",
      mode: ROOM_MODE_SELECTED,
      settings,
      players: [makePlayer(PROFILE.playerId, name, PROFILE.avatar)],
      turnIdx: 0,
      roundIdx: 0,
      questionId: null,
      questionStartedAt: 0,
      deadlineMs: 0,
      answeredIds: [],
      reveal: null,
      winnerIds: [],
      updatedAt: Date.now(),
    };

    setConnStatus("warn", "● Creando sala…");
    setBanner("info", "Conectando con el servidor de salas…");

    const tryBroker = (idx) => {
      if (idx >= BROKERS.length) {
        cleanupNetwork();
        setBanner("error", "No se pudo conectar a ningún servidor de salas. Comprueba tu conexión e inténtalo de nuevo.");
        return;
      }
      connectBroker(
        idx,
        (client) => {
          setBanner("info", "");
          client.subscribe(`${TOPIC_PREFIX}${ROOM_CODE}/actions`, { qos: 1 });
          publishState();
          startHeartbeat();
          showView("lobby");
        },
        () => tryBroker(idx + 1)
      );
    };
    tryBroker(0);
  }

  function joinRoom() {
    if (!BANK) return;
    const name = getValidatedName();
    if (!name) return;
    const code = $("joinCodeInput").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 5) {
      setBanner("error", "Introduce un código de sala válido de 5 caracteres.");
      return;
    }

    cleanupNetwork();
    SOLO = null;
    IS_HOST = false;
    ROOM_CODE = code;
    ROOM = null;
    MY_LOCAL_CHOICE = null;

    setConnStatus("warn", `● Entrando a ${code}…`);
    setBanner("info", `Buscando la sala ${code}…`);

    const tryBroker = (idx, attemptList) => {
      if (attemptList.length === 0) {
        cleanupNetwork();
        setBanner("error", `No se pudo conectar para buscar la sala ${code}.`);
        return;
      }
      const nextIdx = attemptList[0];
      connectBroker(
        nextIdx,
        (client) => {
          client.subscribe(`${TOPIC_PREFIX}${ROOM_CODE}/state`, { qos: 1 });
          sendAction("join");
          JOIN_TIMEOUT = setTimeout(() => {
            if (!ROOM) {
              cleanupNetwork();
              setBanner("error", `No se encontró ninguna sala activa con el código ${code}. Revisa el código o pide un enlace nuevo.`);
            }
          }, 5500);
          startHeartbeat();
        },
        () => tryBroker(idx + 1, attemptList.slice(1))
      );
    };

    const order = [BROKER_IDX, ...BROKERS.map((_, i) => i).filter((i) => i !== BROKER_IDX)];
    tryBroker(0, order);
  }

  function startHeartbeat() {
    if (HEARTBEAT_TIMER) clearInterval(HEARTBEAT_TIMER);
    HEARTBEAT_TIMER = setInterval(() => {
      if (!MQTT_CLIENT || !MQTT_CLIENT.isConnected() || !ROOM_CODE) return;
      if (!IS_HOST) {
        sendAction("ping");
      } else if (ROOM) {
        const me = ROOM.players.find((p) => p.id === PROFILE.playerId);
        if (me) me.lastSeen = Date.now();
      }
    }, 20000);
  }

  function handleHostAction(msg) {
    if (!ROOM || !msg.playerId || !msg.type) return;
    const dedupKey = msg.actionId ? String(msg.actionId) : `${msg.playerId}:${msg.seq}:${msg.type}`;
    if (msg.type !== "ping") {
      if (HOST_SEEN_ACTIONS.has(dedupKey)) return;
      HOST_SEEN_ACTIONS.add(dedupKey);
    }

    const existing = ROOM.players.find((p) => p.id === msg.playerId);

    if (msg.type === "join" || msg.type === "ping") {
      if (existing) {
        existing.lastSeen = Date.now();
        if (msg.name) existing.name = String(msg.name).slice(0, 18);
        if (AVATARS.includes(msg.avatar)) existing.avatar = msg.avatar;
        if (msg.type === "join") publishState();
        return;
      }
      if (msg.type === "join" && ROOM.players.length < MAX_PLAYERS) {
        ROOM.players.push(makePlayer(msg.playerId, msg.name, msg.avatar));
        publishState();
      }
      return;
    }

    if (msg.type === "leave") {
      if (existing && msg.playerId !== ROOM.hostId) {
        ROOM.players = ROOM.players.filter((p) => p.id !== msg.playerId);
        if (ROOM.turnIdx >= ROOM.players.length) ROOM.turnIdx = 0;
        publishState();
      }
      return;
    }

    if (!existing) return;
    existing.lastSeen = Date.now();

    if (msg.type === "pick_cat" && ROOM.phase === "wheel" && ROOM.mode === "turns") {
      const active = ROOM.players[ROOM.turnIdx];
      if (!active || active.id !== msg.playerId) return;
      const catId = msg.payload && msg.payload.catId;
      if (catId && CAT_MAP[catId] && !active.quesitos[catId]) {
        hostStartTurnQuestion(catId);
      }
      return;
    }

    if (msg.type === "answer" && ROOM.phase === "question" && Number(msg.roundIdx) === ROOM.roundIdx) {
      const idx = Number(msg.payload && msg.payload.idx);
      if (!Number.isInteger(idx) || idx < 0 || idx > 3) return;
      hostRecordAnswer(msg.playerId, idx);
      return;
    }

    if (msg.type === "next" && ROOM.phase === "reveal" && ROOM.mode === "turns") {
      const active = ROOM.players[ROOM.turnIdx];
      if (active && active.id === msg.playerId) {
        hostAdvanceFromReveal();
      }
    }
  }

  function pickQuestionForPool(filterCats = "all", filterDiff = "all") {
    const catList = Array.isArray(filterCats) ? filterCats : [filterCats || "all"];
    const filterAll = catList.length === 0 || catList.includes("all");
    let pool = BANK.questions.filter((q) => {
      if (!filterAll && !catList.includes(q.category)) return false;
      if (filterDiff !== "all" && q.difficulty !== filterDiff) return false;
      return true;
    });
    if (pool.length === 0) pool = BANK.questions;
    let unused = pool.filter((q) => !HOST_USED_IDS.has(q.id));
    if (unused.length === 0) {
      pool.forEach((q) => HOST_USED_IDS.delete(q.id));
      unused = pool;
    }
    const q = unused[Math.floor(Math.random() * unused.length)];
    HOST_USED_IDS.add(q.id);
    return q;
  }

  function hostStartGame() {
    if (!IS_HOST || !ROOM) return;
    HOST_USED_IDS.clear();
    ROOM.players.forEach(resetPlayerScores);
    ROOM.winnerIds = [];
    ROOM.roundIdx = 0;
    ROOM.turnIdx = 0;
    if (ROOM.mode === "turns") {
      ROOM.phase = "wheel";
      ROOM.questionId = null;
      ROOM.reveal = null;
      publishState();
    } else {
      hostStartSimQuestion();
    }
  }

  function hostStartSimQuestion() {
    if (HOST_TIMER) {
      clearTimeout(HOST_TIMER);
      HOST_TIMER = null;
    }
    const activeCats = ROOM.settings.categories && ROOM.settings.categories.length
      ? ROOM.settings.categories
      : ROOM.settings.category || "all";
    const q = pickQuestionForPool(activeCats, ROOM.settings.difficulty);
    const now = Date.now();
    const limit = Number(ROOM.settings.timeLimit) || 0;
    ROOM.roundIdx += 1;
    ROOM.phase = "question";
    ROOM.questionId = q.id;
    ROOM.questionStartedAt = now;
    ROOM.deadlineMs = limit > 0 ? now + limit * 1000 : 0;
    ROOM.answeredIds = [];
    ROOM.reveal = null;
    HOST_ROUND_CHOICES = {};
    MY_LOCAL_CHOICE = null;
    publishState();

    if (limit > 0) {
      HOST_TIMER = setTimeout(() => {
        if (ROOM && ROOM.phase === "question") hostRevealQuestion();
      }, limit * 1000 + 400);
    }
  }

  function hostStartTurnQuestion(catId) {
    if (HOST_TIMER) {
      clearTimeout(HOST_TIMER);
      HOST_TIMER = null;
    }
    const q = pickQuestionForPool(catId, "all");
    ROOM.roundIdx += 1;
    ROOM.phase = "question";
    ROOM.questionId = q.id;
    ROOM.questionStartedAt = Date.now();
    ROOM.deadlineMs = 0;
    ROOM.answeredIds = [];
    ROOM.reveal = null;
    HOST_ROUND_CHOICES = {};
    MY_LOCAL_CHOICE = null;
    publishState();
  }

  function hostRecordAnswer(playerId, idx) {
    if (!IS_HOST || !ROOM || ROOM.phase !== "question") return;
    if (ROOM.answeredIds.includes(playerId)) return;
    const q = Q_MAP[ROOM.questionId];
    if (!q) return;

    if (ROOM.mode === "turns") {
      const active = ROOM.players[ROOM.turnIdx];
      if (!active || active.id !== playerId) return;
      const isCorrect = idx === q.answer;
      HOST_ROUND_CHOICES[playerId] = {
        idx,
        isCorrect,
        points: isCorrect ? 1000 : 0,
        timeMs: Math.max(0, Date.now() - ROOM.questionStartedAt),
      };
      ROOM.answeredIds = [playerId];
      hostRevealQuestion();
      return;
    }

    const elapsed = Math.max(0, Date.now() - ROOM.questionStartedAt);
    const limitMs = (Number(ROOM.settings.timeLimit) || 0) * 1000;
    const isCorrect = idx === q.answer;
    let points = 0;
    if (isCorrect) {
      if (limitMs > 0) {
        const ratio = Math.max(0, Math.min(1, (limitMs - elapsed) / limitMs));
        points = Math.round(1000 + 500 * ratio);
      } else {
        points = 1000;
      }
    }
    HOST_ROUND_CHOICES[playerId] = { idx, isCorrect, points, timeMs: elapsed };
    ROOM.answeredIds.push(playerId);

    if (ROOM.answeredIds.length >= ROOM.players.length) {
      hostRevealQuestion();
    } else {
      publishState();
    }
  }

  function hostRevealQuestion() {
    if (!IS_HOST || !ROOM || ROOM.phase !== "question") return;
    if (HOST_TIMER) {
      clearTimeout(HOST_TIMER);
      HOST_TIMER = null;
    }
    const q = Q_MAP[ROOM.questionId];
    if (!q) return;

    let note = "";
    let nextTurnIdx = ROOM.turnIdx;
    let wonIds = [];

    if (ROOM.mode === "turns") {
      const active = ROOM.players[ROOM.turnIdx];
      const choice = HOST_ROUND_CHOICES[active.id];
      active.answered += 1;
      if (choice && choice.isCorrect) {
        active.correct += 1;
        active.streak += 1;
        active.bestStreak = Math.max(active.bestStreak, active.streak);
        active.score += 1000;
        active.quesitoHits[q.category] = (active.quesitoHits[q.category] || 0) + 1;
        if (active.quesitoHits[q.category] >= QUESITO_TARGET && !active.quesitos[q.category]) {
          active.quesitos[q.category] = true;
          note = `🧀 ¡${active.name} consigue el quesito de ${CAT_MAP[q.category].short}!`;
        } else {
          note = `✅ ${active.name} acierta y mantiene el turno.`;
        }
        const allEarned = BANK.categories.every((c) => active.quesitos[c.id]);
        if (allEarned) {
          wonIds = [active.id];
        }
      } else {
        active.streak = 0;
        nextTurnIdx = (ROOM.turnIdx + 1) % ROOM.players.length;
        const nextP = ROOM.players[nextTurnIdx];
        note = ROOM.players.length > 1 ? `Turno siguiente para ${nextP.name}.` : "Sigue intentándolo.";
      }
    } else {
      ROOM.players.forEach((p) => {
        const c = HOST_ROUND_CHOICES[p.id];
        p.answered += 1;
        if (c && c.isCorrect) {
          p.correct += 1;
          p.streak += 1;
          p.bestStreak = Math.max(p.bestStreak, p.streak);
          p.score += c.points;
        } else {
          p.streak = 0;
        }
      });
    }

    ROOM.phase = "reveal";
    ROOM.reveal = {
      correctIdx: q.answer,
      choices: HOST_ROUND_CHOICES,
      note,
      nextTurnIdx,
      wonIds,
    };
    publishState();
  }

  function hostAdvanceFromReveal() {
    if (!IS_HOST || !ROOM || ROOM.phase !== "reveal") return;

    if (ROOM.mode === "turns") {
      if (ROOM.reveal && ROOM.reveal.wonIds && ROOM.reveal.wonIds.length > 0) {
        ROOM.winnerIds = ROOM.reveal.wonIds;
        ROOM.phase = "finished";
        publishState();
        return;
      }
      ROOM.turnIdx = ROOM.reveal ? ROOM.reveal.nextTurnIdx : 0;
      ROOM.phase = "wheel";
      ROOM.questionId = null;
      ROOM.reveal = null;
      publishState();
      return;
    }

    if (ROOM.roundIdx >= ROOM.settings.totalRounds) {
      const maxScore = Math.max(...ROOM.players.map((p) => p.score));
      ROOM.winnerIds = ROOM.players.filter((p) => p.score === maxScore).map((p) => p.id);
      ROOM.phase = "finished";
      publishState();
    } else {
      hostStartSimQuestion();
    }
  }

  function leaveRoom() {
    if (ROOM_CODE) {
      if (IS_HOST && ROOM) {
        ROOM.phase = "closed";
        publishState();
      } else {
        sendAction("leave");
      }
    }
    setTimeout(() => {
      cleanupNetwork();
      ROOM = null;
      ROOM_CODE = "";
      IS_HOST = false;
      SOLO = null;
      window.history.replaceState({}, "", window.location.pathname);
      showView("home");
    }, 120);
  }

  // ---- Renderizado Online ----
  function renderOnlineRoom() {
    if (!ROOM) return;
    if (ROOM.phase === "lobby") {
      renderLobby();
      showView("lobby");
    } else if (ROOM.phase === "wheel") {
      renderOnlineWheel();
      showView("wheel");
    } else if (ROOM.phase === "question" || ROOM.phase === "reveal") {
      renderOnlineQuestion();
      showView("question");
    } else if (ROOM.phase === "finished") {
      renderOnlineResults();
      showView("results");
    }
  }

  function renderLobby() {
    $("lobbyCode").textContent = ROOM.roomCode;
    $("lobbyModeBadge").textContent =
      ROOM.mode === "turns" ? "🧀 Por turnos · Quesitos" : "⚡ Simultáneo · Kahoot";
    const bankTag = BANK_LABELS[(ROOM.settings && ROOM.settings.bank) || ACTIVE_BANK] || "Cultura General";
    if (ROOM.mode === "turns") {
      $("lobbySettingsSummary").textContent = `${bankTag} · ${BANK.categories.length} quesitos · 2 aciertos por categoría`;
    } else {
      const catFilter = (ROOM.settings.categories && ROOM.settings.categories.length)
        ? ROOM.settings.categories
        : ROOM.settings.category;
      const catLabel = formatCategoriesSummary(catFilter);
      const tLabel = ROOM.settings.timeLimit > 0 ? `${ROOM.settings.timeLimit} s` : "Sin límite";
      $("lobbySettingsSummary").textContent = `${bankTag} · ${ROOM.settings.totalRounds} preguntas · ${tLabel} · ${catLabel}`;
    }

    $("lobbyPlayerCount").textContent = String(ROOM.players.length);
    $("lobbyWaitBadge").textContent =
      ROOM.players.length >= 2 ? "¡Listos para empezar!" : "Esperando amigos";

    const grid = $("lobbyPlayersGrid");
    grid.innerHTML = ROOM.players
      .map((p) => {
        const isH = p.id === ROOM.hostId;
        const isMe = p.id === PROFILE.playerId;
        const role = [isH ? "Anfitrión" : "Invitado", isMe ? "Tú" : ""].filter(Boolean).join(" · ");
        return `
          <div class="player-chip">
            <span class="player-avatar">${esc(p.avatar)}</span>
            <div class="player-meta">
              <span class="player-name">${esc(p.name)}</span>
              <span class="player-role">${esc(role)}</span>
            </div>
          </div>
        `;
      })
      .join("");

    $("btnHostStart").classList.toggle("hidden", !IS_HOST);
    $("guestWaitText").classList.toggle("hidden", IS_HOST);
  }

  function renderWheelSvg(svgEl, earnedMap) {
    const cx = 130;
    const cy = 130;
    const r = 112;
    const n = BANK.categories.length;
    const step = (Math.PI * 2) / n;
    const parts = [];
    BANK.categories.forEach((c, idx) => {
      const start = -Math.PI / 2 + idx * step;
      const end = start + step;
      const x1 = cx + r * Math.cos(start);
      const y1 = cy + r * Math.sin(start);
      const x2 = cx + r * Math.cos(end);
      const y2 = cy + r * Math.sin(end);
      const done = earnedMap && earnedMap[c.id];
      const mid = start + step / 2;
      const tx = cx + r * 0.63 * Math.cos(mid);
      const ty = cy + r * 0.63 * Math.sin(mid) + 6;
      parts.push(
        `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${done ? c.color : "rgba(30,41,59,0.85)"}" stroke="rgba(9,13,22,0.9)" stroke-width="3" />`,
        `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-size="22" opacity="${done ? "1" : "0.45"}">${c.icon}</text>`
      );
    });
    const count = BANK.categories.filter((c) => earnedMap && earnedMap[c.id]).length;
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="28" fill="#090d16" stroke="rgba(148,163,184,0.3)" stroke-width="2" />`,
      `<text x="${cx}" y="${cy + 6}" text-anchor="middle" fill="#f1f5f9" font-size="16" font-weight="800">${count}/${n}</text>`
    );
    svgEl.innerHTML = parts.join("");
  }

  function renderOnlineWheel() {
    const active = ROOM.players[ROOM.turnIdx] || ROOM.players[0];
    const isMyTurn = active && active.id === PROFILE.playerId;

    $("wheelHeaderMeta").textContent = `🧀 Turno de ${active.avatar} ${active.name}`;
    $("btnWheelSurprise").classList.toggle("hidden", !isMyTurn);

    const sb = $("wheelScoreboard");
    sb.classList.remove("hidden");
    sb.innerHTML = ROOM.players
      .map((p, i) => {
        const dots = BANK.categories
          .map(
            (c) =>
              `<span class="q-dot" style="background:${p.quesitos[c.id] ? c.color : "rgba(148,163,184,0.22)"}"></span>`
          )
          .join("");
        return `
          <div class="score-tile ${i === ROOM.turnIdx ? "active" : ""}">
            <div class="score-tile-top">
              <span>${esc(p.avatar)} ${esc(p.name)}</span>
              <span>${p.score} pts</span>
            </div>
            <div class="q-dots">${dots}</div>
          </div>
        `;
      })
      .join("");

    renderWheelSvg($("quesitosWheel"), active.quesitos);
    $("wheelTurnTitle").textContent = isMyTurn
      ? "¡Es tu turno! Elige categoría"
      : `${active.avatar} ${active.name} está eligiendo categoría…`;
    $("wheelTurnSub").textContent = "Acierta 2 preguntas de una categoría para ganar su quesito y seguir tirando.";

    const grid = $("wheelCatGrid");
    grid.innerHTML = "";
    BANK.categories.forEach((c) => {
      const done = active.quesitos[c.id];
      const hits = active.quesitoHits[c.id] || 0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wheel-cat-btn";
      btn.style.borderLeft = `4px solid ${c.color}`;
      btn.disabled = done || !isMyTurn;
      btn.innerHTML = `
        <div class="wheel-cat-btn-top">
          <span>${c.icon} ${c.short}</span>
          <span>${done ? "✅" : `${hits}/${QUESITO_TARGET}`}</span>
        </div>
        <span class="wheel-cat-sub">${done ? "Quesito conseguido" : isMyTurn ? "Pulsa para jugar" : "Esperando turno"}</span>
      `;
      if (!done && isMyTurn) {
        btn.addEventListener("click", () => {
          if (IS_HOST) hostStartTurnQuestion(c.id);
          else sendAction("pick_cat", { catId: c.id });
        });
      }
      grid.appendChild(btn);
    });
  }

  function renderOnlineQuestion() {
    const q = Q_MAP[ROOM.questionId];
    if (!q) return;
    const cat = CAT_MAP[q.category];
    const me = ROOM.players.find((p) => p.id === PROFILE.playerId);
    const active = ROOM.players[ROOM.turnIdx] || ROOM.players[0];
    const isTurns = ROOM.mode === "turns";
    const isMyTurn = !isTurns || (active && active.id === PROFILE.playerId);
    const isReveal = ROOM.phase === "reveal";

    $("qCounter").textContent = isTurns
      ? `Ronda ${ROOM.roundIdx}`
      : `${ROOM.roundIdx} / ${ROOM.settings.totalRounds}`;
    $("qScoreTag").textContent = `${me ? me.score : 0} pts`;

    const turnPill = $("qTurnPill");
    if (isTurns) {
      turnPill.classList.remove("hidden");
      turnPill.textContent = isMyTurn ? "Tu turno" : `Turno: ${active.name}`;
    } else {
      turnPill.classList.add("hidden");
    }

    // Mini quesitos en modo turnos
    const mq = $("qMiniQuesitos");
    if (isTurns && active) {
      mq.classList.remove("hidden");
      mq.innerHTML = BANK.categories
        .map((c) => {
          const done = active.quesitos[c.id];
          const hits = active.quesitoHits[c.id] || 0;
          const isCur = c.id === q.category;
          const st = done ? `style="background:${c.color}"` : "";
          return `<span class="mini-q-pill ${done ? "earned" : ""} ${isCur ? "current" : ""}" ${st}>${c.icon} ${done ? "✓" : `${hits}/${QUESITO_TARGET}`}</span>`;
        })
        .join("");
    } else {
      mq.classList.add("hidden");
    }

    // Temporizador visual
    if (UI_TIMER) {
      clearInterval(UI_TIMER);
      UI_TIMER = null;
    }
    if (!isTurns && ROOM.deadlineMs > 0 && !isReveal) {
      const limitMs = ROOM.settings.timeLimit * 1000;
      $("qTimerDot").classList.remove("hidden");
      $("qTimerTag").classList.remove("hidden");
      const tick = () => {
        const left = Math.max(0, ROOM.deadlineMs - Date.now());
        const secs = Math.ceil(left / 1000);
        const pct = Math.max(0, Math.min(100, (left / limitMs) * 100));
        $("qTimerTag").textContent = `${secs}s`;
        $("qTimerTag").classList.toggle("urgent", secs <= 5);
        $("qProgressFill").style.width = `${pct}%`;
        $("qProgressFill").classList.toggle("urgent", secs <= 5);
      };
      tick();
      UI_TIMER = setInterval(tick, 180);
    } else {
      $("qTimerDot").classList.add("hidden");
      $("qTimerTag").classList.add("hidden");
      const pct = isTurns ? 100 : Math.round((ROOM.roundIdx / ROOM.settings.totalRounds) * 100);
      $("qProgressFill").style.width = `${pct}%`;
      $("qProgressFill").classList.remove("urgent");
    }

    const chip = $("qCatChip");
    chip.textContent = `${cat.icon} ${cat.short}`;
    chip.style.color = cat.color;
    chip.style.borderColor = `${cat.color}66`;
    chip.style.background = `${cat.color}22`;
    $("qTopicChip").textContent = q.topic;
    const dChip = $("qDiffChip");
    dChip.textContent = DIFF_LABELS[q.difficulty] || q.difficulty;
    dChip.className = `diff-chip ${q.difficulty}`;
    $("qText").textContent = q.question;

    const spec = $("qSpectatorNote");
    if (isTurns && !isMyTurn && !isReveal) {
      spec.classList.remove("hidden");
      spec.textContent = `👀 Turno de ${active.avatar} ${active.name} — solo él/ella puede responder esta pregunta.`;
    } else {
      spec.classList.add("hidden");
    }

    const alreadyAnswered = ROOM.answeredIds.includes(PROFILE.playerId) || MY_LOCAL_CHOICE !== null;
    const revealChoices = isReveal && ROOM.reveal ? ROOM.reveal.choices : {};
    const myChoice =
      revealChoices[PROFILE.playerId] ? revealChoices[PROFILE.playerId].idx : MY_LOCAL_CHOICE;

    const optsWrap = $("qOptions");
    optsWrap.innerHTML = "";
    q.options.forEach((optText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "opt-btn";
      btn.disabled = isReveal || !isMyTurn || alreadyAnswered;
      btn.innerHTML = `<span class="opt-letter">${LETTERS[idx]}</span><span></span>`;
      btn.lastChild.textContent = optText;

      if (isReveal) {
        if (idx === q.answer) btn.classList.add("correct");
        else if (idx === myChoice) btn.classList.add("wrong");
        else btn.classList.add("dimmed");
      } else if (alreadyAnswered && idx === myChoice) {
        btn.classList.add("selected");
      }

      if (!btn.disabled) {
        btn.addEventListener("click", () => {
          MY_LOCAL_CHOICE = idx;
          if (IS_HOST) hostRecordAnswer(PROFILE.playerId, idx);
          else {
            sendAction("answer", { idx });
            renderOnlineQuestion();
          }
        });
      }
      optsWrap.appendChild(btn);
    });

    const waitBox = $("qWaitBox");
    const revealBox = $("qRevealBox");

    if (isReveal) {
      waitBox.classList.add("hidden");
      revealBox.classList.remove("hidden");
      const myR = revealChoices[PROFILE.playerId];
      if (isTurns) {
        const activeR = revealChoices[active.id];
        const ok = Boolean(activeR && activeR.isCorrect);
        revealBox.className = "explanation-box " + (ok ? "is-correct" : "is-wrong");
        $("qRevealTitle").textContent = ok
          ? `✅ ¡${active.name} acierta! · ${ROOM.reveal.note}`
          : `❌ ${active.name} falla (era ${LETTERS[q.answer]}) · ${ROOM.reveal.note}`;
      } else {
        const ok = Boolean(myR && myR.isCorrect);
        revealBox.className = "explanation-box " + (ok ? "is-correct" : "is-wrong");
        $("qRevealTitle").textContent = myR
          ? ok
            ? `✅ ¡Correcto! +${myR.points} pts`
            : `❌ Incorrecto — era la ${LETTERS[q.answer]}`
          : `⏱️ Tiempo agotado — era la ${LETTERS[q.answer]}`;
      }
      $("qRevealText").textContent = q.explanation;

      const summary = $("qChoicesSummary");
      summary.classList.remove("hidden");
      const sorted = ROOM.players.slice().sort((a, b) => b.score - a.score);
      summary.innerHTML = sorted
        .map((p) => {
          const ch = revealChoices[p.id];
          let rightTxt = "—";
          let cls = "";
          if (isTurns && p.id !== active.id) {
            rightTxt = `${p.score} pts`;
          } else if (ch) {
            rightTxt = ch.isCorrect ? `✓ ${LETTERS[ch.idx]} (+${ch.points})` : `✗ ${LETTERS[ch.idx]}`;
            cls = ch.isCorrect ? "c-ok" : "c-bad";
          } else {
            rightTxt = "Sin resp.";
            cls = "c-bad";
          }
          return `
            <div class="choice-row">
              <span>${esc(p.avatar)} ${esc(p.name)} <span class="muted">(${p.score})</span></span>
              <span class="c-right ${cls}">${esc(rightTxt)}</span>
            </div>
          `;
        })
        .join("");

      const canAdvance = IS_HOST || (isTurns && isMyTurn);
      const nextBtn = $("btnNextStep");
      nextBtn.classList.toggle("hidden", !canAdvance);
      $("waitNextText").classList.toggle("hidden", canAdvance);
      if (isTurns) {
        const hasWinner = ROOM.reveal && ROOM.reveal.wonIds && ROOM.reveal.wonIds.length > 0;
        nextBtn.textContent = hasWinner ? "Ver podio 🏆" : "Siguiente turno →";
      } else {
        nextBtn.textContent =
          ROOM.roundIdx >= ROOM.settings.totalRounds ? "Ver podio 🏆" : "Siguiente pregunta →";
      }
    } else {
      revealBox.classList.add("hidden");
      if (!isTurns && alreadyAnswered) {
        waitBox.classList.remove("hidden");
        $("qWaitText").textContent = `Respuesta enviada · esperando (${ROOM.answeredIds.length}/${ROOM.players.length})`;
        $("btnHostRevealNow").classList.toggle("hidden", !IS_HOST);
      } else if (!isTurns && IS_HOST && ROOM.answeredIds.length > 0) {
        waitBox.classList.remove("hidden");
        $("qWaitText").textContent = `Respuestas recibidas: ${ROOM.answeredIds.length}/${ROOM.players.length}`;
        $("btnHostRevealNow").classList.remove("hidden");
      } else {
        waitBox.classList.add("hidden");
      }
    }
  }

  function renderOnlineResults() {
    const sorted = ROOM.players.slice().sort((a, b) => b.score - a.score || b.correct - a.correct);
    const medals = ["🥇", "🥈", "🥉"];
    $("resultsBadge").textContent =
      ROOM.mode === "turns" ? "🧀 Partida de Quesitos finalizada" : "⚡ Partida simultánea finalizada";
    $("resultsTitle").textContent = sorted[0]
      ? `¡Victoria para ${sorted[0].avatar} ${sorted[0].name}!`
      : "Partida terminada";
    $("resultsPodium").innerHTML = sorted
      .map((p, idx) => {
        const qCount = BANK.categories.filter((c) => p.quesitos[c.id]).length;
        const sub =
          ROOM.mode === "turns"
            ? `${qCount}/${BANK.categories.length} quesitos · ${p.correct}/${p.answered} aciertos`
            : `${p.correct}/${p.answered} aciertos · racha máx. ${p.bestStreak}`;
        return `
          <div class="podium-row ${idx === 0 ? "first" : ""}">
            <div class="podium-left">
              <span class="podium-rank">${medals[idx] || idx + 1}</span>
              <div>
                <div class="podium-name">${esc(p.avatar)} ${esc(p.name)}</div>
                <div class="podium-sub">${esc(sub)}</div>
              </div>
            </div>
            <span class="podium-score">${p.score} pts</span>
          </div>
        `;
      })
      .join("");

    $("btnRematch").classList.toggle("hidden", !IS_HOST);
  }

  // ---- Modo Solo ----
  function startSoloQuick() {
    if (!BANK) return;
    cleanupNetwork();
    ROOM = null;
    ROOM_CODE = "";
    const selCats = getSelectedCategoriesArray();
    const filterAll = selCats.includes("all");
    const diff = ($("cfgDifficulty") && $("cfgDifficulty").value) || "all";
    let pool = BANK.questions.filter((q) => {
      if (!filterAll && !selCats.includes(q.category)) return false;
      if (diff !== "all" && q.difficulty !== diff) return false;
      return true;
    });
    if (pool.length === 0) pool = BANK.questions;
    const unseen = shuffle(pool.filter((q) => !SOLO_STATS.seen[q.id]));
    const seen = shuffle(pool.filter((q) => SOLO_STATS.seen[q.id]));
    SOLO = {
      mode: "quick",
      queue: unseen.concat(seen).slice(0, Math.min(15, pool.length)),
      index: 0,
      correct: 0,
      streak: 0,
      bestStreak: 0,
      answeredCurrent: false,
      chosenIdx: null,
    };
    renderSoloQuestion();
    showView("question");
  }

  function startSoloQuesitos() {
    if (!BANK) return;
    cleanupNetwork();
    ROOM = null;
    ROOM_CODE = "";
    const { quesitos, quesitoHits } = emptyQuesitos();
    SOLO = {
      mode: "quesitos",
      quesitos,
      quesitoHits,
      usedIds: new Set(),
      currentQ: null,
      correct: 0,
      answered: 0,
      streak: 0,
      bestStreak: 0,
      answeredCurrent: false,
      chosenIdx: null,
      lastOk: false,
    };
    renderSoloWheel();
    showView("wheel");
  }

  function renderSoloWheel() {
    $("wheelHeaderMeta").textContent = `🧀 Quesitos · Modo solo`;
    $("wheelScoreboard").classList.add("hidden");
    $("btnWheelSurprise").classList.remove("hidden");
    renderWheelSvg($("quesitosWheel"), SOLO.quesitos);
    $("wheelTurnTitle").textContent = "Elige tu siguiente quesito";
    $("wheelTurnSub").textContent = "Acierta 2 preguntas de cada categoría para completar la rueda.";

    const grid = $("wheelCatGrid");
    grid.innerHTML = "";
    BANK.categories.forEach((c) => {
      const done = SOLO.quesitos[c.id];
      const hits = SOLO.quesitoHits[c.id] || 0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wheel-cat-btn";
      btn.style.borderLeft = `4px solid ${c.color}`;
      btn.disabled = done;
      btn.innerHTML = `
        <div class="wheel-cat-btn-top">
          <span>${c.icon} ${c.short}</span>
          <span>${done ? "✅" : `${hits}/${QUESITO_TARGET}`}</span>
        </div>
        <span class="wheel-cat-sub">${done ? "Quesito conseguido" : "Pulsa para jugar"}</span>
      `;
      if (!done) {
        btn.addEventListener("click", () => pickSoloCategory(c.id));
      }
      grid.appendChild(btn);
    });
  }

  function pickSoloCategory(catId) {
    const all = BANK.questions.filter((q) => q.category === catId);
    let pool = all.filter((q) => !SOLO.usedIds.has(q.id));
    if (pool.length === 0) pool = all;
    const unseen = shuffle(pool.filter((q) => !SOLO_STATS.seen[q.id]));
    const seen = shuffle(pool.filter((q) => SOLO_STATS.seen[q.id]));
    SOLO.currentQ = unseen.concat(seen)[0];
    SOLO.usedIds.add(SOLO.currentQ.id);
    SOLO.answeredCurrent = false;
    SOLO.chosenIdx = null;
    renderSoloQuestion();
    showView("question");
  }

  function renderSoloQuestion() {
    const q = SOLO.mode === "quesitos" ? SOLO.currentQ : SOLO.queue[SOLO.index];
    if (!q) {
      finishSolo();
      return;
    }
    const cat = CAT_MAP[q.category];
    $("qCounter").textContent =
      SOLO.mode === "quesitos" ? `${cat.icon} ${SOLO.quesitoHits[q.category]}/${QUESITO_TARGET}` : `${SOLO.index + 1} / ${SOLO.queue.length}`;
    $("qScoreTag").textContent = `${SOLO.correct} ✓`;
    $("qTimerDot").classList.add("hidden");
    $("qTimerTag").classList.add("hidden");
    $("qTurnPill").classList.add("hidden");
    $("qSpectatorNote").classList.add("hidden");
    $("qWaitBox").classList.add("hidden");
    $("qChoicesSummary").classList.add("hidden");
    $("waitNextText").classList.add("hidden");

    const pct = SOLO.mode === "quesitos" ? 100 : Math.round((SOLO.index / SOLO.queue.length) * 100);
    $("qProgressFill").style.width = `${pct}%`;
    $("qProgressFill").classList.remove("urgent");

    const mq = $("qMiniQuesitos");
    if (SOLO.mode === "quesitos") {
      mq.classList.remove("hidden");
      mq.innerHTML = BANK.categories
        .map((c) => {
          const done = SOLO.quesitos[c.id];
          const hits = SOLO.quesitoHits[c.id] || 0;
          const st = done ? `style="background:${c.color}"` : "";
          return `<span class="mini-q-pill ${done ? "earned" : ""} ${c.id === q.category ? "current" : ""}" ${st}>${c.icon} ${done ? "✓" : `${hits}/${QUESITO_TARGET}`}</span>`;
        })
        .join("");
    } else {
      mq.classList.add("hidden");
    }

    const chip = $("qCatChip");
    chip.textContent = `${cat.icon} ${cat.short}`;
    chip.style.color = cat.color;
    chip.style.borderColor = `${cat.color}66`;
    chip.style.background = `${cat.color}22`;
    $("qTopicChip").textContent = q.topic;
    const dChip = $("qDiffChip");
    dChip.textContent = DIFF_LABELS[q.difficulty] || q.difficulty;
    dChip.className = `diff-chip ${q.difficulty}`;
    $("qText").textContent = q.question;

    const optsWrap = $("qOptions");
    optsWrap.innerHTML = "";
    q.options.forEach((optText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "opt-btn";
      btn.disabled = SOLO.answeredCurrent;
      btn.innerHTML = `<span class="opt-letter">${LETTERS[idx]}</span><span></span>`;
      btn.lastChild.textContent = optText;
      if (SOLO.answeredCurrent) {
        if (idx === q.answer) btn.classList.add("correct");
        else if (idx === SOLO.chosenIdx) btn.classList.add("wrong");
        else btn.classList.add("dimmed");
      } else {
        btn.addEventListener("click", () => answerSolo(q, idx));
      }
      optsWrap.appendChild(btn);
    });

    const rev = $("qRevealBox");
    if (SOLO.answeredCurrent) {
      rev.classList.remove("hidden");
      rev.className = "explanation-box " + (SOLO.lastOk ? "is-correct" : "is-wrong");
      $("qRevealText").textContent = q.explanation;
      const nextBtn = $("btnNextStep");
      nextBtn.classList.remove("hidden");
      if (SOLO.mode === "quesitos") {
        const allDone = BANK.categories.every((c) => SOLO.quesitos[c.id]);
        nextBtn.textContent = allDone ? "Ver resultado 🏆" : SOLO.lastOk && !SOLO.quesitos[q.category] ? `Siguiente de ${cat.short} →` : "Elegir quesito →";
      } else {
        nextBtn.textContent = SOLO.index >= SOLO.queue.length - 1 ? "Ver resultado →" : "Siguiente →";
      }
    } else {
      rev.classList.add("hidden");
    }
  }

  function answerSolo(q, idx) {
    if (SOLO.answeredCurrent) return;
    SOLO.answeredCurrent = true;
    SOLO.chosenIdx = idx;
    const ok = idx === q.answer;
    SOLO.lastOk = ok;
    SOLO_STATS.answered += 1;
    SOLO_STATS.seen[q.id] = true;
    if (SOLO.mode === "quesitos") SOLO.answered += 1;
    let extra = "";
    if (ok) {
      SOLO.correct += 1;
      SOLO.streak += 1;
      SOLO.bestStreak = Math.max(SOLO.bestStreak, SOLO.streak);
      SOLO_STATS.correct += 1;
      SOLO_STATS.bestStreak = Math.max(SOLO_STATS.bestStreak, SOLO.streak);
      if (SOLO.mode === "quesitos") {
        SOLO.quesitoHits[q.category] = (SOLO.quesitoHits[q.category] || 0) + 1;
        if (SOLO.quesitoHits[q.category] >= QUESITO_TARGET && !SOLO.quesitos[q.category]) {
          SOLO.quesitos[q.category] = true;
          extra = ` · 🧀 ¡Quesito de ${CAT_MAP[q.category].short}!`;
        }
      }
    } else {
      SOLO.streak = 0;
    }
    saveSoloStats();
    $("qRevealTitle").textContent = (ok ? "✅ ¡Correcto!" : `❌ Incorrecto — era la ${LETTERS[q.answer]}`) + extra;
    renderSoloQuestion();
  }

  function advanceSolo() {
    if (!SOLO || !SOLO.answeredCurrent) return;
    if (SOLO.mode === "quesitos") {
      if (BANK.categories.every((c) => SOLO.quesitos[c.id])) {
        finishSolo();
        return;
      }
      if (SOLO.lastOk && !SOLO.quesitos[SOLO.currentQ.category]) {
        pickSoloCategory(SOLO.currentQ.category);
      } else {
        renderSoloWheel();
        showView("wheel");
      }
      return;
    }
    SOLO.index += 1;
    if (SOLO.index >= SOLO.queue.length) finishSolo();
    else {
      SOLO.answeredCurrent = false;
      SOLO.chosenIdx = null;
      renderSoloQuestion();
    }
  }

  function finishSolo() {
    const total = SOLO.mode === "quesitos" ? SOLO.answered : SOLO.queue.length;
    const pct = total > 0 ? Math.round((SOLO.correct / total) * 100) : 0;
    $("resultsBadge").textContent = SOLO.mode === "quesitos" ? "🧀 Quesitos · Modo solo" : "⚡ Partida rápida · Modo solo";
    $("resultsTitle").textContent = SOLO.mode === "quesitos" ? `¡Has completado los ${BANK.categories.length} quesitos!` : `Resultado: ${SOLO.correct}/${total} (${pct}%)`;
    $("resultsPodium").innerHTML = `
      <div class="podium-row first">
        <div class="podium-left">
          <span class="podium-rank">${esc(PROFILE.avatar)}</span>
          <div>
            <div class="podium-name">${esc(PROFILE.name || "Tú")}</div>
            <div class="podium-sub">${SOLO.correct}/${total} aciertos · racha máx. ${SOLO.bestStreak}</div>
          </div>
        </div>
        <span class="podium-score">${pct}%</span>
      </div>
    `;
    $("btnRematch").classList.add("hidden");
    showView("results");
  }

  // ---- Eventos ----
  function bindEvents() {
    $("playerNameInput").value = PROFILE.name;
    renderAvatarPicker();

    const bankSel = $("bankSelector");
    if (bankSel) {
      bankSel.querySelectorAll(".bank-btn").forEach((btn) => {
        btn.addEventListener("click", () => selectBank(btn.dataset.bank));
      });
    }

    $("roomModeGroup").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("roomModeGroup").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        ROOM_MODE_SELECTED = btn.dataset.mode;
        $("simConfigWrap").classList.toggle("hidden", ROOM_MODE_SELECTED === "turns");
      });
    });

    $("btnCreateRoom").addEventListener("click", createRoom);
    $("btnJoinRoom").addEventListener("click", joinRoom);
    $("joinCodeInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") joinRoom();
    });

    $("btnSoloQuick").addEventListener("click", startSoloQuick);
    $("btnSoloQuesitos").addEventListener("click", startSoloQuesitos);

    $("btnHomeTop").addEventListener("click", () => {
      if (ROOM_CODE) leaveRoom();
      else {
        SOLO = null;
        showView("home");
      }
    });

    $("btnShareRoom").addEventListener("click", async () => {
      if (!ROOM_CODE) return;
      const url = `${window.location.origin}${window.location.pathname}?sala=${ROOM_CODE}` + (BROKER_IDX > 0 ? `&b=${BROKER_IDX}` : "");
      if (navigator.share) {
        try {
          await navigator.share({
            title: "Trivial Online",
            text: `¡Únete a mi partida de Trivial! Código: ${ROOM_CODE}`,
            url,
          });
          return;
        } catch (_e) {}
      }
      try {
        await navigator.clipboard.writeText(url);
        showToast("Enlace copiado para pegar en WhatsApp");
      } catch (_e) {
        showToast(`Código: ${ROOM_CODE}`);
      }
    });

    $("btnCopyCode").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(ROOM_CODE);
        showToast(`Código ${ROOM_CODE} copiado`);
      } catch (_e) {
        showToast(`Código: ${ROOM_CODE}`);
      }
    });

    $("btnHostStart").addEventListener("click", hostStartGame);
    $("btnLeaveLobby").addEventListener("click", leaveRoom);

    $("btnWheelExit").addEventListener("click", () => {
      if (ROOM_CODE) leaveRoom();
      else {
        SOLO = null;
        showView("home");
      }
    });

    $("btnWheelSurprise").addEventListener("click", () => {
      if (SOLO && SOLO.mode === "quesitos") {
        const pending = BANK.categories.filter((c) => !SOLO.quesitos[c.id]);
        if (pending.length > 0) pickSoloCategory(pending[Math.floor(Math.random() * pending.length)].id);
        return;
      }
      if (ROOM && ROOM.mode === "turns") {
        const active = ROOM.players[ROOM.turnIdx];
        if (!active || active.id !== PROFILE.playerId) return;
        const pending = BANK.categories.filter((c) => !active.quesitos[c.id]);
        if (pending.length === 0) return;
        const chosen = pending[Math.floor(Math.random() * pending.length)].id;
        if (IS_HOST) hostStartTurnQuestion(chosen);
        else sendAction("pick_cat", { catId: chosen });
      }
    });

    $("btnQuestionExit").addEventListener("click", () => {
      if (SOLO && SOLO.mode === "quesitos") {
        renderSoloWheel();
        showView("wheel");
      } else if (ROOM_CODE) {
        leaveRoom();
      } else {
        SOLO = null;
        showView("home");
      }
    });

    $("btnHostRevealNow").addEventListener("click", () => {
      if (IS_HOST) hostRevealQuestion();
    });

    $("btnNextStep").addEventListener("click", () => {
      if (SOLO) {
        advanceSolo();
        return;
      }
      if (!ROOM) return;
      if (IS_HOST) hostAdvanceFromReveal();
      else if (ROOM.mode === "turns") sendAction("next");
    });

    $("btnRematch").addEventListener("click", () => {
      if (!IS_HOST || !ROOM) return;
      ROOM.players.forEach(resetPlayerScores);
      ROOM.phase = "lobby";
      ROOM.roundIdx = 0;
      ROOM.turnIdx = 0;
      ROOM.questionId = null;
      ROOM.reveal = null;
      ROOM.winnerIds = [];
      publishState();
    });

    $("btnResultsHome").addEventListener("click", () => {
      if (ROOM_CODE) leaveRoom();
      else {
        SOLO = null;
        showView("home");
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && ROOM_CODE && !MANUAL_DISCONNECT) {
        if (!MQTT_CLIENT || !MQTT_CLIENT.isConnected()) {
          tryReconnectCurrent();
        } else if (!IS_HOST) {
          sendAction("ping");
        }
      }
    });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    bindEvents();
    checkInviteUrl();
    await loadBank();
  });
})();
