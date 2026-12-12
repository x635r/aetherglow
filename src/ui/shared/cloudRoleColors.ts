/**
 * Shared Archival Cloud Atlas mineral pigment mapping for cloud layer roles.
 * Single source of truth across CloudProfileCard, TimelineCard, RayMarchCard,
 * DiagnosticsCard, and sectionRenderer.
 *
 * All text tokens are verified WCAG 2.1 AA (>= 4.5:1) on #FAF7F1 vellum paper.
 */
export type CloudRoleKey = 'golden' | 'high' | 'mid' | 'low';

export const CLOUD_ROLE_COLORS: Record<CloudRoleKey, string> = {
  golden: '#B23A1A', // 矿物朱红 · 黄金层 (5.59:1 on #FAF7F1)
  high: '#274472',   // 暮光群青 · 高云 (9.11:1 on #FAF7F1)
  mid: '#8B5613',    // 矿物赭金 · 中云 (5.71:1 on #FAF7F1)
  low: '#236B5E',    // 矿物石绿 · 低云 (5.89:1 on #FAF7F1)
};

export const CLOUD_ROLE_FILLS: Record<CloudRoleKey, string> = {
  golden: '#C84623',
  high: '#274472',
  mid: '#A66A1E',
  low: '#236B5E',
};

export const CLOUD_ROLE_LABELS: Record<CloudRoleKey, string> = {
  golden: '黄金层',
  high: '高云',
  mid: '中云',
  low: '低云',
};
