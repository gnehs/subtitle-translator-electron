import { z } from "zod";
import type {
  AdaptiveDraftBlock,
  AdaptiveSceneDraft,
  TranslationBrief,
} from "./types.ts";

/**
 * Keep the model contract deliberately small. `z.strictObject` is used instead
 * of silently stripping unknown fields so structural errors can trigger the
 * bounded repair path.
 */
export const adaptiveDraftBlockSchema = z.strictObject({
  take: z.number().int().min(1).max(4),
  targets: z.array(z.string().trim().min(1).max(1000)).min(1).max(3),
});

export const adaptiveSceneDraftSchema = z.strictObject({
  blocks: z.array(adaptiveDraftBlockSchema).min(1).max(32),
});

/**
 * The strict fallback is the last semantic attempt, so its model contract must
 * enforce the same cue count that the local validator requires.
 */
export function createStrictFallbackOutputSchema(cueCount: number) {
  if (!Number.isSafeInteger(cueCount) || cueCount < 1) {
    throw new RangeError("Strict fallback cue count must be a positive integer");
  }
  return z.strictObject({
    elements: z
      .array(z.string().trim().min(1).max(1000))
      .length(cueCount),
  });
}

export const translationBriefStyleSchema = z.strictObject({
  tone: z.string().trim().max(200),
  register: z.string().trim().max(200),
  notes: z.array(z.string().trim().max(200)).max(8),
});

export const translationBriefCharacterSchema = z.strictObject({
  sourceName: z.string().trim().min(1).max(100),
  preferredTranslation: z.string().trim().min(1).max(100),
  aliases: z.array(z.string().trim().min(1).max(100)).max(8),
  notes: z.string().trim().max(300).nullable(),
});

export const translationBriefGlossaryEntrySchema = z.strictObject({
  source: z.string().trim().min(1).max(150),
  preferredTranslation: z.string().trim().min(1).max(150),
  aliases: z.array(z.string().trim().min(1).max(150)).max(8),
  notes: z.string().trim().max(300).nullable(),
});

export const translationBriefSchema = z.strictObject({
  summary: z.string().trim().max(1200),
  style: translationBriefStyleSchema,
  characters: z.array(translationBriefCharacterSchema).max(20),
  glossary: z.array(translationBriefGlossaryEntrySchema).max(30),
});

/**
 * Models routinely miss the exact limits of the brief contract (an omitted
 * nullable note, a ninth style note, a stray field). A brief is advisory, so
 * raw model output is coerced into the strict shape instead of rejecting the
 * whole analysis; only a missing summary or style is treated as a failure.
 */
const cappedString = (max: number) =>
  z.string().transform((value) => value.trim().slice(0, max));

const cappedNote = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => value?.trim().slice(0, max) || null);

const cappedStringList = (maxItems: number, maxLength: number) =>
  z
    .array(z.unknown())
    .nullish()
    .transform((items) =>
      (items ?? [])
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, maxLength))
        .filter(Boolean)
        .slice(0, maxItems)
    );

function keepValidEntries<Entry>(entry: z.ZodType<Entry>, maxItems: number) {
  return z
    .array(z.unknown())
    .nullish()
    .transform((items) =>
      (items ?? [])
        .flatMap((item) => {
          const parsed = entry.safeParse(item);
          return parsed.success ? [parsed.data] : [];
        })
        .slice(0, maxItems)
    );
}

const requiredName = (max: number) =>
  z.string().transform((value) => value.trim().slice(0, max)).pipe(z.string().min(1));

export const modelTranslationBriefSchema = z.object({
  summary: cappedString(1200),
  style: z.object({
    tone: cappedString(200).default(""),
    register: cappedString(200).default(""),
    notes: cappedStringList(8, 200),
  }),
  characters: keepValidEntries(
    z.object({
      sourceName: requiredName(100),
      preferredTranslation: requiredName(100),
      aliases: cappedStringList(8, 100),
      notes: cappedNote(300),
    }),
    20
  ),
  glossary: keepValidEntries(
    z.object({
      source: requiredName(150),
      preferredTranslation: requiredName(150),
      aliases: cappedStringList(8, 150),
      notes: cappedNote(300),
    }),
    30
  ),
});

// Descriptive aliases keep adapters readable while retaining one canonical
// schema instance for the structured model contract.
export const adaptiveDraftSchema = adaptiveSceneDraftSchema;
export const briefSchema = translationBriefSchema;

export type ParsedAdaptiveDraft = z.infer<typeof adaptiveSceneDraftSchema>;
export type ParsedAdaptiveDraftBlock = z.infer<typeof adaptiveDraftBlockSchema>;
export type ParsedTranslationBrief = z.infer<typeof translationBriefSchema>;

/** Parse and narrow unknown model output to the adaptive draft contract. */
export function parseAdaptiveSceneDraft(value: unknown): AdaptiveSceneDraft {
  return adaptiveSceneDraftSchema.parse(value) as AdaptiveSceneDraft;
}

export function parseTranslationBrief(value: unknown): TranslationBrief {
  return translationBriefSchema.parse(value) as TranslationBrief;
}

export function safeParseAdaptiveSceneDraft(value: unknown) {
  return adaptiveSceneDraftSchema.safeParse(value);
}

export function safeParseTranslationBrief(value: unknown) {
  return translationBriefSchema.safeParse(value);
}

export function safeParseModelTranslationBrief(value: unknown) {
  const coerced = modelTranslationBriefSchema.safeParse(value);
  return coerced.success ? translationBriefSchema.safeParse(coerced.data) : coerced;
}

/**
 * A small helper for callers that construct drafts programmatically. It keeps
 * the output type explicit without bypassing runtime validation.
 */
export function validateAdaptiveDraftBlock(
  value: unknown
): AdaptiveDraftBlock {
  return adaptiveDraftBlockSchema.parse(value) as AdaptiveDraftBlock;
}
