import type { ReactNode } from "react";
import { AlertCircle, FileText, LoaderCircle, RotateCcw } from "lucide-react";
import { useTranslation } from "@/i18n";
import type {
  AdaptiveSubtitleCuePreview,
  SubtitleCuePreview,
  SubtitleFile,
} from "@/types/electron-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import MarkdownContent from "@/components/MarkdownContent";
import { getLocalizedError } from "@/utils/translationError";
import {
  clampProgress,
  getProgressDetail,
  getProgressIndicatorClass,
  getStatusLabel,
  TaskStatusIcon,
  type FileProgress,
} from "./status";

export type PreviewLoadStatus = "idle" | "loading" | "success" | "error";

type TaskDetailSheetProps = {
  file: SubtitleFile | null;
  progress: FileProgress;
  fallbackModel: string;
  fallbackLanguage: string;
  analysis?: string;
  cues: SubtitleCuePreview[];
  previewLoadStatus: PreviewLoadStatus;
  previewLoadError: string;
  canRetry: boolean;
  onRetry: () => void;
  onReloadPreview: () => void;
  onClose: () => void;
};

function formatCueTime(value: SubtitleCuePreview["start"]): string {
  if (typeof value === "string") {
    return value.trim() || "—";
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return "—";
  }

  const totalMilliseconds = Math.round(value);
  const milliseconds = totalMilliseconds % 1000;
  const totalSeconds = Math.floor(totalMilliseconds / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  const wholeSeconds = [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return `${wholeSeconds}.${String(milliseconds).padStart(3, "0")}`;
}

function formatCueTimeRange(cue: SubtitleCuePreview): string {
  return `${formatCueTime(cue.start)} → ${formatCueTime(cue.end)}`;
}

function isAdaptivePreviewCue(
  cue: SubtitleCuePreview
): cue is AdaptiveSubtitleCuePreview {
  return cue.kind === "adaptive";
}

function formatSourceRange(cue: AdaptiveSubtitleCuePreview): string {
  // Adaptive source ids are zero-based internally; display user-facing cue numbers.
  const start = Math.max(0, Math.trunc(cue.sourceStart)) + 1;
  const end = Math.max(start - 1, Math.trunc(cue.sourceEnd)) + 1;
  return start === end ? `#${start}` : `#${start}–#${end}`;
}

function formatUsageValue(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString()
    : "—";
}

function getParentPath(filePath: string): string {
  const separatorIndex = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return separatorIndex > 0 ? filePath.slice(0, separatorIndex) : filePath;
}

function DetailSection({
  title,
  titleId,
  action,
  children,
}: {
  title: string;
  titleId: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-t px-5 py-5" aria-labelledby={titleId}>
      <div className="mb-3 flex min-h-7 items-center justify-between gap-3">
        <h3 id={titleId} className="text-sm font-medium">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function TaskDetailSheet({
  file,
  progress,
  fallbackModel,
  fallbackLanguage,
  analysis,
  cues,
  previewLoadStatus,
  previewLoadError,
  canRetry,
  onRetry,
  onReloadPreview,
  onClose,
}: TaskDetailSheetProps) {
  const { t } = useTranslation();
  const progressValue = clampProgress(progress);
  const usage = progress.usageSummary;
  const outputPaths =
    progress.outputPaths ?? (progress.outputPath ? [progress.outputPath] : []);
  const metadata = [
    { label: t("tasks.model.label"), value: progress.model || fallbackModel || t("tasks.model.notSet") },
    { label: t("tasks.language.label"), value: progress.targetLanguage || fallbackLanguage || t("tasks.language.notSet") },
    ...(progress.mode
      ? [{ label: t("tasks.mode.label"), value: t(`tasks.mode.${progress.mode}`) }]
      : []),
  ];

  return (
    <Sheet open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="gap-0 overflow-hidden p-0 data-[side=right]:sm:max-w-xl">
        <SheetHeader className="gap-1 border-b px-5 py-4 pr-12">
          <SheetTitle className="truncate text-base" title={file?.name}>
            {file?.name}
          </SheetTitle>
          <SheetDescription
            dir="rtl"
            className="truncate text-left text-xs"
            title={file?.path}
          >
            {file ? `\u200e${getParentPath(file.path)}\u200e` : ""}
          </SheetDescription>
        </SheetHeader>
        {file && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-4 px-5 py-5">
              <div className="flex items-center justify-between gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="flex items-center gap-2 font-medium">
                    <TaskStatusIcon status={progress.status} />
                    {getStatusLabel(progress.status, t)}
                  </p>
                  {progress.status !== "error" && (
                    <p className="truncate text-sm text-muted-foreground">
                      {getProgressDetail(progress, t)}
                    </p>
                  )}
                </div>
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {progressValue.toFixed(0)}%
                </p>
              </div>
              <Progress
                value={progressValue}
                className="h-1.5"
                indicatorClassName={getProgressIndicatorClass(progress.status)}
                aria-label={t("tasks.aria.progress", {
                  file: file.name,
                  progress: progressValue.toFixed(0),
                })}
              />
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
                {metadata.map((item) => (
                  <div key={item.label} className="contents">
                    <dt className="text-muted-foreground">{item.label}</dt>
                    <dd className="truncate" title={item.value}>{item.value}</dd>
                  </div>
                ))}
                {outputPaths.length > 0 && (
                  <>
                    <dt className="text-muted-foreground">{t("tasks.details.output")}</dt>
                    <dd className="flex flex-col gap-1 break-all select-text">
                      {outputPaths.map((outputPath) => (
                        <span key={outputPath}>{outputPath}</span>
                      ))}
                    </dd>
                  </>
                )}
              </dl>
            </div>

            {progress.status === "error" && (
              <DetailSection
                title={t("tasks.details.error")}
                titleId="task-error-details-title"
                action={
                  <Button variant="outline" size="sm" disabled={!canRetry} onClick={onRetry}>
                    <RotateCcw data-icon="inline-start" />
                    {t("tasks.details.retry")}
                  </Button>
                }
              >
                <pre className="max-h-48 overflow-y-auto rounded-lg border border-destructive/20 bg-destructive/5 p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere]">
                  {getLocalizedError(progress.error, "toast.unknownError", t)}
                </pre>
              </DetailSection>
            )}

            {usage && (
              <DetailSection title={t("tasks.details.usage")} titleId="task-usage-title">
                <dl className="grid grid-cols-2 overflow-hidden rounded-lg border sm:grid-cols-4">
                  {[
                    { labelId: "tasks.details.usage.requests", value: usage.requestCount },
                    { labelId: "tasks.details.usage.input", value: usage.inputTokens },
                    { labelId: "tasks.details.usage.output", value: usage.outputTokens },
                    { labelId: "tasks.details.usage.cached", value: usage.cachedInputTokens },
                  ].map(({ labelId, value }) => (
                    <div
                      key={labelId}
                      className="flex flex-col gap-1 border-b px-3 py-2.5 odd:border-r sm:border-b-0 sm:border-r sm:last:border-r-0"
                    >
                      <dt className="truncate text-xs text-muted-foreground">{t(labelId)}</dt>
                      <dd className="font-medium tabular-nums">{formatUsageValue(value)}</dd>
                    </div>
                  ))}
                </dl>
              </DetailSection>
            )}

            {progress.warnings && progress.warnings.length > 0 && (
              <DetailSection title={t("tasks.details.warnings")} titleId="task-warnings-title">
                <ul className="list-disc space-y-1 pl-5 text-sm text-amber-700 dark:text-amber-300">
                  {progress.warnings.map((warning, index) => (
                    <li key={`${warning.code}-${index}`}>{warning.message}</li>
                  ))}
                </ul>
              </DetailSection>
            )}

            {analysis && (
              <DetailSection title={t("tasks.details.context")} titleId="task-context-title">
                <MarkdownContent>{analysis}</MarkdownContent>
              </DetailSection>
            )}

            <DetailSection
              title={t("tasks.details.transcript")}
              titleId="task-transcript-title"
              action={
                previewLoadStatus === "success" && cues.length > 0 ? (
                  <Badge variant="secondary">
                    {t("tasks.details.cues", { count: cues.length })}
                  </Badge>
                ) : undefined
              }
            >
              {previewLoadStatus === "loading" ? (
                <p
                  className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
                  aria-live="polite"
                >
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  {t("tasks.details.previewLoading")}
                </p>
              ) : previewLoadStatus === "error" ? (
                <Empty className="rounded-lg border px-5 py-8">
                  <EmptyHeader role="alert">
                    <EmptyMedia variant="icon">
                      <AlertCircle />
                    </EmptyMedia>
                    <EmptyTitle>{t("tasks.details.previewError")}</EmptyTitle>
                    <EmptyDescription>{previewLoadError}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button variant="outline" size="sm" onClick={onReloadPreview}>
                      <RotateCcw data-icon="inline-start" />
                      {t("tasks.details.previewRetry")}
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : cues.length === 0 ? (
                <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                  <FileText className="size-4" aria-hidden="true" />
                  {t("tasks.details.noCues")}
                </p>
              ) : (
                <ol className="-mx-5 divide-y border-y">
                  {cues.map((cue, index) =>
                    isAdaptivePreviewCue(cue) ? (
                      <AdaptiveCue key={`${cue.sourceStart}-${cue.sourceEnd}-${index}`} cue={cue} />
                    ) : (
                      <li key={`${cue.start}-${index}`} className="flex flex-col gap-0.5 px-5 py-3 text-sm leading-6">
                        <span className="font-mono text-xs text-muted-foreground tabular-nums">
                          {formatCueTimeRange(cue)}
                        </span>
                        <span>{cue.translatedText || cue.text}</span>
                        {cue.translatedText && cue.translatedText !== cue.text && (
                          <span className="text-muted-foreground">{cue.text}</span>
                        )}
                      </li>
                    )
                  )}
                </ol>
              )}
            </DetailSection>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function AdaptiveCue({ cue }: { cue: AdaptiveSubtitleCuePreview }) {
  const { t } = useTranslation();
  const originMessageId =
    cue.origin === "repair"
      ? "tasks.details.preview.origin.repaired"
      : cue.origin === "strict-fallback"
        ? "tasks.details.preview.origin.strictFallback"
        : "tasks.details.preview.origin.adaptive";

  return (
    <li className="flex flex-col gap-1 px-5 py-3 text-sm leading-6">
      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span className="font-mono tabular-nums">{formatCueTimeRange(cue)}</span>
        <span className="flex items-center gap-2">
          <span className="font-mono">{formatSourceRange(cue)}</span>
          {cue.origin !== "adaptive" && (
            <Badge variant="outline">{t(originMessageId)}</Badge>
          )}
        </span>
      </div>
      <p>{cue.targetText}</p>
      <p className="whitespace-pre-wrap text-muted-foreground">{cue.sourceTexts.join("\n")}</p>
      {cue.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-amber-700 dark:text-amber-300">
          {cue.warnings.map((warning, warningIndex) => (
            <li key={`${warning.code}-${warningIndex}`}>{warning.message}</li>
          ))}
        </ul>
      )}
    </li>
  );
}
