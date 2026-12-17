import {
  getSmallerAssFontSize,
  normalizeAssFontName,
  type AssBilingualFontOptions,
} from "../ass-bilingual.ts";
import {
  millisecondsToAssTimestamp,
  subtitleTimestampToMilliseconds,
} from "../subtitle-output.ts";
import type { ParsedSubtitle, SubtitleCue } from "../translate.ts";
import { renderAdaptiveSrt } from "./renderer.ts";
import type {
  AdaptiveCheckpointScene,
  AdaptiveLayoutOptions,
  AdaptiveSubtitleViolation,
  AdaptiveTargetCue,
} from "./types.ts";

/** ASS event kinds emitted by the Adaptive bilingual renderer. */
export type AdaptiveAssEventKind = "original" | "translation";

/**
 * One original or translated cue on its own timeline. These are not written
 * as-is: they are merged into the bilingual Dialogue lines below.
 */
export interface AdaptiveAssEvent {
  kind: AdaptiveAssEventKind;
  /** Alias retained for callers that use `type` for event discrimination. */
  type: AdaptiveAssEventKind;
  startMs: number;
  endMs: number;
  text: string;
  sourceCueId?: number;
  sourceCueIds?: number[];
  sourceStart?: number;
  sourceEnd?: number;
  blockId?: string;
  targetCueId?: string;
}

/** Options specific to the standalone Adaptive ASS output. */
export interface AdaptiveAssRenderOptions {
  /** Existing translation parameters use this name. */
  assFonts?: AssBilingualFontOptions;
  /** A convenient alias for callers that already use a `fonts` object. */
  fonts?: AssBilingualFontOptions;
  translationFont?: string;
  originalFont?: string;
  translationStyleName?: string;
  originalStyleName?: string;
  marginV?: number;
  translationFontSize?: number;
  /** Defaults to the same 0.6 ratio of the translation size as strict mode. */
  originalFontSize?: number;
  playResX?: number;
  playResY?: number;
  /** Source cues are preserved by default, including empty cues. */
  includeEmptySourceCues?: boolean;
}

/**
 * Options accepted as the third argument.  Keeping layout and ASS options in
 * one type lets existing Adaptive callers pass `{ assFonts }` without adding
 * a positional argument, while the fourth argument remains available for
 * explicit separation.
 */
export type AdaptiveAssRendererOptions = Partial<AdaptiveLayoutOptions> &
  AdaptiveAssRenderOptions;

export interface RenderAdaptiveAssResult {
  /** Complete UTF-8 ASS document, including Script Info, Styles, and Events. */
  content: string;
  /** Target cues materialized by the deterministic Adaptive layout engine. */
  targetCues: AdaptiveTargetCue[];
  /** Timing, coverage, layout, and serialization violations. */
  violations: AdaptiveSubtitleViolation[];
  /** Original source Dialogue events, in immutable source order. */
  originalEvents: AdaptiveAssEvent[];
  /** Translation Dialogue events, in Adaptive target order. */
  translationEvents: AdaptiveAssEvent[];
  /** Original events followed by translation events. */
  events: AdaptiveAssEvent[];
  /** The Dialogue lines actually written, one per stretch of unchanged text. */
  dialogues: AdaptiveAssDialogue[];
}

/**
 * A serialized bilingual line. The translation and the original it sits on
 * share one event, so the player lays them out together and the gap between
 * them is exactly one line break, whatever the font metrics or wrap width.
 */
export interface AdaptiveAssDialogue {
  startMs: number;
  endMs: number;
  style: string;
  text: string;
}

const ASS_STYLE_FORMAT = [
  "Name",
  "Fontname",
  "Fontsize",
  "PrimaryColour",
  "SecondaryColour",
  "OutlineColour",
  "BackColour",
  "Bold",
  "Italic",
  "Underline",
  "StrikeOut",
  "ScaleX",
  "ScaleY",
  "Spacing",
  "Angle",
  "BorderStyle",
  "Outline",
  "Shadow",
  "Alignment",
  "MarginL",
  "MarginR",
  "MarginV",
  "Encoding",
] as const;

const ASS_EVENT_FORMAT = [
  "Layer",
  "Start",
  "End",
  "Style",
  "Name",
  "MarginL",
  "MarginR",
  "MarginV",
  "Effect",
  "Text",
] as const;

const DEFAULT_ASS_FONT = "Arial";
const DEFAULT_TRANSLATION_STYLE = "ST Translation";
const DEFAULT_ORIGINAL_STYLE = "ST Original";
const DEFAULT_MARGIN_V = 12;
const STYLE_MARGIN_H = 20;
const DEFAULT_TRANSLATION_FONT_SIZE = 20;
const DEFAULT_PLAY_RES_X = 384;
const DEFAULT_PLAY_RES_Y = 288;

const ASS_TAG_RE = /<\/?[A-Za-z][^>]*>/g;

function isCue(value: unknown): value is SubtitleCue {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const data = record.data;
  return (
    record.type === "cue" &&
    typeof data === "object" &&
    data !== null &&
    typeof (data as Record<string, unknown>).text === "string"
  );
}

function sourceEvents(source: ParsedSubtitle): SubtitleCue[] {
  return Array.isArray(source)
    ? source.filter(isCue)
    : Array.isArray(source.events)
      ? source.events.filter(isCue)
      : [];
}

function violation(
  code: string,
  severity: "warning" | "error",
  message: string,
  details?: Record<string, string | number | boolean | null>,
): AdaptiveSubtitleViolation {
  return {
    code,
    severity,
    message,
    ...(details ? { details } : {}),
  };
}

function parseTimestamp(value: number | string): number {
  try {
    const milliseconds = subtitleTimestampToMilliseconds(value);
    return Number.isFinite(milliseconds) && milliseconds >= 0
      ? Math.round(milliseconds)
      : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

function positiveInteger(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.max(1, Math.round(parsed))
    : fallback;
}

function nonNegativeInteger(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0
    ? Math.min(9_999, Math.round(parsed))
    : fallback;
}

function normalizeAssIdentifier(value: unknown, fallback: string): string {
  const candidate = typeof value === "string" ? value.trim() : "";
  // Style and Name fields are comma-delimited.  Braces/backslashes are also
  // rejected so a caller cannot inject an override block into the header.
  if (
    candidate.length === 0 ||
    candidate.length > 100 ||
    /[,{}\\\r\n]/u.test(candidate)
  ) {
    return fallback;
  }
  return candidate;
}

function normalizeFont(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_ASS_FONT;
  const trimmed = value.trim();
  // normalizeAssFontName rejects commas, braces, and backslashes according to
  // the same constraints used by the strict ASS renderer.
  return normalizeAssFontName(trimmed) || DEFAULT_ASS_FONT;
}

function assTagForHtmlTag(rawTag: string): string | undefined {
  const opening = /^<\s*([A-Za-z][\w-]*)\b[^>]*>$/u.exec(rawTag);
  const closing = /^<\s*\/\s*([A-Za-z][\w-]*)\s*>$/u.exec(rawTag);
  const tagName = (opening?.[1] ?? closing?.[1] ?? "").toLowerCase();
  const isClosing = Boolean(closing);
  if (tagName === "br") return isClosing ? undefined : "\\N";
  const tags: Record<string, string> = {
    b: "b",
    bold: "b",
    i: "i",
    em: "i",
    italic: "i",
    s: "s",
    strike: "s",
    strikeout: "s",
    u: "u",
    underline: "u",
  };
  const assTag = tags[tagName];
  if (!assTag || (!opening && !closing)) return undefined;
  return `{\\${assTag}${isClosing ? "0" : "1"}}`;
}

/**
 * Escape untrusted text for ASS while preserving the documented line-break,
 * hard-space, and lightweight HTML-style markup used by SRT/VTT files.
 *
 * Braces/backslashes are never copied into output unescaped; otherwise text
 * such as `{\\pos(0,0)}` could become a libass override block.  Literal braces
 * use libass/ASS's `\\{` and `\\}` escapes, while known tags are converted to
 * generated override blocks.
 */
export function escapeAdaptiveAssText(value: string): string {
  const normalized = String(value ?? "")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n");
  let result = "";
  let cursor = 0;
  for (const match of normalized.matchAll(ASS_TAG_RE)) {
    const index = match.index ?? 0;
    result += escapeAssFragment(normalized.slice(cursor, index));
    const rawTag = match[0] ?? "";
    result += assTagForHtmlTag(rawTag) ?? escapeAssFragment(rawTag);
    cursor = index + rawTag.length;
  }
  result += escapeAssFragment(normalized.slice(cursor));
  return result;
}

function escapeAssFragment(value: string): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";
    if (character === "\n") {
      result += "\\N";
      continue;
    }
    if (character === "\\") {
      const next = value[index + 1] ?? "";
      if (next === "N" || next === "n") {
        result += "\\" + next;
        index += 1;
      } else if (next === "h") {
        result += "\\h";
        index += 1;
      } else {
        // `\\\\` is parsed as a literal backslash by libass-compatible
        // renderers and prevents accidental `\\t`, `\\pos`, etc. tags.
        result += "\\\\";
      }
      continue;
    }
    if (character === "{") {
      result += "\\{";
      continue;
    }
    if (character === "}") {
      result += "\\}";
      continue;
    }
    // ASS has no useful representation for C0 controls.  Keep tabs as spaces
    // and drop other controls instead of allowing physical line breaks or NULs
    // into an event record.
    if (character === "\t") {
      result += " ";
      continue;
    }
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f) continue;
    result += character;
  }
  return result;
}

function formatAssTimestamp(milliseconds: number): string {
  return millisecondsToAssTimestamp(Math.max(0, Math.round(milliseconds)));
}

function assCentiseconds(milliseconds: number): number {
  return Math.max(0, Math.round(milliseconds / 10));
}

/**
 * ASS stores centiseconds, so a sub-centisecond cue would collapse to zero
 * length. Stretch its end to the next centisecond so it stays serializable.
 */
function fitAssResolution(
  startMs: number,
  endMs: number,
): { endMs: number; stretched: boolean } {
  if (assCentiseconds(endMs) > assCentiseconds(startMs)) {
    return { endMs, stretched: false };
  }
  return { endMs: (assCentiseconds(startMs) + 1) * 10, stretched: true };
}

function styleLine({
  name,
  font,
  fontSize,
  alignment,
  marginV,
}: {
  name: string;
  font: string;
  fontSize: number;
  alignment: number;
  marginV: number;
}): string {
  const values = [
    name,
    font,
    String(fontSize),
    "&H00FFFFFF",
    "&H00000000",
    "&H002F2F2F",
    "&H00000000",
    "0",
    "0",
    "0",
    "0",
    "100",
    "100",
    "0",
    "0",
    "1",
    "1",
    "1",
    String(alignment),
    String(STYLE_MARGIN_H),
    String(STYLE_MARGIN_H),
    String(marginV),
    "1",
  ];
  return `Style: ${values.join(",")}`;
}

function dialogueLine(dialogue: AdaptiveAssDialogue): string {
  const fields = [
    "0",
    formatAssTimestamp(dialogue.startMs),
    formatAssTimestamp(dialogue.endMs),
    dialogue.style,
    "",
    "0000",
    "0000",
    "0000",
    "",
  ];
  // Text is intentionally the final field: commas are legal in ASS dialogue
  // text and must not be treated as field separators.
  return `Dialogue: ${fields.join(",")},${dialogue.text}`;
}

/**
 * Cut the timeline at every original and translation boundary and write one
 * Dialogue per stretch, translation stacked over the original. Neighbouring
 * stretches with the same text are merged back into a single line.
 */
function buildBilingualDialogues(
  originalEvents: readonly AdaptiveAssEvent[],
  translationEvents: readonly AdaptiveAssEvent[],
  { translationStyle, originalStyle }: { translationStyle: string; originalStyle: string },
): AdaptiveAssDialogue[] {
  const boundaries = [
    ...new Set(
      [...originalEvents, ...translationEvents].flatMap((event) => [
        event.startMs,
        event.endMs,
      ]),
    ),
  ].sort((a, b) => a - b);
  const textAt = (events: readonly AdaptiveAssEvent[], startMs: number, endMs: number) =>
    events
      .filter((event) => event.startMs < endMs && startMs < event.endMs && event.text)
      .map((event) => event.text)
      .join("\\N");

  const stretches: Array<{
    startMs: number;
    endMs: number;
    translation: string;
    original: string;
  }> = [];
  for (let index = 0; index + 1 < boundaries.length; index += 1) {
    const startMs = boundaries[index]!;
    const endMs = boundaries[index + 1]!;
    // A stretch inside one centisecond has no ASS representation; its
    // neighbours round onto the same timestamp, so nothing is lost.
    if (assCentiseconds(startMs) === assCentiseconds(endMs)) continue;
    const translation = textAt(translationEvents, startMs, endMs);
    const original = textAt(originalEvents, startMs, endMs);
    if (translation || original) stretches.push({ startMs, endMs, translation, original });
  }

  // A translation that spans two originals would drop by the original's
  // height during the pause between them. Hold the earlier original instead.
  stretches.forEach((stretch, index) => {
    const previous = stretches[index - 1];
    const next = stretches[index + 1];
    if (
      !stretch.original &&
      previous?.original &&
      next?.original &&
      previous.endMs === stretch.startMs &&
      stretch.endMs === next.startMs &&
      previous.translation === stretch.translation &&
      next.translation === stretch.translation
    ) {
      stretch.original = previous.original;
    }
  });

  const dialogues: AdaptiveAssDialogue[] = [];
  for (const { startMs, endMs, translation, original } of stretches) {
    const dialogue = translation
      ? {
          style: translationStyle,
          text: original ? `${translation}\\N{\\r${originalStyle}}${original}` : translation,
        }
      : { style: originalStyle, text: original };
    const previous = dialogues.at(-1);
    if (
      previous &&
      previous.endMs === startMs &&
      previous.style === dialogue.style &&
      previous.text === dialogue.text
    ) {
      previous.endMs = endMs;
    } else {
      dialogues.push({ startMs, endMs, ...dialogue });
    }
  }
  return dialogues;
}

function splitRendererOptions(
  layoutOrOptions: AdaptiveAssRendererOptions,
  explicitOptions: AdaptiveAssRenderOptions | undefined,
): {
  layoutOptions: Partial<AdaptiveLayoutOptions>;
  assOptions: AdaptiveAssRenderOptions;
} {
  const assKeys = new Set<keyof AdaptiveAssRenderOptions>([
    "assFonts",
    "fonts",
    "translationFont",
    "originalFont",
    "translationStyleName",
    "originalStyleName",
    "marginV",
    "translationFontSize",
    "originalFontSize",
    "playResX",
    "playResY",
    "includeEmptySourceCues",
  ]);
  const layoutOptions: Partial<AdaptiveLayoutOptions> = {};
  const assOptions: AdaptiveAssRenderOptions = {};
  for (const [key, value] of Object.entries(layoutOrOptions)) {
    if (assKeys.has(key as keyof AdaptiveAssRenderOptions)) {
      (assOptions as Record<string, unknown>)[key] = value;
    } else {
      (layoutOptions as Record<string, unknown>)[key] = value;
    }
  }
  return {
    layoutOptions,
    assOptions: { ...assOptions, ...(explicitOptions ?? {}) },
  };
}

function createAssDocument({
  dialogues,
  translationStyle,
  originalStyle,
  translationFont,
  originalFont,
  translationFontSize,
  originalFontSize,
  marginV,
  playResX,
  playResY,
}: {
  dialogues: readonly AdaptiveAssDialogue[];
  translationStyle: string;
  originalStyle: string;
  translationFont: string;
  originalFont: string;
  translationFontSize: number;
  originalFontSize: number;
  marginV: number;
  playResX: number;
  playResY: number;
}): string {
  const lines = [
    "[Script Info]",
    "; Generated by Subtitle Translator Adaptive bilingual renderer",
    "ScriptType: v4.00+",
    "Collisions: Normal",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    "Timer: 100.0000",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    `Format: ${ASS_STYLE_FORMAT.join(", ")}`,
    styleLine({
      name: originalStyle,
      font: originalFont,
      fontSize: originalFontSize,
      alignment: 2,
      marginV,
    }),
    styleLine({
      name: translationStyle,
      font: translationFont,
      fontSize: translationFontSize,
      alignment: 2,
      marginV,
    }),
    "",
    "[Events]",
    `Format: ${ASS_EVENT_FORMAT.join(", ")}`,
    ...dialogues.map(dialogueLine),
    "",
  ];
  return lines.join("\n");
}

/**
 * Render Adaptive source/target cues as a complete bilingual ASS document.
 *
 * Source cues keep their own timing and target cues use the timings
 * materialized by `layoutAdaptiveBlock`; the two timelines are only joined
 * when written out, so 2→1, 1→2, and other many-to-many blocks need no
 * index-based pairing.
 */
export function renderAdaptiveAss(
  source: ParsedSubtitle,
  scenes: readonly AdaptiveCheckpointScene[],
  layoutOrOptions: AdaptiveAssRendererOptions = {},
  explicitOptions?: AdaptiveAssRenderOptions,
): RenderAdaptiveAssResult {
  const { layoutOptions, assOptions } = splitRendererOptions(
    layoutOrOptions,
    explicitOptions,
  );
  const rendered = renderAdaptiveSrt(source, scenes, layoutOptions);
  const violations = [...rendered.violations];
  const sourceCues = sourceEvents(source);

  const originalStyle = normalizeAssIdentifier(
    assOptions.originalStyleName,
    DEFAULT_ORIGINAL_STYLE,
  );
  let translationStyle = normalizeAssIdentifier(
    assOptions.translationStyleName,
    DEFAULT_TRANSLATION_STYLE,
  );
  if (translationStyle === originalStyle) {
    translationStyle = `${DEFAULT_TRANSLATION_STYLE} 2`;
  }
  const fonts = assOptions.assFonts ?? assOptions.fonts ?? {};
  const translationFont = normalizeFont(
    assOptions.translationFont ?? fonts.translationFont,
  );
  const originalFont = normalizeFont(
    assOptions.originalFont ?? fonts.originalFont,
  );
  const translationFontSize = positiveInteger(
    assOptions.translationFontSize,
    DEFAULT_TRANSLATION_FONT_SIZE,
  );
  const originalFontSize = positiveInteger(
    assOptions.originalFontSize,
    getSmallerAssFontSize(translationFontSize),
  );
  const marginV = nonNegativeInteger(assOptions.marginV, DEFAULT_MARGIN_V);
  const playResX = positiveInteger(assOptions.playResX, DEFAULT_PLAY_RES_X);
  const playResY = positiveInteger(assOptions.playResY, DEFAULT_PLAY_RES_Y);
  const includeEmptySourceCues = assOptions.includeEmptySourceCues ?? true;

  const originalEvents: AdaptiveAssEvent[] = [];
  sourceCues.forEach((cue, sourceCueId) => {
    const startMs = parseTimestamp(cue.data.start);
    const sourceEndMs = parseTimestamp(cue.data.end);
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(sourceEndMs) ||
      startMs >= sourceEndMs
    ) {
      // `renderAdaptiveSrt` already reports the source timestamp violation;
      // avoid serializing an event whose ASS centisecond interval is invalid.
      return;
    }
    const text = escapeAdaptiveAssText(cue.data.text);
    if (!includeEmptySourceCues && text.length === 0) return;
    const { endMs, stretched } = fitAssResolution(startMs, sourceEndMs);
    if (stretched) {
      violations.push(
        violation(
          "adaptive.ass.timestampResolution",
          "warning",
          "Source cue was extended to ASS centisecond precision.",
          { sourceCueId, startMs, endMs: sourceEndMs },
        ),
      );
    }
    originalEvents.push({
      kind: "original",
      type: "original",
      startMs,
      endMs,
      text,
      sourceCueId,
      sourceCueIds: [sourceCueId],
      sourceStart: sourceCueId,
      sourceEnd: sourceCueId,
    });
  });

  const translationEvents: AdaptiveAssEvent[] = [];
  for (const cue of rendered.targetCues) {
    if (
      !Number.isFinite(cue.startMs) ||
      !Number.isFinite(cue.endMs) ||
      cue.startMs >= cue.endMs
    ) {
      violations.push(
        violation(
          "adaptive.ass.invalidTargetTimestamp",
          "error",
          "Adaptive target cue has an invalid timestamp and was not serialized.",
          { targetCueId: cue.id, startMs: cue.startMs, endMs: cue.endMs },
        ),
      );
      continue;
    }
    const { endMs, stretched } = fitAssResolution(cue.startMs, cue.endMs);
    if (stretched) {
      violations.push(
        violation(
          "adaptive.ass.timestampResolution",
          "warning",
          "Adaptive target cue was extended to ASS centisecond precision.",
          { targetCueId: cue.id, startMs: cue.startMs, endMs: cue.endMs },
        ),
      );
    }
    const text = escapeAdaptiveAssText(cue.renderedText);
    if (text.length === 0) {
      violations.push(
        violation(
          "adaptive.ass.emptyTargetText",
          "error",
          "Adaptive target cue has no serializable text.",
          { targetCueId: cue.id },
        ),
      );
      continue;
    }
    translationEvents.push({
      kind: "translation",
      type: "translation",
      startMs: cue.startMs,
      endMs,
      text,
      sourceStart: cue.sourceStart,
      sourceEnd: cue.sourceEnd,
      sourceCueId: cue.sourceCueIds[0],
      sourceCueIds: [...cue.sourceCueIds],
      blockId: cue.blockId,
      targetCueId: cue.id,
    });
  }

  const dialogues = buildBilingualDialogues(originalEvents, translationEvents, {
    translationStyle,
    originalStyle,
  });
  const content = createAssDocument({
    dialogues,
    translationStyle,
    originalStyle,
    translationFont,
    originalFont,
    translationFontSize,
    originalFontSize,
    marginV,
    playResX,
    playResY,
  });

  return {
    content,
    targetCues: rendered.targetCues,
    violations,
    originalEvents,
    translationEvents,
    events: [...originalEvents, ...translationEvents],
    dialogues,
  };
}

export const renderAdaptiveASS = renderAdaptiveAss;
export const renderAdaptiveBilingualAss = renderAdaptiveAss;
export const renderAdaptiveAssSubtitle = renderAdaptiveAss;
export { formatAssTimestamp };
