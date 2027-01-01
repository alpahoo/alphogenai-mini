"use client";

import { Reason } from "@/components/tool-frame/tool-frame";
import { BLOCKER_GROUPS, type StudioBlocker } from "@/lib/studio/blockers";
import { french } from "@/lib/studio/french";

/**
 * Why the button is not available. What can be fixed here comes first; with several reasons, all of them are
 * listed by who can act. Messages come from the server or the form checks, never invented.
 */
export function GenerateBlockers({ blockers }: { blockers: StudioBlocker[] }) {
  if (!blockers.length) return null;
  const first = blockers.find((b) => b.kind === "form") ?? blockers[0];
  if (blockers.length === 1) return <Reason warn={first.kind === "owner"}>{french(first.message)}</Reason>;
  return (
    <details className="tf-small" role="status">
      <summary className="tf-muted" style={{ cursor: "pointer" }}>{french(first.message)} ({blockers.length} raisons)</summary>
      {BLOCKER_GROUPS.map((g) => {
        const items = blockers.filter((b) => b.kind === g.kind);
        return items.length ? (
          <div key={g.kind} data-blocker-group={g.kind} style={{ marginTop: 8 }}>
            <strong>{g.title}</strong>
            <ul style={{ margin: 0, paddingLeft: 18 }}>{items.map((b, i) => <li key={`${b.code ?? g.kind}-${i}`}>{french(b.message)}</li>)}</ul>
          </div>) : null;
      })}
    </details>
  );
}
