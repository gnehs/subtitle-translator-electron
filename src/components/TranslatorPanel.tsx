import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocalStorage } from "usehooks-ts";
import { toast } from "sonner";
import useFile from "@/hooks/useFile";
import useModel from "@/hooks/useModel";
import usePrompt from "@/hooks/usePrompt";
import useAdaptivePrompt from "@/hooks/useAdaptivePrompt";
import useTranslationMode from "@/hooks/useTranslationMode";
import useDelay from "@/hooks/useDelay";
import useRPM from "@/hooks/useRPM";
import useTranslationConcurrency from "@/hooks/useTranslationConcurrency";
import useTranslationSuccessCount, {
  TRANSLATION_SUCCESS_THRESHOLD,
} from "@/hooks/useTranslationSuccessCount";
import { useTranslation } from "@/i18n";
import { useAPIHost, useAPIKeys } from "@/hooks/useOpenAI";
import { getFilePath } from "@/utils/filePath";
import BuyMeACoffee from "@/components/BuyMeACoffee";
import type {
  AvailableModel,
  SubtitleCuePreview,
  SubtitleFile,
  SubtitleOutputFormat,
  TranslationMode,
} from "@/types/electron-api";
import { translationModes } from "@/types/electron-api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  ListX,
  LoaderCircle,
  Play,
  Plus,
  Upload,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { noDragRegionStyle } from "@/lib/appRegion";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import FontPicker from "@/components/FontPicker";
import TaskRow from "@/components/tasks/TaskRow";
import TaskDetailSheet, {
  type PreviewLoadStatus,
} from "@/components/tasks/TaskDetailSheet";
import {
  clampProgress,
  isActiveStatus,
  pendingProgress,
  TaskStatusIcon,
  type FileProgress,
} from "@/components/tasks/status";
import { getLocalizedError } from "@/utils/translationError";
import {
  isAdaptiveCheckpointHeader,
  type AdaptiveCheckpointHeader,
} from "@/utils/adaptiveCheckpoint";

type ModelLoadStatus = "idle" | "loading" | "success" | "error";

type TranslatorPanelProps = {
  addTaskRequest: number;
  headerSlot: HTMLElement | null;
};

const supportedExtensions = [".ass", ".ssa", ".srt", ".vtt", ".json"];
const subtitleOutputFormats: readonly SubtitleOutputFormat[] = [
  "srt-translation",
  "srt-bilingual",
  "srt-original-translation",
  "ass-bilingual",
  "ass-original-translation",
];
const adaptiveOutputFormats: readonly SubtitleOutputFormat[] = [
  "srt-translation",
  "ass-bilingual",
];
const DEFAULT_CONTEXT_SIZE = 5;
const MAX_CONTEXT_SIZE = 100;

function getLegacyOutputFormat(): SubtitleOutputFormat {
  if (typeof window === "undefined") return "srt-translation";

  try {
    const stored = window.localStorage.getItem("subtitle_output_format");
    if (!stored) return "srt-translation";
    let parsed: unknown;
    try {
      parsed = JSON.parse(stored);
    } catch {
      parsed = stored;
    }
    return typeof parsed === "string" && subtitleOutputFormats.includes(parsed as SubtitleOutputFormat)
      ? (parsed as SubtitleOutputFormat)
      : "srt-translation";
  } catch {
    return "srt-translation";
  }
}

function normalizeContextSize(value: unknown): number {
  const numericValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numericValue)) return DEFAULT_CONTEXT_SIZE;
  return Math.min(MAX_CONTEXT_SIZE, Math.max(0, Math.round(numericValue)));
}

export default function TranslatorPanel({ addTaskRequest, headerSlot }: TranslatorPanelProps) {
  const { i18n, t } = useTranslation();
  const [files, setFiles] = useFile();
  const [lang, setLang] = useLocalStorage("translate_lang", "");
  const [additional, setAdditional] = useLocalStorage("translate_additional", "");
  const [contextSize, setContextSize] = useLocalStorage(
    "translate_context_size",
    DEFAULT_CONTEXT_SIZE
  );
  const normalizedContextSize = normalizeContextSize(contextSize);
  const [model, setModel] = useModel();
  const [strictPrompt] = usePrompt();
  const [adaptivePrompt] = useAdaptivePrompt();
  const [mode, setMode] = useTranslationMode();
  const [delay] = useDelay();
  const [keys] = useAPIKeys();
  const [apiHost] = useAPIHost();
  const apiKey = keys.find((key) => key.trim().length > 0)?.trim() || "";
  const normalizedApiHost = apiHost.trim();
  const [requestsPerMinute] = useRPM();
  const [concurrency] = useTranslationConcurrency();
  const [translationSuccessCount, incrementTranslationSuccessCount] =
    useTranslationSuccessCount();
  const [strictOutputFormat, setStrictOutputFormat] =
    useLocalStorage<SubtitleOutputFormat>(
      "strict_output_format",
      getLegacyOutputFormat
    );
  const [adaptiveOutputFormat, setAdaptiveOutputFormat] =
    useLocalStorage<SubtitleOutputFormat>(
      "adaptive_output_format",
      "srt-translation"
    );
  const [assTranslationFont, setAssTranslationFont] = useLocalStorage(
    "ass_translation_font",
    ""
  );
  const [assOriginalFont, setAssOriginalFont] = useLocalStorage(
    "ass_original_font",
    ""
  );
  const [outputDirectory, setOutputDirectory] = useLocalStorage(
    "translate_output_directory",
    ""
  );
  const [taskModel, setTaskModel] = useState(model);
  const [isChoosingOutputDirectory, setIsChoosingOutputDirectory] = useState(false);
  const [batchProgress, setBatchProgress] = useState<Record<string, FileProgress>>({});
  const [pendingFiles, setPendingFiles] = useState<SubtitleFile[]>([]);
  const [pendingUnsupportedFiles, setPendingUnsupportedFiles] = useState<string[]>([]);
  const [pendingCheckpointHeaders, setPendingCheckpointHeaders] =
    useState<Record<string, AdaptiveCheckpointHeader | undefined>>({});
  const [selectedFile, setSelectedFile] = useState<SubtitleFile | null>(null);
  const [cues, setCues] = useState<SubtitleCuePreview[]>([]);
  const [previewLoadStatus, setPreviewLoadStatus] =
    useState<PreviewLoadStatus>("idle");
  const [previewLoadError, setPreviewLoadError] = useState("");
  const [selectedAnalysis, setSelectedAnalysis] = useState<string | undefined>();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [activeTranslationCount, setActiveTranslationCount] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [availableModels, setAvailableModels] = useState<AvailableModel[]>([]);
  const [modelLoadStatus, setModelLoadStatus] = useState<ModelLoadStatus>("idle");
  const [modelLoadError, setModelLoadError] = useState("");
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const isTranslating = activeTranslationCount > 0;
  const outputFormat = mode === "adaptive" ? adaptiveOutputFormat : strictOutputFormat;
  const prompt = mode === "adaptive" ? adaptivePrompt : strictPrompt;
  const hasAdaptiveUnsupportedPendingFile = pendingFiles.some((file) => {
    const lowerName = file.name.toLowerCase();
    return mode === "adaptive" && (
      lowerName.endsWith(".ass") ||
      lowerName.endsWith(".ssa") ||
      (lowerName.endsWith(".json") &&
        !isAdaptiveCheckpointHeader(pendingCheckpointHeaders[file.path]))
    );
  });
  const adaptiveUnsupportedPendingNames = Array.from(
    new Set([
      ...pendingUnsupportedFiles,
      ...pendingFiles
        .filter((file) => {
          const lowerName = file.name.toLowerCase();
          return mode === "adaptive" &&
            (lowerName.endsWith(".ass") ||
              lowerName.endsWith(".ssa") ||
              (lowerName.endsWith(".json") &&
                !isAdaptiveCheckpointHeader(pendingCheckpointHeaders[file.path])));
        })
        .map((file) => file.name),
    ])
  );
  const hasUnsupportedPendingFiles =
    pendingUnsupportedFiles.length > 0 || hasAdaptiveUnsupportedPendingFile;

  useEffect(() => {
    if (!adaptiveOutputFormats.includes(adaptiveOutputFormat)) {
      setAdaptiveOutputFormat("srt-translation");
    }
  }, [adaptiveOutputFormat, setAdaptiveOutputFormat]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastPreviewUpdateRef = useRef(0);
  const previewRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);
  const handledAddTaskRequestRef = useRef(0);
  const finalPreviewCuesRef = useRef(
    new Map<string, SubtitleCuePreview[]>()
  );
  const activeJobIdsRef = useRef(new Map<string, string>());

  useEffect(() => {
    if (!window.electronAPI?.onBatchProgress) return;
    const unsubscribe = window.electronAPI.onBatchProgress((data) => {
      if (
        !data.jobId ||
        activeJobIdsRef.current.get(data.filePath) !== data.jobId
      ) {
        return;
      }
      const { previewCues, ...progressData } = data;
      setBatchProgress((previous) => ({
        ...previous,
        [data.filePath]: {
          ...previous[data.filePath],
          ...progressData,
          analysis:
            data.analysis === undefined
              ? previous[data.filePath]?.analysis
              : data.analysis ?? undefined,
        },
      }));

      if (previewCues) {
        finalPreviewCuesRef.current.set(data.filePath, previewCues);
        if (selectedFile?.path === data.filePath) {
          previewRequestIdRef.current += 1;
          setCues(previewCues);
          setPreviewLoadStatus("success");
          setPreviewLoadError("");
        }
      }

      if (
        selectedFile?.path === data.filePath &&
        data.analysis !== undefined
      ) {
        setSelectedAnalysis(data.analysis ?? undefined);
      }

      const now = Date.now();
      if (
        selectedFile?.path === data.filePath &&
        previewLoadStatus === "success" &&
        data.status === "translating" &&
        !previewCues &&
        now - lastPreviewUpdateRef.current > 800
      ) {
        lastPreviewUpdateRef.current = now;
        void loadCues(data.filePath, false, data.outputPath);
      }

      if (data.status === "error") {
        toast.error(
          t("toast.translationFailed", {
            error: getLocalizedError(data.error || data.filePath, "toast.unknownError", t),
          })
        );
      }
      if (data.status === "done") {
        incrementTranslationSuccessCount();
        toast.success(
          t("toast.translationCompleted", {
            file: data.filePath.split(/[\\/]/).at(-1) || data.filePath,
          })
        );
      }
      if (data.status === "done" || data.status === "error") {
        activeJobIdsRef.current.delete(data.filePath);
      }
    });

    return unsubscribe;
  }, [
    i18n.locale,
    incrementTranslationSuccessCount,
    previewLoadStatus,
    selectedFile,
  ]);

  useEffect(() => {
    if (!addDialogOpen) {
      setModelPickerOpen(false);
      setModelSearch("");
      return;
    }

    const controller = new AbortController();
    if (!apiKey || !normalizedApiHost) {
      setAvailableModels([]);
      setModelLoadStatus("idle");
      setModelLoadError("");
      return () => controller.abort();
    }

    if (typeof window.electronAPI?.listModels !== "function") {
      setAvailableModels([]);
      setModelLoadStatus("error");
      setModelLoadError(t("toast.modelListUnavailable"));
      return () => controller.abort();
    }

    setModelLoadStatus("loading");
    setModelLoadError("");
    setAvailableModels([]);

    void window.electronAPI
      .listModels({ apiKey, apiHost: normalizedApiHost })
      .then((models) => {
        if (controller.signal.aborted) return;

        const uniqueModels = Array.from(
          new Map(models.map((modelInfo) => [modelInfo.id, modelInfo])).values()
        ).sort((left, right) => left.id.localeCompare(right.id));
        setAvailableModels(uniqueModels);
        setModelLoadStatus("success");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;

        setAvailableModels([]);
        setModelLoadStatus("error");
        setModelLoadError(getLocalizedError(error, "toast.modelListFailed", t));
      });

    return () => controller.abort();
  }, [addDialogOpen, apiKey, normalizedApiHost]);

  useEffect(() => {
    if (
      addTaskRequest === 0 ||
      addTaskRequest === handledAddTaskRequestRef.current
    ) {
      return;
    }
    handledAddTaskRequestRef.current = addTaskRequest;
    fileInputRef.current?.click();
  }, [addTaskRequest]);

  const completedCount = files.filter(
    (file) => batchProgress[file.path]?.status === "done"
  ).length;
  const activeCount = files.filter((file) =>
    isActiveStatus(batchProgress[file.path]?.status)
  ).length;
  const failedCount = files.filter(
    (file) => batchProgress[file.path]?.status === "error"
  ).length;
  const pendingCount = files.length - activeCount - completedCount - failedCount;
  const statusCounts = [
    { status: "translating", count: activeCount, labelId: "tasks.summary.active" },
    { status: "done", count: completedCount, labelId: "tasks.queue.completed" },
    { status: "error", count: failedCount, labelId: "tasks.summary.failed" },
    { status: "pending", count: pendingCount, labelId: "tasks.summary.pending" },
  ] as const;
  const overallProgress = files.length === 0
    ? 0
    : files.reduce(
        (sum, file) => sum + clampProgress(batchProgress[file.path] ?? pendingProgress),
        0
      ) / files.length;
  const shouldShowCoffeeBanner =
    translationSuccessCount > TRANSLATION_SUCCESS_THRESHOLD;

  const customModelValue = modelSearch.trim();
  const normalizedModelSearch = customModelValue.toLowerCase();
  const filteredModels = availableModels.filter((modelInfo) =>
    modelInfo.id.toLowerCase().includes(normalizedModelSearch)
  );
  const hasCustomModelOption =
    customModelValue.length > 0 &&
    !availableModels.some(
      (modelInfo) => modelInfo.id.toLowerCase() === normalizedModelSearch
    );

  const selectModel = (nextModel: string) => {
    const normalizedModel = nextModel.trim();
    if (!normalizedModel) return;
    setTaskModel(normalizedModel);
    setModelPickerOpen(false);
    setModelSearch("");
  };

  const handleModelPickerChange = (open: boolean) => {
    setModelPickerOpen(open);
    if (!open) setModelSearch("");
  };

  const resolveSelectedFiles = async (selectedFiles: File[]) => {
    const accepted: SubtitleFile[] = [];
    const adaptiveUnsupported: string[] = [];
    const checkpointHeaders: Record<string, AdaptiveCheckpointHeader | undefined> = {};
    let rejectedCount = 0;

    for (const file of selectedFiles) {
      const lowerName = file.name.toLowerCase();
      if (!supportedExtensions.some((extension) => lowerName.endsWith(extension))) {
        rejectedCount += 1;
        continue;
      }

      if (mode === "adaptive" && (lowerName.endsWith(".ass") || lowerName.endsWith(".ssa"))) {
        adaptiveUnsupported.push(file.name);
        continue;
      }

      let checkpointHeader: AdaptiveCheckpointHeader | undefined;
      if (lowerName.endsWith(".json")) {
        try {
          const text = typeof file.text === "function" ? await file.text() : "";
          const parsed: unknown = JSON.parse(text);
          if (typeof parsed === "object" && parsed !== null) {
            checkpointHeader = parsed as AdaptiveCheckpointHeader;
          }
        } catch {
          checkpointHeader = undefined;
        }
        if (mode === "adaptive" && !isAdaptiveCheckpointHeader(checkpointHeader)) {
          adaptiveUnsupported.push(file.name);
          continue;
        }
      }

      try {
        const path = getFilePath(file);
        if (!path || files.some((item) => item.path === path) || accepted.some((item) => item.path === path)) {
          continue;
        }
        if (lowerName.endsWith(".json")) {
          checkpointHeaders[path] = checkpointHeader;
        }
        accepted.push({ path, name: file.name });
      } catch (error: unknown) {
        toast.error(getLocalizedError(error, "toast.fileReadFailed", t));
      }
    }

    if (rejectedCount > 0) {
      toast.error(t("toast.filesSkipped", { count: rejectedCount }));
    }
    return { accepted, adaptiveUnsupported, checkpointHeaders };
  };

  const requestAddFiles = async (selectedFiles: File[]) => {
    const { accepted: nextFiles, adaptiveUnsupported, checkpointHeaders } =
      await resolveSelectedFiles(selectedFiles);
    if (nextFiles.length === 0 && adaptiveUnsupported.length === 0) return;
    setTaskModel(model);
    setPendingFiles(nextFiles);
    setPendingUnsupportedFiles(adaptiveUnsupported);
    setPendingCheckpointHeaders(checkpointHeaders);
    setAddDialogOpen(true);
  };

  const chooseOutputDirectory = async () => {
    if (!window.electronAPI?.selectDirectory) {
      toast.error(t("toast.outputDirectoryUnavailable"));
      return;
    }

    setIsChoosingOutputDirectory(true);
    try {
      const selectedDirectory = await window.electronAPI.selectDirectory(
        outputDirectory || undefined
      );
      if (selectedDirectory) setOutputDirectory(selectedDirectory);
    } catch (error: unknown) {
      toast.error(getLocalizedError(error, "toast.outputDirectoryFailed", t));
    } finally {
      setIsChoosingOutputDirectory(false);
    }
  };

  const loadCues = async (
    filePath: string,
    showLoading = true,
    outputPath?: string
  ) => {
    const requestId = ++previewRequestIdRef.current;
    if (showLoading) {
      setPreviewLoadStatus("loading");
      setPreviewLoadError("");
    }

    try {
      const preview = await window.electronAPI.getSubtitlePreview({
        filePath,
        outputPath,
      });
      if (requestId !== previewRequestIdRef.current) return;
      setCues(preview.cues);
      setPreviewLoadStatus("success");
      setPreviewLoadError("");
    } catch (error: unknown) {
      if (requestId !== previewRequestIdRef.current) return;
      if (!showLoading) return;
      setPreviewLoadStatus("error");
      setPreviewLoadError(
        getLocalizedError(error, "toast.subtitleLoadFailed", t)
      );
    }
  };

  const openDetails = async (file: SubtitleFile) => {
    const detailRequestId = ++detailRequestIdRef.current;
    // Invalidate an older file's in-flight preview even when this file can be
    // rendered immediately from the final-preview cache.
    previewRequestIdRef.current += 1;
    setSelectedFile(file);
    setSelectedAnalysis(batchProgress[file.path]?.analysis ?? undefined);
    setCues([]);
    const cachedPreview = finalPreviewCuesRef.current.get(file.path);
    if (cachedPreview) {
      setCues(cachedPreview);
      setPreviewLoadStatus("success");
      setPreviewLoadError("");
    } else {
      await loadCues(
        file.path,
        true,
        batchProgress[file.path]?.outputPath
      );
    }
    try {
      const analysis = await window.electronAPI.getAnalysis(file.path);
      if (detailRequestId !== detailRequestIdRef.current) return;
      if (analysis) {
        setSelectedAnalysis(analysis);
        setBatchProgress((previous) => ({
          ...previous,
          [file.path]: {
            ...(previous[file.path] || { progress: 0, status: "pending" }),
            analysis,
          },
        }));
      }
    } catch {
      // Analysis is optional for the detail view.
    }
  };

  const closeDetails = () => {
    detailRequestIdRef.current += 1;
    previewRequestIdRef.current += 1;
    setSelectedFile(null);
    setSelectedAnalysis(undefined);
    setCues([]);
    setPreviewLoadStatus("idle");
    setPreviewLoadError("");
  };

  const removeFile = (filePath: string) => {
    const jobId = activeJobIdsRef.current.get(filePath);
    if (jobId) window.electronAPI.cancelTranslation(filePath, jobId);
    activeJobIdsRef.current.delete(filePath);
    finalPreviewCuesRef.current.delete(filePath);
    setFiles(files.filter((file) => file.path !== filePath));
    setBatchProgress((previous) => {
      const next = { ...previous };
      delete next[filePath];
      return next;
    });
    if (selectedFile?.path === filePath) closeDetails();
    toast.success(t("toast.taskRemoved"));
  };

  const clearCompletedFiles = () => {
    if (completedCount === 0) return;
    const shouldCloseSelectedDetails =
      selectedFile !== null &&
      batchProgress[selectedFile.path]?.status === "done";
    const remaining = files.filter((file) => batchProgress[file.path]?.status !== "done");
    for (const file of files) {
      if (batchProgress[file.path]?.status === "done") {
        finalPreviewCuesRef.current.delete(file.path);
        activeJobIdsRef.current.delete(file.path);
      }
    }
    setFiles(remaining);
    setBatchProgress((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([path]) => remaining.some((file) => file.path === path)))
    );
    if (shouldCloseSelectedDetails) closeDetails();
    toast.success(t("toast.completedCleared", { count: completedCount }));
  };

  const startBatchTranslation = async (
    filesToTranslate: SubtitleFile[],
    translationModel: string
  ) => {
    const translatableFiles = filesToTranslate.filter(
      (file) => batchProgress[file.path]?.status !== "done"
    );
    if (translatableFiles.length === 0) return;
    const batchMode: TranslationMode =
      batchProgress[translatableFiles[0].path]?.mode || mode;
    const batchPrompt = batchMode === "adaptive" ? adaptivePrompt : strictPrompt;
    const batchOutputFormat =
      batchMode === "adaptive" ? adaptiveOutputFormat : strictOutputFormat;
    if (!lang.trim()) {
      toast.error(t("toast.targetLanguageRequired"));
      return;
    }
    if (!keys.some((key) => key.trim().length > 0)) {
      toast.error(t("toast.apiKeyRequired"));
      return;
    }
    if (
      batchMode === "adaptive" &&
      !adaptiveOutputFormats.includes(batchOutputFormat)
    ) {
      toast.error(t("error.adaptiveUnsupportedOutputFormat"));
      return;
    }
    if (
      batchMode === "adaptive" &&
      translatableFiles.some((file) => {
        const lowerName = file.name.toLowerCase();
        return (
          lowerName.endsWith(".ass") ||
          lowerName.endsWith(".ssa") ||
          (lowerName.endsWith(".json") &&
            !isAdaptiveCheckpointHeader(pendingCheckpointHeaders[file.path]))
        );
      })
    ) {
      toast.error(t("error.adaptiveUnsupportedInputFormat"));
      return;
    }

    const jobId = window.crypto.randomUUID();
    for (const file of translatableFiles) {
      finalPreviewCuesRef.current.delete(file.path);
      activeJobIdsRef.current.set(file.path, jobId);
    }
    if (
      selectedFile &&
      translatableFiles.some((file) => file.path === selectedFile.path)
    ) {
      previewRequestIdRef.current += 1;
      setCues([]);
      setPreviewLoadStatus("idle");
      setPreviewLoadError("");
    }

    setActiveTranslationCount((count) => count + 1);
    setBatchProgress((previous) => ({
      ...previous,
      ...Object.fromEntries(
        translatableFiles.map((file) => [
          file.path,
          {
            progress: 0,
            status: "pending" as const,
            mode: batchMode,
            model: translationModel,
            targetLanguage: lang,
          },
        ])
      ),
    }));

    try {
      await window.electronAPI.translateBatch({
        jobId,
        files: translatableFiles,
        params: {
          apiKeys: keys,
          apiHost,
          model: translationModel,
          prompt: batchPrompt,
          mode: batchMode,
          lang,
          additional,
          outputFormat: batchOutputFormat,
          assFonts: {
            translationFont: assTranslationFont,
            originalFont: assOriginalFont,
          },
          concurrency,
          contextSize: normalizedContextSize,
          delay: delay * 1000,
          requestsPerMinute,
          outputDirectory: outputDirectory || undefined,
        },
      });
    } catch (error: unknown) {
      const errorMessage = getLocalizedError(error, "toast.unknownError", t);
      setBatchProgress((previous) => {
        const next = { ...previous };
        for (const file of translatableFiles) {
          if (activeJobIdsRef.current.get(file.path) !== jobId) continue;
          const current = previous[file.path];
          if (current?.status === "done") continue;
          next[file.path] = {
            ...current,
            progress: current?.progress ?? 0,
            status: "error",
            error: errorMessage,
            mode: current?.mode ?? batchMode,
            model: current?.model ?? translationModel,
            targetLanguage: current?.targetLanguage ?? lang,
          };
        }
        return next;
      });
      toast.error(
        t("toast.translationJobFailed", {
          error: errorMessage,
        })
      );
    } finally {
      setActiveTranslationCount((count) => Math.max(0, count - 1));
    }
  };

  const addPendingTasks = () => {
    const filesToTranslate = pendingFiles;
    const translationModel = taskModel.trim();
    if (filesToTranslate.length === 0 || !translationModel) return;
    if (!lang.trim()) {
      toast.error(t("toast.targetLanguageRequired"));
      return;
    }
    if (!keys.some((key) => key.trim().length > 0)) {
      toast.error(t("toast.apiKeyRequired"));
      return;
    }
    if (hasUnsupportedPendingFiles) {
      toast.error(t("error.adaptiveUnsupportedInputFormat"));
      return;
    }

    setModel(translationModel);
    setFiles([...files, ...filesToTranslate]);
    setPendingFiles([]);
    setModelPickerOpen(false);
    setModelSearch("");
    setAddDialogOpen(false);
    toast.success(t("toast.tasksAdded", { count: filesToTranslate.length }));
    void startBatchTranslation(filesToTranslate, translationModel);
  };

  const retryTask = (file: SubtitleFile) => {
    const translationModel = (batchProgress[file.path]?.model || model).trim();
    if (translationModel) void startBatchTranslation([file], translationModel);
  };
  const canRetry = (file: SubtitleFile) =>
    !isTranslating && (batchProgress[file.path]?.model || model).trim().length > 0;

  const fontPickerLabels = {
    placeholder: t("tasks.output.fontPlaceholder"),
    useDefaultLabel: t("tasks.output.fontUseDefault"),
    searchPlaceholder: t("tasks.output.fontSearch"),
    loadingLabel: t("tasks.output.fontLoading"),
    emptyLabel: t("tasks.output.fontEmpty"),
    unavailableLabel: t("tasks.output.fontUnavailable"),
  };

  const hasCustomAdvancedSettings =
    outputDirectory.length > 0 ||
    normalizedContextSize !== DEFAULT_CONTEXT_SIZE ||
    (outputFormat.startsWith("ass-") &&
      (assTranslationFont.length > 0 || assOriginalFont.length > 0));

  const modelHelp = !apiKey
    ? t("tasks.model.helpNoKey")
    : modelLoadStatus === "loading"
      ? t("tasks.model.loading")
      : modelLoadStatus === "error"
        ? t("tasks.model.loadError", { error: modelLoadError })
        : undefined;

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(event) => {
        event.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setIsDragging(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setIsDragging(false);
        void requestAddFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={supportedExtensions.join(",")}
        multiple
        className="hidden"
        onChange={(event) => {
          void requestAddFiles(Array.from(event.target.files || []));
          event.currentTarget.value = "";
        }}
      />

      {files.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pt-10">
          <div className="flex w-full max-w-xl flex-1 flex-col justify-center gap-4 pb-10">
            <Empty className="flex-none rounded-2xl border-2 border-dashed px-8 py-14">
              <EmptyHeader>
                <EmptyMedia variant="icon" className="size-12 rounded-xl [&_svg:not([class*='size-'])]:size-6">
                  <Upload />
                </EmptyMedia>
                <EmptyTitle className="text-lg">{t("tasks.empty.dropTitle")}</EmptyTitle>
                <EmptyDescription>{t("tasks.empty.dropDescription")}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => fileInputRef.current?.click()}>
                  <FolderOpen data-icon="inline-start" />
                  {t("tasks.empty.chooseFile")}
                </Button>
                <p className="text-xs text-muted-foreground">{t("tasks.empty.formats")}</p>
              </EmptyContent>
            </Empty>
            <p className="text-center text-xs text-balance text-muted-foreground">
              {t("tasks.empty.checkpoint")}
            </p>
          </div>
          {shouldShowCoffeeBanner && (
            <BuyMeACoffee
              dismissible
              className="w-full max-w-2xl shrink-0 rounded-t-xl rounded-b-none border-b-0"
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto [&_[data-slot=table-container]]:overflow-visible">
          <Table className="table-fixed">
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow className="hover:bg-transparent [&>th]:h-11 [&>th]:px-3">
                <TableHead className="pl-6!">{t("tasks.table.file")}</TableHead>
                <TableHead className="w-28">{t("tasks.table.status")}</TableHead>
                <TableHead className="w-[28%]">{t("tasks.table.progress")}</TableHead>
                <TableHead className="hidden w-[20%] lg:table-cell">{t("tasks.table.settings")}</TableHead>
                <TableHead className="w-24 pr-6! text-right">{t("tasks.table.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {files.map((file) => (
                <TaskRow
                  key={file.path}
                  file={file}
                  progress={batchProgress[file.path] ?? pendingProgress}
                  fallbackModel={model}
                  fallbackLanguage={lang}
                  canRetry={canRetry(file)}
                  onOpen={() => void openDetails(file)}
                  onRetry={() => retryTask(file)}
                  onRemove={() => removeFile(file.path)}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {files.length > 0 && (
        <footer
          className="flex h-9 shrink-0 items-center gap-4 border-t bg-muted/40 px-6 text-xs text-muted-foreground"
          aria-live="polite"
        >
          <span className="font-medium text-foreground">
            {t("tasks.summary.total", { count: files.length })}
          </span>
          {statusCounts.map(({ status, count, labelId }) =>
            count > 0 ? (
              <span key={status} className="flex items-center gap-1.5 whitespace-nowrap">
                <TaskStatusIcon status={status} className="size-3.5" />
                {t(labelId, { count })}
              </span>
            ) : null
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2.5">
            <span className="tabular-nums">
              {t("tasks.summary.overall", { progress: overallProgress.toFixed(0) })}
            </span>
            <Progress
              value={overallProgress}
              className="w-28"
              aria-label={t("tasks.summary.overall", { progress: overallProgress.toFixed(0) })}
            />
          </div>
        </footer>
      )}

      {headerSlot && completedCount > 0 && createPortal(
        <>
          <Button variant="outline" onClick={clearCompletedFiles} style={noDragRegionStyle}>
            <ListX data-icon="inline-start" />
            {t("tasks.queue.clearCompleted")}
          </Button>
        </>,
        headerSlot
      )}

      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-foreground/40 bg-background/90 backdrop-blur-sm">
          <Upload className="size-8" aria-hidden="true" />
          <p className="font-medium">{t("tasks.drop.release")}</p>
        </div>
      )}

      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogContent className="top-[calc(50%+1.5rem)] grid-rows-[auto_minmax(0,1fr)_auto] max-h-[min(760px,calc(100vh-6rem))] overflow-hidden sm:max-w-4xl">
          <DialogHeader className="pr-10">
            <DialogTitle className="text-lg">{t("tasks.dialog.title")}</DialogTitle>
            <DialogDescription>{t("tasks.dialog.description")}</DialogDescription>
          </DialogHeader>
          <form
            id="add-task-form"
            className="-mx-4 min-h-0 overflow-y-auto px-4"
            onSubmit={(event) => {
              event.preventDefault();
              addPendingTasks();
            }}
          >
            <div className="flex flex-col gap-6 py-1">
              <section className="flex flex-col gap-3" aria-labelledby="add-task-files-title">
                <div>
                  <h3 id="add-task-files-title" className="text-base font-semibold">
                    {t("tasks.dialog.filesSection")}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    {t("tasks.output.selectedFiles", { count: pendingFiles.length })}
                  </p>
                </div>
                {pendingFiles.length > 0 && (
                  <ul className="max-h-36 divide-y overflow-y-auto rounded-lg border text-sm">
                    {pendingFiles.map((file) => (
                      <li key={file.path} className="flex min-w-0 items-center gap-2.5 px-3 py-2" title={file.path}>
                        <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="truncate">{file.name}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {mode === "adaptive" && adaptiveUnsupportedPendingNames.length > 0 && (
                  <aside className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm" role="alert">
                    <div className="flex items-center gap-2 font-medium text-destructive">
                      <AlertCircle className="size-4" aria-hidden="true" />
                      {t("tasks.mode.unsupportedFiles")}
                    </div>
                    <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                      {adaptiveUnsupportedPendingNames.map((fileName) => (
                        <li key={fileName} className="truncate" title={fileName}>{fileName}</li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground">{t("tasks.mode.adaptiveFileNotice")}</p>
                  </aside>
                )}
              </section>
              <Separator />
              <div className="grid gap-8 md:grid-cols-2 md:gap-0 md:divide-x">
                <section className="flex flex-col gap-4 md:pr-6" aria-labelledby="add-task-translation-title">
                  <h3 id="add-task-translation-title" className="text-base font-semibold">
                    {t("tasks.dialog.translationSection")}
                  </h3>
                  <FieldGroup className="gap-5">
                    <Field>
                      <FieldLabel htmlFor="task-language">{t("tasks.language.label")}</FieldLabel>
                      <Input
                        id="task-language"
                        value={lang}
                        onChange={(event) => setLang(event.target.value)}
                        placeholder={t("tasks.language.placeholder")}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="task-model">{t("tasks.model.label")}</FieldLabel>
                      <Popover
                        modal
                        open={modelPickerOpen}
                        onOpenChange={handleModelPickerChange}
                      >
                        <PopoverTrigger asChild>
                          <Button
                            id="task-model"
                            type="button"
                            variant="outline"
                            className="w-full justify-between font-normal"
                            autoFocus
                          >
                            <span className={cn("truncate", !taskModel && "text-muted-foreground")}>
                              {taskModel || t("tasks.model.choose")}
                            </span>
                            <ChevronDown className="shrink-0 text-muted-foreground" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent
                          align="start"
                          className="w-[var(--radix-popover-trigger-width)] min-w-72 p-0"
                        >
                          <Command shouldFilter={false}>
                            <CommandInput
                              autoFocus
                              value={modelSearch}
                              onValueChange={setModelSearch}
                              onKeyDown={(event) => {
                                if (
                                  event.key === "Enter" &&
                                  hasCustomModelOption &&
                                  filteredModels.length === 0
                                ) {
                                  event.preventDefault();
                                  selectModel(customModelValue);
                                }
                              }}
                              placeholder={t("tasks.model.search")}
                              aria-label={t("tasks.model.search")}
                            />
                            <CommandList>
                              {modelLoadStatus === "loading" && (
                                <div className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                                  <LoaderCircle className="animate-spin" />
                                  {t("tasks.model.loading")}
                                </div>
                              )}
                              {modelLoadStatus === "error" && (
                                <div className="px-3 py-3 text-sm text-destructive" role="alert">
                                  {t("tasks.model.loadError", { error: modelLoadError })}
                                </div>
                              )}
                              {hasCustomModelOption && (
                                <CommandGroup heading={t("tasks.model.custom")}>
                                  <CommandItem
                                    value={`custom:${customModelValue}`}
                                    onSelect={() => selectModel(customModelValue)}
                                  >
                                    <Plus />
                                    <span className="min-w-0 truncate">
                                      {t("tasks.model.useCustom", { model: customModelValue })}
                                    </span>
                                  </CommandItem>
                                </CommandGroup>
                              )}
                              {filteredModels.length > 0 && (
                                <CommandGroup heading={t("tasks.model.available")}>
                                  {filteredModels.map((modelInfo) => (
                                    <CommandItem
                                      key={modelInfo.id}
                                      value={modelInfo.id}
                                      onSelect={() => selectModel(modelInfo.id)}
                                    >
                                      <span className="min-w-0 flex-1 truncate">
                                        {modelInfo.id}
                                      </span>
                                      {modelInfo.ownedBy && (
                                        <CommandShortcut>{modelInfo.ownedBy}</CommandShortcut>
                                      )}
                                    </CommandItem>
                                  ))}
                                </CommandGroup>
                              )}
                              {modelLoadStatus !== "loading" &&
                                modelLoadStatus !== "error" &&
                                filteredModels.length === 0 &&
                                !hasCustomModelOption && (
                                  <CommandEmpty>
                                    {modelSearch.trim()
                                      ? t("tasks.model.noMatch")
                                      : apiKey
                                        ? t("tasks.model.noneAvailable")
                                        : t("tasks.model.apiKeyRequired")}
                                  </CommandEmpty>
                                )}
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>
                      {modelHelp && (
                        <FieldDescription className={cn(modelLoadStatus === "error" && "text-destructive")}>
                          {modelHelp}
                        </FieldDescription>
                      )}
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="task-additional">{t("tasks.additional.label")}</FieldLabel>
                      <Textarea
                        id="task-additional"
                        value={additional}
                        onChange={(event) => setAdditional(event.target.value)}
                        placeholder={t("tasks.additional.placeholder")}
                        className="min-h-20 resize-none"
                      />
                    </Field>
                  </FieldGroup>
                </section>
                <section className="flex flex-col gap-4 md:pl-6" aria-labelledby="add-task-output-title">
                  <h3 id="add-task-output-title" className="text-base font-semibold">
                    {t("tasks.dialog.outputSection")}
                  </h3>
                  <FieldGroup className="gap-5">
                    <Field>
                      <FieldLabel htmlFor="task-translation-mode">{t("tasks.mode.label")}</FieldLabel>
                      <Select
                        value={mode}
                        onValueChange={(value) => setMode(value as TranslationMode)}
                      >
                        <SelectTrigger id="task-translation-mode" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {translationModes.map((translationMode) => (
                              <SelectItem key={translationMode} value={translationMode}>
                                {t(`tasks.mode.${translationMode}`)}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <FieldDescription>
                        {mode === "adaptive"
                          ? t("tasks.mode.adaptiveDescription")
                          : t("tasks.mode.strictDescription")}
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="task-output-format">
                        {t("tasks.output.label")}
                      </FieldLabel>
                      <Select
                        value={outputFormat}
                        onValueChange={(value) => {
                          const nextFormat = value as SubtitleOutputFormat;
                          if (mode === "adaptive") setAdaptiveOutputFormat(nextFormat);
                          else setStrictOutputFormat(nextFormat);
                        }}
                      >
                        <SelectTrigger id="task-output-format" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectLabel>SRT</SelectLabel>
                            <SelectItem value="srt-translation">
                              {t("tasks.output.srtTranslation")}
                            </SelectItem>
                            {mode === "strict" && (
                              <>
                                <SelectItem value="srt-bilingual">
                                  {t("tasks.output.srtBilingual")}
                                </SelectItem>
                                <SelectItem value="srt-original-translation">
                                  {t("tasks.output.srtOriginalTranslation")}
                                </SelectItem>
                              </>
                            )}
                          </SelectGroup>
                          <SelectSeparator />
                          <SelectGroup>
                            <SelectLabel>ASS</SelectLabel>
                            <SelectItem value="ass-bilingual">
                              {t("tasks.output.assBilingual")}
                            </SelectItem>
                            {mode === "strict" && (
                              <SelectItem value="ass-original-translation">
                                {t("tasks.output.assOriginalTranslation")}
                              </SelectItem>
                            )}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      {mode === "adaptive" && (
                        <FieldDescription>{t("tasks.output.adaptiveLocked")}</FieldDescription>
                      )}
                    </Field>
                    {mode === "adaptive" && (
                      <aside className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">
                        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <p>{t("tasks.mode.adaptiveOutputNotice")}</p>
                      </aside>
                    )}
                  </FieldGroup>
                </section>
              </div>
              <Separator />
              <details className="group">
                <summary className="-mx-2 flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
                  <h3 className="text-base font-semibold">{t("tasks.dialog.advanced")}</h3>
                  {hasCustomAdvancedSettings && (
                    <Badge variant="secondary">{t("tasks.dialog.advancedCustomized")}</Badge>
                  )}
                  <ChevronRight
                    className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  />
                </summary>
                <FieldGroup className="mt-4 grid gap-x-12 gap-y-5 md:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="task-output-directory">{t("tasks.output.directory")}</FieldLabel>
                    <div className="flex items-center gap-2">
                      <Button
                        id="task-output-directory"
                        type="button"
                        variant="outline"
                        className="min-w-0 flex-1 justify-start font-normal"
                        onClick={() => void chooseOutputDirectory()}
                        disabled={isChoosingOutputDirectory}
                        title={outputDirectory || t("tasks.output.directoryFallback")}
                      >
                        <FolderOpen data-icon="inline-start" className="text-muted-foreground" />
                        <span className={cn("truncate", !outputDirectory && "text-muted-foreground")}>
                          {isChoosingOutputDirectory
                            ? t("tasks.output.selecting")
                            : outputDirectory || t("tasks.output.directoryFallback")}
                        </span>
                      </Button>
                      {outputDirectory && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => setOutputDirectory("")}
                          aria-label={t("tasks.output.directoryReset")}
                          title={t("tasks.output.directoryReset")}
                        >
                          <X />
                        </Button>
                      )}
                    </div>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="task-context-size">{t("tasks.context.label")}</FieldLabel>
                    <Input
                      id="task-context-size"
                      type="number"
                      min="0"
                      max={MAX_CONTEXT_SIZE}
                      step="1"
                      inputMode="numeric"
                      value={normalizedContextSize}
                      onChange={(event) => {
                        const nextValue = Number(event.target.value);
                        if (!Number.isFinite(nextValue)) return;
                        setContextSize(
                          Math.min(MAX_CONTEXT_SIZE, Math.max(0, Math.round(nextValue)))
                        );
                      }}
                    />
                    <FieldDescription>{t("tasks.context.description")}</FieldDescription>
                  </Field>
                  {outputFormat.startsWith("ass-") && (
                    <>
                      <Field>
                        <FieldLabel htmlFor="task-ass-translation-font">
                          {t("tasks.output.translationFont")}
                        </FieldLabel>
                        <FontPicker
                          id="task-ass-translation-font"
                          value={assTranslationFont}
                          onValueChange={setAssTranslationFont}
                          {...fontPickerLabels}
                        />
                        <FieldDescription>
                          {t("tasks.output.translationFontDescription")}
                        </FieldDescription>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="task-ass-original-font">
                          {t("tasks.output.originalFont")}
                        </FieldLabel>
                        <FontPicker
                          id="task-ass-original-font"
                          value={assOriginalFont}
                          onValueChange={setAssOriginalFont}
                          {...fontPickerLabels}
                        />
                        <FieldDescription>
                          {t("tasks.output.originalFontDescription")}
                        </FieldDescription>
                      </Field>
                    </>
                  )}
                </FieldGroup>
              </details>
            </div>
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAddDialogOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" form="add-task-form" disabled={pendingFiles.length === 0 || hasUnsupportedPendingFiles || !lang.trim() || !taskModel.trim()}>
              <Play data-icon="inline-start" />
              {t("tasks.dialog.submit", { count: pendingFiles.length })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TaskDetailSheet
        file={selectedFile}
        progress={(selectedFile && batchProgress[selectedFile.path]) || pendingProgress}
        fallbackModel={model}
        fallbackLanguage={lang}
        analysis={selectedAnalysis}
        cues={cues}
        previewLoadStatus={previewLoadStatus}
        previewLoadError={previewLoadError}
        canRetry={selectedFile !== null && canRetry(selectedFile)}
        onRetry={() => selectedFile && retryTask(selectedFile)}
        onReloadPreview={() =>
          selectedFile &&
          void loadCues(
            selectedFile.path,
            true,
            batchProgress[selectedFile.path]?.outputPath
          )
        }
        onClose={closeDetails}
      />
    </div>
  );
}
