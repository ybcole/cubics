import React from "react";

/** Small, dependency-free markdown renderer for chat messages. It returns
 * React elements (never HTML strings), so raw markup in model output is shown
 * as text and cannot inject scripts. Links are restricted to http(s)/mailto. */
function safeUrl(raw: string): string | null {
  const value = raw.trim();
  try {
    const url = new URL(value);
    if (["http:", "https:", "mailto:"].includes(url.protocol)) return url.toString();
  } catch { /* fall through */ }
  return null;
}

function renderInline(text: string, keyPrefix = "i"): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let buffer = "";
  let index = 0;
  let key = 0;
  const pushText = () => {
    if (buffer) {
      nodes.push(buffer);
      buffer = "";
    }
  };
  const nextKey = () => `${keyPrefix}-${key++}`;

  while (index < text.length) {
    const char = text[index];
    if (char === "\\" && index + 1 < text.length) {
      buffer += text[index + 1];
      index += 2;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", index + 1);
      if (end > index) {
        pushText();
        nodes.push(<code key={nextKey()}>{text.slice(index + 1, end)}</code>);
        index = end + 1;
        continue;
      }
    }
    if (char === "[") {
      const close = text.indexOf("](", index + 1);
      if (close > index) {
        const end = text.indexOf(")", close + 2);
        if (end > close) {
          const label = text.slice(index + 1, close);
          const href = safeUrl(text.slice(close + 2, end));
          if (href) {
            pushText();
            nodes.push(
              <a key={nextKey()} href={href} target="_blank" rel="noreferrer noopener">
                {renderInline(label, nextKey())}
              </a>,
            );
            index = end + 1;
            continue;
          }
        }
      }
    }
    if (text.startsWith("**", index) || text.startsWith("__", index)) {
      const marker = text.slice(index, index + 2);
      const end = text.indexOf(marker, index + 2);
      if (end > index + 2) {
        pushText();
        nodes.push(<strong key={nextKey()}>{renderInline(text.slice(index + 2, end), nextKey())}</strong>);
        index = end + 2;
        continue;
      }
    }
    if (text.startsWith("~~", index)) {
      const end = text.indexOf("~~", index + 2);
      if (end > index + 2) {
        pushText();
        nodes.push(<del key={nextKey()}>{renderInline(text.slice(index + 2, end), nextKey())}</del>);
        index = end + 2;
        continue;
      }
    }
    if (char === "*" || char === "_") {
      const previous = index > 0 ? text[index - 1] : "";
      const wordUnderscore = char === "_" && /[A-Za-z0-9]/.test(previous);
      if (!wordUnderscore && text[index + 1] !== char) {
        const end = text.indexOf(char, index + 1);
        const nextChar = end >= 0 ? text[end + 1] || "" : "";
        const blocked = char === "_" && /[A-Za-z0-9]/.test(nextChar);
        if (end > index + 1 && !blocked) {
          pushText();
          nodes.push(<em key={nextKey()}>{renderInline(text.slice(index + 1, end), nextKey())}</em>);
          index = end + 1;
          continue;
        }
      }
    }
    buffer += char;
    index += 1;
  }
  pushText();
  return nodes;
}

function renderLines(lines: string[], keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  lines.forEach((line, index) => {
    if (index > 0) nodes.push(<br key={`${keyPrefix}-br-${index}`} />);
    nodes.push(...renderInline(line, `${keyPrefix}-${index}`));
  });
  return nodes;
}

function isBlockStart(line: string): boolean {
  return /^(#{1,4})\s+/.test(line) ||
    /^\s*```/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+[.)]\s+/.test(line) ||
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) ||
    /^\s*\|.*\|\s*$/.test(line);
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

export function renderMarkdown(source: string): React.ReactNode {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let index = 0;
  let key = 0;
  const nextKey = () => `md-${key++}`;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }

    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      const language = fence[1].trim();
      index += 1;
      const code: string[] = [];
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <pre key={nextKey()}>
          <code className={language ? `language-${language}` : undefined}>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], nextKey());
      if (level === 1) blocks.push(<h3 key={nextKey()}>{content}</h3>);
      else if (level === 2) blocks.push(<h4 key={nextKey()}>{content}</h4>);
      else blocks.push(<h5 key={nextKey()}>{content}</h5>);
      index += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push(<blockquote key={nextKey()}>{renderLines(quote, nextKey())}</blockquote>);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ""));
        index += 1;
      }
      blocks.push(
        <ul key={nextKey()}>
          {items.map((item, itemIndex) => (
            <li key={`${nextKey()}-${itemIndex}`}>{renderInline(item, nextKey())}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+[.)]\s+/, ""));
        index += 1;
      }
      blocks.push(
        <ol key={nextKey()}>
          {items.map((item, itemIndex) => (
            <li key={`${nextKey()}-${itemIndex}`}>{renderInline(item, nextKey())}</li>
          ))}
        </ol>,
      );
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(<hr key={nextKey()} />);
      index += 1;
      continue;
    }

    // Simple GFM pipe table: header | separator | rows
    if (/^\s*\|.*\|\s*$/.test(line) && index + 1 < lines.length &&
        /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[index + 1])) {
      const header = splitRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        rows.push(splitRow(lines[index]));
        index += 1;
      }
      blocks.push(
        <div key={nextKey()} className="chat-table-wrap">
          <table>
            <thead>
              <tr>{header.map((cell, cellIndex) => <th key={cellIndex}>{renderInline(cell, nextKey())}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => <td key={cellIndex}>{renderInline(cell, nextKey())}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index]);
      index += 1;
    }
    if (paragraph.length === 0) {
      // Defensive: always advance even if a line looked like an unknown block.
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push(<p key={nextKey()}>{renderLines(paragraph, nextKey())}</p>);
  }

  return <>{blocks}</>;
}
