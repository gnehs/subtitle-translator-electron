import { translationErrorCodes } from "@/types/electron-api";

type Translate = (id: string, values?: Record<string, unknown>) => string;

const translationErrorMessageIds: Record<string, string> = {
  [translationErrorCodes.unsupportedInputFile]: "error.unsupportedInputFile",
  [translationErrorCodes.inputPathNotFile]: "error.inputPathNotFile",
  [translationErrorCodes.unsupportedSubtitleFormat]: "error.unsupportedSubtitleFormat",
  [translationErrorCodes.invalidCheckpoint]: "error.invalidCheckpoint",
  [translationErrorCodes.incompatibleCheckpoint]: "error.incompatibleCheckpoint",
  [translationErrorCodes.noValidApiKeys]: "error.noValidApiKeys",
  [translationErrorCodes.unsupportedFileExtension]: "error.unsupportedFileExtension",
  [translationErrorCodes.outputPathConflict]: "error.outputPathConflict",
  [translationErrorCodes.repetitiveModelOutput]: "error.repetitiveModelOutput",
  [translationErrorCodes.incompleteModelOutput]: "error.incompleteModelOutput",
  [translationErrorCodes.adaptiveUnsupportedInputFormat]: "error.adaptiveUnsupportedInputFormat",
  [translationErrorCodes.adaptiveUnsupportedOutputFormat]: "error.adaptiveUnsupportedOutputFormat",
  [translationErrorCodes.adaptiveInvalidCheckpoint]: "error.adaptiveInvalidCheckpoint",
  [translationErrorCodes.adaptiveIncompatibleCheckpoint]: "error.adaptiveIncompatibleCheckpoint",
  [translationErrorCodes.adaptiveInvalidPartition]: "error.adaptiveInvalidPartition",
  [translationErrorCodes.adaptivePlaceholderMismatch]: "error.adaptivePlaceholderMismatch",
  [translationErrorCodes.adaptiveLockedCueViolation]: "error.adaptiveLockedCueViolation",
  [translationErrorCodes.adaptiveInsufficientDuration]: "error.adaptiveInsufficientDuration",
  [translationErrorCodes.adaptiveRepairFailed]: "error.adaptiveRepairFailed",
  [translationErrorCodes.adaptiveFallbackFailed]: "error.adaptiveFallbackFailed",
  [translationErrorCodes.adaptiveIncompleteCoverage]: "error.adaptiveIncompleteCoverage",
  [translationErrorCodes.adaptiveGenerationBudgetExceeded]: "error.adaptiveGenerationBudgetExceeded",
  "adaptive.generation.budgetExceeded": "error.adaptiveGenerationBudgetExceeded",
  "adaptive.scene.strictFallbackFailed": "error.adaptiveFallbackFailed",
  "adaptive.placeholder.mismatch": "error.adaptivePlaceholderMismatch",
  "adaptive.partition.coverage": "error.adaptiveInvalidPartition",
  "adaptive.layout.insufficientDuration": "error.adaptiveInsufficientDuration",
};

export function getLocalizedError(error: unknown, fallbackId: string, t: Translate): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const messageId = translationErrorMessageIds[message];
  return messageId ? t(messageId) : message || t(fallbackId);
}
