import i18n from "./i18n";

/// Some help text names a platform-specific tool or settings pane, so it has to
/// know which platform it is being read on.
export const isWindows = /Windows/i.test(navigator.userAgent);
export const isMac = /Macintosh|Mac OS X/i.test(navigator.userAgent);

/// Sizes in the units the file manager uses, so Jharu's numbers can be
/// compared with it directly: Explorer counts 1 GB as 1024³ bytes, Finder as
/// 1000³. Without this the same drive read 7% fuller in Jharu on Windows.
const UNIT = isWindows ? 1024 : 1000;

function activeLocale(): string {
  return i18n.resolvedLanguage || i18n.language || "en";
}

function fmtDecimal(value: number, fractionDigits: number): string {
  return new Intl.NumberFormat(activeLocale(), {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat(activeLocale()).format(n);
}

export function formatBytes(n: number): string {
  if (n >= UNIT ** 3) return `${fmtDecimal(n / UNIT ** 3, 1)} GB`;
  if (n >= UNIT ** 2) return `${fmtDecimal(n / UNIT ** 2, 1)} MB`;
  if (n >= UNIT) return `${fmtDecimal(n / UNIT, 0)} KB`;
  return `${formatNumber(n)} B`;
}

/// Localized relative day offset (e.g. "14 days ago" / "vor 14 Tagen").
export function formatDaysAgo(days: number): string {
  const rtf = new Intl.RelativeTimeFormat(activeLocale(), { numeric: "auto" });
  return rtf.format(-Math.round(days), "day");
}
