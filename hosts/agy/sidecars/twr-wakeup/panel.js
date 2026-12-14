(function () {
  const LIST_POLL_MS = 1500;
  const STREAM_POLL_MS = 1000;
  const STATUS_LABELS = {
    running: "运行中",
    done: "已完成",
    failed: "失败",
    cancelled: "已取消",
    stalled: "静默告警",
  };

  const state = {
    view: "list", // "list" | "watch"
    activeConv: "",
    listEtag: "",
    listSeq: 0,
    listController: null,

    watchSessionId: "",
    streamEtag: "",
    streamSeq: 0,
    streamController: null,
    autoFollow: true,
    openDetailKeys: new Set(),
  };

  const el = {
    viewList: document.getElementById("view-list"),
    summaryBadge: document.getElementById("summary-badge"),
    btnRefresh: document.getElementById("btn-refresh"),
    statusBar: document.getElementById("status-bar"),
    memberList: document.getElementById("member-list"),
    emptyState: document.getElementById("empty-state"),

    viewWatch: document.getElementById("view-watch"),
    btnBack: document.getElementById("btn-back"),
    btnWatchRefresh: document.getElementById("btn-watch-refresh"),
    watchTokenBadge: document.getElementById("watch-token-badge"),
    watchTitle: document.getElementById("watch-title"),
    watchBadges: document.getElementById("watch-badges"),
    watchError: document.getElementById("watch-error"),
    watchScroll: document.getElementById("watch-scroll"),
    watchTimeline: document.getElementById("watch-timeline"),
    watchEmpty: document.getElementById("watch-empty"),
    btnScrollBottom: document.getElementById("btn-scroll-bottom"),
  };

  const currentConv = () => {
    try {
      const sid = window.sidecar && typeof window.sidecar.conversationId === "string"
        ? window.sidecar.conversationId.trim()
        : "";
      if (sid) return sid;
    } catch {}
    const fromQuery = new URLSearchParams(window.location.search).get("conversationId");
    return fromQuery ? fromQuery.trim() : "";
  };

  const hostFetch = (url, init) => {
    if (window.sidecar && typeof window.sidecar.fetch === "function") {
      return window.sidecar.fetch.call(window.sidecar, url, init);
    }
    return window.fetch(url, init);
  };

  const setHostTabTitle = (title) => {
    try {
      if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.setTabTitle === "function") {
        window.sidecar.ui.setTabTitle(title);
      }
    } catch {}
  };

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function formatDuration(sec) {
    if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "";
    if (sec < 60) return `${Math.round(sec)}s`;
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return `${m}m${s}s`;
  }

  function formatTime(ts) {
    if (typeof ts !== "number" || !Number.isFinite(ts)) return "";
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatTokens(n) {
    if (typeof n !== "number" || !Number.isFinite(n)) return "";
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  }

  function setBanner(node, message) {
    if (!message) {
      node.hidden = true;
      node.textContent = "";
      return;
    }
    node.hidden = false;
    node.textContent = message;
  }

  function clearListState() {
    el.memberList.replaceChildren();
    el.emptyState.hidden = false;
    el.summaryBadge.textContent = "等待数据";
  }

  function switchToListView() {
    if (state.streamController) {
      state.streamController.abort();
      state.streamController = null;
    }
    state.view = "list";
    state.watchSessionId = "";
    state.streamEtag = "";
    state.openDetailKeys.clear();
    el.watchTimeline.replaceChildren();
    el.viewWatch.hidden = true;
    el.viewList.hidden = false;
    setHostTabTitle(null);
    void refreshMembers({ force: true });
  }

  function enterWatchView(member) {
    const sid = member && member.sessionId ? String(member.sessionId).trim() : "";
    if (!sid) return;
    if (state.streamController) {
      state.streamController.abort();
      state.streamController = null;
    }
    state.view = "watch";
    state.watchSessionId = sid;
    state.streamEtag = "";
    state.autoFollow = true;
    state.openDetailKeys.clear();
    el.viewList.hidden = true;
    el.viewWatch.hidden = false;
    el.btnScrollBottom.hidden = true;
    el.watchTimeline.replaceChildren();
    el.watchEmpty.hidden = false;
    el.watchTitle.textContent = member.title || sid;
    setBanner(el.watchError, "");
    renderWatchBadges(member, null);
    setHostTabTitle(member.title || "TWR 观战");
    void refreshMemberStream({ force: true });
  }

  function renderMembers(members) {
    if (!Array.isArray(members) || members.length === 0) {
      el.memberList.replaceChildren();
      el.emptyState.hidden = false;
      el.summaryBadge.textContent = "0 个成员";
      return;
    }

    el.emptyState.hidden = true;
    const runningCount = members.filter((m) => m && m.status === "running").length;
    el.summaryBadge.textContent = runningCount > 0
      ? `共 ${members.length} · 运行中 ${runningCount}`
      : `共 ${members.length} · 已全部结算`;

    const fragment = document.createDocumentFragment();
    for (const m of members) {
      const isAgy = m.platform === "agy";
      const card = createEl("article", "member-card");
      if (m.sessionId) {
        card.addEventListener("click", () => enterWatchView(m));
      }

      const top = createEl("div", "card-top");
      const titleRow = createEl("div", "card-title-row");
      titleRow.appendChild(createEl("span", "card-title", m.title || m.sessionId || "未命名成员"));
      titleRow.appendChild(createEl("span", `tag platform-${isAgy ? "agy" : "dsh"}`, isAgy ? "AGY" : "DSH"));
      const isManaged = m.mode === "managed" || m.mode === "twr";
      titleRow.appendChild(createEl("span", "tag", isManaged ? "TWR" : "直派"));
      const taskLabel = m.taskId || m.task;
      if (isManaged && taskLabel) {
        const twrLabel = [taskLabel, m.station || m.role, m.unitId || m.reviewId].filter(Boolean).join(" · ");
        titleRow.appendChild(createEl("span", "tag", twrLabel));
      } else if (m.batchId) {
        titleRow.appendChild(createEl("span", "tag", m.batchId));
      }
      top.appendChild(titleRow);

      const statusKey = STATUS_LABELS[m.status] ? m.status : "done";
      top.appendChild(createEl("span", `status-pill status-${statusKey}`, STATUS_LABELS[statusKey] || m.status));
      card.appendChild(top);

      const metaItems = [];
      if (m.model) metaItems.push(`模型: ${m.model}`);
      if (typeof m.stepCount === "number") metaItems.push(`步数: ${m.stepCount}`);
      const dur = formatDuration(m.elapsedSec);
      if (dur) metaItems.push(`耗时: ${dur}`);
      if (metaItems.length > 0) {
        const meta = createEl("div", "meta-line");
        for (const text of metaItems) meta.appendChild(createEl("span", "", text));
        card.appendChild(meta);
      }

      if (m.lastActivity) {
        card.appendChild(createEl("div", "activity-line", `动态：${m.lastActivity}`));
      }
      if (m.error) {
        card.appendChild(createEl("div", "activity-line", `异常：${m.error}`));
      }

      if (m.lastReplyPreview) {
        const rawPreview = String(m.lastReplyPreview);
        const snippet = rawPreview.length > 140 ? rawPreview.slice(0, 140) + "..." : rawPreview;
        card.appendChild(createEl("div", "preview-box", snippet));
      }

      const foot = createEl("div", "card-foot");
      foot.appendChild(createEl("span", "meta-line mono", m.sessionId ? m.sessionId.slice(0, 12) : ""));
      foot.appendChild(createEl("span", "watch-hint", "点击只读实时观战 →"));
      card.appendChild(foot);

      fragment.appendChild(card);
    }

    el.memberList.replaceChildren(fragment);
  }

  function renderWatchBadges(member, usage) {
    el.watchBadges.replaceChildren();
    if (member) {
      const isAgy = member.platform === "agy";
      el.watchBadges.appendChild(createEl("span", `tag platform-${isAgy ? "agy" : "dsh"}`, isAgy ? "AGY" : "DSH"));
      const statusKey = STATUS_LABELS[member.status] ? member.status : "done";
      el.watchBadges.appendChild(createEl("span", `status-pill status-${statusKey}`, STATUS_LABELS[statusKey] || member.status));
      if (member.model) el.watchBadges.appendChild(createEl("span", "tag", member.model));
      if (typeof member.stepCount === "number") el.watchBadges.appendChild(createEl("span", "tag", `步数 ${member.stepCount}`));
    }

    if (usage && typeof usage === "object") {
      let tokText = "";
      if (typeof usage.used === "number") {
        tokText = typeof usage.size === "number" && usage.size > 0
          ? `上下文 ${formatTokens(usage.used)} / ${formatTokens(usage.size)}`
          : `上下文 ${formatTokens(usage.used)}`;
      } else if (typeof usage.inputTokens === "number") {
        const cachePart = usage.cacheReadTokens ? ` (缓存 ${formatTokens(usage.cacheReadTokens)})` : "";
        tokText = `输入 ${formatTokens(usage.inputTokens)}${cachePart} · 输出 ${formatTokens(usage.outputTokens || 0)}`;
      }
      if (tokText) {
        el.watchTokenBadge.hidden = false;
        el.watchTokenBadge.textContent = tokText;
        return;
      }
    }
    el.watchTokenBadge.hidden = true;
    el.watchTokenBadge.textContent = "";
  }

  function renderMemberStream(data) {
    const member = data.member || null;
    if (member) {
      el.watchTitle.textContent = member.title || member.sessionId || "TWR 观战";
      setHostTabTitle(member.title || "TWR 观战");
    }
    renderWatchBadges(member, data.usage || null);

    const events = Array.isArray(data.events) ? data.events : [];
    if (events.length === 0) {
      el.watchTimeline.replaceChildren();
      el.watchEmpty.hidden = false;
      return;
    }

    el.watchEmpty.hidden = true;
    const wasNearBottom = state.autoFollow
      || (el.watchScroll.scrollHeight - el.watchScroll.scrollTop - el.watchScroll.clientHeight <= 40);

    const frag = document.createDocumentFragment();
    events.forEach((ev, idx) => {
      const detailKey = `${state.watchSessionId}:${idx}:${ev.kind}:${ev.name || ""}`;
      if (ev.kind === "prompt" || ev.kind === "thought") {
        const box = createEl("div", "tl-item");
        const details = document.createElement("details");
        details.className = "tl-details";
        if (state.openDetailKeys.has(detailKey)) details.open = true;
        details.addEventListener("toggle", () => {
          if (details.open) state.openDetailKeys.add(detailKey);
          else state.openDetailKeys.delete(detailKey);
        });
        const summary = document.createElement("summary");
        summary.appendChild(createEl("span", "tl-role", ev.kind === "prompt" ? "▸ 下发指令（点击展开）" : "▸ 思考过程（点击展开）"));
        summary.appendChild(createEl("span", "", formatTime(ev.ts)));
        details.appendChild(summary);
        details.appendChild(createEl("div", "tl-body", ev.text || ""));
        box.appendChild(details);
        frag.appendChild(box);
        return;
      }

      if (ev.kind === "tool") {
        const box = createEl("div", "tl-item");
        const details = document.createElement("details");
        details.className = "tl-details";
        if (state.openDetailKeys.has(detailKey)) details.open = true;
        details.addEventListener("toggle", () => {
          if (details.open) state.openDetailKeys.add(detailKey);
          else state.openDetailKeys.delete(detailKey);
        });
        const summary = document.createElement("summary");
        summary.appendChild(createEl("span", "tl-role", `⚙ 工具：${ev.name || "tool"} (${ev.status || "done"})`));
        summary.appendChild(createEl("span", "", formatTime(ev.ts)));
        details.appendChild(summary);
        if (ev.input) {
          details.appendChild(createEl("div", "tl-sub-label", "参数"));
          details.appendChild(createEl("pre", "tl-pre", ev.input));
        }
        if (ev.output) {
          details.appendChild(createEl("div", "tl-sub-label", "输出"));
          details.appendChild(createEl("pre", "tl-pre", ev.output));
        }
        box.appendChild(details);
        frag.appendChild(box);
        return;
      }

      if (ev.kind === "assistant") {
        const box = createEl("div", "tl-item tl-assistant");
        const head = createEl("div", "tl-head");
        head.appendChild(createEl("span", "tl-role", "模型回复"));
        head.appendChild(createEl("span", "", formatTime(ev.ts)));
        box.appendChild(head);
        box.appendChild(createEl("div", "tl-body", ev.text || ""));
        frag.appendChild(box);
        return;
      }

      if (ev.kind === "error") {
        const box = createEl("div", "tl-item tl-error");
        const head = createEl("div", "tl-head");
        head.appendChild(createEl("span", "tl-role", "异常"));
        head.appendChild(createEl("span", "", formatTime(ev.ts)));
        box.appendChild(head);
        box.appendChild(createEl("div", "tl-body", ev.text || ""));
        frag.appendChild(box);
        return;
      }

      frag.appendChild(createEl("div", "tl-item tl-status", ev.text || ""));
    });

    el.watchTimeline.replaceChildren(frag);
    if (wasNearBottom && state.autoFollow) {
      el.watchScroll.scrollTop = el.watchScroll.scrollHeight;
      el.btnScrollBottom.hidden = true;
    }
  }

  function handleConversationChange(conv) {
    if (conv === state.activeConv) return;
    if (state.listController) {
      state.listController.abort();
      state.listController = null;
    }
    if (state.streamController) {
      state.streamController.abort();
      state.streamController = null;
    }
    state.activeConv = conv;
    state.listEtag = "";
    state.streamEtag = "";
    state.watchSessionId = "";
    state.openDetailKeys.clear();
    if (state.view === "watch") {
      el.viewWatch.hidden = true;
      el.viewList.hidden = false;
      state.view = "list";
      setHostTabTitle(null);
    }
    clearListState();
  }

  async function refreshMembers({ force = false } = {}) {
    const conv = currentConv();
    handleConversationChange(conv);

    if (!conv) {
      setBanner(el.statusBar, "");
      el.memberList.replaceChildren();
      el.emptyState.hidden = false;
      el.summaryBadge.textContent = "未关联主会话";
      return;
    }

    if (force && state.listController) {
      state.listController.abort();
      state.listController = null;
      state.listEtag = "";
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    state.listController = controller;
    const seq = ++state.listSeq;

    try {
      const qs = new URLSearchParams({ conversationId: conv });
      if (state.listEtag) qs.set("etag", state.listEtag);
      const res = await hostFetch(`/api/twr/members?${qs.toString()}`, {
        method: "GET",
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== state.listSeq || conv !== state.activeConv || currentConv() !== state.activeConv) return;
      setBanner(el.statusBar, "");
      if (data.etag) state.listEtag = data.etag;
      if (data.unchanged) return;
      renderMembers(Array.isArray(data.members) ? data.members : []);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (seq !== state.listSeq || conv !== state.activeConv) return;
      setBanner(el.statusBar, `刷新成员列表失败：${String(err && err.message ? err.message : err)}`);
    } finally {
      if (state.listController === controller) state.listController = null;
    }
  }

  async function refreshMemberStream({ force = false } = {}) {
    const conv = currentConv();
    handleConversationChange(conv);
    if (state.view !== "watch" || !state.watchSessionId || !conv) return;

    if (force && state.streamController) {
      state.streamController.abort();
      state.streamController = null;
      state.streamEtag = "";
    }

    const sid = state.watchSessionId;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    state.streamController = controller;
    const seq = ++state.streamSeq;

    try {
      const qs = new URLSearchParams({ conversationId: conv, sessionId: sid });
      if (state.streamEtag) qs.set("etag", state.streamEtag);
      const res = await hostFetch(`/api/twr/member-stream?${qs.toString()}`, {
        method: "GET",
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (
        seq !== state.streamSeq
        || state.view !== "watch"
        || sid !== state.watchSessionId
        || conv !== state.activeConv
        || currentConv() !== state.activeConv
      ) {
        return;
      }
      if (data.ok === false) {
        setBanner(el.watchError, data.message || "无法读取成员观测流");
        return;
      }
      setBanner(el.watchError, "");
      if (data.etag) state.streamEtag = data.etag;
      if (data.unchanged) return;
      renderMemberStream(data);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (seq !== state.streamSeq || state.view !== "watch" || sid !== state.watchSessionId) return;
      setBanner(el.watchError, `拉取实时流失败：${String(err && err.message ? err.message : err)}`);
    } finally {
      if (state.streamController === controller) state.streamController = null;
    }
  }

  el.watchScroll.addEventListener("scroll", () => {
    const dist = el.watchScroll.scrollHeight - el.watchScroll.scrollTop - el.watchScroll.clientHeight;
    const nearBottom = dist <= 40;
    state.autoFollow = nearBottom;
    el.btnScrollBottom.hidden = nearBottom;
  });

  el.btnScrollBottom.addEventListener("click", () => {
    state.autoFollow = true;
    el.watchScroll.scrollTop = el.watchScroll.scrollHeight;
    el.btnScrollBottom.hidden = true;
  });

  el.btnRefresh.addEventListener("click", () => {
    void refreshMembers({ force: true });
  });

  el.btnBack.addEventListener("click", () => {
    switchToListView();
  });

  el.btnWatchRefresh.addEventListener("click", () => {
    void refreshMemberStream({ force: true });
  });

  void refreshMembers({ force: true });
  setInterval(() => {
    if (state.view === "list") void refreshMembers();
  }, LIST_POLL_MS);
  setInterval(() => {
    if (state.view === "watch") void refreshMemberStream();
  }, STREAM_POLL_MS);
})();
