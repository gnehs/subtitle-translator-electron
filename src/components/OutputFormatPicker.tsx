import { useTranslation } from "@/i18n";
import { Checkbox } from "@/components/ui/checkbox";
import { getAllowedOutputFormats } from "@/hooks/useOutputFormats";
import {
  getSubtitleOutputFileSuffix,
  type SubtitleOutputFormat,
  type TranslationMode,
} from "@/types/electron-api";

const outputFormatLabelIds = {
  "srt-translation": "tasks.output.srtTranslation",
  "srt-bilingual": "tasks.output.srtBilingual",
  "srt-original-translation": "tasks.output.srtOriginalTranslation",
  "ass-bilingual": "tasks.output.assBilingual",
  "ass-original-translation": "tasks.output.assOriginalTranslation",
} as const satisfies Record<SubtitleOutputFormat, string>;

type OutputFormatPickerProps = {
  id: string;
  mode: TranslationMode;
  value: readonly SubtitleOutputFormat[];
  onValueChange: (formats: SubtitleOutputFormat[]) => void;
};

export default function OutputFormatPicker({
  id,
  mode,
  value,
  onValueChange,
}: OutputFormatPickerProps) {
  const { t } = useTranslation();
  const toggle = (format: SubtitleOutputFormat, checked: boolean) => {
    const next = checked
      ? [...value, format]
      : value.filter((selected) => selected !== format);
    if (next.length > 0) onValueChange(next);
  };

  return (
    <div
      id={id}
      role="group"
      className="divide-y overflow-hidden rounded-lg border"
    >
      {getAllowedOutputFormats(mode).map((format) => {
        const checked = value.includes(format);
        const checkboxId = `${id}-${format}`;
        return (
          <label
            key={format}
            htmlFor={checkboxId}
            className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm transition-colors hover:bg-muted/50 has-data-[state=checked]:bg-muted/40"
          >
            <Checkbox
              id={checkboxId}
              checked={checked}
              onCheckedChange={(state) => toggle(format, state === true)}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-medium">{t(outputFormatLabelIds[format])}</span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                .{getSubtitleOutputFileSuffix(format)}
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
