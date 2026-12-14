// badge.js — DSH Web client bundle：子代理模型席位徽标、6 工位 stations 配置页与 @ 工位快捷候选。
// 文件本身是宿主加载的 CJS 工厂产物；React 由宿主模块空间提供。
var factory = function (require) {
  var controls
  try { controls = require("@deepseek-ai/dsh-client-ui-primitives") } catch (error) { controls = {} }
  var Input = controls.Input || "input"
  var Button = controls.Button || "button"
  var BADGE_SLOT = "conversation.input.right"
  var SETTINGS_SLOT = "plugins.bundle.config"
  var SETTINGS_NS = "team-work-dsh"
  var STATION_ORDER = ["scout", "architect", "builder", "reviewer", "expert", "default"]
  var TRIGGER_STATIONS = ["scout", "architect", "builder", "reviewer", "expert"]
  var STATION_TEXT = {
    scout: "探索工位：只读源码检索、资料核查与前置调研。",
    architect: "设计工位：架构划分、数据结构与接口契约设计。",
    builder: "实施工位：编码实现、模块集成与本地自测验证。",
    reviewer: "审查工位：独立非作者视角核验规范与设计对齐度（P0/P1/P2 分级）。",
    expert: "专家工位：高风险设计、并发/安全边界裁决与技术收口。",
    default: "兜底工位：供 scout/architect/builder 在未单独配置时继承（reviewer/expert 独立提示覆盖）。",
  }
  var STATION_TRIGGER_TEXT = {
    scout: "探索工位：只读检索与资料核查。",
    architect: "设计工位：方案设计与接口规划。",
    builder: "实施工位：代码实现与测试验证。",
    reviewer: "审查工位：独立代码/方案审查。",
    expert: "专家工位：关键难点技术裁决。",
  }
  var SETTINGS_CSS = [
    ".tw-settings-body{container-type:inline-size;font-family:inherit}",
    ".tw-settings-overview{margin:0;padding:12px 0;color:var(--dsw-alias-label-tertiary,#81858c);font-size:12px;line-height:18px}",
    ".tw-settings-tier{display:flex;flex-direction:column;gap:10px;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2,#e1e5ee)}",
    ".tw-settings-tier-head{display:flex;flex-direction:column;gap:3px}",
    ".tw-settings-tier-name{margin:0;color:var(--dsw-alias-label-primary,#0f1115);font-size:13px;font-weight:500;line-height:20px}",
    ".tw-settings-hint{margin:0;color:var(--dsw-alias-label-tertiary,#81858c);font-size:12px;line-height:18px}",
    ".tw-settings-candidate{display:flex;flex-direction:column;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#e1e5ee);border-radius:8px;background:var(--dsw-alias-bg-layer-3,#fff)}",
    ".tw-settings-candidate-head{display:flex;align-items:center;gap:8px}",
    ".tw-settings-candidate-name{flex:1;color:var(--dsw-alias-label-secondary,#5f636b);font-size:12px;font-weight:500;line-height:18px}",
    ".tw-settings-fields{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}",
    ".tw-settings-field{display:flex;flex-direction:column;gap:6px;min-width:0;color:var(--dsw-alias-label-primary,#0f1115);font-size:13px;font-weight:500;line-height:20px}",
    ".tw-settings-input{width:100%;min-width:0}",
    ".tw-settings-add{align-self:flex-start}",
    ".tw-settings-message{margin:0;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-3,#fff);font-size:12px;line-height:18px}",
    ".tw-settings-status{color:var(--dsw-alias-label-tertiary,#81858c)}",
    ".tw-settings-warning{color:var(--dsw-alias-state-warn-primary,#9a6700)}",
    ".tw-settings-error{color:var(--dsw-alias-state-error-primary,#b42318)}",
    ".tw-settings-success{color:var(--dsw-alias-state-success-primary,#067647)}",
    ".tw-settings-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 0 4px;border-top:1px solid var(--dsw-alias-border-l2,#e1e5ee)}",
    "@container (max-width:460px){.tw-settings-fields{grid-template-columns:minmax(0,1fr)}}",
  ].join("")
  var inject = {}

  function getService(ctx, name) {
    try {
      if (ctx && typeof ctx.get === "function") return ctx.get(name)
      return ctx && ctx[name]
    } catch (_err) {
      return undefined
    }
  }

  function warn(ctx, message) {
    var logger = getService(ctx, "logger")
    if (logger && typeof logger.warn === "function") {
      logger.warn("team-work-dsh: " + message)
    }
  }

  function apply(ctx) {
    var disposers = []
    function feature(names, install) {
      if (typeof ctx.inject === "function") {
        var fiber = ctx.inject(names, function (child) { return install(child) })
        disposers.push(function () { return fiber.dispose() })
      } else if (names.every(function (name) { return !!getService(ctx, name) })) {
        disposers.push(install(ctx))
      }
    }
    feature(["inputTriggers"], registerStationTriggers)
    var React
    try { React = require("react") } catch (error) {
      warn(ctx, "react 不可解析，Web 扩展停用")
      return cleanup
    }
    feature(["slots", "sessions"], function (child) { return registerBadge(child, React) })
    feature(["slots", "configForms"], function (child) { return registerStationSettings(child, React) })
    return cleanup
    function cleanup() {
      return Promise.all(disposers.splice(0).map(function (dispose) { if (typeof dispose === "function") return dispose() }))
    }
  }

  function registerStationTriggers(ctx) {
    var inputTriggers = getService(ctx, "inputTriggers")
    if (!inputTriggers || typeof inputTriggers.registerSource !== "function") {
      warn(ctx, "inputTriggers 不可用，跳过 @ 工位候选")
      return
    }
    try {
      return inputTriggers.registerSource({
        trigger: "@",
        name: "tw-station",
        order: 100,
        candidates: function (_session, req) {
          var query = String((req && req.query) || "").toLowerCase()
          return Promise.resolve(
            TRIGGER_STATIONS
              .filter(function (station) { return query === "" || station.indexOf(query) === 0 })
              .map(function (station) {
                return { name: station, description: STATION_TRIGGER_TEXT[station] }
              })
          )
        },
        onPick: function (pick) {
          var name = pick && pick.candidate && pick.candidate.name
          if (TRIGGER_STATIONS.indexOf(name) < 0) return { text: "" }
          return {
            insert: {
              source: "tw-station",
              ref: "@" + name,
              label: name,
              appearance: "session",
              clipboardText: "@" + name,
            },
          }
        },
        codec: {
          clipboardText: function (ref) { return ref },
          serialize: function (ref) {
            var station = String(ref).replace(/^@/, "")
            var forms = getService(ctx, "configForms")
            var form = forms && forms.get(SETTINGS_NS)
            var snapshot = form && form.getSnapshot()
            var stations = snapshot && snapshot.value && snapshot.value.stations
            var raw = stations && (stations[station] || (station !== "reviewer" && station !== "expert" ? stations.default : null))
            var candidate = Array.isArray(raw) ? raw[0] : raw
            if (snapshot?.status !== "ready" || !candidate?.provider || !candidate?.model) {
              return Promise.resolve("[委派 " + ref + "] unresolved：当前 profile 的该工位未配置完整 provider/model；请在插件配置页配置 stations 后再委派。")
            }
            var params = { provider: candidate.provider, model: candidate.model }
            if (candidate.effort) params.reasoning_effort = candidate.effort
            return Promise.resolve("[委派 " + ref + "] 请通过原生 subagent 工具使用精确参数 " + JSON.stringify(params) + " 执行只读/辅助探索；正式包编排请使用 tw-unit 与 tw-dispatch。")
          },
        },
        lexicon: function () { return TRIGGER_STATIONS.slice() },
      })
    } catch (error) {
      warn(ctx, "@ 工位候选注册失败：" + String(error?.message ?? error))
    }
  }

  function registerBadge(ctx, React) {
    try {
      var sessions = getService(ctx, "sessions")
      var slots = getService(ctx, "slots")
      return slots.inject(BADGE_SLOT, function () {
        return slots.register({
          name: BADGE_SLOT,
          id: "tw-subagent-model-badge",
          order: 20,
          inject: function (sessionId) {
            return {
              sessionId: sessionId,
              addressed: !!(sessions && sessions.subagentAddress && sessions.subagentAddress(sessionId) !== undefined),
            }
          },
        }, function SubagentModelBadge(props) {
          var h = React.createElement
          var useSessionHook = props && typeof props.useSession === "function" ? props.useSession : null
          var useProjectionHook = props && typeof props.useProjection === "function" ? props.useProjection : null
          var session = props && props.session
          var address = useSessionHook
            ? useSessionHook(function (s) { return s && s.subagent ? s.subagent.address : null })
            : (session && session.subagent && session.subagent.address)
          var running = useSessionHook
            ? useSessionHook(function (s) { return s ? s.running : undefined })
            : (session && session.running)
          var isSubagent = !!address || !!(props && props.addressed)
          var projected = useProjectionHook
            ? normalizeSelection(useProjectionHook("modelSelection", function (snap) { return snap && (snap.lastUsed ?? snap.next) }))
            : null
          var selected = useSessionModel(React, ctx, isSubagent ? props.sessionId : null, running)
          var current = isSubagent ? (modelFromSession(session) || projected || selected) : null
          if (!current) return null
          var label = current.provider + "/" + current.model + (current.reasoningEffort ? " · 推理 " + current.reasoningEffort : "")
          return h("span", {
            "data-tw-badge": "subagent-model",
            title: label,
            style: { fontSize: "12px", opacity: 0.75, padding: "0 4px" },
          }, label)
        })
      })
    } catch (error) {
      warn(ctx, "徽标注册失败：" + String(error?.message ?? error))
    }
  }

  function registerStationSettings(ctx, React) {
    var forms = getService(ctx, "configForms")
    var slots = getService(ctx, "slots")
    function register() {
      var form = forms.get(SETTINGS_NS)
      return slots.inject(SETTINGS_SLOT, function () {
        return slots.register({
          name: SETTINGS_SLOT,
          key: "team-work-runtime",
          id: "team-work-dsh-stations",
          inject: function () { return { form: form } },
        }, function StationSettings(props) {
          return renderStationSettings(ctx, React, props)
        })
      })
    }
    if (typeof ctx.effect === "function") {
      return ctx.effect(function () { return forms.whileServed([SETTINGS_NS], register) }, "team-work 工位花名册")
    }
    return forms.whileServed([SETTINGS_NS], register)
  }

  function computeCoverageAlert(stations) {
    var missing = []
    if (!Array.isArray(stations.reviewer) || stations.reviewer.length === 0) missing.push("reviewer")
    if (!Array.isArray(stations.expert) || stations.expert.length === 0) missing.push("expert")
    var distinct = {}
    TRIGGER_STATIONS.forEach(function (key) {
      ;(stations[key] || []).forEach(function (cand) {
        if (cand.provider && cand.model) distinct[cand.provider + "/" + cand.model] = true
      })
    })
    var count = Object.keys(distinct).length
    if (missing.length === 0 && count >= 3) return null
    return {
      code: "station_coverage_weak",
      message: "建议为团队配置至少 3 个区分模型并显式填好 reviewer 与 expert 工位（当前缺显式工位：" + (missing.join(", ") || "无") + "，可区分模型数：" + count + "）。",
    }
  }

  function renderStationSettings(ctx, React, props) {
    var h = React.createElement
    var form = props && props.form
    var snapshot = useSettingsSnapshot(React, form)
    var editorState = React.useState(function () {
      return { draft: normalizeStations(snapshot.value?.stations), revision: snapshot.revision, dirty: false }
    })
    var editor = editorState[0]
    var setEditor = editorState[1]
    React.useEffect(function () {
      setEditor(function (previous) {
        if (previous.dirty) return previous
        return { draft: normalizeStations(snapshot.value?.stations), revision: snapshot.revision, dirty: false }
      })
    }, [snapshot.revision, snapshot.status, snapshot.value])
    var draft = editor.draft
    var catalog = useModelCatalog(React, ctx)
    var errorState = React.useState("")
    var error = errorState[0]
    var setError = errorState[1]
    var noticeState = React.useState("")
    var notice = noticeState[0]
    var setNotice = noticeState[1]
    var savingState = React.useState(false)
    var saving = savingState[0]
    var setSaving = savingState[1]

    function edit(change) {
      setEditor(function (previous) {
        var next = cloneStations(previous.draft)
        change(next)
        return { draft: next, revision: previous.revision, dirty: true }
      })
      setError("")
      setNotice("")
    }
    function updateCandidate(station, index, field, value) {
      edit(function (next) { next[station][index][field] = value })
    }
    function addCandidate(station) {
      edit(function (next) { next[station].push(blankCandidate()) })
    }
    function removeCandidate(station, index) {
      edit(function (next) { next[station].splice(index, 1) })
    }
    function reload() {
      setEditor({ draft: normalizeStations(snapshot.value?.stations), revision: snapshot.revision, dirty: false })
      setError("")
      setNotice("")
    }
    async function save() {
      if (saving) return
      var serialized = serializeStations(draft)
      var reason = validateForSave(serialized, catalog)
      if (reason) { setError(reason); setNotice(""); return }
      if (!form || snapshot.status !== "ready" || snapshot.writable !== true || editor.revision === undefined) {
        setError("当前 profile 配置不可写或尚未读取版本，无法保存。")
        return
      }
      setSaving(true)
      setNotice("")
      try {
        var freshReason = validateForSave(serialized, await readModelCatalog(ctx))
        if (freshReason) { setError(freshReason + " 草稿已保留。"); return }
        var accepted = await form.mutate([{ op: "set", path: ["stations"], value: serialized }], editor.revision)
        var confirmed = form.getSnapshot()
        var confirmedStations = serializeStations(normalizeStations(confirmed?.value?.stations))
        if (accepted !== true || confirmed?.status !== "ready" || !sameJson(confirmedStations, serialized)) {
          setError("保存未被宿主确认，或配置已被其他页面更新；草稿已保留。请核对当前 profile 后重新载入。")
          return
        }
        setEditor({ draft: normalizeStations(confirmed.value.stations), revision: confirmed.revision, dirty: false })
        setError("")
        setNotice("stations 花名册已保存并热生效；新派发的包将立即按当前工位解析。")
      } catch (saveError) {
        setError("保存失败，草稿已保留：" + String(saveError?.message ?? saveError))
      } finally { setSaving(false) }
    }
    var conflict = editor.dirty && editor.revision !== snapshot.revision
    var serializedDraft = serializeStations(draft)
    var saveReason = validateForSave(serializedDraft, catalog)
    var coverageAlert = computeCoverageAlert(serializedDraft)

    return h("div", { "data-tw-settings": "stations", className: "tw-settings-body" },
      h("style", { "data-tw-settings-style": "stations" }, SETTINGS_CSS),
      h("p", { className: "tw-settings-overview" }, "当前 DSH profile 所有项目共用 6 工位花名册（stations）：scout / architect / builder / reviewer / expert / default。Provider 和模型必填（禁止填写保留名 agy），推理等级与家族标识可选。"),
      snapshot.status !== "ready" ? h("p", { role: "status" }, "正在读取 profile 配置…") : null,
      catalog.status === "loading" || catalog.modelStatus === "loading" ? h("p", { role: "status" }, "正在读取 Provider 和模型目录…") : null,
      catalog.error || catalog.modelError ? h("p", { role: "alert", className: "tw-settings-message tw-settings-error" }, "目录读取失败：" + (catalog.error || catalog.modelError)) : null,
      coverageAlert ? h("p", { role: "status", "data-tw-alert": coverageAlert.code, className: "tw-settings-message tw-settings-warning" }, coverageAlert.message) : null,
      saveReason ? h("p", { role: "status", className: "tw-settings-hint tw-settings-warning" }, saveReason) : null,
      conflict ? h("p", { role: "alert", className: "tw-settings-message tw-settings-warning" }, "配置已被其他页面更新；本地草稿与开始编辑时的版本已保留。") : null,
      STATION_ORDER.map(function (station) { return renderStation(React, station, draft[station], catalog, updateCandidate, addCandidate, removeCandidate) }),
      error ? h("p", { role: "alert", className: "tw-settings-message tw-settings-error" }, error) : null,
      notice ? h("p", { role: "status", className: "tw-settings-message tw-settings-success" }, notice) : null,
      h("div", { className: "tw-settings-footer" },
        h(Button, { type: "button", className: "tw-settings-button", "data-tw-action": "reload-stations", onClick: reload, disabled: saving }, "重新载入（放弃草稿）"),
        h(Button, { type: "button", variant: "primary", className: "tw-settings-button tw-settings-save", "data-tw-action": "save-stations", onClick: save, disabled: saving || snapshot.status !== "ready" || snapshot.writable !== true || !!saveReason }, saving ? "保存中…" : "保存")
      )
    )
  }

  function renderStation(React, station, candidates, catalog, updateCandidate, addCandidate, removeCandidate) {
    var h = React.createElement
    var rows = Array.isArray(candidates) ? candidates : []
    return h("section", {
      key: station,
      "data-tw-station": station,
      className: "tw-settings-tier",
    },
    h("div", { className: "tw-settings-tier-head" },
      h("h3", { className: "tw-settings-tier-name" }, station),
      h("p", { className: "tw-settings-hint" }, STATION_TEXT[station])
    ),
    rows.map(function (candidate, index) {
      return renderCandidate(React, station, index, candidate, catalog, updateCandidate, removeCandidate)
    }),
    rows.length === 0 ? h("p", { className: "tw-settings-hint" }, "尚未单独配置该工位，可点击下方按钮添加候选。") : null,
    h(Button, {
      type: "button",
      className: "tw-settings-button tw-settings-add",
      "data-tw-action": "add-candidate",
      onClick: function () { addCandidate(station) },
    }, "新增候选"))
  }

  function renderCandidate(React, station, index, candidate, catalog, updateCandidate, removeCandidate) {
    var h = React.createElement
    var providerId = listId("providers", station, index)
    var modelId = listId("models", station, index)
    var effortId = listId("efforts", station, index)
    var activeProviders = catalog.providers.filter(function (provider) { return provider.active === true })
    var models = modelsFor(catalog, candidate.provider)
    var efforts = effortsFor(catalog, candidate.provider, candidate.model)
    var warning = candidateValidationError(catalog, candidate, "当前候选")
    return h("div", {
      key: station + "-" + index,
      "data-tw-candidate": station + "-" + index,
      className: "tw-settings-candidate",
    },
    h("div", { className: "tw-settings-candidate-head" },
      h("span", { className: "tw-settings-candidate-name" }, "候选 " + (index + 1)),
      h(Button, {
        type: "button",
        className: "tw-settings-button tw-settings-remove",
        "data-tw-action": "remove-candidate",
        onClick: function () { removeCandidate(station, index) },
      }, "删除")
    ),
    h("div", { className: "tw-settings-fields" },
    h("label", { className: "tw-settings-field" }, "Provider（必填，禁 agy）",
      h(Input, {
        className: "tw-settings-input",
        value: candidate.provider,
        list: providerId,
        onChange: function (event) { updateCandidate(station, index, "provider", event.target.value) },
      }),
      h("datalist", { id: providerId }, activeProviders.map(function (provider) {
        return h("option", { key: provider.provider, value: provider.provider }, provider.displayName || provider.provider)
      }))),
    h("label", { className: "tw-settings-field" }, "模型（必填）",
      h(Input, {
        className: "tw-settings-input",
        value: candidate.model,
        list: modelId,
        onChange: function (event) { updateCandidate(station, index, "model", event.target.value) },
      }),
      h("datalist", { id: modelId }, models.map(function (model) {
        return h("option", { key: model.id, value: model.id }, model.name || model.id)
      }))),
    h("label", { className: "tw-settings-field" }, "推理等级（可选）",
      h(Input, {
        className: "tw-settings-input",
        value: candidate.effort,
        list: effortId,
        onChange: function (event) { updateCandidate(station, index, "effort", event.target.value) },
      }),
      h("datalist", { id: effortId }, efforts.map(function (effort) {
        return h("option", { key: effort.id, value: effort.id }, effort.name || effort.id)
      }))),
    h("label", { className: "tw-settings-field" }, "家族（可选）",
      h(Input, {
        className: "tw-settings-input",
        value: candidate.family || "",
        onChange: function (event) { updateCandidate(station, index, "family", event.target.value) },
      }))
    ),
    warning ? h("p", { className: "tw-settings-hint tw-settings-warning" }, warning) : null)
  }

  function useSettingsSnapshot(React, scope) {
    var state = React.useState(function () {
      return scope && typeof scope.getSnapshot === "function" ? scope.getSnapshot() : { status: "unavailable", writable: false }
    })
    var snapshot = state[0]
    var setSnapshot = state[1]
    React.useEffect(function () {
      if (!scope || typeof scope.getSnapshot !== "function") return
      var sync = function () { setSnapshot(scope.getSnapshot()) }
      sync()
      return typeof scope.subscribe === "function" ? scope.subscribe(sync) : undefined
    }, [scope])
    return snapshot
  }

  async function readModelCatalog(ctx) {
    var llm = getService(ctx, "remote.llm")
    if (!llm || typeof llm.listProviders !== "function") throw new Error("Provider 列表接口不可用")
    var providerValue = unwrapRpc(await llm.listProviders())
    var ready = {
      status: "ready",
      providers: (Array.isArray(providerValue) ? providerValue : []).map(function (entry) {
        return { provider: entry.id, displayName: entry.name, active: true }
      }),
      groups: [], failures: [], error: "", modelStatus: "error", modelError: "",
    }
    try {
      var models = getService(ctx, "remote.models")
      var response
      if (typeof models?.catalog === "function") {
        response = await models.catalog()
      } else {
        var session = getService(ctx, "remote.session")
        if (typeof session?.modelCatalog !== "function") throw new Error("模型目录接口不可用")
        response = await session.modelCatalog()
      }
      var modelValue = unwrapRpc(response)
      return { ...ready, groups: Array.isArray(modelValue.groups) ? modelValue.groups : [], failures: Array.isArray(modelValue.failures) ? modelValue.failures : [], modelStatus: "ready" }
    } catch (error) {
      return { ...ready, modelError: String(error?.message ?? error) }
    }
  }

  function useModelCatalog(React, ctx) {
    var state = React.useState({ status: "loading", providers: [], groups: [], failures: [], error: "", modelStatus: "loading", modelError: "" })
    var catalog = state[0]
    var setCatalog = state[1]
    React.useEffect(function () {
      var cancelled = false
      readModelCatalog(ctx).then(function (current) { if (!cancelled) setCatalog(current) }).catch(function (error) {
        if (!cancelled) setCatalog({ status: "error", providers: [], groups: [], failures: [], error: String(error?.message ?? error), modelStatus: "error", modelError: "未读取 Provider，无法确认模型目录" })
      })
      return function () { cancelled = true }
    }, [ctx])
    return catalog
  }

  function unwrapRpc(response) {
    var result = response && (response.result || response)
    if (result && result.ok === false) throw new Error(result.error?.message || result.message || "请求被拒绝")
    return result && result.value !== undefined ? result.value : (result || {})
  }

  function blankCandidate() {
    return { provider: "", model: "", effort: "", family: "" }
  }

  function normalizeCandidate(value) {
    var source = value && typeof value === "object" && !Array.isArray(value) ? value : {}
    var candidate = {
      provider: typeof source.provider === "string" ? source.provider : "",
      model: typeof source.model === "string" ? source.model : "",
      effort: typeof source.effort === "string" ? source.effort : "",
      family: typeof source.family === "string" ? source.family : "",
    }
    return candidate
  }

  function normalizeStations(value) {
    var source = value && typeof value === "object" && !Array.isArray(value) ? value : {}
    var normalized = {}
    STATION_ORDER.forEach(function (station) {
      var raw = source[station]
      var rows = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? [raw] : [])
      normalized[station] = rows.map(normalizeCandidate)
    })
    return normalized
  }

  function cloneStations(value) {
    var cloned = {}
    STATION_ORDER.forEach(function (station) {
      cloned[station] = (Array.isArray(value && value[station]) ? value[station] : []).map(function (candidate) {
        return { ...candidate }
      })
    })
    return cloned
  }

  function serializeStations(value) {
    var serialized = {}
    STATION_ORDER.forEach(function (station) {
      var rows = (Array.isArray(value && value[station]) ? value[station] : []).map(function (candidate) {
        var next = {
          provider: String(candidate.provider || "").trim(),
          model: String(candidate.model || "").trim(),
        }
        var effort = String(candidate.effort || "").trim()
        if (effort) next.effort = effort
        var family = String(candidate.family || "").trim()
        if (family) next.family = family
        return next
      })
      if (rows.length > 0) serialized[station] = rows
    })
    return serialized
  }

  function sameJson(left, right) {
    return JSON.stringify(left) === JSON.stringify(right)
  }

  function validateForSave(stations, catalog) {
    for (var stationIndex = 0; stationIndex < STATION_ORDER.length; stationIndex += 1) {
      var station = STATION_ORDER[stationIndex]
      var candidates = stations[station]
      if (!candidates) continue
      if (!Array.isArray(candidates) || candidates.length === 0) return station + " 候选数组不能为空。"
      for (var index = 0; index < candidates.length; index += 1) {
        var candidate = candidates[index]
        var label = station + " 第 " + (index + 1) + " 个候选"
        var reason = candidateValidationError(catalog, candidate, label)
        if (reason) return reason
      }
    }
    return null
  }

  function modelsFor(catalog, provider) {
    var group = catalog.groups.find(function (item) { return item.id === provider })
    return group && Array.isArray(group.models) ? group.models : []
  }

  function modelFor(catalog, provider, model) {
    return modelsFor(catalog, provider).find(function (item) { return item.id === model })
  }

  function effortsFor(catalog, provider, model) {
    var item = modelFor(catalog, provider, model)
    return item && item.reasoning && Array.isArray(item.reasoning.efforts) ? item.reasoning.efforts : []
  }

  function candidateValidationError(catalog, candidate, label) {
    var providerId = String(candidate && candidate.provider || "").trim()
    var modelId = String(candidate && candidate.model || "").trim()
    var effortId = String(candidate && candidate.effort || "").trim()
    if (!providerId) return label + " 的 Provider 为必填项。"
    if (providerId.toLowerCase() === "agy") return label + " 的 Provider 禁止填写保留名 agy（仅限 DSH 本机 Provider）。"
    if (!modelId) return label + " 的模型为必填项。"
    if (catalog.status !== "ready") return label + " 无法确认 Provider 是否处于 active 状态；请恢复 Provider 列表后重试。"
    var provider = catalog.providers.find(function (item) { return item.provider === providerId })
    if (!provider || provider.active !== true) return label + " 的 Provider 未处于 active 状态。"
    if (catalog.modelStatus !== "ready") {
      if (catalog.modelStatus === "loading") return label + " 正在等待模型目录；目录加载完成后再保存。"
      return label + " 的模型目录不可用；请恢复模型目录后重试。"
    }
    var failure = catalogFailureFor(catalog, providerId)
    if (failure) return label + " 的 Provider 模型目录读取失败：" + failure + "。"
    var group = catalog.groups.find(function (item) { return item && item.id === providerId && Array.isArray(item.models) })
    if (!group) return label + " 的 Provider 没有可验证的模型目录。"
    var model = modelFor(catalog, providerId, modelId)
    if (!model) return label + " 尚未在当前目录中列出，请确认 model ID 是否准确。"
    var knownEfforts = model.reasoning && Array.isArray(model.reasoning.efforts) ? model.reasoning.efforts : null
    if (effortId && (!knownEfforts || !knownEfforts.some(function (effort) { return effort.id === effortId }))) {
      return label + " 的推理等级不在该模型公开的选项中。"
    }
    return null
  }

  function catalogFailureFor(catalog, providerId) {
    var failure = catalog.failures.find(function (item) {
      return item && (item.provider === providerId || item.providerId === providerId || item.id === providerId)
    })
    if (!failure) return ""
    return String(failure.message || failure.error || "模型目录请求失败")
  }

  function listId(kind, station, index) {
    return "tw-" + kind + "-" + station + "-" + index
  }

  function normalizeSelection(value) {
    if (!value || typeof value !== "object") return null
    if (typeof value.provider !== "string" || !value.provider) return null
    if (typeof value.model !== "string" || !value.model) return null
    return {
      provider: value.provider,
      model: value.model,
      ...(typeof value.reasoningEffort === "string" && value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}),
    }
  }

  function modelFromSession(session) {
    if (!session) return null
    try {
      var trajectory = session.views && session.views.get && session.views.get("trajectory")
      var requests = trajectory && trajectory.requests
      var fromRequests = modelFromRows(requests, "assistant")
      if (fromRequests) return fromRequests
    } catch (error) {}
    return modelFromRows(session.nodes, "assistant")
  }

  function modelFromRows(rows, expectedKind) {
    if (!Array.isArray(rows)) return null
    for (var index = rows.length - 1; index >= 0; index -= 1) {
      var row = rows[index]
      if (expectedKind && row && row.kind !== expectedKind && row.purpose !== expectedKind) continue
      var config = row && row.requestConfig
      if (config && typeof config.provider === "string" && config.provider && typeof config.model === "string" && config.model) {
        return {
          provider: config.provider,
          model: config.model,
          reasoningEffort: config.reasoningEffort,
        }
      }
    }
    return null
  }

  function useSessionModel(React, ctx, sessionId, refreshToken) {
    var state = React.useState(null)
    var value = state[0]
    var setValue = state[1]
    React.useEffect(function () {
      if (!sessionId) return
      var cancelled = false
      try {
        var session = getService(ctx, "remote.session")
        if (!session?.projections) return
        session.projections({ sessionId: sessionId }).then(function (response) {
          if (cancelled) return
          var baseline = unwrapRpc(response)
          var selection = baseline?.values?.modelSelection
          setValue(normalizeSelection(selection && (selection.lastUsed ?? selection.next)))
        }).catch(function () {})
      } catch (error) {}
      return function () { cancelled = true }
    }, [sessionId, refreshToken])
    return value
  }

  return { apply: function (ctx) { return apply(ctx) }, inject: inject }
}

var api = (typeof window !== "undefined" ? window : globalThis).__ModuleLoader__
if (api && api.load) {
  api.load({ id: "team-work-runtime", factory: factory })
}
