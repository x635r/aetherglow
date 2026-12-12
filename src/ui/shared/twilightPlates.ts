import type { LayerReport, SunsetPredictionOutput } from '../../engine/types';

export type TwilightPlateId =
  // 1. Veto & adverse sky states (8)
  | 'low-cloud-lock'
  | 'overcast'
  | 'fog'
  | 'haze'
  | 'cloud-wall'
  | 'terrain'
  | 'deep-convection'
  | 'thick-deck'
  // 2. Polar / no-horizon states (2)
  | 'polar-night'
  | 'polar-day'
  // 3. Special physical, topographic & aerosol phenomena (7)
  | 'cloud-sea-reversal'
  | 'god-rays'
  | 'dusty-amber'
  | 'hazy-copper'
  | 'rain-showers-clearing'
  | 'stratocumulus-horizon-gap'
  | 'high-altitude-lenticular'
  // 4. Clear, sparse & minor twilight states (5)
  | 'clear-sky-calm'
  | 'clear-sunrise-dawn'
  | 'sparse-faint-veil'
  | 'minor-cirrus-pastel'
  | 'minor-mid-amber'
  // 5. Moderate, major, sunrise, afterglow & epic states (8)
  | 'moderate-altocumulus-gold'
  | 'moderate-cirrus-rose'
  | 'moderate-sunrise-gold'
  | 'major-altocumulus-crimson'
  | 'major-double-deck-blaze'
  | 'major-sunrise-vermilion'
  | 'afterglow-violet-cirrus'
  | 'epic-crystal-fire';

export interface TwilightPlateMeta {
  id: TwilightPlateId;
  /** Archival specimen catalog number */
  catalogNo: string;
  /** Relative public asset URL */
  src: string;
  /** Chinese meteorological plate title */
  titleZh: string;
  /** Short Latin / English archival classification */
  subtitleEn: string;
  /** Accessible image alt description */
  alt: string;
}

export const TWILIGHT_PLATES: Record<TwilightPlateId, TwilightPlateMeta> = {
  'low-cloud-lock': {
    id: 'low-cloud-lock',
    catalogNo: 'FIG. I-A',
    src: '/illustrations/plates/low-cloud-lock.webp',
    titleZh: '低云锁死 · 层积云封顶',
    subtitleEn: 'Stratocumulus Opacus Ceiling',
    alt: '低云锁死阴天石版画：厚重铅灰色低空层积云完全覆盖地平线，无明显霞光透出',
  },
  overcast: {
    id: 'overcast',
    catalogNo: 'FIG. I-B',
    src: '/illustrations/plates/overcast.webp',
    titleZh: '整层厚阴 · 雨层云幕',
    subtitleEn: 'Nimbostratus Overcast Sheet',
    alt: '整层厚阴天石版画：均匀厚重的暗灰雨层云铺满天空与地平线',
  },
  fog: {
    id: 'fog',
    catalogNo: 'FIG. I-C',
    src: '/illustrations/plates/fog.webp',
    titleZh: '辐射浓雾 · 雾锁地平',
    subtitleEn: 'Dense Radiation Fog Veil',
    alt: '浓雾锁地石版画：乳白银灰色低空浓雾笼罩水面与天际，太阳仅留微弱苍白轮廓',
  },
  haze: {
    id: 'haze',
    catalogNo: 'FIG. I-D',
    src: '/illustrations/plates/haze.webp',
    titleZh: '重度灰霾 · 气溶胶消光',
    subtitleEn: 'Heavy Aerosol Haze Attenuation',
    alt: '重度灰霾石版画：浑浊土褐与灰黄雾霾阻滞低空能见度，日轮黯淡如铜',
  },
  'cloud-wall': {
    id: 'cloud-wall',
    catalogNo: 'FIG. I-E',
    src: '/illustrations/plates/cloud-wall.webp',
    titleZh: '远方云墙 · 光路截断',
    subtitleEn: 'Distant Horizon Cloud Wall',
    alt: '远方云墙遮挡石版画：头顶尚有散云，但远方地平线横亘厚重靛黑云墙切断低角阳光',
  },
  terrain: {
    id: 'terrain',
    catalogNo: 'FIG. I-F',
    src: '/illustrations/plates/terrain.webp',
    titleZh: '远山遮挡 · 地形投影',
    subtitleEn: 'Orographic Horizon Occlusion',
    alt: '远山地形遮挡石版画：连绵群山剪影挡住低角太阳，山谷落入冷蓝晨昏阴影',
  },
  'deep-convection': {
    id: 'deep-convection',
    catalogNo: 'FIG. I-G',
    src: '/illustrations/plates/deep-convection.webp',
    titleZh: '强对流黑幕 · 积雨云砧',
    subtitleEn: 'Cumulonimbus Incus Storm',
    alt: '强对流积雨云石版画：高耸墨蓝积雨云砧与暗灰雨幕压迫海天，完全遮蔽晨昏光路',
  },
  'thick-deck': {
    id: 'thick-deck',
    catalogNo: 'FIG. I-H',
    src: '/illustrations/plates/thick-deck.webp',
    titleZh: '厚云满铺 · 仅留微缝',
    subtitleEn: 'Altostratus Thick Deck',
    alt: '中高层厚云幕石版画：多层冷灰高层云覆盖绝大部分天穹，仅远方天际透出极窄微光',
  },
  'polar-night': {
    id: 'polar-night',
    catalogNo: 'FIG. I-P1',
    src: '/illustrations/plates/polar-night.webp',
    titleZh: '极夜星穹 · 冰海暗蓝',
    subtitleEn: 'Polar Night Horizon',
    alt: '极夜石版画：深普鲁士蓝星夜与冰封海面，地平线无日出日落事件',
  },
  'polar-day': {
    id: 'polar-day',
    catalogNo: 'FIG. I-P2',
    src: '/illustrations/plates/polar-day.webp',
    titleZh: '极昼斜阳 · 午夜不落',
    subtitleEn: 'Midnight Sun Horizon',
    alt: '极昼石版画：淡金色太阳低悬于冰海地平线之上而不落下，天色清冷澄澈',
  },
  'cloud-sea-reversal': {
    id: 'cloud-sea-reversal',
    catalogNo: 'FIG. I-S1',
    src: '/illustrations/plates/cloud-sea-reversal.webp',
    titleZh: '云海反转 · 峰巅观霞',
    subtitleEn: 'Alpine Cloud-Sea Inversion',
    alt: '高山云海反转石版画：立于翻涌白色低云海之上，远方群峰如岛，天际燃起橙红暖霞',
  },
  'god-rays': {
    id: 'god-rays',
    catalogNo: 'FIG. I-S2',
    src: '/illustrations/plates/god-rays.webp',
    titleZh: '丁达尔光束 · 破云霞道',
    subtitleEn: 'Crepuscular Rays through Altocumulus',
    alt: '丁达尔霞光道石版画：金色斜射光束穿过破碎中云缝隙呈扇形洒向海面',
  },
  'dusty-amber': {
    id: 'dusty-amber',
    catalogNo: 'FIG. I-S3',
    src: '/illustrations/plates/dusty-amber.webp',
    titleZh: '浮尘琥珀 · 沙尘散射',
    subtitleEn: 'Mineral Dust Amber Twilight',
    alt: '沙尘琥珀晨昏石版画：浮尘气溶胶令天空呈暖赭石与陶土金色，日轮柔和弥散',
  },
  'hazy-copper': {
    id: 'hazy-copper',
    catalogNo: 'FIG. I-S4',
    src: '/illustrations/plates/hazy-copper.webp',
    titleZh: '轻雾铜红 · 朦胧日轮',
    subtitleEn: 'Hazy Copper-Red Horizon',
    alt: '轻中度雾霾铜红日轮石版画：柔和铜红色日轮隐约透出近地面薄雾层',
  },
  'rain-showers-clearing': {
    id: 'rain-showers-clearing',
    catalogNo: 'FIG. I-S5',
    src: '/illustrations/plates/rain-showers-clearing.webp',
    titleZh: '雨后初霁 · 破云金边',
    subtitleEn: 'Post-Rain Clearing Twilight',
    alt: '雨后初霁石版画：退散的深蓝雨云裂开清澈天窗，云缘被低角阳光染出金红亮边',
  },
  'stratocumulus-horizon-gap': {
    id: 'stratocumulus-horizon-gap',
    catalogNo: 'FIG. I-S6',
    src: '/illustrations/plates/stratocumulus-horizon-gap.webp',
    titleZh: '低云压顶 · 天际开缝',
    subtitleEn: 'Horizon Slit under Stratocumulus',
    alt: '低云压顶地平线开缝石版画：厚重暗灰云顶之下，远方地平线裂开炽烈金橙亮缝',
  },
  'high-altitude-lenticular': {
    id: 'high-altitude-lenticular',
    catalogNo: 'FIG. I-S7',
    src: '/illustrations/plates/high-altitude-lenticular.webp',
    titleZh: '高原荚状云 · 雪岭金霞',
    subtitleEn: 'Alpine Lenticular Altocumulus',
    alt: '高原山地荚状云石版画：洁净稀薄的高原大气中，雕塑般的荚状高积云在雪岭上空泛起绯红金霞',
  },
  'clear-sky-calm': {
    id: 'clear-sky-calm',
    catalogNo: 'FIG. I-C1',
    src: '/illustrations/plates/clear-sky-calm.webp',
    titleZh: '晴空无云 · 纯净渐变',
    subtitleEn: 'Cloudless Rayleigh Gradient',
    alt: '晴空无云暮光石版画：全天无云，天顶群青渐变为地平线一抹清淡杏金光带',
  },
  'clear-sunrise-dawn': {
    id: 'clear-sunrise-dawn',
    catalogNo: 'FIG. I-C2',
    src: '/illustrations/plates/clear-sunrise-dawn.webp',
    titleZh: '晴空晨曦 · 鱼肚微明',
    subtitleEn: 'Cloudless Dawn Gradient',
    alt: '晴空无云朝霞石版画：无云黎明，冷灰蓝天顶渐变为东方地平线清冷淡香槟色',
  },
  'sparse-faint-veil': {
    id: 'sparse-faint-veil',
    catalogNo: 'FIG. I-C3',
    src: '/illustrations/plates/sparse-faint-veil.webp',
    titleZh: '稀疏淡云 · 地平微烧',
    subtitleEn: 'Sparse Wisps & Faint Blush',
    alt: '稀疏淡云微烧石版画：几缕极淡碎云在平静天际映出柔和浅玫瑰米色微光',
  },
  'minor-cirrus-pastel': {
    id: 'minor-cirrus-pastel',
    catalogNo: 'FIG. I-M1',
    src: '/illustrations/plates/minor-cirrus-pastel.webp',
    titleZh: '稀疏卷云 · 淡粉小烧',
    subtitleEn: 'Pastel Cirrus Minor Glow',
    alt: '小烧高空卷云石版画：羽状高空卷云在清透淡蓝天穹中染上浅桃粉与薰衣草紫',
  },
  'minor-mid-amber': {
    id: 'minor-mid-amber',
    catalogNo: 'FIG. I-M2',
    src: '/illustrations/plates/minor-mid-amber.webp',
    titleZh: '零散中云 · 琥珀镶边',
    subtitleEn: 'Scattered Altocumulus Amber',
    alt: '小烧零散中云石版画：分散的中空高积云底部镶嵌温暖琥珀金边',
  },
  'moderate-altocumulus-gold': {
    id: 'moderate-altocumulus-gold',
    catalogNo: 'FIG. I-B1',
    src: '/illustrations/plates/moderate-altocumulus-gold.webp',
    titleZh: '黄金高积云 · 鱼鳞中烧',
    subtitleEn: 'Altocumulus Perlucidus Gold',
    alt: '中烧黄金高积云石版画：成片鱼鳞状高积云燃起温暖藏红花金与琥珀橙光，倒映水面',
  },
  'moderate-cirrus-rose': {
    id: 'moderate-cirrus-rose',
    catalogNo: 'FIG. I-B2',
    src: '/illustrations/plates/moderate-cirrus-rose.webp',
    titleZh: '高空卷云 · 玫红中烧',
    subtitleEn: 'Illuminated Cirrus Plumes',
    alt: '中烧高空卷云石版画：舒展的高空卷云羽束在群青天幕中泛起通透珊瑚粉与玫红',
  },
  'moderate-sunrise-gold': {
    id: 'moderate-sunrise-gold',
    catalogNo: 'FIG. I-B3',
    src: '/illustrations/plates/moderate-sunrise-gold.webp',
    titleZh: '清透朝霞 · 晨光金云',
    subtitleEn: 'Luminous Dawn Altocumulus',
    alt: '朝霞中烧石版画：清冷晨蓝天穹下，东方朝阳将中高云带染成明亮柠檬金与杏橙',
  },
  'major-altocumulus-crimson': {
    id: 'major-altocumulus-crimson',
    catalogNo: 'FIG. I-F1',
    src: '/illustrations/plates/major-altocumulus-crimson.webp',
    titleZh: '烈焰高积云 · 朱砂大烧',
    subtitleEn: 'Vermilion Altocumulus Blaze',
    alt: '大烧烈焰高积云石版画：大片中空高积云燃成炽烈矿物朱砂与绯红，海天同映火光',
  },
  'major-double-deck-blaze': {
    id: 'major-double-deck-blaze',
    catalogNo: 'FIG. I-F2',
    src: '/illustrations/plates/major-double-deck-blaze.webp',
    titleZh: '双层火烧云 · 卷积共燃',
    subtitleEn: 'Dual-Strata Cirrus & Altocumulus',
    alt: '双层火烧云石版画：高空卷云羽丝与中空黄金高积云上下呼应，呈现深邃层次大烧',
  },
  'major-sunrise-vermilion': {
    id: 'major-sunrise-vermilion',
    catalogNo: 'FIG. I-F3',
    src: '/illustrations/plates/major-sunrise-vermilion.webp',
    titleZh: '东天破晓 · 朱砂大朝霞',
    subtitleEn: 'Vermilion Dawn Horizon Blaze',
    alt: '朝霞大烧石版画：东方海平线初升朝阳引燃满天珊瑚朱砂与流金晨云',
  },
  'afterglow-violet-cirrus': {
    id: 'afterglow-violet-cirrus',
    catalogNo: 'FIG. I-F4',
    src: '/illustrations/plates/afterglow-violet-cirrus.webp',
    titleZh: '二烧紫霞 · 卷云余晖',
    subtitleEn: 'Secondary Violet-Rose Afterglow',
    alt: '二烧紫霞石版画：太阳位于地平线下时，高空卷云在深靛蓝天穹中绽放洋红与紫金光晕',
  },
  'epic-crystal-fire': {
    id: 'epic-crystal-fire',
    catalogNo: 'FIG. I-F5',
    src: '/illustrations/plates/epic-crystal-fire.webp',
    titleZh: '世纪火烧云 · 水晶满天红',
    subtitleEn: 'Crystal-Air Epic Twilight Vault',
    alt: '世纪火烧云石版画：极洁净大气下全天穹云幕沸腾燃烧，绯红、朱砂、紫金与流光倾泻海面',
  },
};

/**
 * 统计指定云属层的最大可见云量（0~1）。
 * 跳过地平线外不可见层（visible <= 0.1）及高原/山地观测点地下等压面（altitudeM <= groundElevationM + 50），
 * 防止拉萨等高海拔晴天因远环或地下 850hPa 误判为低云锁死。
 */
function maxVisibleCoverOf(
  layers: LayerReport[],
  roles: ReadonlyArray<LayerReport['role']>,
  groundElevationM: number,
): number {
  let m = 0;
  for (const l of layers) {
    if (!roles.includes(l.role)) continue;
    if (l.visible <= 0.1) continue;
    if (l.altitudeM <= groundElevationM + 50) continue;
    const frac = Math.max(0, Math.min(1, l.cover / 100));
    if (frac > m) m = frac;
  }
  return m;
}

function withModeCopy(plate: TwilightPlateMeta, mode: SunsetPredictionOutput['mode']): TwilightPlateMeta {
  if (mode === 'sunrise' && plate.id === 'afterglow-violet-cirrus') {
    return {
      ...plate,
      titleZh: '晨前紫霞 · 卷云初晖',
      subtitleEn: 'Pre-Dawn Violet-Rose Cirrus',
      alt: '晨前紫霞石版画：日出前太阳尚在地平线下，高空卷云在深靛蓝晨空中绽放洋红与紫金初晖',
    };
  }
  return plate;
}

/**
 * 根据物理引擎完整预测结果，从 30 幅博物学铜版/石版画图版中选择最贴合真实大气状态的视觉标本。
 * 优先级严格遵循真实观感与引擎分级门槛（constants.ts: none<0.03, faint<0.10, minor<0.20, moderate<0.40, moderatePlus<0.60, majorLow<0.80）：
 * 1. 极昼 / 极夜无地平线事件
 * 2. 8 类硬否决条件（优先于云海反转，避免与红色否决印章矛盾；安全查表防未来新增 kind 越界）
 * 3. 高山 / 无人机云海反转
 * 4. 极低鲜艳度（< 0.10 或 none/faint）下的厚云阴天、沙尘/霾、晴空无云与稀疏淡云
 * 5. 世纪级水晶大烧
 * 6. 特色物理现象（二烧/晨前紫霞、雨后初霁、低云压顶开缝、丁达尔霞光道、高原荚状云、沙尘/轻霾）
 * 7. 常规 强度 × 主导云属 × 朝霞/晚霞 矩阵
 */
export function selectTwilightPlate(p: SunsetPredictionOutput): TwilightPlateMeta {
  // ── 0. 硬崩防护 ──
  //
  // 这个函数在 `HeroScore` 的渲染路径里同步调用，一旦抛异常，
  // 整个 App 会被 `AppErrorBoundary` 兜住变成白屏报错页 ——
  // 只因为一张配图选不出来。而这些字段在以下场景里**确实可能缺失**：
  //   · 旧版 localStorage 缓存反序列化出的 prediction（新版本新增了字段）
  //   · store 里 `withEnsemble` 的浅展开遇到结构不完整的对象
  //   · 测试/故事书里手工构造的最小对象
  // 所以所有可选结构统一做存在性判断，缺什么就当"没有该信号"，而不是崩掉。
  // （实测：缺 veto / tactical / rings 三者任一都会抛 TypeError。）
  const layers = Array.isArray(p?.layers) ? p.layers : [];
  const rings = Array.isArray(p?.rings) ? p.rings : [];
  const vividness = Number.isFinite(p?.vividness) ? p.vividness : 0;
  const gradeKey = p?.grade ?? 'none';
  const spectral = p?.spectral ?? ({ available: false, tone: 'unknown' } as SunsetPredictionOutput['spectral']);
  const veto = p?.veto ?? null;
  const timeline = p?.timeline ?? ({ afterglowProbability: 0, afterglowPeakVividness: 0 } as SunsetPredictionOutput['timeline']);
  const godRayProbability = p?.tactical?.godRayProbability ?? 0;
  const groundElevationM = Number.isFinite(p?.groundElevationM) ? p.groundElevationM : 0;
  const sunAltitudeDeg = Number.isFinite(p?.sunAltitudeDeg) ? p.sunAltitudeDeg : 0;
  const mode = p?.mode ?? 'sunset';

  // 1. Polar day / night
  if (!p?.eventExists) {
    return sunAltitudeDeg > 0 ? TWILIGHT_PLATES['polar-day'] : TWILIGHT_PLATES['polar-night'];
  }

  const highCover = maxVisibleCoverOf(layers, ['high'], groundElevationM);
  const goldenCover = maxVisibleCoverOf(layers, ['golden'], groundElevationM);
  const midCover = maxVisibleCoverOf(layers, ['golden', 'mid'], groundElevationM);
  const lowCover = maxVisibleCoverOf(layers, ['low'], groundElevationM);
  const maxCloud = Math.max(highCover, midCover, lowCover);

  // 2. Explicit engine veto states (1-to-1 physical match, guarded lookup)
  if (veto?.active && veto.kind !== 'none') {
    const vetoPlate = Object.prototype.hasOwnProperty.call(TWILIGHT_PLATES, veto.kind)
      ? TWILIGHT_PLATES[veto.kind as TwilightPlateId]
      : undefined;
    if (vetoPlate) return vetoPlate;
  }

  // 3. Cloud-sea reversal (observer above low cloud deck with active twilight)
  if (p?.cloudSeaReversal && vividness >= 0.25) {
    return TWILIGHT_PLATES['cloud-sea-reversal'];
  }

  // 4. Very faint / no burn (aligned with engine constants: none < 0.03, faint < 0.10)
  if (vividness < 0.1 || gradeKey === 'none' || gradeKey === 'faint') {
    if (lowCover >= 0.65) return TWILIGHT_PLATES['low-cloud-lock'];
    if (midCover >= 0.72 && highCover >= 0.6) return TWILIGHT_PLATES['thick-deck'];
    if (maxCloud >= 0.72) return TWILIGHT_PLATES['overcast'];
    if (spectral.available && spectral.tone === 'dusty') return TWILIGHT_PLATES['dusty-amber'];
    if (spectral.available && spectral.tone === 'hazy') return TWILIGHT_PLATES['hazy-copper'];
    if (maxCloud < 0.15) {
      return mode === 'sunrise'
        ? TWILIGHT_PLATES['clear-sunrise-dawn']
        : TWILIGHT_PLATES['clear-sky-calm'];
    }
    return TWILIGHT_PLATES['sparse-faint-veil'];
  }

  // 5. Epic / premium crystal-air fire sky
  if (gradeKey === 'epic' || gradeKey === 'premium' || (vividness >= 1.05 && spectral.crystal)) {
    return TWILIGHT_PLATES['epic-crystal-fire'];
  }

  // 6. Distinct physical / topographic / aerosol phenomena
  // 6a. Secondary afterglow / pre-dawn violet high cirrus
  //
  // 门槛取 **0.45**，与 UI 侧「二烧激活」的判据一致
  // （`TimelineCard.tsx` / `HeroScore.tsx` 都用 `afterglowProbability > 0.45`）。
  //
  // 上一版这里写 0.58，实测**永不成立**：`afterglowProbability =
  // clamp(afterglowVivid / 1.05, 0, 0.92)`，而 `afterglowVivid` 由
  // `1.05 × highSum × 高斯包络 × 增益 × 守卫` 给出，`highSum` 又只有
  // `ROLE_WEIGHT.high × highUnion + …`（high 权重 0.46）——
  // 10752 组构型实测上限 **0.431**。于是 6a 是死分支，这个图版只能
  // 靠第 7 步的兜底分支到达，而那里没有太阳高度守卫（见下）。
  if (
    timeline.afterglowProbability >= 0.45 &&
    highCover >= 0.25 &&
    (sunAltitudeDeg <= -2.0 || timeline.afterglowPeakVividness >= vividness * 0.85)
  ) {
    return withModeCopy(TWILIGHT_PLATES['afterglow-violet-cirrus'], mode);
  }

  // 6b. Post-rain clearing (retreating rain showers with sunlit break)
  const hasNearRain = rings.some((r) => r.ringKm <= 120 && r.precipitation >= 0.3);
  if (hasNearRain && vividness >= 0.28) {
    return TWILIGHT_PLATES['rain-showers-clearing'];
  }

  // 6c. Heavy visible low ceiling overhead with glowing open horizon slit
  if (lowCover >= 0.5 && vividness >= 0.24) {
    return TWILIGHT_PLATES['stratocumulus-horizon-gap'];
  }

  // 6d. Crepuscular god rays through broken clouds
  if (godRayProbability >= 0.45 && vividness >= 0.28) {
    return TWILIGHT_PLATES['god-rays'];
  }

  // 6e. High-altitude plateau / alpine lenticular twilight
  if (groundElevationM >= 1200 && vividness >= 0.28 && midCover >= 0.18) {
    return TWILIGHT_PLATES['high-altitude-lenticular'];
  }

  // 6f. Dusty or hazy aerosol twilight tones
  if (spectral.available && spectral.tone === 'dusty') {
    return TWILIGHT_PLATES['dusty-amber'];
  }
  if (spectral.available && spectral.tone === 'hazy' && vividness < 0.65) {
    return TWILIGHT_PLATES['hazy-copper'];
  }

  // 7. Core Intensity × Cloud-Strata × Sunrise/Sunset Matrix
  const isMajor =
    vividness >= 0.65 ||
    gradeKey === 'majorLow' ||
    gradeKey === 'major' ||
    gradeKey === 'extreme';

  if (isMajor) {
    if (mode === 'sunrise') return TWILIGHT_PLATES['major-sunrise-vermilion'];
    if (highCover >= 0.25 && goldenCover >= 0.25) return TWILIGHT_PLATES['major-double-deck-blaze'];
    if (highCover > goldenCover + 0.15) {
      // **只有太阳确实在地平线以下**才配「二烧紫霞」（第十二轮修复）。
      //
      // 上一版这里无条件复用 `afterglow-violet-cirrus`。它的标题是
      // 「二烧紫霞 · 卷云余晖」、alt 明写「太阳位于地平线下时」，
      // 而本分支只要求"高云主导"，与太阳位置无关。
      // 实测 `400/300/250/200 = 0.5/0.5/0.45/0.35` 时 vividness=0.89、
      // 太阳高度 −1.84°（一烧窗口内），却配上了"二烧紫霞"。
      //
      // 判据就按 alt 的字面意思：太阳在地平线以下。不用 −4° 那种更严的值
      // —— 实测主评分峰值帧的太阳高度最低只到 **−2.25°**（再低 stage 权重
      // 已经把 vividness 压到 0.1 以下，进不到 isMajor 分支），
      // 拿 −4° 当门槛会让这个图版彻底不可达。
      if (sunAltitudeDeg < 0) {
        return withModeCopy(TWILIGHT_PLATES['afterglow-violet-cirrus'], mode);
      }
      // 太阳仍在地平线之上：高云主导的一烧，走双层共燃（卷云+高积云语汇）
      return TWILIGHT_PLATES['major-double-deck-blaze'];
    }
    return TWILIGHT_PLATES['major-altocumulus-crimson'];
  }

  const isModerate =
    (vividness >= 0.35 || gradeKey === 'moderatePlus') && p?.dual?.advisory !== 'none';

  if (isModerate) {
    if (mode === 'sunrise') return TWILIGHT_PLATES['moderate-sunrise-gold'];
    if (highCover > midCover + 0.12) return TWILIGHT_PLATES['moderate-cirrus-rose'];
    return TWILIGHT_PLATES['moderate-altocumulus-gold'];
  }

  // Minor glow (0.10 <= vividness < 0.35, or marginal advisory: 'none')
  if (highCover > midCover + 0.1) return TWILIGHT_PLATES['minor-cirrus-pastel'];
  if (midCover >= 0.15 || lowCover >= 0.15) return TWILIGHT_PLATES['minor-mid-amber'];
  return TWILIGHT_PLATES['sparse-faint-veil'];
}
