import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type {
  BatchProgress,
  BatchTranslationRequest,
  StageUsage,
  TranslationParams,
  TranslationUsageSummary,
} from "../../src/types/electron-api.ts";
import {
  getSubtitleCues,
  parseSubtitle,
  type ParsedSubtitle,
} from "./utils/translate.ts";
import { RequestRateLimiter } from "./utils/request-rate-limiter.ts";
import { translationErrorCodes } from "../shared/translation-error-codes.ts";
import {
  backupAdaptiveCheckpoint,
  canReuseAdaptiveCheckpoint,
  createAdaptiveCheckpointWriter,
  createAdaptiveLayoutFingerprint,
  createAdaptiveSemanticFingerprint,
  ADAPTIVE_AGENT_WORKFLOW,
  getAdaptiveCheckpointResumeMetadata,
  getAdaptiveCompletedCueIndices,
  hasMatchingAdaptiveCheckpointSource,
  parseAdaptiveCheckpoint,
  stripAdaptiveTranslations,
  type AdaptiveCheckpointResumeOptions,
} from "./utils/adaptive/checkpoint.ts";
import { buildAdaptiveSourceCues } from "./utils/adaptive/source-cues.ts";
import {
  buildAdaptiveScenes,
  type AdaptiveSceneBuilderOptions,
} from "./utils/adaptive/scene-builder.ts";
import {
  createEmptyTranslationBrief,
  formatTranslationBrief,
  selectBriefForScene,
} from "./utils/adaptive/brief.ts";
import {
  generateTranslationBrief,
  type TranslationBriefResult,
} from "./utils/adaptive/brief-client.ts";
import { createAdaptiveFileIndex } from "./utils/adaptive/file-index.ts";
import {
  createAiSdkAdaptiveModelClient,
  type AdaptiveModelClient,
} from "./utils/adaptive/model-client.ts";
import {
  processAdaptiveScenes,
  type AdaptivePipelineProgress,
} from "./utils/adaptive/pipeline.ts";
import { translateAdaptiveScene } from "./utils/adaptive/translator.ts";
import {
  renderAdaptiveSrt,
  type RenderAdaptiveSrtResult,
} from "./utils/adaptive/renderer.ts";
import { renderAdaptiveAss } from "./utils/adaptive/ass-renderer.ts";
import type { SubtitleOutputTarget } from "./utils/subtitle-output.ts";
import {
  defaultAdaptiveLayoutOptions,
  type AdaptiveCheckpointScene,
  type AdaptiveLayoutOptions,
  type AdaptiveScene,
  type AdaptiveSourceCue,
  type AdaptiveSubtitleViolation,
  type AdaptiveTranslationCheckpointV3,
} from "./utils/adaptive/types.ts";
import {
  createUsageSummary,
} from "./utils/adaptive/usage.ts";

type AdaptiveParams = TranslationParams & {
  adaptivePrompt?: string;
  adaptiveLayoutOptions?: Partial<AdaptiveLayoutOptions>;
};

export interface AdaptiveTranslationFileInput {
  file: BatchTranslationRequest["files"][number];
  params: AdaptiveParams;
  abortSignal: AbortSignal;
  requestRateLimiter: RequestRateLimiter;
  outputs: readonly SubtitleOutputTarget[];
  checkpointPath: string;
  sourceName: string;
  sourceExtension: "srt" | "vtt";
  sourceFingerprint?: { size: number; mtimeMs: number };
  retryRequest?: <T>(
    fn: () => Promise<T>,
    delay: number,
    abortSignal: AbortSignal
  ) => Promise<T>;
  sendProgress: (progress: BatchProgress) => void;
  modelClient?: AdaptiveModelClient;
  generateBrief?: (
    subtitles: readonly string[]
  ) => Promise<TranslationBriefResult>;
}

interface AdaptiveSourceDocument {
  parsed: ParsedSubtitle;
  sourceName: string;
  sourceExtension: "srt" | "vtt";
  sourceFingerprint?: { size: number; mtimeMs: number };
  checkpoint?: AdaptiveTranslationCheckpointV3;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason ?? Object.assign(new Error("The operation was aborted"), {
      name: "AbortError",
    });
  }
}

function readSourceDocument(input: AdaptiveTranslationFileInput): AdaptiveSourceDocument {
  const extension = path.extname(input.file.path).slice(1).toLowerCase();
  if (extension === "json") {
    const checkpoint = parseAdaptiveCheckpoint(
      fs.readFileSync(input.file.path, "utf8")
    );
    if (checkpoint.format !== input.sourceExtension) {
      throw new Error(translationErrorCodes.adaptiveIncompatibleCheckpoint);
    }
    return {
      parsed: stripAdaptiveTranslations(checkpoint.subtitle),
      sourceName: path.basename(checkpoint.source.name),
      sourceExtension: checkpoint.format,
      sourceFingerprint: checkpoint.source.fingerprint,
      checkpoint,
    };
  }

  const content = fs.readFileSync(input.file.path, "utf8");
  const parsed = stripAdaptiveTranslations(
    parseSubtitle(content, input.sourceExtension)
  );
  return {
    parsed,
    sourceName: input.sourceName,
    sourceExtension: input.sourceExtension,
    sourceFingerprint: input.sourceFingerprint,
  };
}

function readSidecarCheckpoint(
  checkpointPath: string,
  sourceName: string,
  sourceExtension: "srt" | "vtt",
  sourceFingerprint: { size: number; mtimeMs: number } | undefined
): {
  checkpoint?: AdaptiveTranslationCheckpointV3;
  shouldBackupLegacy: boolean;
} {
  if (!fs.existsSync(checkpointPath)) return { shouldBackupLegacy: false };
  let checkpoint: AdaptiveTranslationCheckpointV3;
  try {
    checkpoint = parseAdaptiveCheckpoint(
      fs.readFileSync(checkpointPath, "utf8")
    );
  } catch {
    try {
      const raw = JSON.parse(fs.readFileSync(checkpointPath, "utf8")) as {
        version?: unknown;
        kind?: unknown;
      };
      if (raw?.version === 3 || raw?.kind === "adaptive") {
        throw new Error(translationErrorCodes.adaptiveInvalidCheckpoint);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === translationErrorCodes.adaptiveInvalidCheckpoint
      ) {
        throw error;
      }
      // Non-JSON or a malformed legacy sidecar is preserved before v3 starts.
    }
    // A v1/v2 Strict checkpoint may share the sidecar name. It is not an
    // Adaptive checkpoint and is backed up before creating the v3 project.
    return { shouldBackupLegacy: true };
  }
  if (
    !sourceFingerprint ||
    !hasMatchingAdaptiveCheckpointSource(
      checkpoint,
      sourceName,
      sourceExtension,
      sourceFingerprint
    )
  ) {
    throw new Error(translationErrorCodes.adaptiveIncompatibleCheckpoint);
  }
  return { checkpoint, shouldBackupLegacy: false };
}

function getCueSourceText(cue: AdaptiveSourceCue): string {
  return cue.plainText || cue.originalText;
}

function countCoveredSourceCues(
  scenes: readonly AdaptiveCheckpointScene[]
): number {
  const ids = new Set<number>();
  for (const scene of scenes) {
    if (scene.status !== "done") continue;
    for (const block of scene.blocks) {
      for (const id of block.sourceCueIds) ids.add(id);
    }
  }
  return ids.size;
}

function toUsageSummary(
  usages: readonly StageUsage[]
): TranslationUsageSummary {
  return createUsageSummary(usages) as TranslationUsageSummary;
}

function createInitialCheckpoint({
  source,
  sourceName,
  sourceExtension,
  sourceFingerprint,
  scenes,
  semanticFingerprint,
  layoutFingerprint,
}: {
  source: ParsedSubtitle;
  sourceName: string;
  sourceExtension: "srt" | "vtt";
  sourceFingerprint?: { size: number; mtimeMs: number };
  scenes: readonly AdaptiveScene[];
  semanticFingerprint: string;
  layoutFingerprint: string;
}): AdaptiveTranslationCheckpointV3 {
  const checkpointScenes: AdaptiveCheckpointScene[] = scenes.map((scene) => ({
    id: scene.id,
    sourceStart: scene.sourceStart,
    sourceEnd: scene.sourceEnd,
    status: "pending",
    blocks: [],
    violations: [],
  }));
  const usage: StageUsage[] = [];
  return {
    version: 3,
    kind: "adaptive",
    state: "in-progress",
    format: sourceExtension,
    source: {
      name: sourceName,
      ...(sourceFingerprint ? { fingerprint: sourceFingerprint } : {}),
    },
    translation: {
      mode: "adaptive",
      pipelineVersion: 1,
      semanticFingerprint,
      layoutFingerprint,
    },
    subtitle: stripAdaptiveTranslations(source),
    scenes: checkpointScenes,
    usage,
    usageSummary: toUsageSummary(usage),
  };
}

function updateCheckpointScenes(
  checkpoint: AdaptiveTranslationCheckpointV3,
  scenes: readonly AdaptiveScene[]
): void {
  const known = new Set(checkpoint.scenes.map((scene) => scene.id));
  for (const scene of scenes) {
    if (known.has(scene.id)) continue;
    checkpoint.scenes.push({
      id: scene.id,
      sourceStart: scene.sourceStart,
      sourceEnd: scene.sourceEnd,
      status: "pending",
      blocks: [],
      violations: [],
    });
  }
}

function getLayoutOptions(params: AdaptiveParams): AdaptiveLayoutOptions {
  return {
    ...defaultAdaptiveLayoutOptions,
    ...(params.adaptiveLayoutOptions ?? {}),
  };
}

function getAdaptivePrompts(params: AdaptiveParams): {
  adaptivePrompt: string;
  strictPrompt: string;
} {
  return {
    adaptivePrompt: params.adaptivePrompt ?? params.prompt,
    strictPrompt: params.prompt,
  };
}

function createRetryingClient(
  base: AdaptiveModelClient,
  input: AdaptiveTranslationFileInput,
  onFallback: (sceneId: string) => void
): AdaptiveModelClient {
  const retry = input.retryRequest;
  const delay = input.params.delay;

  const call = <TInput extends { requestAttempt?: number }, TResult>(
    fn: (value: TInput) => Promise<TResult>,
    value: TInput
  ): Promise<TResult> => {
    let attempt = 0;
    const run = () => {
      attempt += 1;
      return fn({ ...value, requestAttempt: attempt });
    };
    return retry
      ? retry(run, delay, input.abortSignal)
      : run();
  };

  return {
    runAgentSession(sessionInput) {
      return call((value) => base.runAgentSession(value), sessionInput);
    },
    translateStrictFallback(sceneInput) {
      onFallback(sceneInput.scene.id);
      return call((value) => base.translateStrictFallback(value), sceneInput);
    },
  };
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(temporaryPath, content, "utf8");
  try {
    await fs.promises.rename(temporaryPath, filePath);
  } catch (error) {
    // Never truncate the destination as a fallback: if the atomic replacement
    // cannot complete, retain the previous output and surface the failure.
    await fs.promises.unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

type AdaptiveOutputRender = {
  path: string;
  rendered: RenderAdaptiveSrtResult;
};

function renderAdaptiveOutputs(
  source: ParsedSubtitle,
  scenes: readonly AdaptiveCheckpointScene[],
  layoutOptions: Partial<AdaptiveLayoutOptions>,
  params: AdaptiveParams,
  outputs: readonly SubtitleOutputTarget[]
): [AdaptiveOutputRender, ...AdaptiveOutputRender[]] {
  const renders = outputs.map((output) => ({
    path: output.path,
    rendered:
      output.format === "ass-bilingual"
        ? renderAdaptiveAss(source, scenes, layoutOptions, {
            assFonts: params.assFonts,
          })
        : renderAdaptiveSrt(source, scenes, layoutOptions),
  }));
  if (renders.length === 0) {
    throw new Error(translationErrorCodes.adaptiveUnsupportedOutputFormat);
  }
  return renders as [AdaptiveOutputRender, ...AdaptiveOutputRender[]];
}

function hasAdaptiveRenderErrors(renders: readonly AdaptiveOutputRender[]): boolean {
  return renders.some(({ rendered }) =>
    rendered.violations.some((item) => item.severity === "error")
  );
}

async function writeAdaptiveOutputs(
  renders: readonly AdaptiveOutputRender[]
): Promise<void> {
  await Promise.all(
    renders.map(({ path: outputPath, rendered }) =>
      writeAtomic(outputPath, rendered.content)
    )
  );
}

function createAdaptivePreview(
  rendered: RenderAdaptiveSrtResult,
  sourceCues: readonly AdaptiveSourceCue[],
  scenes: readonly AdaptiveCheckpointScene[]
): NonNullable<BatchProgress["previewCues"]> {
  const sourceById = new Map(sourceCues.map((cue) => [cue.id, cue]));
  const originByBlockId = new Map(
    scenes.flatMap((scene) =>
      scene.blocks.map((block) => [block.id, block.origin] as const)
    )
  );
  return rendered.targetCues.map((cue) => ({
    kind: "adaptive" as const,
    targetText: cue.renderedText,
    sourceStart: cue.sourceStart,
    sourceEnd: cue.sourceEnd,
    sourceTexts: cue.sourceCueIds.map(
      (sourceId) => sourceById.get(sourceId)?.originalText ?? ""
    ),
    start: cue.startMs,
    end: cue.endMs,
    origin: originByBlockId.get(cue.blockId) ?? "adaptive",
    warnings: cue.warnings,
  }));
}

/**
 * Execute the bounded Adaptive file workflow. All writes are owned by this
 * function so completion order never changes source ordering or checkpoint
 * state, and source parser objects remain immutable throughout the run.
 */
export async function processAdaptiveTranslationFile(
  input: AdaptiveTranslationFileInput
): Promise<void> {
  const { params, abortSignal } = input;
  throwIfAborted(abortSignal);
  const sessionId = randomUUID();

  const sourceDocument = readSourceDocument(input);
  const sourceName = sourceDocument.sourceName;
  const sourceExtension = sourceDocument.sourceExtension;
  const sourceFingerprint = sourceDocument.sourceFingerprint;
  const source = sourceDocument.parsed;
  const layoutOptions = getLayoutOptions(params);
  const prompts = getAdaptivePrompts(params);
  const semanticFingerprint = createAdaptiveSemanticFingerprint({
    mode: "adaptive",
    apiHost: params.apiHost,
    model: params.model,
    targetLanguage: params.lang,
    adaptivePrompt: prompts.adaptivePrompt,
    additional: params.additional,
    contextSize: params.contextSize ?? 5,
    scenePolicyVersion: 1,
    maxTake: 4,
    maxTargets: 3,
    briefSchemaVersion: 1,
    placeholderStrategyVersion: 1,
    adaptiveWorkflow: ADAPTIVE_AGENT_WORKFLOW,
  });
  const layoutFingerprint = createAdaptiveLayoutFingerprint({
    layoutEngineVersion: 2,
    outputFormat: params.outputFormats.join("+"),
    layoutOptions,
    targetLanguage: params.lang,
  });

  let checkpoint = sourceDocument.checkpoint;
  if (!checkpoint && path.extname(input.file.path).slice(1).toLowerCase() !== "json") {
    const sidecar = readSidecarCheckpoint(
      input.checkpointPath,
      sourceName,
      sourceExtension,
      sourceFingerprint
    );
    checkpoint = sidecar.checkpoint;
    if (sidecar.shouldBackupLegacy) {
      await backupAdaptiveCheckpoint(input.checkpointPath);
    }
  }

  const resumeOptions: AdaptiveCheckpointResumeOptions = {
    sourceName,
    format: sourceExtension,
    sourceFingerprint,
    semanticFingerprint,
    layoutFingerprint,
  };

  if (checkpoint) {
    const resume = getAdaptiveCheckpointResumeMetadata(checkpoint, resumeOptions);
    if (resume.mode === "incompatible") {
      throw new Error(translationErrorCodes.adaptiveIncompatibleCheckpoint);
    } else if (resume.mode === "restart") {
      await backupAdaptiveCheckpoint(input.checkpointPath).catch(() => undefined);
      checkpoint = undefined;
    } else if (
      checkpoint.state === "complete" &&
      canReuseAdaptiveCheckpoint(checkpoint, resumeOptions)
    ) {
      checkpoint.translation.layoutFingerprint = layoutFingerprint;
      const renders = renderAdaptiveOutputs(
        source,
        checkpoint.scenes,
        layoutOptions,
        params,
        input.outputs
      );
      if (hasAdaptiveRenderErrors(renders)) {
        throw new Error(translationErrorCodes.adaptiveIncompleteCoverage);
      }
      await writeAdaptiveOutputs(renders);
      const rendered = renders[0].rendered;
      const writer = createAdaptiveCheckpointWriter(input.checkpointPath);
      await writer.write(checkpoint);
      await writer.wait();
      input.sendProgress({
        filePath: input.file.path,
        mode: "adaptive",
        progress: 100,
        status: "done",
        totalCues: getSubtitleCues(source).length,
        currentCue: countCoveredSourceCues(checkpoint.scenes),
        outputPath: input.outputs[0].path,
        outputPaths: input.outputs.map((output) => output.path),
        usageSummary: checkpoint.usageSummary,
        warnings: rendered.violations.filter((item) => item.severity === "warning"),
        previewCues: createAdaptivePreview(
          rendered,
          buildAdaptiveSourceCues(source),
          checkpoint.scenes
        ),
      });
      return;
    }
  }

  const sourceCues = buildAdaptiveSourceCues(source);
  if (
    sourceCues.some(
      (cue) =>
        !cue.flags.empty &&
        (!Number.isFinite(cue.startMs) ||
          !Number.isFinite(cue.endMs) ||
          cue.endMs <= cue.startMs)
    )
  ) {
    throw new Error(translationErrorCodes.adaptiveInsufficientDuration);
  }
  const completedSourceIndices = checkpoint
    ? new Set(getAdaptiveCompletedCueIndices(checkpoint))
    : new Set<number>();
  const sceneOptions: AdaptiveSceneBuilderOptions = {
    contextSize: params.contextSize ?? 5,
    completedSourceIndices,
    sourceFormat: sourceExtension,
  };
  const pendingScenes = buildAdaptiveScenes(sourceCues, sceneOptions).filter(
    (scene) => scene.core.some((cue) => !cue.flags.empty)
  );

  if (!checkpoint) {
    checkpoint = createInitialCheckpoint({
      source,
      sourceName,
      sourceExtension,
      sourceFingerprint,
      scenes: pendingScenes,
      semanticFingerprint,
      layoutFingerprint,
    });
  } else {
    checkpoint.subtitle = stripAdaptiveTranslations(source);
    checkpoint.translation.layoutFingerprint = layoutFingerprint;
    updateCheckpointScenes(checkpoint, pendingScenes);
  }

  const writer = createAdaptiveCheckpointWriter(input.checkpointPath);
  await writer.write(checkpoint);
  throwIfAborted(abortSignal);

  const totalTranslatable = sourceCues.filter((cue) => !cue.flags.empty).length;
  const usageRecords: StageUsage[] = [...checkpoint.usage];
  let outputWrite = Promise.resolve();
  const outputPath = input.outputs[0].path;
  const outputPaths = input.outputs.map((output) => output.path);

  const sendAdaptiveProgress = (
    status: BatchProgress["status"],
    sceneProgress?: AdaptivePipelineProgress,
    warnings?: readonly AdaptiveSubtitleViolation[],
    previewCues?: BatchProgress["previewCues"]
  ) => {
    const covered = countCoveredSourceCues(checkpoint!.scenes);
    input.sendProgress({
      filePath: input.file.path,
      mode: "adaptive",
      progress: totalTranslatable > 0 ? (covered / totalTranslatable) * 100 : 100,
      status,
      totalCues: totalTranslatable,
      currentCue: covered,
      outputPath,
      outputPaths,
      usageSummary: toUsageSummary(usageRecords),
      ...(warnings ? { warnings: [...warnings] } : {}),
      ...(previewCues ? { previewCues } : {}),
      analysis: checkpoint!.brief
        ? formatTranslationBrief(checkpoint!.brief)
        : status === "analyzing"
          ? null
          : undefined,
    });
  };

  if (!checkpoint.brief) {
    if (sourceCues.length >= 40) {
      sendAdaptiveProgress("analyzing");
      try {
        const subtitles = sourceCues.map(getCueSourceText).filter(Boolean);
        const briefResult = input.generateBrief
          ? await input.generateBrief(subtitles)
          : await generateTranslationBrief(subtitles, {
              apiKeys: params.apiKeys,
              apiHost: params.apiHost,
              sessionId,
              model: params.model,
              targetLanguage: params.lang,
              additional: params.additional,
              requestRateLimiter: input.requestRateLimiter,
              abortSignal,
              onUsage: (usage) => {
                usageRecords.push(usage);
              },
            });
        checkpoint.brief = briefResult.brief;
        if (input.generateBrief && briefResult.usage) {
          usageRecords.push(briefResult.usage);
        }
      } catch (error) {
        throwIfAborted(abortSignal);
        const reason = (error as { reason?: unknown } | null)?.reason;
        console.warn(
          "Adaptive brief generation failed; continuing without it.",
          typeof reason === "string" ? `(${reason})` : ""
        );
        // Leave the brief absent so a resumed run can retry a transient
        // analysis failure instead of permanently caching an empty result.
        delete checkpoint.brief;
      }
    } else {
      checkpoint.brief = createEmptyTranslationBrief();
    }
    checkpoint.usage = [...usageRecords];
    checkpoint.usageSummary = toUsageSummary(usageRecords);
    await writer.write(checkpoint);
  }

  const baseClient = input.modelClient ?? createAiSdkAdaptiveModelClient({
    apiKeys: params.apiKeys,
    apiHost: params.apiHost,
    sessionId,
    model: params.model,
    targetLanguage: params.lang,
    adaptivePrompt: prompts.adaptivePrompt,
    strictPrompt: prompts.strictPrompt,
    additional: params.additional,
    requestRateLimiter: input.requestRateLimiter,
  });
  const client = createRetryingClient(baseClient, input, (sceneId) => {
    const checkpointScene = checkpoint!.scenes.find(
      (scene) => scene.id === sceneId
    );
    if (checkpointScene) {
      checkpointScene.status = "fallback";
      void writer.write(checkpoint!).catch(() => {
        // A later awaited write remains authoritative. Prevent this advisory
        // stage snapshot from becoming an unhandled rejection.
      });
    }
    sendAdaptiveProgress("fallback");
  });
  const fileIndex = createAdaptiveFileIndex(sourceCues, (cueId) => {
    for (const scene of checkpoint!.scenes) {
      if (scene.status !== "done") continue;
      const block = scene.blocks.find((item) => item.sourceCueIds.includes(cueId));
      if (block) return block.targetTexts.join(" ");
    }
    return undefined;
  });

  let translateResult: Awaited<ReturnType<typeof processAdaptiveScenes>>;
  try {
    translateResult = await processAdaptiveScenes({
      scenes: pendingScenes,
      concurrency: params.concurrency,
      abortSignal,
      translateScene: async (scene, _index, sceneAbortSignal) => {
        const sourceScene = pendingScenes.find((item) => item.id === scene.id);
        if (!sourceScene) {
          throw new Error(translationErrorCodes.adaptiveIncompleteCoverage);
        }
        return translateAdaptiveScene(scene, {
          client,
          targetLanguage: params.lang,
          brief: selectBriefForScene(
            checkpoint!.brief ?? createEmptyTranslationBrief(),
            sourceScene.core
          ),
          prompt: prompts.adaptivePrompt,
          additional: params.additional,
          abortSignal: sceneAbortSignal,
          layoutOptions,
          fileIndex,
          onUsage: (usage) => {
            usageRecords.push(usage);
          },
        });
      },
      onSceneStart: (scene) => {
        const checkpointScene = checkpoint!.scenes.find(
          (item) => item.id === scene.id
        );
        if (checkpointScene) {
          checkpointScene.status = "translating";
          checkpointScene.blocks = [];
          checkpointScene.violations = [];
          delete checkpointScene.errorCode;
        }
        sendAdaptiveProgress("translating");
      },
      onSceneComplete: async (result, progress) => {
        throwIfAborted(abortSignal);
        const checkpointScene = checkpoint!.scenes.find(
          (item) => item.id === result.sceneId
        );
        if (!checkpointScene) {
          throw new Error(translationErrorCodes.adaptiveIncompleteCoverage);
        }
        checkpointScene.status = "done";
        checkpointScene.blocks = [...result.blocks];
        checkpointScene.violations = [...result.violations];
        checkpoint!.usage = [...usageRecords];
        checkpoint!.usageSummary = toUsageSummary(usageRecords);
        await writer.write(checkpoint!);

        const completedScenes = checkpoint!.scenes.filter(
          (scene) => scene.status === "done"
        );
        const renders = renderAdaptiveOutputs(
          source,
          completedScenes,
          layoutOptions,
          params,
          input.outputs
        );
        const rendered = renders[0].rendered;
        const currentWarnings = rendered.violations.filter(
          (item) => item.severity === "warning"
        );
        outputWrite = outputWrite.then(() => writeAdaptiveOutputs(renders));
        await outputWrite;
        sendAdaptiveProgress(
          "rendering",
          progress,
          currentWarnings,
          createAdaptivePreview(rendered, sourceCues, completedScenes)
        );
      },
    });
  } catch (error) {
    if (!abortSignal.aborted) {
      for (const scene of checkpoint.scenes) {
        if (scene.status === "translating" || scene.status === "fallback") {
          scene.status = "error";
          scene.errorCode =
            error instanceof Error &&
            (error.message.startsWith("ERR_") ||
              ("code" in error &&
                typeof error.code === "string" &&
                error.code.startsWith("ERR_")))
              ? ("code" in error && typeof error.code === "string"
                  ? error.code
                  : error.message)
              : translationErrorCodes.adaptiveFallbackFailed;
        }
      }
      checkpoint.usage = [...usageRecords];
      checkpoint.usageSummary = toUsageSummary(usageRecords);
      await writer.write(checkpoint);
      await writer.wait();
    } else {
      await writer.wait().catch(() => undefined);
    }
    throw error;
  }

  throwIfAborted(abortSignal);
  checkpoint.usage = [...usageRecords, ...translateResult.usages.filter((usage) => !usageRecords.includes(usage))];
  checkpoint.usageSummary = toUsageSummary(checkpoint.usage);
  const finalRenders = renderAdaptiveOutputs(
    source,
    checkpoint.scenes,
    layoutOptions,
    params,
    input.outputs
  );
  if (hasAdaptiveRenderErrors(finalRenders)) {
    throw new Error(translationErrorCodes.adaptiveIncompleteCoverage);
  }
  const finalRender = finalRenders[0].rendered;
  await outputWrite;
  await writeAdaptiveOutputs(finalRenders);
  checkpoint.state = "complete";
  checkpoint.translation.layoutFingerprint = layoutFingerprint;
  await writer.write(checkpoint);
  await writer.wait();
  sendAdaptiveProgress(
    "done",
    undefined,
    finalRender.violations.filter((item) => item.severity === "warning"),
    createAdaptivePreview(finalRender, sourceCues, checkpoint.scenes)
  );
}
