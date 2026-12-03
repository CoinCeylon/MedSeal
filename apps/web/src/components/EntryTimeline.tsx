// SPDX-License-Identifier: Apache-2.0
export interface TimelineEntry { index: number; type: string; at: string; summary: string }

export function EntryTimeline({ entries }: { entries: TimelineEntry[] }) {
  return (
    <ol className="entry-timeline">
      {entries.map((entry) => (
        <li key={entry.index}>
          <span>{entry.type}</span> <time dateTime={entry.at}>{entry.at}</time> <span>{entry.summary}</span>
        </li>
      ))}
    </ol>
  );
}
