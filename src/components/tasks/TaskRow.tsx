import { RotateCcw, Trash2 } from "lucide-react";
import { useTranslation } from "@/i18n";
import type { SubtitleFile } from "@/types/electron-api";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { getLocalizedError } from "@/utils/translationError";
import {
  clampProgress,
  getProgressDetail,
  getProgressIndicatorClass,
  getStatusLabel,
  TaskStatusIcon,
  type FileProgress,
} from "./status";

type TaskRowProps = {
  file: SubtitleFile;
  progress: FileProgress;
  fallbackModel: string;
  fallbackLanguage: string;
  canRetry: boolean;
  onOpen: () => void;
  onRetry: () => void;
  onRemove: () => void;
};

function getParentFolder(filePath: string): string | undefined {
  return filePath.split(/[\\/]/).filter(Boolean).at(-2);
}

export default function TaskRow({
  file,
  progress,
  fallbackModel,
  fallbackLanguage,
  canRetry,
  onOpen,
  onRetry,
  onRemove,
}: TaskRowProps) {
  const { t } = useTranslation();
  const progressValue = clampProgress(progress);
  const isError = progress.status === "error";
  const detail = isError
    ? getLocalizedError(progress.error, "task.progress.retry", t)
    : getProgressDetail(progress, t);
  const model = progress.model || fallbackModel || t("tasks.model.notSet");
  const language = progress.targetLanguage || fallbackLanguage || t("tasks.language.notSet");
  const folder = getParentFolder(file.path);

  return (
    <li className="group relative flex items-center gap-4 px-5 py-3 transition-colors hover:bg-muted/50">
      <button
        type="button"
        className="absolute inset-0 rounded-none outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        onClick={onOpen}
        aria-label={t("tasks.aria.viewDetails", { file: file.name })}
      />
      <TaskStatusIcon status={progress.status} />
      <div className="pointer-events-none min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={file.name}>
          {file.name}
        </p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground" title={file.path}>
          {folder && <>{folder} · </>}
          {model} → {language}
        </p>
      </div>
      <div className="pointer-events-none flex w-60 shrink-0 flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-3 text-xs">
          <span
            className={cn("truncate", isError ? "text-destructive" : "text-muted-foreground")}
            title={detail}
          >
            <span className="sr-only">{getStatusLabel(progress.status, t)}: </span>
            {detail}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {progressValue.toFixed(0)}%
          </span>
        </div>
        <Progress
          value={progressValue}
          indicatorClassName={getProgressIndicatorClass(progress.status)}
          aria-label={t("tasks.aria.progress", {
            file: file.name,
            progress: progressValue.toFixed(0),
          })}
        />
      </div>
      <div className="relative flex w-16 shrink-0 justify-end gap-0.5">
        {isError && (
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={!canRetry}
            onClick={onRetry}
            aria-label={t("tasks.aria.retry", { file: file.name })}
            title={t("tasks.aria.retry", { file: file.name })}
          >
            <RotateCcw />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive"
          onClick={onRemove}
          aria-label={t("tasks.aria.remove", { file: file.name })}
          title={t("tasks.aria.remove", { file: file.name })}
        >
          <Trash2 />
        </Button>
      </div>
    </li>
  );
}
