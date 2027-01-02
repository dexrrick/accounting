import { advisoryDisplay } from '../utils/advisoryDisplay';
import React, { type ReactNode } from 'react';
import type { OfficialAnswerLink } from '../utils/chatPresentation';

function inlineContent(text: string, trustedLinks: OfficialAnswerLink[]): ReactNode[] {
  const fragments: ReactNode[] = [];
  const sourceLink = /\[(?:\*\*([^\]]+)\*\*|([^\]]+))\]\((<https:\/\/[^>\s]+>|https:\/\/(?:[^\s()<>]|\([^()\s]*\))+)\)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = sourceLink.exec(text)) !== null) {
    if (match.index > cursor) fragments.push(...plainContent(text.slice(cursor, match.index), `${cursor}`));
    let canonicalUrl: string | undefined;
    const label = match[1] || match[2];
    const rawUrl = match[3].startsWith('<') ? match[3].slice(1, -1) : match[3];
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' && trustedLinks.some(link => link.url === parsed.href)) canonicalUrl = parsed.href;
    } catch { /* malformed provider output remains plain text */ }
    fragments.push(canonicalUrl
      ? <a key={`source-${match.index}`} href={canonicalUrl} target="_blank" rel="noreferrer" className="text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900 dark:text-blue-300 dark:hover:text-blue-200">{label}</a>
      : <React.Fragment key={`untrusted-${match.index}`}>{label}</React.Fragment>);
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) fragments.push(...plainContent(text.slice(cursor), `${cursor}`));
  return fragments;
}

function plainContent(text: string, key: string): ReactNode[] {
  const output: ReactNode[] = [];
  const bold = /\*\*([^*]+)\*\*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = bold.exec(text)) !== null) {
    if (match.index > cursor) output.push(<React.Fragment key={`${key}-text-${cursor}`}>{text.slice(cursor, match.index)}</React.Fragment>);
    output.push(<strong key={`${key}-bold-${match.index}`}>{match[1]}</strong>);
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) output.push(<React.Fragment key={`${key}-text-${cursor}`}>{text.slice(cursor)}</React.Fragment>);
  return output;
}

/** Renders a small Markdown subset; all content stays escaped React text and links must match verified source records. */
export const SafeChatAnswer: React.FC<{ text: string; trustedLinks: OfficialAnswerLink[] }> = ({ text, trustedLinks }) => {
  const blocks: ReactNode[] = [];
  // Keep diagnostic wording in the raw response for review.
  const lines = advisoryDisplay(text).map(line => line
    .replace(/^\*\*Whole-question gaps:\*\*$/, '**What remains unclear**')
    .replace(/^- (.+): (?:A taxonomy topic remained unresolved because no validated requested issue claimed it|A material concept without a reviewed topic was not assigned to a uniquely matching requested issue|A requested issue was not assigned to a supported topic)\.?$/,
      '- I couldn’t confirm which guidance applies to $1.')
    .replace(/^### Conditions and unresolved points$/, '### What to confirm')
    .replace(/^Some claims could not be established from the admitted evidence and stated facts, so they have been withheld\.$/,
      'I left out claims I could not verify from the sources and facts provided.')
    .replace(/^A supported issue-specific application conclusion for (.+) has not been established under ([A-Z_]+)\./,
      'I couldn’t confirm how the $2 rule on $1 applies to you.')
    .replace(/^- The general rule is supported above; for (.+), a supported case-specific application was not established\.$/,
      '- This is general guidance. I couldn’t confirm how it applies to your situation for $1.')
    .replace(/^- The available admitted evidence does not establish whether (.+) applies to your circumstances; the issue-specific admitted evidence remains incomplete\.$/,
      '- I couldn’t verify whether $1 applies to you.'));

  const seenRequests = new Set<string>();
  const cells = (line = '') => /^\|.+\|$/.test(line.trim())
    ? line.trim().slice(1,-1).split('|').map(value => value.trim()) : [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index].trim();
    if (!line) { index += 1; continue; }
    const header = cells(line);
    const divider = cells(lines[index + 1]);
    if (header.length >= 2 && divider.length === header.length && divider.every(cell => /^:?-{3,}:?$/.test(cell))) {
      const rows: string[][] = [];
      let next = index + 2;
      while (cells(lines[next]).length === header.length) rows.push(cells(lines[next++]));
      if (rows.length) {
        blocks.push(<div key={index} className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead><tr>{header.map((cell, i) => <th key={i} scope="col" className="border p-2">{inlineContent(cell, trustedLinks)}</th>)}</tr></thead>
            <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) =>
              <td key={j} className="border p-2 align-top">{inlineContent(cell, trustedLinks)}</td>)}</tr>)}</tbody>
          </table>
        </div>);
        index = next;
        continue;
      }
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      blocks.push(<h3 key={`heading-${index}`} className="mt-4 first:mt-0 text-base font-semibold text-slate-900 dark:text-workspace-secondary">{inlineContent(heading[2], trustedLinks)}</h3>);
      index += 1;
      continue;
    }
    if (/^-\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (index < lines.length && /^\s*-\s+/.test(lines[index])) {
        const item = lines[index].replace(/^\s*-\s+/, '');
        index += 1;
        if (item.startsWith('I couldn’t confirm which guidance applies to ')) {
          if (seenRequests.has(item)) continue;
          seenRequests.add(item);
        }
        items.push(<li key={`list-item-${index}`}>{inlineContent(item, trustedLinks)}</li>);
      }
      if (items.length) blocks.push(<ul key={`list-${index}`} className="ml-5 list-disc space-y-1.5">{items}</ul>);
      continue;
    }
    blocks.push(<p key={`paragraph-${index}`}>{inlineContent(line, trustedLinks)}</p>);
    index += 1;
  }
  return <div className="space-y-3 whitespace-normal">{blocks}</div>;
};
