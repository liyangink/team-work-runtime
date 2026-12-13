import { mergeTierPools } from "../execution-engine.mjs";

const VALID_TIERS = ["junior", "senior", "expert"];

/**
 * PlatformRegistry：管理多执行平台（"dsh" 与 "agy"）的配置拉取与调度路由。
 * - 生产环境仅从对应宿主平台实时拉取配置，不读取额外的手配全局配置文件；
 * - 环境变量 TW_DSH_CONFIG 仅保留给单测与离线评测显式注入。
 * - 禁止平台标识使用保留字 "tier"。
 */
export class PlatformRegistry {
  #runners = new Map();
  #defaultPlatform;
  #getAgyTiers;

  constructor({ defaultPlatform = "dsh", getAgyTiers = null } = {}) {
    if (defaultPlatform === "tier") {
      throw new Error('默认平台名称不能使用保留字 "tier"');
    }
    this.#defaultPlatform = defaultPlatform;
    this.#getAgyTiers = typeof getAgyTiers === "function" ? getAgyTiers : null;
  }

  register(runner) {
    if (!runner || typeof runner.id !== "string" || !runner.id.trim()) {
      throw new Error("PlatformRunner 必须提供非空 id");
    }
    const id = runner.id.trim();
    if (id === "tier") {
      throw new Error('PlatformRunner id 不能使用保留字 "tier"');
    }
    this.#runners.set(id, runner);
    return this;
  }

  get(platformId = this.#defaultPlatform) {
    const id = typeof platformId === "string" && platformId.trim()
      ? platformId.trim()
      : this.#defaultPlatform;
    if (id === "tier") {
      throw new Error('平台名称不能使用保留字 "tier"');
    }
    const runner = this.#runners.get(id);
    if (!runner) {
      throw new Error(`未注册的执行平台：${id}`);
    }
    return runner;
  }

  has(platformId) {
    return this.#runners.has(platformId);
  }

  /**
   * 实时拉取配置记录（含独立 platform 字段）。
   * 仅当环境变量 TW_DSH_CONFIG 存在时（单测/离线评测）作为显式测试快照覆盖。
   */
  async resolveConfigRecord(platformId = this.#defaultPlatform, signal) {
    const id = typeof platformId === "string" && platformId.trim()
      ? platformId.trim()
      : this.#defaultPlatform;
    const envRaw = process.env.TW_DSH_CONFIG;
    if (typeof envRaw === "string" && envRaw.trim()) {
      const parsed = JSON.parse(envRaw);
      return {
        platform: id,
        entryId: parsed.entryId ?? "team-work-dsh",
        profile: parsed.profile ?? "test-env",
        tiers: parsed.tiers ?? {},
      };
    }
    const runner = this.get(id);
    const record = await runner.readPlatformTiers(signal);
    if (!record) return null;
    return {
      platform: record.platform ?? id,
      entryId: record.entryId ?? "team-work-dsh",
      profile: record.profile ?? "unresolved",
      tiers: record.tiers ?? {},
    };
  }

  /**
   * 实时拉取 DSH tiers 并按「DSH 优先 · AGY 补充」合并 AGY 三档候选池：
   * - TW_DSH_CONFIG 存在时直接透传，保留单测/离线评测隔离语义；
   * - DSH_CONFIG_CORRUPT 硬报错绝不降级；
   * - DSH_OFFLINE / DSH_PLUGIN_UNCONFIGURED 时视 DSH 为空继续合并 AGY；
   * - DSH 侧出现保留字 provider === "agy" 时报 PROVIDER_NAME_CONFLICT；
   * - 合并后仍为空的档位省略键（绝不放 []），兼容 runtime-v3/dsh-map.mjs。
   */
  async resolveMergedConfigRecord(signal) {
    const envRaw = process.env.TW_DSH_CONFIG;
    if (typeof envRaw === "string" && envRaw.trim()) {
      const parsed = JSON.parse(envRaw);
      return {
        platform: this.#defaultPlatform,
        entryId: parsed.entryId ?? "team-work-dsh",
        profile: parsed.profile ?? "test-env",
        tiers: parsed.tiers ?? {},
      };
    }

    let dshTiers = {};
    let dshProfile = "unresolved";
    let dshWarning = null;
    if (this.has("dsh")) {
      const dshRunner = this.get("dsh");
      try {
        const record = await dshRunner.readPlatformTiers(signal);
        if (record) {
          dshTiers = record.tiers ?? {};
          dshProfile = record.profile ?? "unresolved";
        }
      } catch (err) {
        if (err?.code === "DSH_CONFIG_CORRUPT") {
          throw err;
        }
        if (err?.code === "DSH_OFFLINE" || err?.code === "DSH_PLUGIN_UNCONFIGURED" || err?.code === "REQUEST_TIMEOUT") {
          dshWarning = { code: err.code, message: String(err.message ?? err) };
        } else {
          throw err;
        }
      }
    }

    for (const tier of VALID_TIERS) {
      const rawEntry = dshTiers?.[tier];
      if (!rawEntry) continue;
      const list = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
      for (const item of list) {
        if (item && typeof item.provider === "string" && item.provider.trim().toLowerCase() === "agy") {
          const conflict = new Error(`DSH 档位 ${tier} 不得使用保留 provider 名称 "agy"，请改用其他 provider 名称`);
          conflict.code = "PROVIDER_NAME_CONFLICT";
          throw conflict;
        }
      }
    }

    const agyTiers = this.#getAgyTiers ? (this.#getAgyTiers() || {}) : {};
    const combinedPools = mergeTierPools(dshTiers, agyTiers);
    const compactTiers = {};
    for (const tier of VALID_TIERS) {
      const pool = combinedPools[tier];
      if (Array.isArray(pool) && pool.length > 0) {
        compactTiers[tier] = pool;
      }
    }

    return {
      platform: "merged",
      entryId: "team-work-dsh",
      profile: dshProfile,
      tiers: compactTiers,
      ...(dshWarning ? { warning: dshWarning } : {}),
    };
  }

  /**
   * 严格投影为 runtime-v3/dsh-map.mjs 仅允许的 3 个字段：{ tiers, entryId, profile }。
   */
  toRuntimeConfigSnapshot(record) {
    if (!record) return undefined;
    return {
      tiers: record.tiers,
      entryId: "team-work-dsh",
      profile: record.profile ?? "unresolved",
    };
  }
}
