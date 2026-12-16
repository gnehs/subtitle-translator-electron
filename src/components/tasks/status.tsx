import { AlertCircle, CheckCircle2, Clock, LoaderCircle } from "lucide-react";
import type { BatchProgress, TranslationStatus } from "@/types/electron-api";
import { cn } from "@/lib/utils";

export type FileProgress = Pick<BatchProgress, "progress" | "status"> &
  Partial<Omit<BatchProgress, "progress" | "status" | "previewCues">> & {
    model?: string;
    targetLanguage?: string;
  };

type Translate = (id: string, values?: Record<string, unknown>) => string;

export const pendingProgress: FileProgress = { progress: 0, status: "pending" };

const activeStatuses: ReadonlySet<TranslationStatus> = new Set([
  "analyzing",
  "translating",
  "repairing",
  "fallback",
  "rendering",
]);

export function isActiveStatus(status: TranslationStatus | undefined): boolean {
  return status !== undefined && activeStatuses.has(status);
}

export function clampProgress(progress: FileProgress): number {
  return Math.max(0, Math.min(100, progress.progress || 0));
}

export function getStatusLabel(status: TranslationStatus, t: Translate): string {
  return t(`task.status.${status}`);
}

export function getProgressDetail(progress: FileProgress, t: Translate): string {
  switch (progress.status) {
    case "analyzing":
      return t("task.progress.analyzing");
    case "translating":
      return progress.currentCue && progress.totalCues
        ? t("task.progress.cue", {
            current: progress.currentCue,
            total: progress.totalCues,
          })
        : t("task.progress.translating");
    case "repairing":
      return t("task.progress.repairing");
    case "fallback":
      return t("task.progress.fallback");
    case "rendering":
      return t("task.progress.rendering");
    case "done":
      return t("task.progress.done");
    case "error":
      return progress.error
        ? t("task.progress.failedSummary")
        : t("task.progress.retry");
    case "pending":
      return t("task.progress.waiting");
  }
}

export function getProgressIndicatorClass(status: TranslationStatus): string | undefined {
  return status === "error" ? "bg-destructive" : undefined;
}

export function getStatusVariant(status: TranslationStatus) {
  if (status === "error") return "destructive" as const;
  if (status === "done") return "secondary" as const;
  if (isActiveStatus(status)) return "default" as const;
  return "outline" as const;
}

export function TaskStatusIcon({
  status,
  className,
}: {
  status: TranslationStatus;
  className?: string;
}) {
  const iconClassName = cn("size-4 shrink-0", className);
  if (status === "done") {
    return (
      <CheckCircle2
        className={cn(iconClassName, "text-emerald-600 dark:text-emerald-500")}
        aria-hidden="true"
      />
    );
  }
  if (status === "error") {
    return (
      <AlertCircle
        className={cn(iconClassName, "text-destructive")}
        aria-hidden="true"
      />
    );
  }
  if (isActiveStatus(status)) {
    return (
      <LoaderCircle
        className={cn(iconClassName, "animate-spin text-foreground")}
        aria-hidden="true"
      />
    );
  }
  return (
    <Clock
      className={cn(iconClassName, "text-muted-foreground")}
      aria-hidden="true"
    />
  );
}
