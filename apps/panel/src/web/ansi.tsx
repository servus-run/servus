import { Fragment } from "react";

export interface AnsiSpan {
  text: string;
  bold?: boolean;
  dim?: boolean;
  fgClass?: string;
}

const ANSI_FG_CLASSES: Record<number, string> = {
  30: "sv-ansi-fg-black",
  31: "sv-ansi-fg-red",
  32: "sv-ansi-fg-green",
  33: "sv-ansi-fg-yellow",
  34: "sv-ansi-fg-blue",
  35: "sv-ansi-fg-magenta",
  36: "sv-ansi-fg-cyan",
  37: "sv-ansi-fg-white",
  90: "sv-ansi-fg-black",
  91: "sv-ansi-fg-red",
  92: "sv-ansi-fg-green",
  93: "sv-ansi-fg-yellow",
  94: "sv-ansi-fg-blue",
  95: "sv-ansi-fg-magenta",
  96: "sv-ansi-fg-cyan",
  97: "sv-ansi-fg-white",
};

// Strips unsafe OSC/control escapes while preserving SGR sequences for safe styling.
const NON_SGR_ESCAPE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-LN-Za-ln-z~]|\r/g;
const SGR_REGEX = /\x1b\[([0-9;]*)m/g;

export function parseAnsiSpans(input: string): AnsiSpan[] {
  const cleaned = input.replace(NON_SGR_ESCAPE, "");
  const spans: AnsiSpan[] = [];
  let bold = false;
  let dim = false;
  let fgClass: string | undefined;
  let lastIndex = 0;

  SGR_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SGR_REGEX.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      spans.push({
        text: cleaned.slice(lastIndex, match.index),
        ...(bold ? { bold: true } : {}),
        ...(dim ? { dim: true } : {}),
        ...(fgClass ? { fgClass } : {}),
      });
    }
    const rawCodes = match[1] ? match[1].split(";").map(s => Number.parseInt(s, 10) || 0) : [0];
    for (const code of rawCodes) {
      if (code === 0) {
        bold = false;
        dim = false;
        fgClass = undefined;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 39) {
        fgClass = undefined;
      } else if (ANSI_FG_CLASSES[code]) {
        fgClass = ANSI_FG_CLASSES[code];
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < cleaned.length) {
    spans.push({
      text: cleaned.slice(lastIndex),
      ...(bold ? { bold: true } : {}),
      ...(dim ? { dim: true } : {}),
      ...(fgClass ? { fgClass } : {}),
    });
  }

  return spans;
}

export function AnsiText({ text }: { text: string }) {
  const spans = parseAnsiSpans(text);
  if (spans.length === 0) return null;
  return (
    <>
      {spans.map((span, idx) => {
        const classes = [
          span.fgClass ?? "",
          span.bold ? "sv-ansi-bold" : "",
          span.dim ? "sv-ansi-dim" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return classes ? (
          <span key={idx} className={classes}>
            {span.text}
          </span>
        ) : (
          <Fragment key={idx}>{span.text}</Fragment>
        );
      })}
    </>
  );
}
