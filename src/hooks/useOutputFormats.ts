import { useMemo } from "react";
import { useLocalStorage } from "usehooks-ts";
import {
  adaptiveSubtitleOutputFormats,
  isSubtitleOutputFormat,
  normalizeSubtitleOutputFormats,
  subtitleOutputFormats,
  type SubtitleOutputFormat,
  type TranslationMode,
} from "@/types/electron-api";

const DEFAULT_OUTPUT_FORMATS: SubtitleOutputFormat[] = ["srt-translation"];

function readLegacyOutputFormat(keys: readonly string[]): SubtitleOutputFormat | undefined {
  for (const key of keys) {
    const stored = window.localStorage.getItem(key);
    if (!stored) continue;
    let parsed: unknown = stored;
    try {
      parsed = JSON.parse(stored);
    } catch {
      // Older builds stored the bare string without JSON encoding.
    }
    if (isSubtitleOutputFormat(parsed)) return parsed;
  }
  return undefined;
}

function sanitize(
  value: unknown,
  allowed: readonly SubtitleOutputFormat[]
): SubtitleOutputFormat[] {
  const formats = Array.isArray(value)
    ? normalizeSubtitleOutputFormats(
        value.filter(isSubtitleOutputFormat).filter((format) => allowed.includes(format))
      )
    : [];
  return formats.length > 0 ? formats : DEFAULT_OUTPUT_FORMATS;
}

export function getAllowedOutputFormats(mode: TranslationMode): readonly SubtitleOutputFormat[] {
  return mode === "adaptive"
    ? adaptiveSubtitleOutputFormats
    : subtitleOutputFormats;
}

export type OutputFormatsByMode = Record<TranslationMode, SubtitleOutputFormat[]>;

export default function useOutputFormats(): [
  OutputFormatsByMode,
  (mode: TranslationMode, formats: SubtitleOutputFormat[]) => void,
] {
  const [strictFormats, setStrictFormats] = useLocalStorage<SubtitleOutputFormat[]>(
    "strict_output_formats",
    () => {
      const legacy = readLegacyOutputFormat(["strict_output_format", "subtitle_output_format"]);
      return legacy ? [legacy] : DEFAULT_OUTPUT_FORMATS;
    }
  );
  const [adaptiveFormats, setAdaptiveFormats] = useLocalStorage<SubtitleOutputFormat[]>(
    "adaptive_output_formats",
    () => {
      const legacy = readLegacyOutputFormat(["adaptive_output_format"]);
      return legacy ? [legacy] : DEFAULT_OUTPUT_FORMATS;
    }
  );
  const formatsByMode = useMemo(
    () => ({
      strict: sanitize(strictFormats, getAllowedOutputFormats("strict")),
      adaptive: sanitize(adaptiveFormats, getAllowedOutputFormats("adaptive")),
    }),
    [strictFormats, adaptiveFormats]
  );
  const setFormats = (mode: TranslationMode, nextFormats: SubtitleOutputFormat[]) => {
    const sanitized = sanitize(nextFormats, getAllowedOutputFormats(mode));
    if (mode === "adaptive") setAdaptiveFormats(sanitized);
    else setStrictFormats(sanitized);
  };
  return [formatsByMode, setFormats];
}
