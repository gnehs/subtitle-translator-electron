import { translationErrorCodes } from "../shared/translation-error-codes";
import path from "pathe";
import { sleep } from "./utils/sleep";
import {
  getFileInfo,
  hostPlatform,
  readTextFile,
  readTextFileIfExists,
  resolveRealPath,
  type FileInfo,
} from "./platform/host";
import pool from "tiny-async-pool";
import { z } from "zod";
import { APICallError } from "ai";
import {
  type AvailableModel,
  type BatchProgress,
  type BatchTranslationRequest,
  type SubtitleCuePreview,
  type TranslationMode,
} from "../../src/types/electron-api";
import {
  parseSubtitle,
  parseTranslationCache,
  getSubtitleCues,
} from "./utils/translate";
import {
  createAdaptiveSubtitlePreview,
  createSubtitlePreview,
} from "./utils/subtitle-preview";
import { formatTranslationBrief } from "./utils/adaptive/brief";
import {
  hasMatchingAdaptiveCheckpointSource,
  parseAdaptiveCheckpoint,
} from "./utils/adaptive/checkpoint";
import type { AdaptiveTranslationCheckpointV3 } from "./utils/adaptive/types";
import { normalizeAssFontName } from "./utils/ass-bilingual";
import {
  getSubtitleOutputFileSuffix,
  normalizeSubtitleOutputFormats,
  subtitleOutputFormats,
  type SubtitleOutputFormat,
  type SubtitleOutputTarget,
} from "./utils/subtitle-output";
import { fetchAvailableModels } from "./utils/models";
import { RequestRateLimiter } from "./utils/request-rate-limiter";
import { isAllowedApiHost } from "./utils/api-host";
import { getRetryAfterMsFromHeaders } from "./utils/retry-after";
import { getErrorDetails } from "./utils/error-details";
import { getAdaptiveInputValidationError } from "./utils/adaptive/input-validation";
import { processAdaptiveTranslationFile } from "./process-adaptive-translation-file";
import {
  processStrictTranslationFile,
  type StrictTranslationInput,
} from "./process-strict-translation-file";
import { createUsageSummary } from "./utils/adaptive/usage";
import type { StageUsage } from "./utils/adaptive/types";
import {
  getPathClaimKey,
  hasPathClaimConflict,
} from "./utils/path-claims";
import {
  createTranslationConfigFingerprint,
  getTranslationCheckpointCandidates,
  getTranslationCheckpointResumeMetadata,
  hasMatchingCheckpointSource,
  type TranslationSourceFingerprint,
} from "./utils/translation-checkpoint";
import type {
  ParsedSubtitle,
  SubtitleCue,
  SubtitleFileExtension,
  TranslationCacheDocument,
} from "./utils/translate";

const supportedExtensions = new Set<SubtitleFileExtension>([
  "ass",
  "ssa",
  "srt",
  "vtt",
]);
const supportedInputExtensions = new Set<string>([
  ...supportedExtensions,
  "json",
]);

const MAX_AUTOMATIC_TRANSLATION_ATTEMPTS = 3;
const DEFAULT_CONTEXT_SIZE = 5;

const activeTranslationPathClaims = new Set<string>();
const activeTranslationControllers = new Map<string, Set<AbortController>>();

const subtitleFileSchema = z
  .object({
    path: z.string().min(1),
    name: z.string().min(1),
  })
  .refine(({ path: filePath }) => isSupportedInputPath(filePath), {
    message: "Unsupported translation input file",
  });

const translationParamsSchema = z.object({
  apiKeys: z
    .array(z.string())
    .refine((keys) => keys.some((key) => key.trim().length > 0), {
      message: "At least one API key is required",
    }),
  apiHost: z.string().trim().min(1).refine(isAllowedApiHost, {
    message: "API host must be an HTTP or HTTPS URL",
  }),
  model: z.string().min(1),
  prompt: z.string(),
  mode: z
    .enum(["strict", "adaptive"] as [TranslationMode, TranslationMode])
    .default("strict"),
  lang: z.string(),
  additional: z.string(),
  outputFormats: z
    .array(z.enum(subtitleOutputFormats))
    .min(1)
    .transform(normalizeSubtitleOutputFormats),
  assFonts: z
    .object({
      translationFont: z.string().max(100).transform(normalizeAssFontName),
      originalFont: z.string().max(100).transform(normalizeAssFontName),
    })
    .default({ translationFont: "", originalFont: "" }),
  concurrency: z
    .union([
      z.literal(1),
      z.literal(2),
      z.literal(5),
      z.literal(10),
    ])
    .default(10),
  delay: z.number().finite().min(0),
  requestsPerMinute: z
    .number()
    .finite()
    .safe()
    .int()
    .min(1)
    .max(100_000)
    .default(60),
  outputDirectory: z.string().optional(),
  contextSize: z.number().int().min(0).max(100).optional(),
});

const batchTranslationRequestSchema = z.object({
  jobId: z.string().uuid(),
  files: z
    .array(subtitleFileSchema)
    .min(1)
    .max(100)
    .refine(
      (files) =>
        new Set(files.map((file) => getPathClaimKey(file.path, hostPlatform))).size ===
        files.length,
      { message: "Duplicate translation input path" }
    ),
  params: translationParamsSchema,
});

const subtitlePreviewRequestSchema = z.object({
  filePath: z.string().min(1),
  outputPath: z
    .string()
    .min(1)
    .refine(path.isAbsolute, { message: "Output path must be absolute" })
    .optional(),
});


function isSupportedInputPath(filePath: string): boolean {
  return supportedInputExtensions.has(
    path.extname(filePath).slice(1).toLowerCase()
  );
}

function getInputExtension(filePath: string): string {
  return path.extname(filePath).slice(1).toLowerCase();
}

async function assertAdaptiveTranslationInput(
  filePath: string,
  outputFormats: readonly SubtitleOutputFormat[]
): Promise<void> {
  const extension = getInputExtension(filePath);
  let checkpointHeader:
    | { version?: unknown; kind?: unknown; format?: unknown }
    | undefined;
  if (extension === "json") {
    let value: unknown;
    try {
      value = JSON.parse(await readTextFile(filePath)) as unknown;
    } catch {
      throw new Error(translationErrorCodes.adaptiveInvalidCheckpoint);
    }
    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      checkpointHeader = {
        version: record.version,
        kind: record.kind,
        format: record.format,
      };
    }
  }

  const errorCode = getAdaptiveInputValidationError({
    extension,
    outputFormats,
    checkpointHeader,
  });
  if (errorCode) throw new Error(errorCode);
}

async function getAdaptiveSourceMetadata(filePath: string): Promise<{
  sourceName: string;
  sourceExtension: "srt" | "vtt";
  sourceFingerprint?: TranslationSourceFingerprint;
}> {
  const extension = getInputExtension(filePath);
  if (extension === "srt" || extension === "vtt") {
    const fileInfo = await assertTranslationInputFile(filePath);
    return {
      sourceName: path.basename(filePath),
      sourceExtension: extension,
      sourceFingerprint: { size: fileInfo.size, mtimeMs: fileInfo.mtimeMs },
    };
  }

  const value = JSON.parse(await readTextFile(filePath)) as unknown;
  const record = value as Record<string, unknown>;
  const source = record.source as Record<string, unknown> | undefined;
  const sourceName =
    typeof source?.name === "string" && source.name.trim().length > 0
      ? path.basename(source.name)
      : path.basename(filePath);
  const sourceExtension = record.format === "vtt" ? "vtt" : "srt";
  const fingerprint = source?.fingerprint as
    | TranslationSourceFingerprint
    | undefined;
  return { sourceName, sourceExtension, sourceFingerprint: fingerprint };
}

interface AdaptivePreviewDocument {
  checkpoint: AdaptiveTranslationCheckpointV3;
  source: ParsedSubtitle;
}

function hasAdaptiveCheckpointHeader(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.version === 3 || record.kind === "adaptive";
}

async function parseAdaptiveCheckpointFile(
  filePath: string
): Promise<AdaptiveTranslationCheckpointV3 | undefined> {
  const content = await readTextFileIfExists(filePath);
  if (content === undefined) return undefined;

  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch {
    throw new Error(translationErrorCodes.adaptiveInvalidCheckpoint);
  }
  if (!hasAdaptiveCheckpointHeader(value)) return undefined;
  try {
    return parseAdaptiveCheckpoint(content);
  } catch {
    throw new Error(translationErrorCodes.adaptiveInvalidCheckpoint);
  }
}

/**
 * Locate an Adaptive v3 project either directly or as a source sidecar. A
 * matching source fingerprint is required before a sidecar can contribute
 * preview/analysis data; otherwise strict preview must never masquerade as an
 * Adaptive result.
 */
async function readAdaptivePreviewDocument(
  filePath: string
): Promise<AdaptivePreviewDocument | undefined> {
  const extension = getInputExtension(filePath);
  if (extension === "json") {
    const checkpoint = await parseAdaptiveCheckpointFile(filePath);
    return checkpoint
      ? { checkpoint, source: checkpoint.subtitle }
      : undefined;
  }
  if (extension !== "srt" && extension !== "vtt") return undefined;

  const fileInfo = await assertTranslationInputFile(filePath);
  const sourceName = path.basename(filePath);
  const sourceFingerprint = { size: fileInfo.size, mtimeMs: fileInfo.mtimeMs };
  const checkpointPath = await getTranslationCachePath(filePath, sourceName);
  const checkpoint = await parseAdaptiveCheckpointFile(checkpointPath);
  if (!checkpoint) return undefined;
  if (
    !hasMatchingAdaptiveCheckpointSource(
      checkpoint,
      sourceName,
      extension,
      sourceFingerprint
    )
  ) {
    throw new Error(translationErrorCodes.adaptiveIncompatibleCheckpoint);
  }

  const source = parseSubtitle(await readTextFile(filePath), extension);
  return { checkpoint, source };
}

async function assertTranslationInputFile(filePath: string): Promise<FileInfo> {
  if (!isSupportedInputPath(filePath)) {
    throw new Error(translationErrorCodes.unsupportedInputFile);
  }

  const fileInfo = await getFileInfo(filePath);
  if (!fileInfo?.isFile) {
    throw new Error(translationErrorCodes.inputPathNotFile);
  }

  return fileInfo;
}


function registerTranslationController(
  filePath: string,
  jobId: string,
  controller: AbortController
): () => void {
  const key = `${jobId}\0${filePath}`;
  const controllers = activeTranslationControllers.get(key) || new Set();
  controllers.add(controller);
  activeTranslationControllers.set(key, controllers);

  return () => {
    controllers.delete(controller);
    if (controllers.size === 0) {
      activeTranslationControllers.delete(key);
    }
  };
}

function cancelTranslation(filePath: string, jobId: string): void {
  const key = `${jobId}\0${filePath}`;
  const controllers = activeTranslationControllers.get(key);
  if (!controllers || controllers.size === 0) return;
  for (const controller of controllers) {
    controller.abort();
  }
}


function getTranslatedPath(
  filePath: string,
  outputFormat: SubtitleOutputFormat,
  outputDirectory?: string,
  sourceName = path.basename(filePath)
): string {
  const basename = path.basename(sourceName, path.extname(sourceName));
  return path.join(
    outputDirectory ?? path.dirname(filePath),
    `${basename}.${getSubtitleOutputFileSuffix(outputFormat)}`
  );
}

function getTranslatedOutputs(
  filePath: string,
  outputFormats: readonly SubtitleOutputFormat[],
  outputDirectory?: string,
  sourceName = path.basename(filePath)
): SubtitleOutputTarget[] {
  return outputFormats.map((format) => ({
    format,
    path: getTranslatedPath(filePath, format, outputDirectory, sourceName),
  }));
}

async function findExistingPath(
  candidates: readonly string[]
): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (await getFileInfo(candidate)) return candidate;
  }
  return undefined;
}

async function getTranslationCachePath(
  filePath: string,
  sourceName = path.basename(filePath)
): Promise<string> {
  const candidates = getTranslationCheckpointCandidates(filePath, sourceName);
  return (await findExistingPath(candidates)) ?? candidates[0];
}

async function getValidatedOutputDirectory(
  outputDirectory?: string
): Promise<string | undefined> {
  if (!outputDirectory) return undefined;
  if (!path.isAbsolute(outputDirectory)) {
    throw new Error("Output directory must be an absolute path");
  }

  const directoryInfo = await getFileInfo(outputDirectory);
  if (!directoryInfo?.isDirectory) {
    throw new Error("Output path is not a directory");
  }

  return outputDirectory;
}

async function claimTranslationPaths(
  pathsToClaim: readonly string[],
  batchPathClaims: Set<string>
): Promise<() => void> {
  const canonicalDirectories = await Promise.all(
    pathsToClaim.map((filePath) => resolveRealPath(path.dirname(filePath)))
  );
  // Check and record every claim synchronously after the awaits so two files
  // of one batch cannot both pass the conflict check for the same output.
  const keys = pathsToClaim.map((filePath, index) => {
    const canonicalDirectory = canonicalDirectories[index];
    return getPathClaimKey(
      path.join(canonicalDirectory, path.basename(filePath)),
      hostPlatform
    );
  });
  if (
    hasPathClaimConflict(
      keys,
      batchPathClaims,
      activeTranslationPathClaims
    )
  ) {
    throw new Error(translationErrorCodes.outputPathConflict);
  }

  for (const key of keys) {
    batchPathClaims.add(key);
    activeTranslationPathClaims.add(key);
  }
  return () => {
    for (const key of keys) activeTranslationPathClaims.delete(key);
  };
}

type TranslationInput = StrictTranslationInput;

async function readMatchingCheckpoint(
  checkpointPath: string,
  sourceName: string,
  sourceExtension: SubtitleFileExtension,
  sourceFingerprint: TranslationSourceFingerprint
): Promise<TranslationCacheDocument | undefined> {
  try {
    const content = await readTextFileIfExists(checkpointPath);
    if (content === undefined) return undefined;
    const checkpoint = parseTranslationCache(content);
    return hasMatchingCheckpointSource(
      checkpoint,
      sourceName,
      sourceExtension,
      sourceFingerprint
    )
      ? checkpoint
      : undefined;
  } catch (error: unknown) {
    console.warn("Ignoring an invalid translation checkpoint:", error);
    return undefined;
  }
}

async function readTranslationInput(
  filePath: string,
  configFingerprint?: string
): Promise<TranslationInput> {
  const fileInfo = await assertTranslationInputFile(filePath);
  const extension = path.extname(filePath).slice(1).toLowerCase();

  if (extension === "json") {
    const cacheDocument = parseTranslationCache(await readTextFile(filePath));
    const resumeMetadata = getTranslationCheckpointResumeMetadata(
      cacheDocument,
      configFingerprint
    );

    return {
      parsed: cacheDocument.subtitle,
      sourceName: path.basename(cacheDocument.source.name),
      sourceExtension: cacheDocument.format,
      analysis: resumeMetadata.analysis,
      cacheDocument,
      sourceFingerprint: cacheDocument.source.fingerprint,
      checkpointPath: filePath,
      // Explicitly selected v1 checkpoints remain resumable, but keep a copy
      // before migrating them to the configuration-bound v2 format.
      shouldBackupCheckpoint: resumeMetadata.shouldBackupCheckpoint,
    };
  }

  if (!supportedExtensions.has(extension as SubtitleFileExtension)) {
    throw new Error(translationErrorCodes.unsupportedSubtitleFormat);
  }

  const sourceName = path.basename(filePath);
  const sourceExtension = extension as SubtitleFileExtension;
  const sourceFingerprint = {
    size: fileInfo.size,
    mtimeMs: fileInfo.mtimeMs,
  };
  const checkpointPath = await getTranslationCachePath(filePath, sourceName);
  const checkpoint = await readMatchingCheckpoint(
    checkpointPath,
    sourceName,
    sourceExtension,
    sourceFingerprint
  );
  const resumeMetadata = checkpoint
    ? getTranslationCheckpointResumeMetadata(checkpoint, configFingerprint)
    : undefined;

  return checkpoint
    ? {
        parsed: checkpoint.subtitle,
        sourceName,
        sourceExtension,
        analysis: resumeMetadata?.analysis,
        cacheDocument: checkpoint,
        sourceFingerprint,
        checkpointPath,
        shouldBackupCheckpoint:
          resumeMetadata?.shouldBackupCheckpoint ?? false,
      }
    : {
        parsed: parseSubtitle(await readTextFile(filePath), extension),
        sourceName,
        sourceExtension,
        sourceFingerprint,
        checkpointPath,
        shouldBackupCheckpoint: (await getFileInfo(checkpointPath)) !== undefined,
      };
}

function getRetryAfterMs(error: unknown): number {
  if (!APICallError.isInstance(error) || !error.responseHeaders) return 0;
  return getRetryAfterMsFromHeaders(error.responseHeaders);
}

function isRetryableTranslationError(error: unknown): boolean {
  if (APICallError.isInstance(error)) return error.isRetryable;

  const { message, status } = getErrorDetails(error);
  if (status === 429 || (typeof status === "number" && status >= 500)) {
    return true;
  }

  return (
    message.includes(translationErrorCodes.incompleteModelOutput) ||
    /network|timeout|timed out|econnreset|econnrefused|enotfound|socket hang up/i.test(
      message
    )
  );
}

function getErrorMessage(error: unknown): string {
  const details = getErrorDetails(error);
  return details.code &&
    (details.code.startsWith("ERR_") || details.code.startsWith("adaptive."))
    ? details.code
    : details.message;
}


const analysisCache = new Map<string, string>();

async function retryTranslate<TInput, TResult>(
  fn: (input: TInput) => Promise<TResult>,
  input: TInput,
  delay = 1000,
  abortSignal?: AbortSignal
): Promise<TResult> {
  for (
    let attempt = 1;
    attempt <= MAX_AUTOMATIC_TRANSLATION_ATTEMPTS;
    attempt++
  ) {
    abortSignal?.throwIfAborted();
    try {
      return await fn(input);
    } catch (error: unknown) {
      if (abortSignal?.aborted) throw error;
      if (attempt === MAX_AUTOMATIC_TRANSLATION_ATTEMPTS) {
        throw error;
      }
      if (!isRetryableTranslationError(error)) throw error;

      const { message: errorMessage, name } = getErrorDetails(error);
      const exponentialBackoff =
        Math.max(0, delay) * 2 ** (attempt - 1) +
        Math.floor(Math.random() * 250);
      const backoff = Math.max(exponentialBackoff, getRetryAfterMs(error));
      console.warn(
        `Translation attempt ${attempt} failed: ${errorMessage || name || "unknown error"}. Retrying in ${backoff}ms...`
      );
      await sleep(backoff, abortSignal);
    }
  }

  throw new Error("Automatic translation retry loop exited unexpectedly");
}


export async function listModels(request: unknown): Promise<AvailableModel[]> {
  const { apiKey, apiHost } = z
    .object({
      apiKey: z.string().min(1),
      apiHost: z.string().trim().min(1).refine(isAllowedApiHost, {
        message: "API host must be an HTTP or HTTPS URL",
      }),
    })
    .parse(request);

  return fetchAvailableModels({ apiKey, apiHost });
}


export function requestTranslationCancel(request: unknown): void {
  const parsedRequest = z
    .object({ filePath: z.string().min(1), jobId: z.string().uuid() })
    .safeParse(request);
  if (!parsedRequest.success) return;
  cancelTranslation(parsedRequest.data.filePath, parsedRequest.data.jobId);
}


export async function translateBatch(
  request: unknown,
  sendProgress: (progress: BatchProgress) => void
): Promise<{ success: true }> {
  const { jobId, files, params } = batchTranslationRequestSchema.parse(request);
  const translationConfigFingerprint = createTranslationConfigFingerprint({
    apiHost: params.apiHost,
    model: params.model,
    prompt: params.prompt,
    lang: params.lang,
    additional: params.additional,
    contextSize: params.contextSize ?? DEFAULT_CONTEXT_SIZE,
  });
  const requestRateLimiter = new RequestRateLimiter({
    requestsPerMinute: params.requestsPerMinute,
    minimumIntervalMs: params.delay,
  });
  const translationControllersByPath = new Map<string, AbortController>();
  const unregisterTranslationControllers: Array<() => void> = [];
  for (const file of files) {
    if (translationControllersByPath.has(file.path)) continue;
    const controller = new AbortController();
    translationControllersByPath.set(file.path, controller);
    unregisterTranslationControllers.push(
      registerTranslationController(file.path, jobId, controller)
    );
  }
  // Keep these claims for the whole request so later files cannot silently
  // overwrite an earlier file after its active write lock has been released.
  const batchPathClaims = new Set<string>();
  const processFile = async (file: BatchTranslationRequest["files"][number]) => {
    const abortSignal = translationControllersByPath.get(file.path)?.signal;
    if (!abortSignal) return;
    let outputPath: string | undefined;
    let releasePathClaims: (() => void) | undefined;
    let usageRecords: StageUsage[] = [];
    let lastProgress: BatchProgress | undefined;
    const sendFileProgress = (progress: BatchProgress): void => {
      const jobProgress = { ...progress, jobId };
      lastProgress = jobProgress;
      sendProgress(jobProgress);
    };
    const sendStrictProgress = (progress: BatchProgress): void => {
      sendFileProgress({
        ...progress,
        mode: "strict",
        usageSummary: createUsageSummary(usageRecords),
      });
    };
    try {
      abortSignal.throwIfAborted();

      if (params.mode === "adaptive") {
        await assertAdaptiveTranslationInput(file.path, params.outputFormats);
        const adaptiveMetadata = await getAdaptiveSourceMetadata(file.path);
        const outputDirectory = await getValidatedOutputDirectory(
          params.outputDirectory
        );
        const adaptiveOutputs = getTranslatedOutputs(
          file.path,
          params.outputFormats,
          outputDirectory,
          adaptiveMetadata.sourceName
        );
        const adaptiveCheckpointPath =
          getInputExtension(file.path) === "json"
            ? file.path
            : await getTranslationCachePath(file.path, adaptiveMetadata.sourceName);
        outputPath = adaptiveOutputs[0].path;
        releasePathClaims = await claimTranslationPaths(
          [...adaptiveOutputs.map((output) => output.path), adaptiveCheckpointPath],
          batchPathClaims
        );

        await processAdaptiveTranslationFile({
          file,
          params,
          abortSignal,
          requestRateLimiter,
          outputs: adaptiveOutputs,
          checkpointPath: adaptiveCheckpointPath,
          sourceName: adaptiveMetadata.sourceName,
          sourceExtension: adaptiveMetadata.sourceExtension,
          sourceFingerprint: adaptiveMetadata.sourceFingerprint,
          retryRequest: (fn, delay, signal) =>
            retryTranslate(() => fn(), undefined, delay, signal),
          sendProgress: sendFileProgress,
        });
        return;
      }

      const input = await readTranslationInput(
        file.path,
        translationConfigFingerprint
      );
      usageRecords = [...(input.cacheDocument?.usage ?? [])];

      const outputDirectory = await getValidatedOutputDirectory(
        params.outputDirectory
      );
      const translatedOutputs = getTranslatedOutputs(
        file.path,
        params.outputFormats,
        outputDirectory,
        input.sourceName
      );
      outputPath = translatedOutputs[0].path;
      const checkpointPath = input.checkpointPath;
      analysisCache.delete(file.path);
      releasePathClaims = await claimTranslationPaths(
        [...translatedOutputs.map((output) => output.path), checkpointPath],
        batchPathClaims
      );
      await processStrictTranslationFile({
        file,
        params,
        abortSignal,
        requestRateLimiter,
        translationConfigFingerprint,
        input,
        outputs: translatedOutputs,
        usageRecords,
        analysisCache,
        retryRequest: (fn, delay, signal) =>
          retryTranslate(() => fn(), undefined, delay, signal),
        sendProgress: sendFileProgress,
      });
    } catch (e: unknown) {
      if (abortSignal.aborted) return;
      const details = getErrorDetails(e);
      console.error(
        `Batch translation error for ${file.path}: ${details.code || details.message || details.name || "unknown error"}`
      );
      const errorProgress: BatchProgress = {
        ...lastProgress,
        filePath: file.path,
        progress: lastProgress?.progress ?? 0,
        status: "error",
        mode: params.mode,
        error: getErrorMessage(e),
        outputPath: outputPath ?? lastProgress?.outputPath,
      };
      sendFileProgress(errorProgress);
    } finally {
      releasePathClaims?.();
    }
  };

  try {
    for await (const _ of pool(3, files, processFile)) {
      // Process all files in parallel with concurrency 3
    }
  } finally {
    for (const unregister of unregisterTranslationControllers) unregister();
  }
  return { success: true };
}


// Allow renderer to fetch cached analysis for a file (in case progress event missed)
export async function getAnalysis(filePath: unknown): Promise<string | null> {
  const validatedPath = z.string().min(1).parse(filePath);
  const adaptiveDocument = await readAdaptivePreviewDocument(validatedPath);
  if (adaptiveDocument) {
    return adaptiveDocument.checkpoint.brief
      ? formatTranslationBrief(adaptiveDocument.checkpoint.brief)
      : null;
  }
  return analysisCache.get(validatedPath) ?? null;
}

export async function getSubtitlePreview(
  request: unknown
): Promise<{ cues: SubtitleCuePreview[] }> {
  const { filePath: validatedPath, outputPath } =
    subtitlePreviewRequestSchema.parse(request);
  const requestedOutputExtension = outputPath
    ? path.extname(outputPath).slice(1).toLowerCase()
    : undefined;
  if (
    requestedOutputExtension &&
    !supportedExtensions.has(requestedOutputExtension as SubtitleFileExtension)
  ) {
    throw new Error(translationErrorCodes.unsupportedFileExtension);
  }
  const adaptiveDocument = await readAdaptivePreviewDocument(validatedPath);
  if (adaptiveDocument) {
    return {
      cues: createAdaptiveSubtitlePreview(
        adaptiveDocument.source,
        adaptiveDocument.checkpoint.scenes
      ),
    };
  }

  const input = await readTranslationInput(validatedPath);
  const parsed = input.parsed;
  const subtitle = getSubtitleCues(parsed);

  if (input.cacheDocument) {
    return { cues: createSubtitlePreview(subtitle, subtitle) };
  }

  const checkpointPath = await getTranslationCachePath(
    validatedPath,
    input.sourceName
  );
  let translatedSubtitle: SubtitleCue[] | undefined;
  const matchingCheckpoint = input.sourceFingerprint
    ? await readMatchingCheckpoint(
        checkpointPath,
        input.sourceName,
        input.sourceExtension,
        input.sourceFingerprint
      )
    : undefined;
  if (matchingCheckpoint) {
    translatedSubtitle = getSubtitleCues(matchingCheckpoint.subtitle);
  }

  if (!translatedSubtitle) {
    const outputCandidates = subtitleOutputFormats.map((format) =>
      getTranslatedPath(validatedPath, format, undefined, input.sourceName)
    );
    const translatedPath =
      outputPath ??
      (await findExistingPath(outputCandidates)) ??
      outputCandidates[0];

    const translatedContent = await readTextFileIfExists(translatedPath);
    if (translatedContent !== undefined) {
      const translatedExtension = path
        .extname(translatedPath)
        .slice(1)
        .toLowerCase();
      const translatedParsed: ParsedSubtitle = parseSubtitle(
        translatedContent,
        translatedExtension
      );
      translatedSubtitle = getSubtitleCues(translatedParsed);
    }
  }

  return { cues: createSubtitlePreview(subtitle, translatedSubtitle) };
}

