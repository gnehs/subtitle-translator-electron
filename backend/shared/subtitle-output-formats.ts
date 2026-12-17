export const subtitleOutputFormats = [
  "srt-translation",
  "srt-bilingual",
  "srt-original-translation",
  "ass-bilingual",
  "ass-original-translation",
] as const;

export type SubtitleOutputFormat = (typeof subtitleOutputFormats)[number];

export const adaptiveSubtitleOutputFormats: readonly SubtitleOutputFormat[] = [
  "srt-translation",
  "ass-bilingual",
];

export function isSubtitleOutputFormat(value: unknown): value is SubtitleOutputFormat {
  return (subtitleOutputFormats as readonly unknown[]).includes(value);
}

export function normalizeSubtitleOutputFormats(
  formats: readonly SubtitleOutputFormat[]
): SubtitleOutputFormat[] {
  return subtitleOutputFormats.filter((format) => formats.includes(format));
}

export function getSubtitleOutputFileSuffix(
  outputFormat: SubtitleOutputFormat
): string {
  switch (outputFormat) {
    case "srt-translation":
      return "translated.srt";
    case "srt-bilingual":
      return "bilingual.srt";
    case "srt-original-translation":
      return "bilingual.original-translated.srt";
    case "ass-bilingual":
      return "bilingual.ass";
    case "ass-original-translation":
      return "bilingual.original-translated.ass";
  }
}
