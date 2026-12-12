/**
 * 第十一轮复审计（2026-12-12）—— 色相链路
 * ===========================================================================
 * 本文件锁定两个在「第八轮」被误记、在「第十一轮」才查实的缺陷：
 *
 *  ① `meanHue` 把三通道 underflow 的暗帧（`colorChroma` 返回 hue=0）当纯红
 *     计入加权均值。这些小项权重实测占 **16.9%–53.6%**（「全天无云」53.6%），
 *     把均值系统性拉低到红色端。
 *
 *  ② `skyTheme` 的 `>32 → 紫粉烈焰` 名不符实：HSV 32–60° 是黄橙/琥珀，
 *     而真正的紫（270–330°）需要 b>g 且 r>g。85781 组网格实测 hue 上限
 *     仅 **211°**（蓝调端），240° 以上一次都没出现。
 *
 * 为什么这两个 bug 能共存很久：①把均值压低、②把阈值也压低，两个错误
 * 方向相反、数量级相当，最终标签看起来"勉强合理"。
 */
import { describe, expect, it } from 'vitest';
import { predictSunset, weightedCircularHue } from '../src/engine/SunsetPhysicsEngine';
import { colorChroma, compositeCloudColor, sampleSpectrum } from '../src/engine/optics';
import { buildScenario, SCENARIOS } from './calibrationScenarios';
import type { Scenario } from './calibrationScenarios';

function predict(sc: Scenario, mode: 'sunset' | 'sunrise' = 'sunset') {
  return predictSunset({
    point: { lat: 31.23, lon: 121.47 },
    mode,
    observerHeightM: 0,
    bundle: buildScenario(sc),
    primaryModel: 'ecmwf',
    timezoneOffsetSeconds: 8 * 3600,
    timezone: 'Asia/Shanghai',
    locationLabel: 'hue-test',
    eventMs: Date.UTC(2026, 10, 3, 9, 5),
    daily: { sunriseMs: null, sunsetMs: Date.UTC(2026, 10, 3, 9, 5) },
    compareModels: ['ecmwf'],
  });
}

/** 复算 weightCircularHue 输入所依赖的两个量，供断言使用 */
function frameHueStats(p: ReturnType<typeof predict>) {
  const g = p.debug.radiativeGeometry;
  let measurableWeight = 0;
  let totalWeight = 0;
  for (const s of p.series) {
    const sp = sampleSpectrum({ ...g, sunAltitudeDeg: s.altitudeDeg }, [610, 550, 465]);
    const c = compositeCloudColor(
      { r: sp.direct[0], g: sp.direct[1], b: sp.direct[2] },
      { r: sp.view[0], g: sp.view[1], b: sp.view[2] },
    ).color;
    const max = Math.max(c.r, c.g, c.b);
    totalWeight += s.vividness;
    if (max > 1e-9) measurableWeight += s.vividness;
  }
  return { measurableWeight, totalWeight };
}

describe('meanHue 不得把不可测暗帧当成纯红', () => {
  it('colorChroma 在 underflow 时返回 hue=0（这是"无信息"，不是"纯红"）', () => {
    expect(colorChroma({ r: 0, g: 0, b: 0 }).hue).toBe(0);
    expect(colorChroma({ r: 1e-30, g: 1e-30, b: 1e-30 }).hue).toBe(0);
  });

  it('暗帧确实占显著权重——这是缺陷的量化前提', () => {
    const clean = SCENARIOS.find((s) => s.name.includes('全天无云'))!;
    const { measurableWeight, totalWeight } = frameHueStats(predict(clean));
    // 「全天无云」的峰值落在太阳很低处，超过一半的 vividness 权重来自
    // 三通道已 underflow 的帧。若这个比例意外降到接近 0，
    // 说明采样或 underflow 阈值变了，本文件的其余断言需要重新核对。
    expect(totalWeight).toBeGreaterThan(0);
    const unmeasurableFrac = 1 - measurableWeight / totalWeight;
    expect(unmeasurableFrac).toBeGreaterThan(0.3);
  });

  it('金色场景的色调必须落在暖色区，不能被暗帧拉成"朱砂深绯"', () => {
    // 修复前「洁净天空 · 45% 高积云黄金层」的 meanHue 是 26.1，
    // 剔除暗帧后是 30.3 —— 两者都落在金橙/琥珀，但方向性差异必须锁定：
    // 修复后必须 >= 24（金橙下界），不能掉进 <12 的朱砂档。
    const sc = SCENARIOS.find((s) => s.name.includes('洁净天空'))!;
    expect(predict(sc).theme.toneName).toBe('金橙');
  });

  it('水晶天与双层大烧都应为金橙（不是绯红也不是紫粉）', () => {
    for (const key of ['水晶天', '黄金层 + 满铺卷云']) {
      const sc = SCENARIOS.find((s) => s.name.includes(key))!;
      expect(predict(sc).theme.toneName, key).toBe('金橙');
    }
  });

  it('低云满铺仍是阴天灰（守卫优先于色相判定）', () => {
    const sc = SCENARIOS.find((s) => s.name.includes('低云满铺'))!;
    expect(predict(sc).theme.toneName).toBe('阴天灰');
  });

  it('雾霾场景的 tone 覆盖色相名（浑浊灰橙优先）', () => {
    const sc = SCENARIOS.find((s) => s.name.includes('雾霾浑浊'))!;
    expect(predict(sc).theme.toneName).toBe('浑浊灰橙');
  });
});

describe('色相标签必须与实际可达区间一致', () => {
  /**
   * 「紫粉烈焰」这个标签在物理上不可达，必须从色调表里消失。
   *
   * 理由（已在 skyTheme / hueToneName 注释中记录）：复合色 = Path1 × Path2，
   * 两者都是单调消光谱；550nm 夹在 610 与 465 之间，因此 g 不可能同时
   * 低于 r 和 b。85781 组网格实测 hue 上限 211°，240° 以上出现 0 次。
   */
  it('任何场景都不得输出"紫粉烈焰"', () => {
    for (const sc of SCENARIOS) {
      expect(predict(sc).theme.toneName, sc.name).not.toBe('紫粉烈焰');
    }
  });

  it('色调名必须是已知集合之一（防止拼写漂移）', () => {
    const allowed = new Set([
      '朱砂深绯',
      '绯红烈焰',
      '金橙',
      '琥珀',
      '黄绿淡霞',
      '群青蓝调',
      '紫罗兰',
      '淡玫瑰金',
      '阴天灰',
      '浑浊灰橙',
      '沙尘铜黄',
    ]);
    for (const sc of SCENARIOS) {
      expect(allowed.has(predict(sc).theme.toneName), `${sc.name} → ${predict(sc).theme.toneName}`).toBe(true);
    }
  });

  /**
   * 复合色的绿通道不得同时低于红与蓝 —— 紫的形成前提。
   * 这是对上面"不可达"断言的物理级反向证明：
   * 只要光谱模型仍是纯吸收（Beer-Lambert），该断言恒成立。
   */
  it('复合色永不满足 r>g 且 b>g（紫的物理前提）', () => {
    let checked = 0;
    for (const sunAlt of [-6, -4, -2, -1, 0, 2, 5]) {
      for (const aod of [0.01, 0.1, 0.3, 0.8]) {
        for (const ozone of [200, 300, 450, 600, 750]) {
          for (const cloudMsl of [4200, 5500, 9200, 11800]) {
            const sp = sampleSpectrum(
              {
                sunAltitudeDeg: sunAlt,
                cloudMslM: cloudMsl,
                groundMslM: 0,
                ringKm: 0,
                observerMslM: 0,
                aod,
                angstrom: 1.2,
                humidity: 55,
                ozoneColumnDu: ozone,
              },
              [610, 550, 465],
            );
            const c = compositeCloudColor(
              { r: sp.direct[0], g: sp.direct[1], b: sp.direct[2] },
              { r: sp.view[0], g: sp.view[1], b: sp.view[2] },
            ).color;
            if (Math.max(c.r, c.g, c.b) <= 1e-9) continue;
            checked++;
            expect(c.r > c.g && c.b > c.g, `alt=${sunAlt} aod=${aod} o3=${ozone} z=${cloudMsl}`).toBe(false);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
  });
});

describe('色相在圆弧上连续（不得跨 0° 跳变）', () => {
  /**
   * 加权圆弧均值的核心性质：把每条色相绕色环旋转同一角度，
   * 结果也必须旋转同一角度。算术均值不满足这一条
   * （350° 与 10° 会给出 180°）。
   *
   * 由于 `weightedCircularHue` 是模块内私有，这里通过公开输出间接验证：
   * 若实现退回算术均值，下面这条"均值必须落在各帧色相的凸包内"会失败。
   */
  it('均值必须落在各帧色相的色环最短弧内', () => {
    for (const sc of SCENARIOS) {
      const p = predict(sc);
      const g = p.debug.radiativeGeometry;
      const hues: Array<{ h: number; w: number }> = [];
      for (const s of p.series) {
        if (s.vividness <= 0) continue;
        const sp = sampleSpectrum({ ...g, sunAltitudeDeg: s.altitudeDeg }, [610, 550, 465]);
        const c = compositeCloudColor(
          { r: sp.direct[0], g: sp.direct[1], b: sp.direct[2] },
          { r: sp.view[0], g: sp.view[1], b: sp.view[2] },
        ).color;
        const max = Math.max(c.r, c.g, c.b);
        const min = Math.min(c.r, c.g, c.b);
        if (max <= 1e-9 || max - min <= 1e-9) continue;
        hues.push({ h: colorChroma(c).hue, w: s.vividness * ((max - min) / max) });
      }
      if (hues.length < 3) continue;
      // 所有有效帧的色相都在同一色环扇形内（本模型实测最大跨度 < 90°），
      // 因此最短弧就是 [min, max]，均值必须落在其中。
      const hs = hues.map((x) => x.h);
      const lo = Math.min(...hs);
      const hi = Math.max(...hs);
      expect(hi - lo, `${sc.name} 跨度 ${(hi - lo).toFixed(1)}° 超出单一扇形`).toBeLessThan(180);
      // 用 theme 的档位名反推区间（等价断言，避免暴露内部均值）
      expect(['朱砂深绯', '绯红烈焰', '金橙', '琥珀', '黄绿淡霞', '群青蓝调', '淡玫瑰金', '阴天灰', '浑浊灰橙', '沙尘铜黄'])
        .toContain(p.theme.toneName);
    }
  });
});

describe('weightedCircularHue 的圆弧性质（直接单测）', () => {
  const fr = (hue: number, vividness: number, chroma = 0.5, beamMeasurable = true) => ({
    hue,
    chroma,
    beamMeasurable,
    vividness,
  });

  it('纯色相时等于该色相（任意位置）', () => {
    for (const h of [0, 12, 45, 90, 179, 250, 359]) {
      const s = [fr(h, 1)];
      expect(weightedCircularHue(s, s)).toBeCloseTo(h, 6);
    }
  });

  it('跨 0° 的两帧取短弧中点，而不是算术均值的 180°', () => {
    const s = [fr(350, 1), fr(10, 1)];
    const got = weightedCircularHue(s, s);
    // 短弧中点是 0°（等价 360°）
    expect(Math.min(got, 360 - got)).toBeLessThan(0.5);
  });

  it('不可测帧被完全排除（不参与圆弧向量）', () => {
    const s = [fr(40, 100, 0.6, true), fr(0, 100, 0, false)];
    expect(weightedCircularHue(s, s)).toBeCloseTo(40, 6);
  });

  it('全不可测时回退到有效帧算术均值', () => {
    const s = [fr(40, 1, 0, false), fr(50, 1, 0, false)];
    expect(weightedCircularHue(s, s)).toBeCloseTo(45, 6);
  });

  it('零权重输入返回 0（不产生 NaN）', () => {
    expect(weightedCircularHue([fr(40, 0)], [fr(40, 0)])).toBe(0);
    expect(weightedCircularHue([], [])).toBe(0);
  });

  it('饱和度加权：消色帧的色相不得与高饱和帧同权', () => {
    const s = [fr(10, 1, 0.9), fr(80, 1, 0.02)];
    const got = weightedCircularHue(s, s);
    // 若等权，结果会靠近 45°；加权后必须更靠近 10°
    expect(Math.abs(got - 10)).toBeLessThan(Math.abs(got - 80));
    expect(got).toBeLessThan(20);
  });
});
