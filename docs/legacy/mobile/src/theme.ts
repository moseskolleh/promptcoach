// Shared design tokens — synchronized with moseskolleh.github.io (carbon-ai.css),
// apps/web/styles.css, and apps/extension/*.css. Both dark and light palettes
// are exported here; the grade palette comes from @ecoprompt/core (PLAN.md Step 13).

import { GRADE_COLORS } from '@ecoprompt/core';

export const darkColors = {
  primary: '#7CFC00',
  primaryHover: '#9FFF4D',
  primaryOn: '#000000',
  ink: '#FFFFFF',
  muted: '#B0B0B0',
  dim: '#8F8F8F',
  bg: '#000000',
  surface: '#1A1A1A',
  surfaceElevated: '#222222',
  border: 'rgba(124, 252, 0, 0.18)',
  divider: 'rgba(255, 255, 255, 0.06)',
  amber: '#E0A800',
  danger: '#FF6B6B',
  blue: '#2EA3E0',
  grades: GRADE_COLORS as Record<string, string>
};

export const lightColors = {
  primary: '#1A7A1A',
  primaryHover: '#146414',
  primaryOn: '#FFFFFF',
  ink: '#161914',
  muted: '#54584F',
  dim: '#5F635A',
  bg: '#F4F6F0',
  surface: '#FFFFFF',
  surfaceElevated: '#FAFBF8',
  border: 'rgba(34, 139, 34, 0.25)',
  divider: 'rgba(22, 25, 20, 0.08)',
  amber: '#8A6100',
  danger: '#B03030',
  blue: '#1C6FA6',
  grades: GRADE_COLORS as Record<string, string>
};

// Default export alias preserving backward compatibility for parked mobile screens
export const colors = {
  primary: lightColors.primary,
  primaryDark: '#146414',
  ink: lightColors.ink,
  muted: lightColors.muted,
  bg: lightColors.bg,
  surface: lightColors.surface,
  amber: lightColors.amber,
  danger: lightColors.danger,
  blue: lightColors.blue,
  grades: GRADE_COLORS as Record<string, string>
};

export const spacing = (n: number) => n * 8;

export const radius = { card: 8, pill: 999 };
