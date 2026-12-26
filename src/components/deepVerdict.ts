import type { TFunction } from "i18next";
import i18n, { translateBackendText } from "../i18n";
import type { DeepEntry } from "../types";

export type Verdict = "safe" | "caution" | "risky" | "unknown" | "protected";

// Same wording as the badges in Deep clean's list, so a box and its row agree.
export function verdictLabel(level: Verdict, t: TFunction = i18n.t): string {
  return t(`verdict.${level}`);
}

export interface DeepVerdict {
  level: Verdict;
  reasons: string[];
}

/// The colour and tooltip for one box. The backend rates every folder that is
/// not protected (places.rs: known location, then contents, then live checks)
/// and that rating is used as is. Protected folders and the "not measurable"
/// summary row carry no rating, so they get a fixed one here.
export function deepVerdict(entry: DeepEntry, t: TFunction = i18n.t): DeepVerdict {
  const v = rate(entry, t);
  // An empty hint would render as a blank bullet.
  return { level: v.level, reasons: v.reasons.filter((r) => r.trim().length > 0) };
}

function rate(entry: DeepEntry, t: TFunction): DeepVerdict {
  const hint = translateBackendText(entry.hint);
  if (entry.is_virtual) {
    return { level: "protected", reasons: [hint, t("verdict.virtual_reason")] };
  }
  if (entry.protected) {
    return {
      level: "protected",
      reasons: [hint, t("verdict.protected_reason")],
    };
  }
  const v = entry.verdict;
  if (!v) {
    return { level: "unknown", reasons: [hint, t("verdict.unrated_reason")] };
  }
  const reasons = [translateBackendText(v.what), ...v.reasons.map((r) => translateBackendText(r.text))];
  if (!v.clean_here) reasons.push(t("verdict.clean_elsewhere_reason"));
  return { level: v.basis === "unknown" ? "unknown" : v.safety, reasons };
}
