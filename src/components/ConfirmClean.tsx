import { useTranslation } from "react-i18next";
import { formatBytes } from "../format";
import { PLATFORM_CONTEXT } from "../i18n";

export type CleanKind =
  | "cache"
  | "model"
  | "environment"
  | "userfile"
  | "app"
  | "worktree"
  | "build"
  | "sandbox"
  | "system";

export interface ConfirmRequest {
  kind: CleanKind;
  title: string;
  /// What will actually be removed, shown as a list.
  items: string[];
  bytes: number;
  /// Extra caution text for items Jharu rates as needing review.
  risky?: boolean;
  /// Locations that need administrator permission; Windows will ask for it.
  admin?: string[];
}

export default function ConfirmClean({
  request,
  onConfirm,
  onCancel,
  busy,
}: {
  request: ConfirmRequest;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const many = request.items.length > 4;
  const shown = many ? request.items.slice(0, 4) : request.items;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="modal-title">{request.title}</h3>

        <p className="modal-body">{t(`confirm.consequence.${request.kind}`)}</p>

        {request.risky && (
          <p className="modal-warn">{t("confirm.risky_warn")}</p>
        )}

        {request.admin && request.admin.length > 0 && (
          <p className="modal-body">
            {t("confirm.admin_note", { targets: request.admin.join(", ") })}
          </p>
        )}

        <div className="modal-items">
          {shown.map((i) => (
            <code key={i} className="modal-item">{i}</code>
          ))}
          {many && (
            <span className="modal-more">
              {t("confirm.more", { count: request.items.length - 4 })}
            </span>
          )}
        </div>

        <div className="modal-total">
          <span>{t("confirm.space_reclaimed")}</span>
          <strong>{formatBytes(request.bytes)}</strong>
        </div>

        <p className="modal-foot">
          {t("confirm.foot", { context: PLATFORM_CONTEXT })}
        </p>

        <div className="modal-actions">
          <button className="btn" onClick={onCancel} disabled={busy}>
            {t("confirm.cancel")}
          </button>
          <button className="btn-danger" onClick={onConfirm} disabled={busy}>
            {busy ? t("confirm.working") : t("confirm.confirm_btn", { context: PLATFORM_CONTEXT })}
          </button>
        </div>
      </div>
    </div>
  );
}
