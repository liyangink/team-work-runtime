/**
 * PlatformRegistry：管理多执行平台（首期 "dsh"）的配置拉取与调度路由。
 * - 生产环境仅从对应宿主平台实时拉取配置，不读取额外的手配全局配置文件；
 * - 环境变量 TW_DSH_CONFIG 仅保留给单测与离线评测显式注入。
 * - 禁止平台标识使用保留字 "tier"。
 */
export class PlatformRegistry {
  #runners = new Map();
  #defaultPlatform;

  constructor({ defaultPlatform = "dsh" } = {}) {
    if (defaultPlatform === "tier") {
      throw new Error('默认平台名称不能使用保留字 "tier"');
    }
    this.#defaultPlatform = defaultPlatform;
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
