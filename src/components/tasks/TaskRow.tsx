import { LoaderCircle, RotateCcw, Trash2 } from "lucide-react";
import { useTranslation } from "@/i18n";
import type { SubtitleFile } from "@/types/electron-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { getLocalizedError } from "@/utils/translationError";
import {
  clampProgress,
  getProgressDetail,
  getProgressIndicatorClass,
  getStatusLabel,
  getStatusVariant,
  isActiveStatus,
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
  const detail =
    isError
      ? getLocalizedError(progress.error, "task.progress.retry", t)
      : progress.status === "translating" || progress.status === "done"
        ? getProgressDetail(progress, t)
        : undefined;
  const model = progress.model || fallbackModel || t("tasks.model.notSet");
  const language = progress.targetLanguage || fallbackLanguage || t("tasks.language.notSet");

  return (
    <TableRow className="relative [&>td]:px-3 [&>td]:py-3.5">
      <TableCell className="pl-6!">
        <button
          type="button"
          className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          onClick={onOpen}
          aria-label={t("tasks.aria.viewDetails", { file: file.name })}
        />
        <p className="truncate font-medium" title={file.name}>
          {file.name}
        </p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground" title={file.path}>
          {getParentFolder(file.path) ?? file.path}
        </p>
      </TableCell>
      <TableCell>
        <Badge variant={getStatusVariant(progress.status)}>
          {isActiveStatus(progress.status) && (
            <LoaderCircle className="animate-spin" data-icon="inline-start" />
          )}
          {getStatusLabel(progress.status, t)}
        </Badge>
      </TableCell>
      <TableCell>
        <div className="flex flex-col gap-1.5">
          <Progress
            value={progressValue}
            indicatorClassName={getProgressIndicatorClass(progress.status)}
            aria-label={t("tasks.aria.progress", {
              file: file.name,
              progress: progressValue.toFixed(0),
            })}
          />
          <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
            <span className="shrink-0 tabular-nums">{progressValue.toFixed(0)}%</span>
            {detail && (
              <span className={cn("truncate", isError && "text-destructive")} title={detail}>
                {detail}
              </span>
            )}
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <p className="truncate" title={model}>{model}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground" title={language}>
          {language}
        </p>
      </TableCell>
      <TableCell className="pr-6!">
        <div className="relative flex justify-end gap-0.5">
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
            onClick={onRemove}
            aria-label={t("tasks.aria.remove", { file: file.name })}
            title={t("tasks.aria.remove", { file: file.name })}
          >
            <Trash2 />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}
